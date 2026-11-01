# 阶段 1 第三部分：神经网络模仿进化后的规则机器人

目的：给阶段 2（自我对战）一个不错的起点，不用从随机开始。模仿的对象是线上困难机器人（旧进化版 hard-r2，目前最强的规则机器人）。

## 动作空间（`training/engine/src/nn/actions.rs`）

一个出牌动作 = **牌型 + 大小 + 张数 + 用几张逢人配 + 同花顺的花色**，再加「过」，以及进贡、还贡时选哪张牌。

- 规则引擎的 `enumeratePlays` 每种「牌型 + 大小 + 张数」只给一种出法；这里把逢人配用几张、同花顺用哪个花色分开，网络才能学到「这张逢人配留着凑同花顺」。
- 具体出哪几张由固定规则挑：同一点数有多张时先出「凑同花顺潜力」低的；多用的逢人配换掉潜力最高的自然牌；普通顺子尽量混用花色。
- **和 TypeScript 核对合法性：** Rust 在 10 万个随机局面下列出全部 153 万个动作，TypeScript 引擎逐个检查（确实是这个牌型和大小、压得过桌面），**全部合法**。核对脚本：`training/parity/actions.ts`。
- **覆盖率：** 困难机器人的每个选择都在动作空间里（不在候选里的为 0）。

## 特征（`training/engine/src/nn/features.rs`）

只用这个座位合理能看到的信息，别人的手牌不进特征：

- **状态（554 维）：**
  - 自己的手牌；
  - 外面还没出的牌；
  - 四个座位各自出过的牌；
  - 级牌，双方打到几；
  - 每人剩几张；
  - 桌面（谁出的、牌型、大小、具体的牌）；
  - 阶段（进贡、还贡、出牌）；
  - 谁出完了；
  - 其他三人在哪种牌型面前过过牌；
  - 桌面那手之后谁已经过了。
- **动作（72 维）：** 用到的牌、牌型、大小、张数、逢人配张数、是不是进贡或还贡、出完剩几张。

## 网络和训练（`model.py`、`train.py`）

- 状态和每个候选动作分别编码，再拼起来打分（约 72 万个参数）；同一组候选做 softmax，用交叉熵学机器人选的那个。
- 数据由 Rust 边打边生成，不存盘（`guandan_rs.ImitationData`）：后台线程用 22 个 CPU 线程打下一批，GPU 同时训练这一批。每个种子打一局，开局条件和复式对局一样；一半四人都是困难机器人，一半一队困难一队普通，只学困难座位的决策。
- 只有一个候选的决策不学。
- 温度保护和其他训练一样（CPU 90°C、GPU 80°C 暂停），每隔 5 分钟在固定的验证集（2,000 局）上测一次模仿准确率，存检查点。

```powershell
training\.venv\Scripts\python training\imitate\train.py train --name m1 --minutes 60
training\.venv\Scripts\python training\imitate\train.py train --name m1 --minutes 30 --resume
training\.venv\Scripts\python training\imitate\train.py eval --name m1 --pairs 2000
```

评估时网络和规则机器人在 Rust 里一起打（`guandan_rs.Arena`）：几千局同时进行，规则机器人的座位由 Rust 直接出，轮到网络时把所有在等的局一起交给 GPU 打分。指标和 `training/cma` 一样。
