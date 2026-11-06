import { SEATS, cardLabel, deal, partnerOf, rankName, sortHand, type Rng, type Seat } from '../cards';
import { countOutside } from '../client/hints';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import { currentLevel, newMatch, settleRound, type MatchState, type RoundSettlement } from '../round';
import { decideBot } from './ai/lookahead';
import { decideReturn, decideTribute, type Difficulty } from './ai/strategy';
import { botViewOf, type BotView } from './ai/view';
import type { AvatarId } from './avatars';
import { easyDecision, smallestSingle, type BotDecision } from './bot';
import { PLACE_NAMES, describePattern } from './describe';
import { GameError, createRound, passTurn, payTribute, playCards, returnTribute, type RoundState } from './flow';
import type { ClientMessage, PlayerView, RoomPhase, RoomSettings, SeatView } from './protocol';

export interface PlayerInfo {
  id: string;
  name: string;
  connected: boolean;
  /** 选的头像；没选过时没有 */
  avatar?: AvatarId;
  /** 什么时候掉线的（毫秒时间戳）；在线时没有 */
  offlineSince?: number;
}

export type Occupant = { kind: 'human'; playerId: string } | { kind: 'bot'; name: string; difficulty: Difficulty } | null;

/** botStep 的结果：哪个座位做了什么、为什么（开发模式下打印到控制台） */
export interface BotStep {
  readonly seat: Seat;
  readonly name: string;
  readonly reason: string;
}

/** 轮到大师机器人出牌：网络层拿 view 去别的线程推演；round 用来核对想好时局面有没有变 */
export interface BotTurn {
  readonly round: RoundState;
  readonly seat: Seat;
  readonly view: BotView;
  readonly difficulty: Difficulty;
}

/** 主机保存的全部房间状态，可以直接 JSON 序列化（房主刷新页面后据此恢复） */
export interface RoomData {
  code: string;
  hostId: string;
  players: PlayerInfo[];
  seats: Occupant[];
  /** 两个观战位上的玩家 id；空位为 null */
  watchers: (string | null)[];
  /** 已准备的玩家 id（机器人总是准备好的；房主在大厅里点「开始」，不需要准备） */
  ready: string[];
  phase: RoomPhase;
  settings: RoomSettings;
  match: MatchState;
  round: RoundState | null;
  /** 当前这一步的截止时间（主机时钟，毫秒）；不限时或不在牌局中为 null */
  turnDeadline: number | null;
  lastResult: RoundSettlement | null;
  roundNo: number;
  log: string[];
  logSeq: number;
}

export interface RoomOptions {
  rules?: RuleConfig;
  rng?: Rng;
  /** 时钟，测试里可以替换 */
  now?: () => number;
  /** 新建房间时的出牌时限（秒），默认 30 */
  turnSeconds?: number;
}

type GameAction = Extract<ClientMessage, { t: 'play' | 'pass' | 'return' | 'tribute' }>;

export const DEFAULT_TURN_SECONDS = 30;
/** 房主掉线多久后把房主交给别人 */
export const HOST_GRACE_MS = 30_000;
const MAX_PLAYERS = 12;
const LOG_SIZE = 40;

export const cleanName = (name: string): string => name.trim().slice(0, 12) || '玩家';

export const seatLabel = (seat: Seat): string => `座位${seat + 1}`;

/**
 * 服务器上的权威房间：所有洗牌、发牌、出牌校验、轮转、升级、进贡都在这里调用规则引擎完成。
 * 不依赖网络：网络层把收到的消息交给 handle()，再把 view() 的结果分别发给每个玩家。
 */
export class HostRoom {
  private readonly data: RoomData;
  private readonly rules: RuleConfig;
  private readonly rng: Rng;
  private readonly now: () => number;

  constructor(data: RoomData, options: RoomOptions = {}) {
    this.data = data;
    this.rules = options.rules ?? DEFAULT_RULES;
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? Date.now;
  }

  static create(code: string, hostId: string, hostName: string, options: RoomOptions = {}): HostRoom {
    return new HostRoom(
      {
        code,
        hostId,
        players: [{ id: hostId, name: cleanName(hostName), connected: true }],
        seats: [null, null, null, null],
        watchers: [null, null],
        ready: [],
        phase: 'lobby',
        settings: { turnSeconds: options.turnSeconds ?? DEFAULT_TURN_SECONDS, cardCounter: false, allowWatch: true },
        match: newMatch(options.rules ?? DEFAULT_RULES),
        round: null,
        turnDeadline: null,
        lastResult: null,
        roundNo: 0,
        log: [],
        logSeq: 0,
      },
      options,
    );
  }

  /** 服务器重启后恢复：所有人先标为掉线，等他们重连；当前这一步重新计时 */
  static restore(json: string, options: RoomOptions = {}): HostRoom {
    const data = JSON.parse(json) as RoomData;
    const now = (options.now ?? Date.now)();
    data.players = data.players.map((p) => ({ ...p, connected: false, offlineSince: now }));
    // 旧版本保存的设置可能缺字段
    data.settings = {
      turnSeconds: data.settings?.turnSeconds ?? DEFAULT_TURN_SECONDS,
      cardCounter: data.settings?.cardCounter ?? false,
      allowWatch: data.settings?.allowWatch ?? true,
    };
    data.logSeq ??= data.log.length;
    data.seats = data.seats.map((o) => (o?.kind === 'bot' ? { ...o, difficulty: o.difficulty ?? 'normal' } : o));
    // 观战的人刷新后要重新点观战（观战位不为掉线的人保留）
    data.watchers = [null, null];
    // 旧版本保存的牌局缺少后来新增的字段（进贡阶段、出牌记录），补上默认值
    if (data.round) {
      data.round = {
        ...data.round,
        tributePlan: data.round.tributePlan ?? null,
        pendingTributes: data.round.pendingTributes ?? [],
        tributeChoices: data.round.tributeChoices ?? [],
        returned: data.round.returned ?? [],
        history: data.round.history ?? [],
      };
    }
    const room = new HostRoom(data, options);
    room.restartClock();
    return room;
  }

  serialize(): string {
    return JSON.stringify(this.data);
  }

  get code(): string {
    return this.data.code;
  }

  get hostId(): string {
    return this.data.hostId;
  }

  /** 只读快照，供测试和调试 */
  get state(): Readonly<RoomData> {
    return this.data;
  }

  connectedPlayerIds(): string[] {
    return this.data.players.filter((p) => p.connected).map((p) => p.id);
  }

  seatOf(playerId: string): Seat | null {
    const seat = this.data.seats.findIndex((o) => o?.kind === 'human' && o.playerId === playerId);
    return seat < 0 ? null : (seat as Seat);
  }

  /**
   * 玩家连上来（hello）。同一个 playerId 视为重连；
   * 换了 playerId（例如关掉标签页再打开）但名字和一个掉线的玩家相同，也视为重连并接管他的座位和手牌。
   */
  connect(playerId: string, name: string, avatar?: AvatarId): string {
    const d = this.data;
    const clean = cleanName(name);
    const known = d.players.find((p) => p.id === playerId);
    // 重连时带来的头像以这次为准（可能在首页换过）
    const withAvatar = (p: PlayerInfo) => {
      if (avatar) p.avatar = avatar;
    };
    if (known) {
      withAvatar(known);
      if (!known.connected) this.log(`${known.name} 重新连接`);
      known.connected = true;
      delete known.offlineSince;
      return playerId;
    }
    const offline = d.players.find((p) => p.name === clean && !p.connected);
    if (offline) {
      this.rebind(offline.id, playerId);
      withAvatar(offline);
      offline.connected = true;
      delete offline.offlineSince;
      this.log(`${clean} 重新连接`);
      return playerId;
    }
    if (d.players.some((p) => p.name === clean)) throw new GameError('这个名字已经有人用了，换一个吧');
    if (d.players.length >= MAX_PLAYERS) throw new GameError('房间人数已满');
    d.players.push({ id: playerId, name: clean, connected: true, ...(avatar ? { avatar } : {}) });
    this.log(`${clean} 进入房间`);
    return playerId;
  }

  disconnect(playerId: string): void {
    const p = this.data.players.find((x) => x.id === playerId);
    if (!p || !p.connected) return;
    p.connected = false;
    p.offlineSince = this.now();
    this.log(`${p.name} 掉线了`);
    // 观战位不为掉线的人保留，空出来给别人
    this.data.watchers = this.data.watchers.map((id) => (id === playerId ? null : id));
  }

  watchSlotOf(playerId: string): number | null {
    const slot = this.data.watchers.indexOf(playerId);
    return slot < 0 ? null : slot;
  }

  handle(playerId: string, msg: ClientMessage): void {
    const d = this.data;
    const player = d.players.find((p) => p.id === playerId);
    if (!player) throw new GameError('你不在这个房间里');
    switch (msg.t) {
      // 握手消息由服务器处理，不会进到房间里
      case 'hello':
      case 'create':
      case 'ping':
        return;
      case 'avatar':
        player.avatar = msg.avatar;
        return;
      case 'watch': {
        if (!d.settings.allowWatch) throw new GameError('房主关闭了观战');
        if (this.seatOf(playerId) !== null) throw new GameError('已经入座了，先离座才能观战');
        const holder = d.watchers[msg.slot];
        if (holder && holder !== playerId) throw new GameError('这个观战位已经有人了');
        d.watchers = d.watchers.map((id, i) => (i === msg.slot ? playerId : id === playerId ? null : id));
        this.log(`${player.name} 进入观战`);
        return;
      }
      case 'unwatch':
        d.watchers = d.watchers.map((id) => (id === playerId ? null : id));
        return;
      case 'sit': {
        this.requireLobby();
        if (d.seats[msg.seat]) throw new GameError('这个座位已经有人了');
        this.vacate(playerId);
        // 入座就离开观战位
        d.watchers = d.watchers.map((id) => (id === playerId ? null : id));
        d.seats[msg.seat] = { kind: 'human', playerId };
        this.log(`${player.name} 坐到${seatLabel(msg.seat)}`);
        return;
      }
      case 'stand':
        this.requireLobby();
        this.vacate(playerId);
        return;
      case 'ready': {
        if (this.seatOf(playerId) === null) throw new GameError('请先入座');
        if (d.phase === 'playing') throw new GameError('牌局进行中');
        d.ready = d.ready.filter((id) => id !== playerId);
        if (msg.ready) d.ready.push(playerId);
        // 结算页：所有真人点了「下一局」就自动开始
        if (d.phase !== 'lobby' && this.allHumansReady(false)) this.nextRound();
        return;
      }
      case 'setBot': {
        this.requireHost(playerId, '只有房主能设置机器人');
        this.requireLobby();
        const occupant = d.seats[msg.seat];
        if (msg.bot) {
          if (occupant) throw new GameError('这个座位不是空的');
          d.seats[msg.seat] = { kind: 'bot', name: `机器人${msg.seat + 1}`, difficulty: msg.difficulty ?? 'normal' };
        } else {
          if (occupant?.kind !== 'bot') throw new GameError('这个座位不是机器人');
          d.seats[msg.seat] = null;
        }
        return;
      }
      case 'settings':
        this.requireHost(playerId, '只有房主能修改设置');
        this.requireLobby();
        d.settings = {
          turnSeconds: msg.turnSeconds ?? d.settings.turnSeconds,
          cardCounter: msg.cardCounter ?? d.settings.cardCounter,
          allowWatch: msg.allowWatch ?? d.settings.allowWatch,
        };
        // 关掉观战：已经坐在观战位上的人（包括房主）都请出去
        if (!d.settings.allowWatch) d.watchers = [null, null];
        return;
      case 'start': {
        this.requireHost(playerId, '只有房主能开始游戏');
        this.requireLobby();
        if (d.seats.some((o) => o === null)) throw new GameError('还有空座位，可以把空位设为机器人');
        if (!this.allHumansReady(true)) throw new GameError('还有玩家没有准备');
        this.nextRound();
        return;
      }
      case 'play':
      case 'pass':
      case 'return':
      case 'tribute': {
        const seat = this.seatOf(playerId);
        if (seat === null) throw new GameError('你没有入座');
        this.act(seat, msg);
        return;
      }
    }
  }

  /**
   * 如果现在该机器人行动，就让它走一步，返回它做了什么和理由；不该机器人行动时返回 null。
   * 网络层用定时器反复调用，测试里可以直接循环。
   */
  botStep(decided?: { readonly turn: BotTurn; readonly decision: BotDecision }): BotStep | null {
    const round = this.data.round;
    // 服务器在别的线程里替大师想好的一步：局面没变才用，变了就不走（网络层会重新安排）
    if (decided && (decided.turn.round !== round || !this.isBot(decided.turn.seat) || this.difficultyOf(decided.turn.seat) !== 'master')) return null;
    if (this.data.phase !== 'playing' || !round) return null;
    const view = { level: round.level, rules: this.rules };
    if (round.phase === 'tributing') {
      const seat = round.pendingTributes.find((s) => this.isBot(s));
      if (seat === undefined) return null;
      const card = decideTribute(round.hands[seat], view, this.difficultyOf(seat));
      this.act(seat, { t: 'tribute', cardId: card.id });
      return { seat, name: this.seatName(seat), reason: `进贡 ${cardLabel(card)}` };
    }
    if (round.phase === 'returning') {
      const pending = round.pendingReturns.find((p) => this.isBot(p.from));
      if (!pending) return null;
      const card = decideReturn(round.hands[pending.from], view, this.difficultyOf(pending.from));
      this.act(pending.from, { t: 'return', cardId: card.id });
      return { seat: pending.from, name: this.seatName(pending.from), reason: `还贡 ${cardLabel(card)}` };
    }
    const seat = round.turn;
    if (round.phase !== 'playing' || !this.isBot(seat)) return null;
    const botView = botViewOf(round, seat, this.rules);
    let decision: BotDecision = decided?.decision ?? decideBot(botView, this.difficultyOf(seat));
    try {
      this.act(seat, decision.move);
    } catch (e) {
      // 策略出错时退回简单策略，保证牌局不卡住
      decision = { ...easyDecision(botView), reason: `策略出错（${e instanceof Error ? e.message : e}），改用简单策略` };
      this.act(seat, decision.move);
    }
    return { seat, name: this.seatName(seat), reason: decision.reason };
  }

  /**
   * 现在该大师机器人出牌时，返回它能看到的信息，网络层可以拿去别的线程推演，想好后传给 botStep。
   * 其他情况（不是大师、进贡还贡、不该机器人）返回 null，照常调用 botStep。
   */
  botTurn(): BotTurn | null {
    const round = this.data.round;
    if (this.data.phase !== 'playing' || !round || round.phase !== 'playing') return null;
    const seat = round.turn;
    if (!this.isBot(seat) || this.difficultyOf(seat) !== 'master') return null;
    return { round, seat, view: botViewOf(round, seat, this.rules), difficulty: 'master' };
  }

  /**
   * 超时处理（网络层定时调用）：轮到的真人超时就自动不出；
   * 如果他是本轮首家，自动出最小的单张；还贡超时自动还最小的牌。有动作时返回 true。
   */
  /** 定时调用：房主离线太久就换人，出牌超时就自动处理。返回状态是否有变化 */
  tick(): boolean {
    const handedOver = this.handOverHost();
    return this.tickTurn() || handedOver;
  }

  /**
   * 房主掉线超过 HOST_GRACE_MS（刷新页面很快就回来，不急着换）后，
   * 把房主交给在线的人：优先已入座的玩家，其次观战和旁观的人。
   */
  private handOverHost(): boolean {
    const d = this.data;
    const host = d.players.find((p) => p.id === d.hostId);
    if (host?.connected) return false;
    if (host && this.now() - (host.offlineSince ?? 0) < HOST_GRACE_MS) return false;
    const online = d.players.filter((p) => p.connected);
    const next = online.find((p) => this.seatOf(p.id) !== null) ?? online[0];
    if (!next) return false;
    d.hostId = next.id;
    d.ready = d.ready.filter((id) => id !== next.id);
    this.log(`房主离线，${next.name} 成为房主`);
    return true;
  }

  private tickTurn(): boolean {
    const d = this.data;
    const round = d.round;
    if (d.phase !== 'playing' || !round || d.turnDeadline === null || this.now() < d.turnDeadline) return false;
    if (round.phase === 'tributing') {
      const seat = round.pendingTributes.find((s) => !this.isBot(s));
      if (seat === undefined) return false;
      this.log(`${this.seatName(seat)} 超时，自动进贡`);
      const card = decideTribute(round.hands[seat], { level: round.level, rules: this.rules }, 'easy');
      this.act(seat, { t: 'tribute', cardId: card.id });
      return true;
    }
    if (round.phase === 'returning') {
      const pending = round.pendingReturns.find((p) => !this.isBot(p.from));
      if (!pending) return false;
      this.log(`${this.seatName(pending.from)} 超时，自动还贡`);
      const card = decideReturn(round.hands[pending.from], { level: round.level, rules: this.rules }, 'easy');
      this.act(pending.from, { t: 'return', cardId: card.id });
      return true;
    }
    const seat = round.turn;
    if (round.phase !== 'playing' || this.isBot(seat)) return false;
    this.log(`${this.seatName(seat)} 超时`);
    this.act(seat, round.table ? { t: 'pass' } : smallestSingle(round.hands[seat], round.level, this.rules));
    return true;
  }

  view(playerId: string): PlayerView {
    const d = this.data;
    const me = d.players.find((p) => p.id === playerId);
    const mySeat = this.seatOf(playerId);
    const watchSlot = this.watchSlotOf(playerId);
    const round = d.round;
    const seats: SeatView[] = SEATS.map((seat) => {
      const o = d.seats[seat];
      const human = o?.kind === 'human' ? d.players.find((p) => p.id === o.playerId) : undefined;
      const place = round ? round.finishOrder.indexOf(seat) + 1 : 0;
      return {
        seat,
        kind: o ? o.kind : 'empty',
        name: o ? this.seatName(seat) : '',
        avatar: human?.avatar ?? null,
        isHost: o?.kind === 'human' && o.playerId === d.hostId,
        difficulty: o?.kind === 'bot' ? o.difficulty : null,
        connected: o?.kind === 'bot' || !!human?.connected,
        ready: o?.kind === 'bot' || (o?.kind === 'human' && d.ready.includes(o.playerId)),
        cardCount: round ? round.hands[seat].length : 0,
        place: place > 0 ? place : null,
        action: round ? round.actions[seat] : null,
      };
    });
    return {
      code: d.code,
      you: { playerId, name: me?.name ?? '', avatar: me?.avatar ?? null, seat: mySeat, isHost: playerId === d.hostId, watchSlot },
      watchers: d.watchers.map((id) => {
        const p = id ? d.players.find((x) => x.id === id) : undefined;
        return p ? { name: p.name, avatar: p.avatar ?? null, connected: p.connected } : null;
      }),
      // 全场手牌和出牌记录只发给观战位上的人
      spectate:
        watchSlot !== null && round
          ? { hands: round.hands.map((h) => sortHand(h, round.level)), history: round.history }
          : null,
      phase: d.phase,
      roundNo: d.roundNo,
      seats,
      match: d.match,
      round: round && {
        level: round.level,
        turn: round.turn,
        phase: round.phase,
        table: round.table,
        finishOrder: round.finishOrder,
        tributes: round.tribute?.tributes ?? [],
        antiTribute: round.tribute?.antiTribute ?? false,
        mustTribute: mySeat !== null && round.pendingTributes.includes(mySeat),
        waitingTributes: round.pendingTributes,
        tributeTo:
          mySeat !== null && round.tributePlan?.kind === 'single' && round.tributePlan.payers[0] === mySeat
            ? round.tributePlan.receivers[0]
            : null,
        mustReturnTo: mySeat === null ? null : (round.pendingReturns.find((p) => p.from === mySeat)?.to ?? null),
        waitingReturns: round.pendingReturns.map((p) => p.from),
        returned: round.returned,
        deadlineIn: d.phase === 'playing' && d.turnDeadline !== null ? Math.max(0, d.turnDeadline - this.now()) : null,
      },
      hand: round && mySeat !== null ? sortHand(round.hands[mySeat], round.level) : [],
      // 自己出完了、牌局还没结束：可以看队友的手牌（只发给这一个人）
      partnerHand:
        d.phase === 'playing' && round && mySeat !== null && round.finishOrder.includes(mySeat) &&
        round.hands[partnerOf(mySeat)].length > 0
          ? sortHand(round.hands[partnerOf(mySeat)], round.level)
          : null,
      lastResult: d.lastResult,
      settings: d.settings,
      // 记牌器只用这个玩家自己的手牌和公开打出的牌计算；房主没开就不发
      counter:
        d.settings.cardCounter && round && mySeat !== null
          ? countOutside(round.hands[mySeat], round.history.flatMap((h) => h.pattern?.cards ?? []), round.level, this.rules)
          : null,
      log: d.log,
      logSeq: d.logSeq,
    };
  }

  // ---- 内部 ----

  private seatName(seat: Seat): string {
    const o = this.data.seats[seat];
    if (!o) return seatLabel(seat);
    if (o.kind === 'bot') return o.name;
    return this.data.players.find((p) => p.id === o.playerId)?.name ?? seatLabel(seat);
  }

  private isBot(seat: Seat): boolean {
    return this.data.seats[seat]?.kind === 'bot';
  }

  private difficultyOf(seat: Seat): Difficulty {
    const o = this.data.seats[seat];
    return o?.kind === 'bot' ? o.difficulty : 'normal';
  }

  private log(line: string): void {
    this.data.log = [...this.data.log, line].slice(-LOG_SIZE);
    this.data.logSeq++;
  }

  private requireLobby(): void {
    if (this.data.phase !== 'lobby') throw new GameError('开局后不能修改座位和设置');
  }

  private requireHost(playerId: string, message: string): void {
    if (playerId !== this.data.hostId) throw new GameError(message);
  }

  /** 所有入座的真人都准备好了（大厅里房主不需要准备） */
  private allHumansReady(exceptHost: boolean): boolean {
    const d = this.data;
    return d.seats.every(
      (o) => o !== null && (o.kind === 'bot' || d.ready.includes(o.playerId) || (exceptHost && o.playerId === d.hostId)),
    );
  }

  private vacate(playerId: string): void {
    const seat = this.seatOf(playerId);
    if (seat !== null) this.data.seats[seat] = null;
    this.data.ready = this.data.ready.filter((id) => id !== playerId);
  }

  private rebind(oldId: string, newId: string): void {
    const d = this.data;
    for (const p of d.players) if (p.id === oldId) p.id = newId;
    d.seats = d.seats.map((o) => (o?.kind === 'human' && o.playerId === oldId ? { kind: 'human', playerId: newId } : o));
    d.ready = d.ready.map((id) => (id === oldId ? newId : id));
    d.watchers = d.watchers.map((id) => (id === oldId ? newId : id));
    if (d.hostId === oldId) d.hostId = newId;
  }

  private restartClock(): void {
    const d = this.data;
    d.turnDeadline =
      d.phase === 'playing' && d.round?.phase !== 'over' && d.settings.turnSeconds > 0
        ? this.now() + d.settings.turnSeconds * 1000
        : null;
  }

  private nextRound(): void {
    const d = this.data;
    if (d.phase === 'matchOver') {
      d.match = newMatch(this.rules);
      d.lastResult = null;
      this.log('新的一场比赛开始');
    }
    const prev = d.lastResult;
    const level = currentLevel(d.match);
    const leader = prev ? prev.tribute.leader : (Math.floor(this.rng() * 4) as Seat);
    d.round = createRound({ level, hands: deal(this.rng), leader, tribute: prev?.tribute, rules: this.rules });
    d.phase = 'playing';
    d.ready = [];
    d.roundNo++;
    this.log(`第 ${d.roundNo} 局开始，打 ${rankName(level)}`);
    if (d.round.tribute?.antiTribute) this.log('抗贡成功，本局不进贡');
    if (d.round.phase === 'tributing') this.log(`等待 ${d.round.pendingTributes.map((s) => this.seatName(s)).join('、')} 进贡`);
    else this.log(`${this.seatName(d.round.turn)} 先出`);
    this.restartClock();
  }

  private act(seat: Seat, action: GameAction): void {
    const d = this.data;
    const round = d.round;
    if (d.phase !== 'playing' || !round) throw new GameError('现在不在牌局中');
    const name = this.seatName(seat);
    let next: RoundState;
    switch (action.t) {
      case 'play':
        next = playCards(round, seat, action.cardIds, this.rules, action.choice);
        if (next.table) this.log(`${name}：${describePattern(next.table.pattern)}`);
        break;
      case 'pass':
        next = passTurn(round, seat);
        this.log(`${name}：不出`);
        if (!next.table && round.table && round.table.seat !== next.turn) this.log(`${this.seatName(next.turn)} 接风`);
        break;
      case 'return': {
        next = returnTribute(round, seat, action.cardId, this.rules);
        // 还贡的牌和进贡一样公开
        const done = next.returned[next.returned.length - 1];
        this.log(`${name} 向 ${this.seatName(done.to)} 还贡 ${cardLabel(done.card)}`);
        if (next.phase === 'playing') this.log(`${this.seatName(next.turn)} 先出`);
        break;
      }
      case 'tribute':
        next = payTribute(round, seat, action.cardId, this.rules);
        // 所有进贡方都选好后才公开贡牌
        if (next.tribute && !round.tribute) {
          for (const x of next.tribute.tributes) {
            this.log(`${this.seatName(x.from)} 向 ${this.seatName(x.to)} 进贡 ${cardLabel(x.card)}`);
          }
        }
        break;
    }
    d.round = next;
    if (next.finishOrder.length > round.finishOrder.length && next.phase !== 'over') {
      this.log(`${name} 出完了，${PLACE_NAMES[next.finishOrder.length - 1]}`);
    }
    if (next.phase === 'over') this.settle(next);
    this.restartClock();
  }

  private settle(round: RoundState): void {
    const d = this.data;
    const result = settleRound(d.match, round.finishOrder, this.rules);
    d.match = result.state;
    d.lastResult = result;
    d.phase = result.gameOver ? 'matchOver' : 'roundOver';
    d.ready = [];
    const order = round.finishOrder.map((s, i) => `${PLACE_NAMES[i]} ${this.seatName(s)}`).join('，');
    this.log(`本局结束：${order}`);
    const team = result.winnerTeam === 0 ? '队伍A' : '队伍B';
    this.log(result.gameOver ? `${team} 过 A，赢得比赛！` : `${team} 升 ${result.levelUp} 级，下一局打 ${rankName(result.nextLevel)}`);
  }
}
