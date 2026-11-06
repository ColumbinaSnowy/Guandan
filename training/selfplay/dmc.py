"""阶段 2：Deep Monte-Carlo 自我对战（参考 DanZero，arXiv 2210.17087）。

  training/.venv/Scripts/python training/selfplay/dmc.py train --name d1 --hours 8
  training/.venv/Scripts/python training/selfplay/dmc.py train --name d1 --hours 4 --resume     接着练
      （接着练时 beta 和出法数从 --beta/--top-k 重新放宽到 --beta-end/--top-k-end，一般设成上次结束时的值往上）
  training/.venv/Scripts/python training/selfplay/dmc.py eval --name d1 --pairs 2000            和规则机器人打复式对局

- 网络给每个候选动作估一个价值 Q(状态, 动作)：这一手出下去，本队这一局最后能升几级（对方升级记负）。
  每一步选 Q 最大的，少量随机探索。学习目标就是这一局真实的结果（蒙特卡洛回报），用均方误差。
- 起点是阶段 1 的模仿网络 m2：网络结构一样，权重直接拿来。刚开始的一段（--warmup-minutes）
  「当前版本」的座位还按 m2 的打法出，只让 Q 学会估值；之后才换成按 Q 出牌。
- 按 Q 出牌时只在 m2 认为最像样的前几种出法（--top-k）里挑：没怎么见过的出法 Q 估不准，
  不限制的话一换成按 Q 出牌就会乱出（小测试里预热半分钟后每局 −2 级）。
- 每局四个座位分别安排：当前版本、历史版本、m2、规则机器人（普通、困难），我方队友也会换，
  这样 AI 要学会和各种队友配合。只学「当前版本」座位的决策。
- 很多局在 Rust 里同时打（guandan_rs.Arena），轮到网络时整批送到 GPU。
  学习在后台线程里做，和下一批打牌同时进行（打牌用的网络比正在学的落后一批），比先打后学快约 30%。
- 温度保护和其他训练一样；过热暂停的时间不算训练时长。
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

import guandan_rs as g

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "imitate"))
sys.path.insert(0, str(HERE.parent / "cma"))
from model import Groups, Scorer  # noqa: E402
from thermal import Limits, ThermalGuard, fmt, keep_awake, read_cpu  # noqa: E402
from train import EVAL_BASE, NORMAL, OLD, Log, per_round, team_score  # noqa: E402

ROOT = HERE.parents[1]
RUNS = ROOT / "training" / "runs"
S, A = g.STATE_DIM, g.ACTION_DIM
TRAIN_BASE = 20_000_000  # 和模仿学习用的牌错开
# 训练中挑最好模型用的复式牌，和最后的正式评估（EVAL_BASE 起）分开：
# 用同一批牌挑模型再评估会偏乐观（d2 挑出来时 1000 副 -0.028，正式 2000 副只有 -0.075）
SELECT_BASE = EVAL_BASE + 100_000_000

BOTS = {"normal": NORMAL, "hard": OLD}

# 阵容：(名字, 比例, 我方两个座位, 对方两个座位)。"cur" 当前版本，"snap" 随机一个历史版本（还没有时用 m2），
# "m2" 模仿网络，"normal"/"hard" 规则机器人（hard 是线上困难机器人，旧进化版）
LINEUPS = [
    ("自我对战", 0.35, ["cur", "cur"], ["cur", "cur"]),
    ("对历史版本", 0.15, ["cur", "cur"], ["snap", "snap"]),
    ("对困难", 0.20, ["cur", "cur"], ["hard", "hard"]),
    ("和困难搭档对困难", 0.10, ["cur", "hard"], ["hard", "hard"]),
    ("和 m2 搭档对 m2", 0.10, ["cur", "m2"], ["m2", "m2"]),
    ("对普通", 0.10, ["cur", "cur"], ["normal", "normal"]),
]


def load_scorer(path: Path, device, hidden: int = 512, state_dim: int | None = None) -> Scorer:
    """state_dim 为空时按文件里的维度建网络（旧网络 m2 只认前 556 维状态特征）；
    给了更大的 state_dim 时，多出来的特征对应的权重补 0，所以打法和原来完全一样"""
    data = torch.load(path, map_location=device)
    sd = data["model"] if "model" in data else data
    old = sd["state.0.weight"].shape[1]
    dim = state_dim or old
    m = Scorer(dim, A, hidden).to(device)
    if dim > old:
        w = torch.zeros((sd["state.0.weight"].shape[0], dim), device=device)
        w[:, :old] = sd["state.0.weight"]
        sd = dict(sd, **{"state.0.weight": w})
    m.load_state_dict(sd)
    return m


def in_dim(m: Scorer) -> int:
    return m.state[0].in_features


def frozen(model: Scorer) -> Scorer:
    m = copy.deepcopy(model).eval()
    for p in m.parameters():
        p.requires_grad_(False)
    return m


class Buffer:
    """最近的决策（状态、选的动作、这一局的结果），放在 GPU 上，半精度省显存"""

    def __init__(self, cap: int, device):
        self.cap, self.n, self.pos = cap, 0, 0
        self.s = torch.zeros((cap, S), dtype=torch.float16, device=device)
        self.a = torch.zeros((cap, A), dtype=torch.float16, device=device)
        self.r = torch.zeros(cap, dtype=torch.float32, device=device)

    def add(self, s: torch.Tensor, a: torch.Tensor, r: torch.Tensor) -> None:
        k = len(r)
        idx = (torch.arange(k, device=r.device) + self.pos) % self.cap
        self.s[idx], self.a[idx], self.r[idx] = s.half(), a.half(), r
        self.pos = (self.pos + k) % self.cap
        self.n = min(self.cap, self.n + k)

    def sample(self, k: int):
        idx = torch.randint(0, self.n, (k,), device=self.r.device)
        return self.s[idx].float(), self.a[idx].float(), self.r[idx]


def score_batch(models: dict, kinds: np.ndarray, st, ac, owner, device) -> torch.Tensor:
    """kinds[i] 是第 i 个决策用哪个网络；每个网络只算自己那部分，返回每个候选的分数"""
    scores = torch.empty(len(owner), device=device)
    for name in np.unique(kinds):
        dm = torch.from_numpy(kinds == name).to(device)
        rm = dm[owner]
        remap = torch.cumsum(dm.long(), 0) - 1
        with torch.no_grad():
            m = models[name]
            scores[rm] = m(st[dm][:, :in_dim(m)], ac[rm], remap[owner[rm]])
    return scores


def scored(models: dict, dk: np.ndarray, st, ac, groups: Groups, pol: tuple[int, float], device) -> torch.Tensor:
    """每个决策的候选分数 [N, K]。按 Q 出牌的网络（当前版本、历史版本）以 m2 的打法为底子：
    分数 = log π_m2(动作) + beta × Q(动作)，并且只在 m2 的前 top_k 种出法里挑。
    Q 刚学时噪声很大（结果是 ±1~3 级，出法之间的差别往往只有零点几级），直接按 Q 挑会乱出；
    这样只有 Q 认为差得足够多时才偏离 m2。beta 越大越相信 Q。随机探索不受限制"""
    top_k, beta = pol
    logits = groups.padded(score_batch(models, dk, st, ac, groups.owner, device))
    q = np.array([k == "cur" or k.startswith("snap") for k in dk])
    if q.any() and models.get("cur") is not models["m2"]:
        qm = torch.from_numpy(q).to(device)[:, None]
        prior = groups.padded(score_batch({"m2": models["m2"]}, np.array(["m2"] * len(dk)), st, ac, groups.owner, device))
        # 空位的 Q 是 -inf，beta 为 0 时 0 × -inf 会变成 NaN，所以先换成 0（空位在 log π 里本来就是 -inf）
        mixed = torch.log_softmax(prior, 1) + beta * torch.nan_to_num(logits, neginf=0.0)
        if top_k > 0:
            kth = prior.topk(min(top_k, prior.shape[1]), 1).values[:, -1:]
            mixed = mixed.masked_fill(prior < kth, float("-inf"))
        logits = torch.where(qm, mixed, logits)
    return logits


def pick(logits: torch.Tensor, counts: torch.Tensor, eps: torch.Tensor, sample: torch.Tensor) -> torch.Tensor:
    """logits [N, K]（空位 -inf）。默认选最大的；sample 为真的按 softmax 抽；eps 为真的在所有候选里均匀随机"""
    choice = logits.argmax(1)
    if sample.any():
        p = torch.softmax(logits[sample], 1)
        choice[sample] = torch.multinomial(p, 1).squeeze(1)
    if eps.any():
        u = torch.rand(int(eps.sum()), device=logits.device)
        choice[eps] = (u * counts[eps]).long().clamp(max=counts[eps] - 1)
    return choice


class Trainer:
    def __init__(self, args, log, device):
        self.args, self.log, self.device = args, log, device
        self.rng = np.random.default_rng(args.seed)
        self.m2 = frozen(load_scorer(Path(args.init), device))
        self.model = load_scorer(Path(args.init), device, state_dim=S).train()
        # 打牌用的是 actor（model 的一份拷贝）：学习在另一个线程里改 model，两边互不干扰
        self.actor = frozen(self.model)
        self.side = torch.cuda.Stream(device)
        self.opt = torch.optim.AdamW(self.model.parameters(), lr=args.lr, weight_decay=1e-5)
        self.snaps: list[Scorer] = []
        self.buf = Buffer(args.buffer, device)
        self.state = {"seconds": 0.0, "games": 0, "decisions": 0, "updates": 0, "best": None, "evals": [],
                      "last_snap": 0.0, "last_eval": 0.0}
        self.stats: dict[str, list] = {}
        self.pol = (args.top_k, args.beta)
        self.ramp_from = 0.0

    def sync_actor(self) -> None:
        with torch.no_grad():
            for d, s in zip(self.actor.parameters(), self.model.parameters()):
                d.copy_(s)

    def update_pol(self, total_seconds: float) -> None:
        """预热之后，beta 和可挑的出法数从起始值线性放宽到结束值：Q 越学越准，就越让它说了算"""
        a = self.args
        # 接着练（--resume）时从这次开始的时刻算起，从 --beta/--top-k 放宽到 --beta-end/--top-k-end
        w = max(a.warmup_minutes * 60, self.ramp_from)
        frac = min(1.0, max(0.0, (self.state["seconds"] - w) / max(1.0, total_seconds - w)))
        self.pol = (round(a.top_k + (a.top_k_end - a.top_k) * frac), a.beta + (a.beta_end - a.beta) * frac)

    # ---------- 检查点 ----------
    def save(self, path: Path) -> None:
        self.state["pol"] = list(self.pol)
        data = {"model": self.model.state_dict(), "opt": self.opt.state_dict(), "state": self.state,
                "snaps": [s.state_dict() for s in self.snaps], "rng": self.rng.bit_generator.state, "args": vars(self.args)}
        tmp = path.with_suffix(".tmp")
        torch.save(data, tmp)
        tmp.replace(path)

    def load(self, path: Path) -> None:
        ck = torch.load(path, map_location=self.device, weights_only=False)
        self.model.load_state_dict(ck["model"])
        self.sync_actor()
        self.opt.load_state_dict(ck["opt"])
        self.state = ck["state"]
        self.rng.bit_generator.state = ck["rng"]
        for sd in ck["snaps"]:
            m = Scorer(sd["state.0.weight"].shape[1], A, self.args.hidden).to(self.device)
            m.load_state_dict(sd)
            self.snaps.append(frozen(m))

    # ---------- 打一批 ----------
    def lineup_specs(self, n: int, seed0: int):
        names = [l[0] for l in LINEUPS]
        probs = np.array([l[1] for l in LINEUPS])
        picks = self.rng.choice(len(LINEUPS), size=n, p=probs / probs.sum())
        specs, kinds, types = [], [], []
        for i, k in enumerate(picks):
            _, _, us, them = LINEUPS[k]
            our = int(self.rng.integers(2))
            # 我方两个座位谁坐哪个也随机
            if self.rng.random() < 0.5:
                us = us[::-1]
            snap = f"snap{self.rng.integers(len(self.snaps))}" if self.snaps else "m2"
            seat_kinds = []
            for s in range(4):
                slot = s // 2
                kind = us[slot] if s % 2 == our else them[slot]
                seat_kinds.append(snap if kind == "snap" else kind)
            rust = [BOTS[x] if x in BOTS else "net" for x in seat_kinds]
            watch = next(s for s in range(4) if seat_kinds[s] == "cur")
            specs.append((seed0 + i, watch, rust))
            kinds.append(seat_kinds)
            types.append(names[k])
        return specs, kinds, types

    def play(self, n: int, warm: bool):
        """打一批，返回这批里「当前版本」座位的决策 (状态, 动作, 结果)，由调用方放进经验池"""
        seed0 = TRAIN_BASE + self.state["games"]
        specs, kinds, types = self.lineup_specs(n, seed0)
        models = {"cur": self.m2 if warm else self.actor, "m2": self.m2}
        for i, m in enumerate(self.snaps):
            models[f"snap{i}"] = m
        arena = g.Arena(specs, self.args.threads)
        rec_s, rec_a, rec_g, rec_seat = [], [], [], []
        dev = self.device
        while not arena.done:
            p = arena.pending()
            games = np.frombuffer(p["games"], np.uint32)
            if len(games) == 0:
                raise RuntimeError("还没打完，但没有局在等网络")
            seats = np.frombuffer(p["seats"], np.uint32)
            offsets = np.frombuffer(p["offsets"], np.uint32).astype(np.int64)
            st = torch.from_numpy(np.frombuffer(p["states"], np.float32).reshape(-1, S).copy()).to(dev)
            ac = torch.from_numpy(np.frombuffer(p["actions"], np.float32).reshape(-1, A).copy()).to(dev)
            groups = Groups(offsets, dev)
            dk = np.array([kinds[gi][si] for gi, si in zip(games, seats)])
            logits = scored(models, dk, st, ac, groups, self.pol, dev)
            counts = torch.from_numpy(np.diff(offsets)).to(dev)
            cur = torch.from_numpy(dk == "cur").to(dev)
            r = torch.rand(len(games), device=dev)
            if warm:
                # 预热：当前座位按 m2 的打法，一部分按概率抽，让 Q 也见到别的选择
                sample = cur & (r < self.args.warm_sample)
                eps = cur & (r > 1 - self.args.eps)
            else:
                sample = torch.zeros_like(cur)
                eps = cur & (r < self.args.eps)
            choice = pick(logits, counts, eps, sample)
            ci = torch.nonzero(cur).squeeze(1)
            if len(ci):
                rows = torch.from_numpy(offsets[:-1]).to(dev)[ci] + choice[ci]
                rec_s.append(st[ci].half())
                rec_a.append(ac[rows].half())
                cn = ci.cpu().numpy()
                rec_g.append(games[cn])
                rec_seat.append(seats[cn])
            arena.apply(games.tolist(), choice.cpu().numpy().astype(np.uint32).tolist())
        res = arena.results()
        # 每局每个座位的结果（本队升级为正）
        reward = np.zeros((n, 4), np.float32)
        for gi, rr in enumerate(res):
            if not rr["over"]:
                continue
            for s in range(4):
                reward[gi, s] = team_score(rr["finish_order"], s % 2)
        self.state["games"] += n
        rec = None
        if rec_s:
            gs, ss = np.concatenate(rec_g), np.concatenate(rec_seat)
            rec = (torch.cat(rec_s), torch.cat(rec_a), torch.from_numpy(reward[gs, ss]).to(dev))
        for gi, t in enumerate(types):
            if t == "自我对战":
                continue
            s = next(s for s in range(4) if kinds[gi][s] == "cur")
            self.stats.setdefault(t, []).append(float(reward[gi, s]))
        return rec

    def add(self, rec) -> int:
        if rec is None:
            return 0
        self.buf.add(*rec)
        self.state["decisions"] += len(rec[2])
        return len(rec[2])

    def learn(self, new: int) -> float | None:
        if self.buf.n < self.args.min_buffer:
            return None
        steps = max(1, int(math.ceil(new * self.args.reuse / self.args.batch)))
        total = 0.0
        # 在后台线程、单独的 CUDA 流上学，和下一批打牌同时进行
        self.side.wait_stream(torch.cuda.default_stream(self.device))
        with torch.cuda.stream(self.side):
            total = self._learn_steps(steps)
        self.side.synchronize()
        self.state["updates"] += steps
        return total / steps

    def _learn_steps(self, steps: int) -> float:
        total = 0.0
        for _ in range(steps):
            st, ac, r = self.buf.sample(self.args.batch)
            q = self.model(st, ac, torch.arange(len(r), device=self.device))
            loss = F.mse_loss(q, r)
            self.opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(self.model.parameters(), 1.0)
            self.opt.step()
            total += loss.item()
        return total


# ---------- 复式评估 ----------

def arena_eval(models: dict, us, them, seeds, threads, device, pol):
    """us、them 各两个座位，是模型名字（在 models 里）或规则机器人。每个种子两局（我方坐 0、2 和坐 1、3）"""
    specs, kinds = [], []
    for seed in seeds:
        for our in (0, 1):
            sk = [us[s // 2] if s % 2 == our else them[s // 2] for s in range(4)]
            specs.append((seed, our, [BOTS[x] if x in BOTS else "net" for x in sk]))
            kinds.append(sk)
    arena = g.Arena(specs, threads)
    while not arena.done:
        p = arena.pending()
        games = np.frombuffer(p["games"], np.uint32)
        if len(games) == 0:
            raise RuntimeError("还没打完，但没有局在等网络")
        seats = np.frombuffer(p["seats"], np.uint32)
        offsets = np.frombuffer(p["offsets"], np.uint32).astype(np.int64)
        st = torch.from_numpy(np.frombuffer(p["states"], np.float32).reshape(-1, S).copy()).to(device)
        ac = torch.from_numpy(np.frombuffer(p["actions"], np.float32).reshape(-1, A).copy()).to(device)
        groups = Groups(offsets, device)
        dk = np.array([kinds[gi][si] for gi, si in zip(games, seats)])
        logits = scored(models, dk, st, ac, groups, pol, device)
        arena.apply(games.tolist(), logits.argmax(1).cpu().numpy().astype(np.uint32).tolist())
    res = arena.results()
    out = {"score": 0, "sq": 0, "pairs": len(seeds), "rounds": 0, "wins": 0, "doubles": 0, "doubled": 0,
           "overtakes": 0, "partner_chances": 0, "needless": 0, "let_out": 0}
    for i in range(0, len(res), 2):
        pair = 0
        for rr, our in ((res[i], 0), (res[i + 1], 1)):
            s = team_score(rr["finish_order"], our)
            pair += s
            out["rounds"] += 1
            out["wins"] += s > 0
            out["doubles"] += s == 3
            out["doubled"] += s == -3
            for k in ("overtakes", "partner_chances", "needless", "let_out"):
                out[k] += rr.get(k, 0)  # 旧版引擎没有 let_out
        out["score"] += pair
        out["sq"] += pair * pair
    return out


def duplicate_rows(models, rows, pairs, base, threads, chunk, guard, device, pol):
    seeds = [base + i for i in range(pairs)]
    out = []
    for name, us, them in rows:
        r = None
        for i in range(0, len(seeds), chunk):
            guard.wait_cool()
            part = seeds[i:i + chunk]
            # 规则机器人之间也在 Arena 里打（不用 duplicate），这样「放跑」等统计口径一致
            q = arena_eval(models, us, them, part, threads, device, pol)
            r = dict(q) if r is None else {k: r[k] + q[k] for k in r}
        mean, err = per_round(r)
        ch = max(1, r["partner_chances"])
        out.append({"lineup": name, "score": mean, "stderr": err, "win": r["wins"] / r["rounds"],
                    "double": r["doubles"] / r["rounds"], "doubled": r["doubled"] / r["rounds"],
                    "overtake": r["overtakes"] / ch, "needless": r["needless"] / ch, "let_out": r["let_out"] / r["rounds"]})
    return out


def fmt_rows(rows) -> list[str]:
    lines = [f"{'阵容':<22}{'每局升级差':>14}{'胜率(头游)':>11}{'双上率':>8}{'被双上率':>9}{'压队友率':>9}{'不必要压队友率':>13}{'放跑/局':>8}"]
    for r in rows:
        lines.append(f"{r['lineup']:<22}{r['score']:>+9.3f}±{r['stderr']:.3f}{r['win']:>10.1%}{r['double']:>9.1%}{r['doubled']:>9.1%}"
                     f"{r['overtake']:>9.1%}{r['needless']:>11.1%}{r['let_out']:>9.3f}")
    return lines


QUICK_ROWS = [
    ("网络×2 对 困难×2", ["cur", "cur"], ["hard", "hard"]),
    ("网络+困难 对 困难×2", ["cur", "hard"], ["hard", "hard"]),
]


def train(args) -> None:
    run_dir = RUNS / args.name
    run_dir.mkdir(parents=True, exist_ok=True)
    log = Log(run_dir / "log.txt")
    if not torch.cuda.is_available():
        sys.exit("要有 GPU")
    device = torch.device("cuda")
    torch.cuda.set_per_process_memory_fraction(args.gpu_mem / (torch.cuda.get_device_properties(0).total_memory / 2**30))
    guard = ThermalGuard(log, Limits(args.cpu_max, args.gpu_max, args.cpu_resume, args.gpu_resume), require_cpu=not args.no_cpu_temp)
    if read_cpu() is None and not args.no_cpu_temp:
        sys.exit("读不到 CPU 温度：请以管理员身份运行 LibreHardwareMonitor 并打开网页服务（或加 --no-cpu-temp）")
    keep_awake()

    ckpt = run_dir / "checkpoint.pt"
    if ckpt.exists() and not args.resume and not args.overwrite:
        sys.exit(f"{run_dir} 已经有检查点：加 --resume 继续，或 --overwrite 重来")
    if not args.resume:
        for f in ("log.txt", "metrics.jsonl"):
            (run_dir / f).unlink(missing_ok=True)
    t = Trainer(args, log, device)
    if args.resume and ckpt.exists():
        t.load(ckpt)
        if t.state.get("select_base") != SELECT_BASE:
            # 以前的「最好」是在别的牌上评的，不能比
            t.state["best"] = None
        log(f"从检查点继续：已经练了 {t.state['seconds'] / 3600:.1f} 小时，{t.state['games']:,} 局，{t.state['decisions']:,} 个决策")
    log(f"起点 {args.init}；{args.threads} 线程，每批 {args.games} 局；显存上限 {args.gpu_mem} GB；"
        f"预热 {args.warmup_minutes} 分钟；探索 {args.eps:.0%}；以 m2 为底子（beta {args.beta}→{args.beta_end}，"
        f"前 {args.top_k}→{args.top_k_end} 种）；状态 {S} 维；学习率 {args.lr}")

    def evaluate_now(tag: str):
        warm = t.state["seconds"] < args.warmup_minutes * 60
        models = {"cur": t.m2 if warm else t.actor, "m2": t.m2}
        rows = duplicate_rows(models, QUICK_ROWS, args.eval_pairs, SELECT_BASE, args.threads, 250, guard, device, t.pol)
        main = rows[0]["score"]
        best = t.state["best"]
        is_best = best is None or main > best
        if is_best:
            t.state["best"] = main
            t.state["best_pol"] = list(t.pol)
            torch.save(t.actor.state_dict(), run_dir / "best.pt")
        t.state["evals"].append({"hours": t.state["seconds"] / 3600, "rows": rows})
        log(f"复式评估（{tag}，{args.eval_pairs} 副，beta {t.pol[1]:.1f}、前 {t.pol[0]} 种）："
            + "；".join(f"{r['lineup']} {r['score']:+.3f}±{r['stderr']:.3f}（放跑 {r['let_out']:.3f}/局）" for r in rows)
            + ("  ★" if is_best else ""))
        return rows

    t.state["select_base"] = SELECT_BASE
    if not args.resume or t.state["best"] is None:
        # 起点 m2 本身的水平，作为对照
        evaluate_now("起点" + ("（接着练）" if args.resume else " m2"))
    budget = args.hours * 3600
    started_wall = time.time()

    def clock():
        return time.time() - guard.paused_seconds

    t.ramp_from = t.state["seconds"]
    t0 = clock() - t.state["seconds"]
    end_at = clock() + budget
    last_save = last_log = clock()
    loss_avg = None
    games_at_log, dec_at_log = t.state["games"], t.state["decisions"]
    total_seconds = t.state["seconds"] + budget
    # 学习放在后台线程：第 k 批的学习和第 k+1 批的打牌同时进行。
    # 打牌用 actor（上一次同步的权重），所以打牌的网络比正在学的落后一批（几秒），影响可以忽略
    pool = ThreadPoolExecutor(1)
    fut = None

    def drain():
        nonlocal fut, loss_avg
        if fut is not None:
            loss = fut.result()
            fut = None
            if loss is not None:
                loss_avg = loss if loss_avg is None else 0.9 * loss_avg + 0.1 * loss
            t.sync_actor()

    while clock() < end_at:
        guard.wait_cool()
        t.update_pol(total_seconds)
        warm = t.state["seconds"] < args.warmup_minutes * 60
        rec = t.play(args.games, warm)
        drain()
        new = t.add(rec)
        t.state["seconds"] = clock() - t0
        sec = t.state["seconds"]
        if not warm and sec - t.state["last_snap"] >= args.snap_minutes * 60:
            t.state["last_snap"] = sec
            t.snaps.append(frozen(t.actor))
            t.snaps = t.snaps[-args.max_snaps:]
        if clock() - last_log >= 300:
            dt = clock() - last_log
            m = {"hours": sec / 3600, "games": t.state["games"], "decisions": t.state["decisions"], "updates": t.state["updates"],
                 "loss": loss_avg, "warm": warm, "games_per_s": (t.state["games"] - games_at_log) / dt,
                 "dec_per_s": (t.state["decisions"] - dec_at_log) / dt, "cpu": guard.cpu, "gpu": guard.gpu,
                 "gpu_mem_gb": torch.cuda.max_memory_allocated() / 2**30,
                 "vs": {k: float(np.mean(v)) for k, v in t.stats.items() if v}}
            with (run_dir / "metrics.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps(m, ensure_ascii=False) + "\n")
            vs = "，".join(f"{k} {np.mean(v):+.2f}" for k, v in t.stats.items() if v)
            log(f"{sec / 3600:5.2f} 小时{'（预热）' if warm else ''}：{t.state['games']:,} 局，{t.state['decisions']:,} 个决策"
                f"（{m['dec_per_s']:,.0f}/秒）；损失 {loss_avg if loss_avg is not None else float('nan'):.3f}；"
                f"训练中每局升级差：{vs}；历史版本 {len(t.snaps)} 个；CPU {fmt(guard.cpu)} GPU {fmt(guard.gpu)}；"
                f"显存峰值 {m['gpu_mem_gb']:.1f} GB")
            t.stats.clear()
            last_log, games_at_log, dec_at_log = clock(), t.state["games"], t.state["decisions"]
        if not warm and sec - t.state["last_eval"] >= args.eval_minutes * 60:
            t.state["last_eval"] = sec
            evaluate_now(f"{sec / 3600:.2f} 小时")
        if clock() - last_save >= 15 * 60:
            t.save(ckpt)
            last_save = clock()
        fut = pool.submit(t.learn, new)
    drain()
    evaluate_now("结束")
    t.save(ckpt)
    log(f"过热暂停 {guard.pauses} 次，共 {guard.paused_seconds:.0f} 秒；墙钟 {(time.time() - started_wall) / 3600:.1f} 小时")
    log(f"训练结束：复式对困难最好 {t.state['best']:+.3f}，模型 {run_dir / 'best.pt'}")


def evaluate(args) -> None:
    run_dir = RUNS / args.name
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    path = run_dir / ("checkpoint.pt" if args.last else "best.pt")
    models = {"cur": load_scorer(path, device).eval(), "m2": load_scorer(Path(args.init), device).eval()}
    if args.beta is None or args.top_k is None:
        # 用存 best.pt 那一刻的出牌方式（beta、可挑的出法数）；老的检查点没记，就用训练参数
        st = torch.load(run_dir / "checkpoint.pt", map_location="cpu", weights_only=False)
        a = st["args"]
        top_k, beta = st["state"].get("best_pol" if not args.last else "pol") or (a["top_k"], a["beta"])
        args.top_k = top_k if args.top_k is None else args.top_k
        args.beta = beta if args.beta is None else args.beta
    guard = ThermalGuard(print, require_cpu=not args.no_cpu_temp)
    rows = [
        ("网络×2      对 普通×2", ["cur", "cur"], ["normal", "normal"]),
        ("网络×2      对 困难×2", ["cur", "cur"], ["hard", "hard"]),
        ("网络+困难   对 困难×2", ["cur", "hard"], ["hard", "hard"]),
        ("网络+普通   对 普通×2", ["cur", "normal"], ["normal", "normal"]),
        ("网络×2      对 m2×2", ["cur", "cur"], ["m2", "m2"]),
        ("困难×2      对 普通×2", ["hard", "hard"], ["normal", "normal"]),
    ]
    t0 = time.time()
    out = duplicate_rows(models, rows, args.pairs, args.base, args.threads, args.chunk, guard, device, (args.top_k, args.beta))
    lines = [f"模型 {path}；种子 {args.base} 起，复式对局 {args.pairs} 副（{args.pairs * 2} 局）", ""] + fmt_rows(out)
    lines += ["", f"用时 {time.time() - t0:.0f} 秒。「困难」是线上困难机器人（旧进化版）。指标的含义见 training/cma/README.md。"]
    text = "\n".join(lines)
    print(text)
    (run_dir / "eval.txt").write_text(text + "\n", encoding="utf-8")
    (run_dir / "eval.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    init = str(RUNS / "m2" / "best.pt")
    pt = sub.add_parser("train")
    pt.add_argument("--name", required=True)
    pt.add_argument("--hours", type=float, default=8)
    pt.add_argument("--resume", action="store_true")
    pt.add_argument("--overwrite", action="store_true")
    pt.add_argument("--init", default=init, help="起点：阶段 1 的模仿网络")
    pt.add_argument("--hidden", type=int, default=512)
    pt.add_argument("--seed", type=int, default=1)
    pt.add_argument("--games", type=int, default=4000, help="每批同时打多少局（批与批之间查温度）")
    pt.add_argument("--threads", type=int, default=16)
    pt.add_argument("--lr", type=float, default=2e-4)
    pt.add_argument("--batch", type=int, default=4096)
    pt.add_argument("--reuse", type=float, default=2.0, help="每个新决策平均被学几次")
    pt.add_argument("--buffer", type=int, default=1_500_000)
    pt.add_argument("--min-buffer", type=int, default=100_000)
    pt.add_argument("--eps", type=float, default=0.03, help="随机探索的比例")
    pt.add_argument("--warm-sample", type=float, default=0.15, help="预热时按 m2 的概率抽的比例")
    pt.add_argument("--warmup-minutes", type=float, default=40)
    pt.add_argument("--top-k", type=int, default=3, help="按 Q 出牌时只在 m2 的前几种出法里挑（0 不限制）")
    pt.add_argument("--beta", type=float, default=2.0, help="分数 = log π_m2 + beta × Q；越大越相信 Q")
    pt.add_argument("--beta-end", type=float, default=6.0, help="训练结束时的 beta（预热后线性放宽）")
    pt.add_argument("--top-k-end", type=int, default=6, help="训练结束时可挑的出法数")
    pt.add_argument("--snap-minutes", type=float, default=30, help="多久存一个历史版本进对手池")
    pt.add_argument("--max-snaps", type=int, default=8)
    pt.add_argument("--eval-minutes", type=float, default=30)
    pt.add_argument("--eval-pairs", type=int, default=1000)
    pt.add_argument("--gpu-mem", type=float, default=10, help="显存上限（GB）")
    pt.add_argument("--no-cpu-temp", action="store_true")
    pt.add_argument("--cpu-max", type=float, default=85)
    pt.add_argument("--gpu-max", type=float, default=80)
    pt.add_argument("--cpu-resume", type=float, default=75)
    pt.add_argument("--gpu-resume", type=float, default=70)
    pe = sub.add_parser("eval")
    pe.add_argument("--name", required=True)
    pe.add_argument("--init", default=init)
    pe.add_argument("--pairs", type=int, default=2000)
    pe.add_argument("--base", type=int, default=EVAL_BASE)
    pe.add_argument("--last", action="store_true")
    pe.add_argument("--threads", type=int, default=16)
    pe.add_argument("--chunk", type=int, default=250)
    pe.add_argument("--top-k", type=int, default=None)
    pe.add_argument("--beta", type=float, default=None, help="不给就用训练结束时的 beta 和出法数")
    pe.add_argument("--no-cpu-temp", action="store_true")
    args = p.parse_args()
    train(args) if args.cmd == "train" else evaluate(args)


if __name__ == "__main__":
    main()
