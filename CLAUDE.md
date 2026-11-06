# 掼蛋网页版

四人在线掼蛋，打开网页即可玩，也可以和机器人打。线上地址：https://game.520guandan.com

- 只面向中国大陆用户（开发者本人在加拿大，不考虑境外访问）。
- 和用户交流、代码注释、提交说明都用中文。

## 项目结构

```
src/                 规则引擎和房间逻辑：纯 TypeScript，不依赖 DOM 和 Node API（tsconfig 里 lib 只有 ES2020、types 为空）
  cards.ts           牌、座位、队伍、牌值（级牌提到 A 之上）
  patterns.ts        牌型识别（含逢人配的替代方案）
  compare.ts         牌型大小比较
  search.ts          在手牌里找能出的牌
  rules.ts           可配置的规则（RuleConfig / DEFAULT_RULES）
  round.ts           一局结束后的结算：升级、打 A、进贡关系
  tribute.ts         进贡、抗贡、还贡
  game/flow.ts       一局内的流程：出牌、过、接风、名次、出牌记录
  game/room.ts       HostRoom：权威的房间状态，按玩家生成各自的视图（PlayerView），serialize/restore，房主交接
  game/protocol.ts   客户端与服务器之间的消息格式和校验（parseClientMessage），握手是 hello / create
  game/ai/           机器人：plan.ts 手牌规划（DFS，求最少手数），strategy.ts 出牌策略和难度，
                     view.ts 机器人只能拿到公开信息（BotView），memory.ts 记牌，lookahead.ts 大师的出牌前推演
  client/            界面用的辅助逻辑：arrange.ts 理牌（锁定组）和提示，hints.ts 同花顺提示和记牌器
server/              游戏服务器（Node），tsconfig.server.json 检查
  rooms.ts           RoomManager：所有房间，转发消息、广播视图、机器人、倒计时、保存、清理没人的房间
  main.ts            WebSocket（ws 库）：attachGameServer 挂到任意 HTTP 服务器上，startServer 单独启动
  store.ts           FileStore：每个房间一个 JSON 文件，服务器重启后恢复
  cli.ts             正式环境入口（打包成 dist-server/server.cjs；同一个文件也是推演用的 worker 线程）
  thinker.ts         大师推演的 worker 线程池：推演不卡住主线程（主线程卡住时所有房间都停）
web/                 Preact 界面（Vite 的 root），tsconfig.web.json 单独检查
  app.tsx            入口：建房、加入、刷新后自动回到房间（地址栏 #room=）；地址参数 ?botDelay= ?turn= ?server=
  session.ts         连到服务器上的一个房间：建房成功后再重连就按房间号进房
  net.ts / config.ts WebSocket 连接（断线自动重连、心跳超时）；服务器地址默认是同域名的 /ws/
  components/        Home、Lobby（房间页）、Table（牌桌）、Hand（手牌）、Card、Settlement（结算）、PlayEffect（出牌特效）
  fx.html / fx.tsx   开发用的出牌特效预览页：npm run dev 后打开 /fx.html（不进正式构建）
  styles.css         「茶馆牌桌」风格：木桌台呢、米白纸牌、朱红印章；.compact 是手机布局
  public/            PWA 图标和 manifest（iPhone 只认 PNG 图标）
tests/               Vitest 单元测试（引擎、房间、协议、AI、提示；tests/server 真的起服务器、用 WebSocket 连）
e2e/                 浏览器界面测试（npm run e2e）
scripts/             simulate.ts 机器人对打统计，diagnose.ts 排查用
training/            训练 AI：PLAN.md 总体计划；evolve/ 规则机器人参数进化（CMA-ES，复式对局，多线程，温度保护），用法见 evolve/README.md
  engine/            Rust 版规则引擎 guandan_rs（逐模块移植 src/ 的引擎和简单机器人，rayon 多线程，PyO3 的 Python 接口），见 engine/README.md
  parity/            TypeScript 和 Rust 引擎的一致性测试（npm run parity）
  cma/               阶段 1：Python 的 cma 库 + Rust 引擎跑复式对局进化参数，用法见 cma/README.md
  imitate/           阶段 1：神经网络模仿困难机器人（PyTorch），见 imitate/README.md
  selfplay/          阶段 2：Deep Monte-Carlo 自我对战，从模仿网络出发，见 selfplay/README.md
deploy/              setup.sh 服务器一键安装，upload.ps1 构建并上传网页和游戏服务器
```

### 联机方式（服务器托管）

- 房间运行在服务器上：每个房间是一个 `HostRoom`，由 `RoomManager` 管理。浏览器只是客户端，通过 WebSocket（`/ws/`）收发消息。
- 机器人、出牌倒计时都在服务器上跑，所以谁掉线都不影响牌局（掉线的人轮到时超时自动出）。
- **房主掉线：** 超过 30 秒（`HOST_GRACE_MS`）还没回来，房主自动交给在线的人，优先已入座的玩家。
- **重连：** 同一个标签页刷新（playerId 存在 sessionStorage）直接回到原位；关掉标签页再打开时 playerId 变了，用同一个昵称进同一个房间号，会接管掉线的同名玩家（包括房主）。
- 房间每次变化后 1 秒内存盘；服务器重启（SIGTERM）前先保存，重启后所有人标为掉线，等大家重连。没人连着的房间 2 小时后解散。
- 开发时（`npm run dev`）游戏服务器挂在 vite 自己的服务器上（`/ws/`，房间只在内存里）。
- 服务器按人生成视图，每人只收到自己该看到的信息：
  - 自己的手牌；
  - 自己出完后，队友的手牌（`partnerHand`）；
  - 坐观战位时，全场手牌和出牌记录（`spectate`）。
- 不要把别人的手牌发给不该看的人再在界面上藏起来。
- 机器人也只能拿到公开信息（`BotView`），不能偷看别人的牌。

## 启动和测试

在 Windows PowerShell 5.1 里，每条命令前先刷新 PATH，否则找不到 node、npm、git：

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
```

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 本地开发：网页和游戏服务器都在 http://localhost:5173（WebSocket 是 /ws/） |
| `npm test` | 运行全部单元测试（目前 284 个，全部通过） |
| `npm run typecheck` | 分别检查引擎（tsconfig.json）、界面（tsconfig.web.json）、服务器（tsconfig.server.json） |
| `npm run simulate` | 机器人对打多局，看胜率和各难度表现 |
| `npm run build` | 网页构建到 dist/ |
| `npm run build:server` | 游戏服务器打包成一个文件 dist-server/server.cjs（esbuild，目标 Node 18） |
| `npm run serve` | 本机运行打包好的游戏服务器（PORT、HOST、DATA_DIR 环境变量） |
| `npm run e2e` | 界面测试（见下面） |
| `npm run parity` | TypeScript 和 Rust 引擎逐条、逐步对照（约半小时；`-- --quick` 只跑 1%）。要先装好 Rust（`training/engine`） |
| `training\.venv\Scripts\python training\cma\evolve.py run --name c1` | 用 Rust 引擎进化机器人参数（同样要先开 LibreHardwareMonitor），见 `training/cma/README.md` |
| `npm run evolve -- run --name r1` | 参数进化（要先以管理员身份运行 LibreHardwareMonitor 读 CPU 温度），见 `training/evolve/README.md` |

### 测试用的地址参数

- `?botDelay=40`：机器人每步固定 40 毫秒，默认是随机的 0.8 到 2 秒。只有开发服务器认（`allowBotDelay`），正式服务器忽略。
- `?turn=0`：新建房间不限出牌时间（房主在房间页也能改）。
- `?server=wss://…/ws/`：连别的游戏服务器。

### 界面测试（e2e/）

- 用 playwright-core 驱动本机安装的 Edge（`channel: 'msedge'`），不另外下载浏览器。
- `npm run e2e` 跑全部；`npm run e2e -- spectate partner` 只跑其中几个。
- 5173 端口已经有 `npm run dev` 在跑时直接用它，否则自己启动开发服务器。
- 每个脚本在检查不通过时打印「错误」，run.mjs 据此判断通过还是失败。截图在 `e2e/shots/`（不提交）。

| 名字 | 测什么 |
| --- | --- |
| desktop | 电脑：理牌、右键菜单、进贡（含选错提示「不合规定」）、还贡、打两局 |
| mobile | iPhone 13、Pixel 7 横竖屏：布局不超出屏幕、点牌、滑动多选、长按菜单、打一局 |
| online | 4 个标签页联机打一局 |
| partner | 出完后看队友的手牌：张数、居中、只能看 |
| spectate | 观战位：房间页、切换视角、全部手牌、出牌记录、手机布局、结算 |
| sf | 点同花顺花色选中那组牌 |
| dbltap | iOS 快速连点：两次都生效，页面不放大 |
| hostleave | 房主中途关掉页面，牌局继续；房主重开页面用同一个昵称回来，回到原座位 |

测线上：直接运行单个脚本并设 `ORIGIN`，例如 `$env:ORIGIN='https://game.520guandan.com'; node e2e/hostleave.mjs`（ui.mjs 还要设 `BASE` 和 `MODE`）。线上不认 `?botDelay`，机器人按正常速度出牌，会慢一些；测试建的房间 2 小时没人后自动解散。

机器人出牌带随机性，partner 和 sf 偶尔遇不到要测的牌面，这时会说明没测到，不算失败。

### 每次改完

1. 运行 `npm test` 和 `npm run typecheck`。
2. 改了界面的话，跑相关的 `npm run e2e -- …`，并看截图，手机布局也要看。
3. 改了规则引擎（`src/` 的 cards、rules、patterns、compare、search、round、tribute、`game/flow.ts`、`game/bot.ts`）或机器人（`game/ai/`）的话，`training/engine` 的 Rust 版要跟着改，再跑 `npm run parity`。规则以 TypeScript 为准。
4. 提交时，把提交说明写进 UTF-8 文件，再用 `git commit -F 文件` 提交。直接在命令行写中文会乱码。

## 完成到哪一步

| 阶段 | 内容 | 提交 |
| --- | --- | --- |
| 第一阶段 | 规则引擎 | `a54372c` |
| 第二阶段 | 主机模式联机、机器人、测试页面 | `e3e50dc` |
| 第三阶段 | 完整游戏界面、理牌（锁定组）、手机横屏适配、机器人分三个难度、手动进贡 | `a0d68c6`，打了标签 `v1.0` |
| v2.0 | 服务器托管联机、观战位、看队友手牌、单独解锁、出牌特效等（见下） | `5834c6a`，标签 `v2.0`，GitHub Release 附整合包 `guandan-v2.0.zip`（web/、server.cjs、setup.sh、安装说明） |
| v2.1 | 头像（写实风、卡通风各 5 个） | `a6098fe`，标签 `v2.1`，GitHub Release 附 `guandan-v2.1.zip` |
| v2.2 | 三套皮肤（茶馆、月色、新春金色），各有配套纸牌 | `b71b1fc`，标签 `v2.2`，GitHub Release 附 `guandan-v2.2.zip` |

发新版整合包：打标签推上去，把 dist/、dist-server/server.cjs、deploy/setup.sh 和安装说明打成 zip，用 GitHub API 建 Release 并上传附件（没装 gh；令牌用 Git Bash 里的 `git credential fill` 取，PowerShell 5.1 管道会弄坏它的输入）。打包前检查里面没有密码、私钥、服务器 IP。

第三阶段之后陆续完成并已经上线的功能：

- 部署到香港服务器，配置了 HTTPS、信令和 TURN。
- 还贡的牌公开，所有人都能看到。
- 界面改成「茶馆牌桌」风格。
- 修复 iOS 上双击、双指缩放和点输入框导致页面被放大。
- AI「炸5不炸4」。
- 下方栏加同花顺花色提示。点亮起的花色，就选中那组同花顺；再点一次，换下一种组法。
- 房主建房时可以开启记牌器。记牌器只显示外面还剩几张大王、小王、级牌、逢人配。
- 支持添加到手机主屏幕（PWA 图标，iOS 全屏）。
- 自己出完后、本局还没结束时，可以看队友的手牌（只能看）。
- 两个观战位（房主可以在房间页关闭观战）：
  - 观战的人能看全场手牌、出牌记录和每人的具体张数。
  - 点玩家的名字或座位，可以切换以谁为主视角。
- 联机改为服务器托管（替代原来的房主浏览器当主机 + PeerJS）：房主掉线牌局照常进行，30 秒后房主交给别人。
- 解锁按钮跟着选中的牌走：选中一组锁定的牌只解锁这一组，没选时全部解锁。
- 出牌特效（`PlayEffect.tsx`，纯 CSS/SVG）：
  - **只在出牌的人自己的出牌位置上播**（用户要求）：不从座位飞过牌桌，也不扫过、闪过整张牌桌，动作都在这手牌周围 2 个牌高以内。
  - 炸弹落在牌上爆炸，只震动这几张牌：4 张是炮弹（从牌左上方落下），5 张是 C4（倒数 3 2 1），6 张以上是导弹（从牌正上方扎下来，张数越多越大）。
  - 四王：牌上方小蘑菇云（按上方剩下的空间缩放）加「天王炸」印章。同花顺：闪电从牌上方劈下。顺子：波浪只在这手牌的宽度里扫过。三连对：流星斜着划过这几张牌。钢板：和这手牌一样宽，贴着砸下来。
  - 单张、对子、三张、三带二没有特效。系统开了「减少动态效果」时不播。
- 头像（`Avatar.tsx`，内联 SVG）：写实风 r1-r5（老先生、姑娘、小伙子、阿姨、大叔），卡通风 c1-c5（熊猫、橘猫、双马尾、棒球帽、蛋仔）。
  - 首页选，存在 localStorage（第一次随机给一个）；房间页右上角「换头像」随时换，进房和重连时带上。
  - 编号定义在 `src/game/avatars.ts`，服务器只认这 10 个；不认识的头像在进房消息里忽略、换头像消息直接丢弃。机器人没有头像，显示「机」。
- 困难机器人换成参数进化出来的参数（2026-10-30）。
- 皮肤（`web/skin.ts`、`SkinToggle.tsx`）：茶馆（默认）、月色、新春金色三套，每套有配套的牌桌和纸牌（`--card-*` 变量）。首页、房间页、牌桌顶部栏都有切换按钮，依次轮换，只存在本机 localStorage。

## 用户确认过的规则

规则的默认值在 `src/rules.ts` 的 `DEFAULT_RULES` 里。改规则前先和用户确认。

### 基本规则

- 两副牌，4 人，对家是队友：座位 1、3 是队伍 A，座位 2、4 是队伍 B。
- 两队都从 2 开始打。每局打的是上一局头游所在队伍的级。
- **逢人配：** 红桃级牌可以当除大小王以外的任何牌用。
- 顺子、三连对、钢板里，A 可以当 1 用（A2345、AA2233、AAA222）。
- 三带二的对子可以是一对王。
- **炸弹：**
  - 同点数的三张加一对，就是 5 张同点数，算 5 张炸弹，不算三带二。
  - 同花顺比 5 张炸弹大，比 6 张炸弹小。
  - 四个王最大。
- **报牌：** 剩 10 张及以下时，才公开显示剩几张。观战的人不受这个限制。
- **接风：** 有人出完最后一手牌后，如果其余还有牌的人都不要，就由他的对家接着出。

### 升级

头游所在的队伍升级，升几级看头游的队友是第几名：

| 队友名次 | 升几级 |
| --- | --- |
| 二游（双上） | 升 3 级 |
| 三游 | 升 2 级 |
| 末游 | 升 1 级 |

### 过 A

- **成功条件：** 本局打的是自己队伍的 A，自己队伍拿到头游，并且队友不是末游。成功即整场比赛获胜。
- **失败三次：** 第三次打 A 失败后退回 2。
  - 如果这一局退回的同时，自己队伍拿了头游（队友末游），就先退回 2，再升 1 级，所以下一局打自己的 3。
  - 这一点用户特别确认过。

### 进贡和还贡

- **双下：** 输的两人都进贡。大的那张贡给头游，小的贡给二游。两张一样大时，由头游的下家贡给头游。
- **单下：** 末游向头游进贡。
  - 头游和末游是同一队时，同样由末游进贡。
  - 三游从不进贡。
- **抗贡：** 进贡的一方合计有两张大王时，不用进贡，由上一局的头游先出。
- **贡牌：** 必须贡手里除红桃级牌以外最大的牌。
  - 最大的牌是红桃级牌（逢人配）时不用贡它，改贡第二大的其他牌。
  - 贡哪张由玩家手动选，选的牌不合规定时提示「不合规定」。
- **还贡：** 收到贡牌的人要还一张 10 及以下的非王牌。
  - 级牌已经提到 A 之上，不能拿来还。
  - 一张都没有时，可以还最小的牌。
  - 进贡和还贡的牌都公开，所有人都能看到。
- **谁先出：** 进贡后由向头游进贡的人先出。没有进贡或抗贡时，由上一局的头游先出。

### 机器人（AI）

- 四个难度：简单、普通、困难、大师（用户选了「加一个新难度」，不替换困难）。
- **大师 = 困难 + 出牌前推演**（`src/game/ai/lookahead.ts`）：
  - 场上有人剩 13 张以内时，按公开信息随机猜 24 种别人可能的手牌，把最多 8 种候选出法各自往后打完（四家都按困难打），挑平均升级最多的；比困难自己的选择多赢不到 0.05 级就照困难出。只用 BotView，不偷看。
  - 每步最多模拟 12000 步；猜的牌不到 8 种就照困难出（只限 3000 步时猜得太少，反而比困难差）。
  - 复式验证：大师×2 对 困难×2，线上设置 +0.195±0.019 级/局（4000 副新牌，0 错误）；不限步数 +0.149±0.019（另一批 4000 副）。
  - 线上在 worker 线程里算（`server/thinker.ts`，1 个线程），和机器人平常 0.8~2 秒的「思考」同时进行，难的局面最多再多想 1.5 秒；推演出错就按困难出。开发服务器和测试在主线程直接算。
  - 推演只有 TypeScript 版：训练用的 Rust 引擎没有（大师不参与训练），一致性测试不涉及。
  - 猜牌时参考谁没接过哪种牌（用户提的，`inferMode` 选项，默认关）：试过「没接的牌型就猜他没有能管的」（对现在的大师 −0.029）和「按困难的打法反推，过牌和猜的手牌矛盾就降低采用机会」（2000 副 +0.038，4000 副新牌复验 +0.017±0.019，不显著），都没达到上线标准，所以没开。
  - `enumeratePlays`（`src/search.ts`）按手牌缓存结果（推演时同一手牌会被问很多遍，快约 3 倍），结果不变。
- 一般不压队友的牌。例外：为了不让下家出牌时，会压。
- **三带二不拆炸弹（用户要求）：** 三带二不用从炸弹（4 张及以上同点数、四个王）里拆出来的对子或三张。例如有 3333、999、AA 时出 999AA；只有 3333、999、K 时不出 99933，要压就直接炸（反正要用掉这几张 3，炸更稳，剩下的牌也更好）。做在 `src/search.ts` 的 `enumeratePlays` 里，所以提示也一样；玩家自己选牌照样可以这样出。
- **必走（用户指出的）：** 先出时，除了别人压不住的牌最多只剩一手，就先出压不住的，最后出那一手（例如剩 23456、明大的 QQ、大王：先 QQ、再大王、最后顺子）。普通、困难都有；困难靠记牌判断压不住。复式对比：困难加上这条对原来的困难每局多升约 0.023 级（8,000 副，±0.004）。参数里的 `sureFinish` 只是对比测试用的开关，不进化。
- 普通、困难的阈值和权重在 `BotParams`（`src/game/ai/strategy.ts`）。参数进化调的就是这些；进化出来的参数要和用户确认后才接到线上。
  - 普通：`DEFAULT_BOT_PARAMS`，原来写死的数。
  - 困难：`HARD_BOT_PARAMS`，2026-10-30 参数进化的结果（`training/evolve/results/hard-r2.json`，用户同意后上线）。复式验证：对普通每局多升约 0.37 级；之前困难反而比普通弱。
  - `paramsOf(难度)` 取默认参数；单元测试里专门测某条逻辑时，显式传 `DEFAULT_BOT_PARAMS`。
- **炸5不炸4：** 对手剩 4 张时一般不急着炸。原因是 4 张牌只有炸弹能一次出完。
  - 用户说这只是套路，不是死规则：困难机器人记牌推算出那 4 张不可能是炸弹时，可以破例去炸（参数 `safeFourBombHands`，默认 0 即照套路，由参数进化决定）；自己炸完能很快走完时本来就会炸。
  - 掼蛋打法上的经验都按这个思路处理：写成可调参数或带例外，不写死。

## 服务器部署

这一节不写密码和密钥。

2026-10-28 已切换到服务器托管（`setup.sh` 重新运行过，旧的 peerjs、coturn 已停用）。以后改了 `setup.sh` 要重新执行：把它 scp 到服务器，运行 `sudo bash /tmp/setup.sh game.520guandan.com <邮箱> </dev/null`。

### 服务器和域名

- **服务器：** 腾讯云香港轻量服务器，Ubuntu 24.04，公网 IP `119.28.55.200`，登录用户 `ubuntu`。
- **SSH 私钥：** 在本机的 `~\.ssh\guandan_hk`，不要提交、不要外传。
- **域名：** `game.520guandan.com`。

### 服务器上运行的服务

`deploy/setup.sh` 安装了下面这些服务，这个脚本可以重复运行：

| 服务 | 作用 |
| --- | --- |
| nginx | 静态网页放在 `/var/www/guandan`；`/ws/` 转发给游戏服务器（127.0.0.1:9000） |
| HTTPS | Let's Encrypt 证书，由 certbot 自动续期，当前证书到 2027-01-24 |
| guandan | systemd 服务，游戏服务器：`node /opt/guandan/server.cjs`，系统用户 `guandan`，房间存在 `/var/lib/guandan/rooms/`，日志用 `journalctl -u guandan` 看 |

- 旧的 `peerjs` 和 `coturn` 服务由 setup.sh 停用。云防火墙只需要放行 22、80、443。
- 不再需要 `.env.production.local`（以前存 TURN 配置）。如果要指定别的服务器地址，可以在里面写 `VITE_SERVER`。

### 更新线上版本

```powershell
powershell -ExecutionPolicy Bypass -File deploy\upload.ps1 -Server ubuntu@119.28.55.200
```

- 这个脚本会构建网页和游戏服务器、上传、重启 `guandan` 服务，再整体替换网页目录。重启时房间先存盘，玩家的页面会自动重连，牌局不丢。
- 上线后检查一遍：线上 index.html 引用的 `assets/index-*.js` 文件名，要和本地 `dist/assets` 里的一致。
- 用户用 `! 命令` 自己运行时，也要先刷新 PATH，否则会报找不到 npm。
- `upload.ps1` 必须保存为 UTF-8 带 BOM。否则 PowerShell 5.1 会读错中文注释，并吞掉后面的代码行。
- 通过 ssh 执行复杂的远程命令时，PowerShell 会吃掉命令里的双引号。办法是先把命令写成脚本，用 scp 传上去，再运行 `bash /tmp/x.sh </dev/null`。

## 已知问题

- **按昵称接管：** 知道房间号的人，用一个掉线玩家的昵称进房，就能接管他的座位和手牌（这是为了关掉标签页后还能回来）。朋友之间玩问题不大，没有账号体系前无法根治。
- **服务器重启时观战位清空：** 观战的人需要重新点观战。
- **只有一台服务器：** 服务器宕机时所有房间都不能玩，恢复后房间从硬盘恢复。
- **观战可能被用来报牌：** 观战的人能看到所有人的牌，可以给某位玩家报牌。房主可以在房间页把「观战」关掉。
- **iOS 地址栏：** 在 iOS Safari 里没法隐藏地址栏，只有「添加到主屏幕」后才能全屏。

## 下一步计划

用户已确认以下计划（2026-10-27）。

1. ~~推到私有远程仓库备份~~：已完成，`origin` 是 GitHub 私有仓库 https://github.com/ColumbinaSnowy/Guandan （未登录访问是 404）。登录信息由 Git Credential Manager 保存，提交后 `git push` 即可。
2. ~~把界面测试脚本整理进仓库~~：已完成，见 `e2e/` 和 `npm run e2e`。
3. ~~房主建房时加「允许观战」开关~~：已完成，默认允许；关闭时已坐在观战位上的人（包括房主）都会被请出去。
4. ~~房主掉线时让房间能继续~~：用户选了「服务器托管」，2026-10-28 已上线（见「联机方式」）。
5. 继续根据用户试玩反馈，调整 AI 和手机界面。
