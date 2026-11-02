"""阶段 1 第一部分：用 Rust 引擎（guandan_rs）跑复式对局，用 Python 的 cma 库进化规则机器人参数。

  training/.venv/Scripts/python training/cma/evolve.py run --name c1              开始（起点默认是上一轮 Node 进化的 hard-r2）
  training/.venv/Scripts/python training/cma/evolve.py run --name c1 --resume     中断后继续
  training/.venv/Scripts/python training/cma/evolve.py compare --new training/runs/c1/best-params.json
                                                                                  新进化版、旧进化版、普通难度互相比较

适应度（每代所有候选打同一批牌，公共随机数）：候选在四种阵容里的平均每局升级差——
  候选×2 对 普通×2、候选+普通 对 普通×2、候选×2 对 旧进化版×2、候选+普通 对 旧进化版×2。
队友一半是同一套参数、一半是普通机器人，让它学会和不同的队友配合。
每一代都用一批固定的牌（验证集）让分布中心和普通×2 对打，确认是真的变强；验证最好的那组存到 best-params.json。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import pickle
import subprocess
import sys
import time
from pathlib import Path

import cma
import guandan_rs as g

sys.path.insert(0, str(Path(__file__).parent))
from thermal import Limits, ThermalGuard, fmt, keep_awake, read_cpu, read_gpu  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / "training" / "runs"
NAMES: list[str] = list(g.PARAM_NAMES)

# 每个参数的取值范围，和 training/evolve/space.ts 一样
BOUNDS = {
    "breakAt": (0, 15), "bigCardsAt": (0, 15), "looseAt": (0, 15), "extraHands": (-1, 3), "smallTableMax": (2, 17),
    "bombAt": (0, 15), "bombFinishHands": (0, 6), "safeFourBombHands": (0, 12), "overBombCheckHands": (0, 6),
    "overtakePartnerHands": (0, 4), "blockNextAt": (0, 10), "sureLeadHands": (0, 8), "helpPartnerAt": (0, 15),
    "leadLoosePenalty": (-5, 8), "leadBlockedBonus": (-5, 15),
}
assert list(BOUNDS) == NAMES, "参数顺序要和 Rust 的 PARAM_NAMES 一致"

NORMAL = ("normal", None)
OLD = ("hard", None)  # 困难难度不传参数就是线上的旧进化版（hard-r2）

# 种子分段，互不重叠：训练每代一段，验证集固定，最后的比较再单独一段
TRAIN_BASE = 1_000_000
VAL_BASE = 900_000_000
COMPARE_BASE = 2_000_000_000


def encode(params: dict) -> list[float]:
    return [(params[k] - lo) / (hi - lo) for k, (lo, hi) in BOUNDS.items()]


def decode(u) -> dict:
    return {k: lo + min(1.0, max(0.0, float(x))) * (hi - lo) for x, (k, (lo, hi)) in zip(u, BOUNDS.items())}


def as_list(params: dict) -> list[float]:
    return [params[k] for k in NAMES]


def cand(params: dict):
    return ("hard", as_list(params))


def load_params(path: str | Path) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return {k: float(data[k]) for k in NAMES}


def per_round(r: dict) -> tuple[float, float]:
    """每局平均升级差和它的标准误（按复式副数算方差，一副 = 两局）"""
    mean_pair = r["score"] / r["pairs"]
    var = max(0.0, r["sq"] / r["pairs"] - mean_pair ** 2)
    return r["score"] / r["rounds"], math.sqrt(var / r["pairs"]) / 2


class Run:
    def __init__(self, args):
        self.args = args
        self.dir = RUNS / args.name
        self.dir.mkdir(parents=True, exist_ok=True)
        self.log_file = self.dir / "log.txt"

    def log(self, msg: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {msg}"
        print(line, flush=True)
        with self.log_file.open("a", encoding="utf-8") as f:
            f.write(line + "\n")

    def lock(self) -> None:
        lock = self.dir / "run.lock"
        if lock.exists():
            pid = int(lock.read_text() or 0)
            # Windows 上 os.kill(pid, 0) 会发 Ctrl+C，不能拿来检查进程在不在
            out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True).stdout
            alive = str(pid) in out
            if alive and pid != os.getpid():
                sys.exit(f"已经有一个进程（{pid}）在跑 {self.args.name}")
        lock.write_text(str(os.getpid()))

    def unlock(self) -> None:
        (self.dir / "run.lock").unlink(missing_ok=True)


def lineups(c):
    """训练用的四种阵容：(我方, 对方)"""
    return [([c, c], [NORMAL, NORMAL]), ([c, NORMAL], [NORMAL, NORMAL]), ([c, c], [OLD, OLD]), ([c, NORMAL], [OLD, OLD])]


def run(args) -> None:
    r = Run(args)
    r.lock()
    try:
        _run(r, args)
    finally:
        r.unlock()


def _run(r: Run, args) -> None:
    keep_awake()
    state_path = r.dir / "state.pkl"
    guard = ThermalGuard(r.log, Limits(args.cpu_max, args.gpu_max, args.cpu_resume, args.gpu_resume), require_cpu=not args.no_cpu_temp)
    cpu, gpu = read_cpu(), read_gpu()
    if cpu is None and not args.no_cpu_temp:
        sys.exit("读不到 CPU 温度：请以管理员身份运行 LibreHardwareMonitor 并打开网页服务（或加 --no-cpu-temp）")

    if args.resume and state_path.exists():
        st = pickle.loads(state_path.read_bytes())
        es, gen, best = st["es"], st["gen"], st["best"]
        r.log(f"从第 {gen} 代继续")
    else:
        if state_path.exists() and not args.overwrite:
            sys.exit(f"{r.dir} 已经有检查点：加 --resume 继续，或 --overwrite 重来")
        start = load_params(args.init)
        es = cma.CMAEvolutionStrategy(
            encode(start), args.sigma,
            {"bounds": [0, 1], "popsize": args.popsize, "seed": args.seed, "verbose": -9},
        )
        gen, best = 0, None
        for f in ("metrics.jsonl", "log.txt"):
            (r.dir / f).unlink(missing_ok=True)
        r.log(f"起点 {args.init}；种群 {args.popsize}，步长 {args.sigma}，每个候选每代 {args.pairs} 副×4 种阵容；{args.gens} 代")
        r.log(f"线程 {args.threads}，CPU {fmt(cpu)}，GPU {fmt(gpu)}")

    val_seeds = [VAL_BASE + i for i in range(args.val_pairs)]

    def validate(params: dict) -> dict:
        c = cand(params)
        res = g.duplicate([([c, c], [NORMAL, NORMAL], val_seeds), ([c, NORMAL], [NORMAL, NORMAL], val_seeds)], threads=args.threads)
        (a, ae), (b, be) = per_round(res[0]), per_round(res[1])
        return {"self": a, "self_err": ae, "mixed": b, "mixed_err": be, "mean": (a + b) / 2}

    while gen < args.gens:
        guard.wait_cool()
        t0 = time.time()
        xs = es.ask()
        cands = [decode(x) for x in xs]
        seeds = [TRAIN_BASE + gen * 100_003 + i for i in range(args.pairs)]
        jobs = [(us, them, seeds) for p in cands for us, them in lineups(cand(p))]
        res = g.duplicate(jobs, threads=args.threads)
        fitness = []
        for i in range(len(cands)):
            part = res[i * 4:(i + 1) * 4]
            fitness.append(sum(x["score"] for x in part) / sum(x["rounds"] for x in part))
        es.tell(xs, [-f for f in fitness])  # cma 求最小值
        gen += 1

        center = decode(es.mean)
        val = validate(center)
        improved = best is None or val["mean"] > best["val"]["mean"]
        if improved:
            best = {"gen": gen, "params": center, "val": val}
            (r.dir / "best-params.json").write_text(json.dumps(center, indent=2, ensure_ascii=False), encoding="utf-8")
        rounds = sum(x["rounds"] for x in res) + 2 * len(val_seeds) * 2
        dt = time.time() - t0
        m = {
            "gen": gen, "best_fit": max(fitness), "mean_fit": sum(fitness) / len(fitness), "sigma": es.sigma,
            "val_self": val["self"], "val_mixed": val["mixed"], "val_err": val["self_err"],
            "cpu": guard.cpu, "gpu": guard.gpu, "seconds": dt, "rounds_per_s": rounds / dt,
        }
        with (r.dir / "metrics.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(m) + "\n")
        r.log(
            f"第 {gen:3d} 代：适应度 最好 {m['best_fit']:+.3f} 平均 {m['mean_fit']:+.3f}；"
            f"验证（对普通×2）自己搭档 {val['self']:+.3f}±{val['self_err']:.3f}，和普通搭档 {val['mixed']:+.3f}"
            f"{'  ★' if improved else ''}；σ {es.sigma:.3f}；{dt:.0f} 秒，{m['rounds_per_s']:.0f} 局/秒；CPU {fmt(guard.cpu)} GPU {fmt(guard.gpu)}"
        )
        tmp = state_path.with_suffix(".tmp")
        tmp.write_bytes(pickle.dumps({"es": es, "gen": gen, "best": best}))
        tmp.replace(state_path)

    r.log(f"完成。验证最好的是第 {best['gen']} 代：自己搭档 {best['val']['self']:+.3f}，和普通搭档 {best['val']['mixed']:+.3f}")
    if guard.pauses:
        r.log(f"过热暂停 {guard.pauses} 次，共 {guard.paused_seconds:.0f} 秒")
    r.log("参数：\n" + "\n".join(f"  {k:22s} {best['params'][k]:8.3f}" for k in NAMES))


def compare(args) -> None:
    new = load_params(args.new)
    old = load_params(args.old)
    N, O, C = NORMAL, cand(old), cand(new)
    seeds = [args.base + i for i in range(args.pairs)]
    rows = [
        ("新进化版×2  对 普通×2", [C, C], [N, N]),
        ("旧进化版×2  对 普通×2", [O, O], [N, N]),
        ("新进化版+普通 对 普通×2", [C, N], [N, N]),
        ("旧进化版+普通 对 普通×2", [O, N], [N, N]),
        ("新进化版×2  对 旧进化版×2", [C, C], [O, O]),
        ("普通×2      对 普通×2", [N, N], [N, N]),
    ]
    guard = ThermalGuard(print, require_cpu=not args.no_cpu_temp)
    guard.wait_cool()
    t0 = time.time()
    res = g.duplicate([(us, them, seeds) for _, us, them in rows], threads=args.threads)
    lines = [
        f"种子 {args.base} 起，复式对局 {args.pairs} 副（{args.pairs * 2} 局，同一批牌，两队交换座位各打一次），用时 {time.time() - t0:.0f} 秒",
        f"新进化版：{args.new}",
        f"旧进化版：{args.old}（和线上困难机器人的参数效果相同）",
        "",
        f"{'阵容':<22}{'每局升级差':>14}{'胜率(头游)':>11}{'双上率':>8}{'被双上率':>9}{'压队友率':>9}{'不必要压队友率':>13}",
    ]
    out = []
    for (name, _, _), x in zip(rows, res):
        mean, err = per_round(x)
        chances = max(1, x["partner_chances"])
        row = {
            "lineup": name, "score": mean, "stderr": err, "win": x["wins"] / x["rounds"], "double": x["doubles"] / x["rounds"],
            "doubled": x["doubled"] / x["rounds"], "overtake": x["overtakes"] / chances, "needless": x["needless"] / chances,
            "errors": x["errors"],
        }
        out.append(row)
        lines.append(
            f"{name:<22}{mean:>+9.3f}±{err:.3f}{row['win']:>10.1%}{row['double']:>9.1%}{row['doubled']:>9.1%}"
            f"{row['overtake']:>9.1%}{row['needless']:>11.1%}"
        )
    lines += [
        "",
        "每局升级差：我方每局平均升几级（输了算负），两队交换座位各打一次后平均；±是标准误。",
        "压队友率、不必要压队友率：只统计我方 0 号座位（新/旧进化版本人），分母是「桌上是队友的牌、轮到他」的次数。",
        "不必要：这手出不完，而且下家不是剩 5 张以内的对手（为了不让下家出牌而压不算）。",
    ]
    text = "\n".join(lines)
    print(text)
    target = Path(args.out) if args.out else Path(args.new).parent / "compare.txt"
    target.write_text(text + "\n", encoding="utf-8")
    target.with_suffix(".json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    pr = sub.add_parser("run")
    pr.add_argument("--name", required=True)
    pr.add_argument("--init", default=str(ROOT / "training/evolve/results/hard-r2.json"))
    pr.add_argument("--gens", type=int, default=60)
    pr.add_argument("--pairs", type=int, default=300, help="每个候选每代每种阵容打几副复式")
    pr.add_argument("--popsize", type=int, default=16)
    pr.add_argument("--sigma", type=float, default=0.12)
    pr.add_argument("--seed", type=int, default=20261030)
    pr.add_argument("--val-pairs", type=int, default=1500)
    pr.add_argument("--resume", action="store_true")
    pr.add_argument("--overwrite", action="store_true")
    pr.add_argument("--threads", type=int, default=24)
    pr.add_argument("--no-cpu-temp", action="store_true")
    pr.add_argument("--cpu-max", type=float, default=90)
    pr.add_argument("--gpu-max", type=float, default=80)
    pr.add_argument("--cpu-resume", type=float, default=80)
    pr.add_argument("--gpu-resume", type=float, default=70)
    pc = sub.add_parser("compare")
    pc.add_argument("--new", required=True)
    pc.add_argument("--old", default=str(ROOT / "training/evolve/results/hard-r2.json"))
    pc.add_argument("--pairs", type=int, default=2000)
    pc.add_argument("--threads", type=int, default=24)
    pc.add_argument("--base", type=int, default=COMPARE_BASE, help="种子从几开始（换一批牌复核时用）")
    pc.add_argument("--out")
    pc.add_argument("--no-cpu-temp", action="store_true")
    args = p.parse_args()
    run(args) if args.cmd == "run" else compare(args)


if __name__ == "__main__":
    main()
