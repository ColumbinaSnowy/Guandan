"""阶段 1 第三部分：神经网络模仿进化后的规则机器人（线上困难机器人，hard-r2）。

  training/.venv/Scripts/python training/imitate/train.py train --name m1 --minutes 60
  training/.venv/Scripts/python training/imitate/train.py train --name m1 --minutes 30 --resume   接着练
  training/.venv/Scripts/python training/imitate/train.py eval --name m1 --pairs 2000            和规则机器人打复式对局

训练数据由 Rust 边打边生成（guandan_rs.ImitationData），不存盘：CPU 生成下一批的同时 GPU 训练这一批。
网络给每个候选动作打分，用交叉熵学机器人选的那个；验证集是一批固定的种子，看模仿准确率。
"""
from __future__ import annotations

import argparse
import json
import math
import queue
import sys
import threading
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

import guandan_rs as g

sys.path.insert(0, str(Path(__file__).parent))
sys.path.insert(0, str(Path(__file__).parents[1] / "cma"))
from model import Groups, Scorer, unpack  # noqa: E402
from thermal import Limits, ThermalGuard, fmt, keep_awake, read_cpu  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / "training" / "runs"
S, A = g.STATE_DIM, g.ACTION_DIM
TRAIN_BASE = 10_000_000
VAL_BASE = 600_000_000
EVAL_BASE = 3_000_000_000  # 和 training/cma 复核用的同一批牌，方便对照


class Log:
    def __init__(self, path: Path):
        self.path = path

    def __call__(self, msg: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {msg}"
        print(line, flush=True)
        with self.path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")


def to_device(arrs, device):
    states, actions, offsets, labels = arrs
    groups = Groups(offsets, device)
    st = torch.from_numpy(np.ascontiguousarray(states)).to(device, non_blocking=True)
    ac = torch.from_numpy(np.ascontiguousarray(actions)).to(device, non_blocking=True)
    lab = None if labels is None else torch.from_numpy(labels).to(device, non_blocking=True)
    return st, ac, groups, lab


def shuffled_minibatches(arrs, batch: int, rng: np.random.Generator):
    """把一批决策打乱，切成小批（每个决策的候选跟着走）"""
    states, actions, offsets, labels = arrs
    n = len(labels)
    order = rng.permutation(n)
    for i in range(0, n, batch):
        idx = order[i:i + batch]
        counts = offsets[idx + 1] - offsets[idx]
        starts = offsets[idx]
        rows = np.repeat(starts - np.concatenate([[0], np.cumsum(counts)[:-1]]), counts) + np.arange(counts.sum())
        sub_off = np.concatenate([[0], np.cumsum(counts)])
        yield states[idx], actions[rows], sub_off, labels[idx]


def evaluate_accuracy(model, val, device) -> tuple[float, float]:
    model.eval()
    correct = total = 0
    loss_sum = 0.0
    with torch.no_grad():
        for mb in val:
            st, ac, groups, lab = mb
            logits = groups.padded(model(st, ac, groups.owner))
            loss_sum += F.cross_entropy(logits, lab, reduction="sum").item()
            correct += (logits.argmax(1) == lab).sum().item()
            total += len(lab)
    model.train()
    return correct / total, loss_sum / total


def train(args) -> None:
    run_dir = RUNS / args.name
    run_dir.mkdir(parents=True, exist_ok=True)
    log = Log(run_dir / "log.txt")
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    guard = ThermalGuard(log, Limits(args.cpu_max, args.gpu_max, args.cpu_resume, args.gpu_resume), require_cpu=not args.no_cpu_temp)
    if read_cpu() is None and not args.no_cpu_temp:
        sys.exit("读不到 CPU 温度：请以管理员身份运行 LibreHardwareMonitor 并打开网页服务（或加 --no-cpu-temp）")

    keep_awake()
    model = Scorer(S, A, args.hidden).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    ckpt_path = run_dir / "checkpoint.pt"
    state = {"step": 0, "seeds_used": 0, "decisions": 0, "seconds": 0.0, "best_acc": 0.0}
    if args.resume and ckpt_path.exists():
        ck = torch.load(ckpt_path, map_location=device)
        model.load_state_dict(ck["model"])
        opt.load_state_dict(ck["opt"])
        state = ck["state"]
        log(f"从检查点继续：已经练了 {state['seconds'] / 60:.0f} 分钟，{state['decisions']:,} 个决策")
    elif ckpt_path.exists() and not args.overwrite:
        sys.exit(f"{run_dir} 已经有检查点：加 --resume 继续，或 --overwrite 重来")
    else:
        for f in ("log.txt", "metrics.jsonl"):
            (run_dir / f).unlink(missing_ok=True)
    params = sum(p.numel() for p in model.parameters())
    log(f"设备 {torch.cuda.get_device_name(0) if device.type == 'cuda' else 'CPU'}；网络 {params:,} 个参数；状态 {S} 维，动作 {A} 维")

    gen = g.ImitationData(args.threads)
    val_arrs = unpack(gen.generate([VAL_BASE + i for i in range(args.val_seeds)]), S, A)
    rng = np.random.default_rng(12345)
    val = [to_device(mb, device) for mb in shuffled_minibatches(val_arrs, 8192, rng)]
    log(f"验证集：{args.val_seeds} 局，{len(val_arrs[3]):,} 个决策")

    # 后台线程生成数据（Rust 里放开了 GIL，和 GPU 训练同时进行）
    q: queue.Queue = queue.Queue(maxsize=3)
    stop = threading.Event()
    next_seed = [TRAIN_BASE + state["seeds_used"]]

    def producer():
        while not stop.is_set():
            guard.wait_cool()
            seeds = list(range(next_seed[0], next_seed[0] + args.chunk))
            next_seed[0] += args.chunk
            arrs = unpack(gen.generate(seeds), S, A)
            while not stop.is_set():
                try:
                    q.put((len(seeds), arrs), timeout=1)
                    break
                except queue.Full:
                    pass

    th = threading.Thread(target=producer, daemon=True)
    th.start()

    budget = args.minutes * 60

    def clock():
        """不算过热暂停的时间：暂停时训练也在等数据，不该占用计划的时长和学习率进度"""
        return time.time() - guard.paused_seconds

    started = clock() - state["seconds"]
    last_eval = clock()
    loss_avg = None
    log(f"开始训练：计划 {args.minutes} 分钟（总共到 {(state['seconds'] + budget) / 60:.0f} 分钟），每批 {args.chunk} 局，小批 {args.batch} 个决策")
    end_at = clock() + budget
    total = state["seconds"] + budget  # 学习率按「到这次结束为止的总时长」安排
    try:
        while clock() < end_at:
            n_seeds, arrs = q.get()
            state["seeds_used"] += n_seeds
            for mb in shuffled_minibatches(arrs, args.batch, rng):
                st, ac, groups, lab = to_device(mb, device)
                # 学习率：前 2% 预热，之后按总时长余弦下降到 10%
                frac = min(1.0, (clock() - started) / total)
                lr = args.lr * (min(1.0, frac / 0.02) * (0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * frac))))
                for pg in opt.param_groups:
                    pg["lr"] = lr
                logits = groups.padded(model(st, ac, groups.owner))
                loss = F.cross_entropy(logits, lab)
                opt.zero_grad(set_to_none=True)
                loss.backward()
                opt.step()
                state["step"] += 1
                state["decisions"] += len(lab)
                loss_avg = loss.item() if loss_avg is None else 0.98 * loss_avg + 0.02 * loss.item()
            if clock() - last_eval >= args.eval_minutes * 60 or clock() >= end_at:
                last_eval = clock()
                state["seconds"] = clock() - started
                acc, vloss = evaluate_accuracy(model, val, device)
                best = acc > state["best_acc"]
                if best:
                    state["best_acc"] = acc
                    torch.save(model.state_dict(), run_dir / "best.pt")
                torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "state": state, "hidden": args.hidden}, ckpt_path)
                rate = state["decisions"] / max(1.0, state["seconds"])
                m = {"minutes": state["seconds"] / 60, "rounds": state["seeds_used"], "decisions": state["decisions"], "train_loss": loss_avg,
                     "val_loss": vloss, "val_acc": acc, "lr": lr, "cpu": guard.cpu, "gpu": guard.gpu}
                with (run_dir / "metrics.jsonl").open("a", encoding="utf-8") as f:
                    f.write(json.dumps(m) + "\n")
                log(f"{state['seconds'] / 60:5.1f} 分钟：{state['seeds_used']:,} 局，{state['decisions']:,} 个决策（{rate:,.0f}/秒）；"
                    f"训练损失 {loss_avg:.4f}，验证损失 {vloss:.4f}，模仿准确率 {acc:.2%}{'  ★' if best else ''}；"
                    f"学习率 {lr:.1e}；CPU {fmt(guard.cpu)} GPU {fmt(guard.gpu)}")
    finally:
        stop.set()
    if guard.pauses:
        log(f"过热暂停 {guard.pauses} 次，共 {guard.paused_seconds:.0f} 秒")
    log(f"训练结束：最好的模仿准确率 {state['best_acc']:.2%}，模型 {run_dir / 'best.pt'}")


# ---------------- 和规则机器人打复式对局 ----------------

NORMAL = ("normal", None)
OLD = ("hard", None)  # 线上困难机器人（旧进化版）


def team_score(order, team):
    first = order[0]
    place = order.index((first + 2) % 4)
    up = [3, 2, 1][place - 1]
    return up if first % 2 == team else -up


def play_arena(model, device, us, them, seeds, threads):
    """us、them 各两个座位，"net" 表示网络。每个种子两局（我方坐 0、2 和坐 1、3）"""
    specs = []
    for seed in seeds:
        for our in (0, 1):
            seats = []
            for s in range(4):
                slot = 0 if s < 2 else 1
                seats.append(us[slot] if s % 2 == our else them[slot])
            specs.append((seed, our, seats))
    arena = g.Arena(specs, threads)
    model.eval()
    with torch.no_grad():
        while not arena.done:
            p = arena.pending()
            games = np.frombuffer(p["games"], np.uint32)
            if len(games) == 0:
                raise RuntimeError("还没打完，但没有局在等网络")
            states = np.frombuffer(p["states"], np.float32).reshape(-1, S)
            actions = np.frombuffer(p["actions"], np.float32).reshape(-1, A)
            offsets = np.frombuffer(p["offsets"], np.uint32).astype(np.int64)
            groups = Groups(offsets, device)
            logits = groups.padded(model(torch.from_numpy(states.copy()).to(device), torch.from_numpy(actions.copy()).to(device), groups.owner))
            arena.apply(games.tolist(), logits.argmax(1).cpu().numpy().astype(np.uint32).tolist())
    res = arena.results()
    out = {"score": 0, "sq": 0, "pairs": len(seeds), "rounds": 0, "wins": 0, "doubles": 0, "doubled": 0,
           "overtakes": 0, "partner_chances": 0, "needless": 0}
    for i in range(0, len(res), 2):
        pair = 0
        for r, our in ((res[i], 0), (res[i + 1], 1)):
            s = team_score(r["finish_order"], our)
            pair += s
            out["rounds"] += 1
            out["wins"] += s > 0
            out["doubles"] += s == 3
            out["doubled"] += s == -3
            for k in ("overtakes", "partner_chances", "needless"):
                out[k] += r[k]
        out["score"] += pair
        out["sq"] += pair * pair
    return out


def per_round(r):
    mean_pair = r["score"] / r["pairs"]
    var = max(0.0, r["sq"] / r["pairs"] - mean_pair ** 2)
    return r["score"] / r["rounds"], math.sqrt(var / r["pairs"]) / 2


def evaluate(args) -> None:
    run_dir = RUNS / args.name
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck_path = run_dir / ("best.pt" if not args.last else "checkpoint.pt")
    data = torch.load(ck_path, map_location=device)
    hidden = torch.load(run_dir / "checkpoint.pt", map_location="cpu").get("hidden", 512)
    model = Scorer(S, A, hidden).to(device)
    model.load_state_dict(data["model"] if "model" in data else data)
    guard = ThermalGuard(print, require_cpu=not args.no_cpu_temp)
    guard.wait_cool()
    seeds = [args.base + i for i in range(args.pairs)]
    NET = "net"
    rows = [
        ("网络×2      对 普通×2", [NET, NET], [NORMAL, NORMAL]),
        ("旧进化版×2  对 普通×2", [OLD, OLD], [NORMAL, NORMAL]),
        ("网络+普通   对 普通×2", [NET, NORMAL], [NORMAL, NORMAL]),
        ("旧进化版+普通 对 普通×2", [OLD, NORMAL], [NORMAL, NORMAL]),
        ("网络×2      对 旧进化版×2", [NET, NET], [OLD, OLD]),
    ]
    t0 = time.time()
    lines = [
        f"模型 {ck_path}；种子 {args.base} 起，复式对局 {args.pairs} 副（{args.pairs * 2} 局，同一批牌，两队交换座位各打一次）",
        "",
        f"{'阵容':<22}{'每局升级差':>14}{'胜率(头游)':>11}{'双上率':>8}{'被双上率':>9}{'压队友率':>9}{'不必要压队友率':>13}",
    ]
    out = []
    for name, us, them in rows:
        r = None
        for i in range(0, len(seeds), args.chunk):
            guard.wait_cool()
            part = seeds[i:i + args.chunk]
            if NET in us:
                q = play_arena(model, device, us, them, part, args.threads)
            else:
                q = g.duplicate([(us, them, part)], threads=args.threads)[0]
            r = dict(q) if r is None else {k: r[k] + q[k] for k in r}
        mean, err = per_round(r)
        ch = max(1, r["partner_chances"])
        row = {"lineup": name, "score": mean, "stderr": err, "win": r["wins"] / r["rounds"], "double": r["doubles"] / r["rounds"],
               "doubled": r["doubled"] / r["rounds"], "overtake": r["overtakes"] / ch, "needless": r["needless"] / ch}
        out.append(row)
        lines.append(f"{name:<22}{mean:>+9.3f}±{err:.3f}{row['win']:>10.1%}{row['double']:>9.1%}{row['doubled']:>9.1%}"
                     f"{row['overtake']:>9.1%}{row['needless']:>11.1%}")
    lines += ["", f"用时 {time.time() - t0:.0f} 秒。指标的含义见 training/cma/README.md。"]
    text = "\n".join(lines)
    print(text)
    (run_dir / "eval.txt").write_text(text + "\n", encoding="utf-8")
    (run_dir / "eval.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    pt = sub.add_parser("train")
    pt.add_argument("--name", required=True)
    pt.add_argument("--minutes", type=float, default=60)
    pt.add_argument("--resume", action="store_true")
    pt.add_argument("--overwrite", action="store_true")
    pt.add_argument("--hidden", type=int, default=512)
    pt.add_argument("--lr", type=float, default=1e-3)
    pt.add_argument("--batch", type=int, default=2048, help="每个小批多少个决策")
    pt.add_argument("--chunk", type=int, default=200, help="每次生成多少局（小一点，温度查得勤）")
    pt.add_argument("--val-seeds", type=int, default=2000)
    pt.add_argument("--eval-minutes", type=float, default=5)
    pt.add_argument("--threads", type=int, default=16, help="生成数据的线程（少用几个，CPU 不至于太热）")
    pt.add_argument("--no-cpu-temp", action="store_true")
    pt.add_argument("--cpu-max", type=float, default=85)
    pt.add_argument("--gpu-max", type=float, default=80)
    pt.add_argument("--cpu-resume", type=float, default=75)
    pt.add_argument("--gpu-resume", type=float, default=70)
    pe = sub.add_parser("eval")
    pe.add_argument("--name", required=True)
    pe.add_argument("--pairs", type=int, default=2000)
    pe.add_argument("--base", type=int, default=EVAL_BASE)
    pe.add_argument("--last", action="store_true", help="用最后的检查点，而不是验证最好的")
    pe.add_argument("--threads", type=int, default=16)
    pe.add_argument("--chunk", type=int, default=250, help="每次打多少副，之间查一次温度")
    pe.add_argument("--no-cpu-temp", action="store_true")
    args = p.parse_args()
    train(args) if args.cmd == "train" else evaluate(args)


if __name__ == "__main__":
    main()
