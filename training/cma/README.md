# 阶段 1 第一部分：用 Rust 引擎进化规则机器人参数（CMA-ES）

和 `training/evolve/`（Node.js 版）调的是同一套 `BotParams`，区别是：

- 对局由 Rust 引擎（`guandan_rs`）跑，困难机器人的复式对局每秒约 3,000 局（Node.js 版约 300 局）。
- CMA-ES 用 Python 的 `cma` 库，边界用它自带的 `bounds: [0, 1]`（参数都归一化到 0 到 1）。
- Rust 版普通、困难机器人和 TypeScript 逐步一致：`npm run parity -- --suites bots,dup`（1 万场比赛、2 万副复式，全部一致）。

## 怎么算好坏

- **复式对局：** 同一副牌打两遍，两队交换座位，抵消牌的好坏。开局条件由种子决定（级牌 2 到 A 随机，一半的局带进贡）。
- **适应度：** 候选在四种阵容里的平均每局升级差，每代所有候选打同一批牌：
  - 候选×2 对 普通×2
  - 候选+普通 对 普通×2
  - 候选×2 对 旧进化版×2
  - 候选+普通 对 旧进化版×2

  队友一半是同一套参数、一半是普通机器人，让它学会和不同的队友配合。旧进化版就是线上困难机器人的参数（hard-r2）。
- **每一代验证：** 用一批固定的牌（1,500 副）让分布中心和普通×2 对打（自己搭档、和普通搭档两种），确认是真的变强。验证最好的存到 `best-params.json`。
- **最后比较**（`compare`）：另一批没用过的牌，默认 2,000 副（4,000 局）。

## 运行

先以**管理员身份**运行 LibreHardwareMonitor 并打开 Options → Remote Web Server；读不到 CPU 温度就不开始。CPU 超过 90°C 或 GPU 超过 80°C 暂停，降到 80°C / 70°C 以下继续。

```powershell
# 一次性准备（见 training/engine/README.md）：建 training\.venv，maturin develop --release，pip install cma
training\.venv\Scripts\python training\cma\evolve.py run --name c1               # 开始，起点默认 training/evolve/results/hard-r2.json
training\.venv\Scripts\python training\cma\evolve.py run --name c1 --resume      # 中断后继续（每一代都存检查点）
training\.venv\Scripts\python training\cma\evolve.py compare --new training\runs\c1\best-params.json
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `--gens` | 60 | 跑几代 |
| `--pairs` | 300 | 每个候选每代每种阵容打几副复式 |
| `--popsize` | 16 | 每代候选数 |
| `--sigma` | 0.12 | 初始步长 |
| `--val-pairs` | 1500 | 验证集大小 |
| `--threads` | 24 | 线程数 |
| `--cpu-max` / `--gpu-max` | 90 / 80 | 超过就暂停（°C） |

输出在 `training/runs/<名字>/`：`log.txt`、`metrics.jsonl`（每代一行）、`best-params.json`、`state.pkl`（检查点）、`compare.txt` / `compare.json`。

## 指标

- **每局升级差：** 我方每局平均升几级（输了算负），两队交换座位后平均。
- **胜率：** 拿到头游的局数比例。
- **双上率 / 被双上率。**
- **压队友率：** 桌上是队友的牌、轮到我时，我出了牌的比例（只统计被测的那个座位）。
- **不必要压队友率：** 其中这手出不完、而且下家不是剩 5 张以内的对手（用户确认过：为了不让下家出牌才压）。

## 结果：c1（2026-10-30）

起点是 Node.js 版进化的 hard-r2（线上困难机器人），60 代，约 24 分钟（约 2,000–3,200 局/秒），CPU 最高 85°C，过热暂停 2 次共 20 秒。
完整记录在 `results/`（`c1-log.txt`、`c1-compare.txt`，参数 `c1-best.json`、`c1-final.json`）。

换一批没用过的牌打 10,000 副（20,000 局）复核：

| 阵容 | 每局升级差 | 胜率（头游） | 双上率 | 不必要压队友率 |
| --- | --- | --- | --- | --- |
| 第 60 代中心×2 对 普通×2 | +0.331±0.014 | 57.4% | 29.2% | 0.6% |
| 第 2 代（验证最好）×2 对 普通×2 | +0.360±0.014 | 57.9% | 29.3% | 0.0% |
| 旧进化版×2 对 普通×2 | +0.344±0.013 | 57.6% | 29.4% | 0.0% |
| 第 60 代中心×2 对 旧进化版×2 | +0.032±0.010 | 50.5% | 26.2% | 0.6% |
| 第 2 代×2 对 旧进化版×2 | +0.006±0.009 | 50.3% | 25.5% | 0.0% |

结论：两组都没有全面胜过旧进化版（第 60 代正面对打略强，但打普通略差、不必要的压队友变多；第 2 代和旧版分不出高低），
**线上保持旧进化版不变**。这套规则机器人的参数已经接近上限，再往上要靠阶段 1 后面的神经网络。
