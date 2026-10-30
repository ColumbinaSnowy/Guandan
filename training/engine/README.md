# guandan_rs：Rust 版规则引擎

`src/` 里 TypeScript 引擎的逐模块移植，用来高速模拟、训练 AI。**规则以 TypeScript 为准**：那边改了规则，这边跟着改，再跑一遍 `npm run parity`。

| Rust | 对应的 TypeScript |
| --- | --- |
| `cards.rs` | `src/cards.ts`（含 mulberry32 随机数、洗牌、发牌） |
| `rules.rs` | `src/rules.ts`（JSON 字段名一样，可以直接读 TypeScript 写出的规则） |
| `patterns.rs` `compare.rs` `search.rs` | `src/patterns.ts` `src/compare.ts` `src/search.ts` |
| `round.rs` `tribute.rs` | `src/round.ts` `src/tribute.ts` |
| `flow.rs` | `src/game/flow.ts`（原地修改局面；检查都在修改前做完，出错时局面不变） |
| `bot.rs` | `src/game/bot.ts` 的简单机器人 |
| `games.rs` | `training/parity/games.ts`：整场比赛驱动（随机动作或简单机器人） |
| `canon.rs` `cases.rs` | `training/parity/canon.ts` `cases.ts`：一致性测试的标准输出 |
| `sim.rs` | 多线程批量模拟（rayon） |
| `python.rs` | Python 接口（`--features python`） |

## 命令

在 PowerShell 里先刷新 PATH（见根目录 CLAUDE.md），然后：

```powershell
cd training\engine
cargo test --release                      # 基本规则、随机数对照
cargo run --release --bin bench           # 测速：随机合法动作、简单机器人，1 线程和 24 线程
cargo run --release --bin bench -- 50000 1 8 16 24   # 指定局数和线程数
cd ..\..
npm run parity                            # 和 TypeScript 的完整一致性测试（约半小时）
npm run parity -- --quick                 # 每样 1%，一分钟内
```

### Python 模块

```powershell
cd training\engine
$env:VIRTUAL_ENV = "$PWD\..\.venv"
..\.venv\Scripts\maturin.exe develop --release
..\.venv\Scripts\python.exe python_smoke.py
```

```python
import guandan_rs

env = guandan_rs.Env(seed=1)            # 一整场比赛；rules_json= 可以传 TypeScript 格式的规则
while not env.match_over:
    seat = env.actor                    # 现在该谁行动
    obs = env.observation(seat)         # 自己的手牌、每人张数、桌面、出牌记录、名次、进贡还贡（不含别人的手牌）
    actions = env.legal_actions()       # [("play", 牌id列表, 牌型, 大小), ("pass", [], None, None), ("tribute", [id], …), ("return", [id], …)]
    info = env.step(0)                  # 一局打完时 info 里有 finish_order、winner_team、level_up、levels

guandan_rs.simulate(100_000, threads=24, policy="easy")   # 测速：policy 为 "random" 或 "easy"
guandan_rs.card_info(52)                 # ('J', 16)：花色 S H C D J，点数 2-14，小王 16，大王 17
```

- 合法出牌的顺序和 TypeScript 的 `findBeatingPlays` 一样，过牌放在最后。
- 观测特征等阶段 1、2 再定，现在只交出原始的可见信息。

## 结果（2026-10-30）

- 一致性：200 万 identify、50 万 enumeratePlays、200 万对比大小、50 万次结算进贡、10 万场整场比赛（92 万局、1.31 亿步），**全部一致**。
- 速度（24 线程）：随机合法动作 6,978 局/秒，简单机器人 6,826 局/秒；TypeScript 同样打法约 540 局/秒。

## 一致性测试怎么做的

见 `training/parity/main.ts` 开头的说明。简单说：

1. TypeScript 按种子生成输入（偏向逢人配、王、长连牌、同花顺和边界情况），算出标准输出的哈希，每 1 万条一块。
2. Rust 读同样的输入，按块算哈希，逐块比较。
3. 整场比赛不用输入文件：两边用同一个公式得到每场的种子和规则，每一步随机选合法动作（5% 的步数故意做非法操作，比较报错文字），每一步写一行局面摘要。
4. 有不一致时，两边把那一块逐行写出来，打印第一处不同。

`games.rs` 和 `games.ts` 必须逐行对应（包括每次用几个随机数），改一边就要改另一边。
