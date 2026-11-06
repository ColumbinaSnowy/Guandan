import { GameError, HostRoom, decideMove, type BotDecision, type BotView, type ClientMessage, type HostMessage } from '../src/game';

/** 一个玩家的连接（WebSocket 的一层薄包装，测试里可以换成假的） */
export interface Conn {
  send(msg: HostMessage): void;
  close(): void;
}

/** 房间存到哪里：服务器重启后据此恢复 */
export interface RoomStore {
  load(): { code: string; json: string }[];
  save(code: string, json: string): void;
  remove(code: string): void;
}

export interface ManagerOptions {
  /** 允许客户端指定机器人速度（只在开发和测试时打开） */
  allowBotDelay?: boolean;
  store?: RoomStore;
  now?: () => number;
  /** 房间里没有人连着多久后解散（默认 2 小时） */
  idleMs?: number;
  /** 最多同时有多少个房间 */
  maxRooms?: number;
  log?: (line: string) => void;
  /**
   * 大师机器人的推演放到别的线程（正式服务器用 worker，见 thinker.ts），deadline 是 Date.now() 毫秒，到时就得给结果。
   * 不传就在本线程直接算（开发和测试）。
   */
  think?: (view: BotView, deadline: number) => Promise<BotDecision>;
}

type Handshake = Extract<ClientMessage, { t: 'hello' | 'create' }>;

interface Entry {
  room: HostRoom;
  conns: Map<string, Conn>;
  botTimer: ReturnType<typeof setTimeout> | undefined;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** 机器人每步固定等多久；null 表示随机 0.8 ~ 2 秒，看起来像在思考 */
  botDelayMs: number | null;
  /** 最后一个人离开的时间；有人连着时为 null */
  emptySince: number | null;
  /** 大师机器人正在别的线程里想（这期间不再安排机器人） */
  thinking: boolean;
}

const thinkingTime = () => 800 + Math.random() * 1200;
const SAVE_DELAY_MS = 1000;
/** 大师推演至少给这么久（测试时机器人间隔很短也照样能想） */
const MIN_THINK_MS = 300;
/** 难的局面可以比平常的「思考」多想这么久（想得太短会退回困难的打法） */
const EXTRA_THINK_MS = 1500;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 服务器上的所有房间。每个房间就是一个 HostRoom，这里负责：
 * 把消息交给房间、把各人的视图发回去、运行机器人和出牌倒计时、保存和清理房间。
 */
export class RoomManager {
  private readonly rooms = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly options: ManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    for (const { code, json } of options.store?.load() ?? []) {
      try {
        this.rooms.set(code, this.entry(HostRoom.restore(json), null));
        this.rooms.get(code)!.emptySince = this.now();
      } catch (e) {
        this.log(`房间 ${code} 恢复失败，已丢弃：${errorText(e)}`);
        options.store?.remove(code);
      }
    }
    if (this.rooms.size) this.log(`恢复了 ${this.rooms.size} 个房间`);
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** 新连接的第一条消息：建房或进房。成功返回房间号和玩家 id，失败抛 GameError */
  attach(conn: Conn, msg: Handshake): { code: string; playerId: string } {
    let entry: Entry;
    let playerId: string;
    if (msg.t === 'create') {
      if (this.rooms.size >= (this.options.maxRooms ?? 1000)) throw new GameError('服务器上的房间太多了，请稍后再试');
      const code = this.newCode();
      const room = HostRoom.create(code, msg.playerId, msg.name, { turnSeconds: msg.turnSeconds });
      if (msg.avatar) room.handle(msg.playerId, { t: 'avatar', avatar: msg.avatar });
      const delay = this.options.allowBotDelay && msg.botDelayMs !== undefined ? msg.botDelayMs : null;
      entry = this.entry(room, delay);
      this.rooms.set(code, entry);
      playerId = msg.playerId;
      this.log(`创建房间 ${code}（共 ${this.rooms.size} 个）`);
    } else {
      const found = this.rooms.get(msg.code);
      if (!found) throw new GameError(`房间 ${msg.code} 不存在，可能已经解散了`);
      entry = found;
      playerId = entry.room.connect(msg.playerId, msg.name, msg.avatar);
    }
    // 同一个人的旧连接（例如在另一个标签页、或者断线前的连接）作废
    const old = entry.conns.get(playerId);
    if (old && old !== conn) old.close();
    entry.conns.set(playerId, conn);
    entry.emptySince = null;
    conn.send({ t: 'welcome', playerId, code: entry.room.code });
    this.changed(entry);
    return { code: entry.room.code, playerId };
  }

  /** 已经进了房间的人发来的消息；出错只告诉他自己 */
  message(code: string, playerId: string, conn: Conn, msg: ClientMessage): void {
    const entry = this.rooms.get(code);
    if (!entry || entry.conns.get(playerId) !== conn) return;
    if (msg.t === 'ping' || msg.t === 'hello' || msg.t === 'create') return;
    try {
      entry.room.handle(playerId, msg);
      this.changed(entry);
    } catch (e) {
      conn.send({ t: 'error', message: errorText(e) });
    }
  }

  /** 连接断开（只认这个人当前的连接，被新连接顶掉的旧连接不算掉线） */
  detach(code: string, playerId: string, conn: Conn): void {
    const entry = this.rooms.get(code);
    if (!entry || entry.conns.get(playerId) !== conn) return;
    entry.conns.delete(playerId);
    entry.room.disconnect(playerId);
    if (entry.conns.size === 0) entry.emptySince = this.now();
    this.changed(entry);
  }

  /** 定时调用（每半秒）：出牌倒计时、房主交接、清理没人的房间 */
  tick(): void {
    const idleMs = this.options.idleMs ?? 2 * 60 * 60 * 1000;
    for (const [code, entry] of this.rooms) {
      if (entry.emptySince !== null && this.now() - entry.emptySince > idleMs) {
        this.dispose(entry);
        this.rooms.delete(code);
        this.options.store?.remove(code);
        this.log(`房间 ${code} 没人了，已解散（剩 ${this.rooms.size} 个）`);
        continue;
      }
      if (entry.room.tick()) this.changed(entry);
    }
  }

  /** 关闭服务器前：停掉定时器，把还没保存的房间立即保存 */
  shutdown(): void {
    for (const entry of this.rooms.values()) {
      if (entry.saveTimer !== undefined) this.save(entry);
      this.dispose(entry);
      for (const conn of entry.conns.values()) conn.close();
    }
  }

  private entry(room: HostRoom, botDelayMs: number | null): Entry {
    return { room, conns: new Map(), botTimer: undefined, saveTimer: undefined, botDelayMs, emptySince: null, thinking: false };
  }

  private newCode(): string {
    for (;;) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      if (!this.rooms.has(code)) return code;
    }
  }

  private changed(entry: Entry): void {
    const { room } = entry;
    for (const [id, conn] of entry.conns) conn.send({ t: 'state', view: room.view(id) });
    this.scheduleSave(entry);
    this.scheduleBots(entry);
  }

  private scheduleSave(entry: Entry): void {
    if (!this.options.store || entry.saveTimer !== undefined) return;
    entry.saveTimer = setTimeout(() => this.save(entry), SAVE_DELAY_MS);
  }

  private save(entry: Entry): void {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = undefined;
    if (!this.rooms.has(entry.room.code)) return;
    try {
      this.options.store?.save(entry.room.code, entry.room.serialize());
    } catch (e) {
      this.log(`房间 ${entry.room.code} 保存失败：${errorText(e)}`);
    }
  }

  // 机器人：每次状态变化后，如果轮到机器人就延迟一会儿走一步
  private scheduleBots(entry: Entry): void {
    if (entry.botTimer !== undefined || entry.thinking) return;
    const delay = entry.botDelayMs ?? thinkingTime();
    // 大师：等待的同时就在别的线程里推演，等待时间到了、想好了就出（推演时间算在「思考」里）
    const turn = this.options.think ? entry.room.botTurn() : null;
    const pending = turn
      ? this.options.think!(turn.view, Date.now() + Math.max(delay, MIN_THINK_MS) + EXTRA_THINK_MS).catch((e: unknown) => {
          this.log(`房间 ${entry.room.code} 推演出错：${errorText(e)}`);
          return null;
        })
      : null;
    if (pending) entry.thinking = true;
    entry.botTimer = setTimeout(() => {
      entry.botTimer = undefined;
      if (!pending) return this.runBot(entry);
      void pending.then((decision) => {
        entry.thinking = false;
        // 推演失败就按困难出（botStep 不带结果时在本线程算，大师会推演，这里改成直接用困难的打法）
        this.runBot(entry, decision ? { turn: turn!, decision } : { turn: turn!, decision: decideMove(turn!.view, 'hard') });
      });
    }, delay);
  }

  private runBot(entry: Entry, decided?: Parameters<HostRoom['botStep']>[0]): void {
    if (!this.rooms.has(entry.room.code)) return;
    try {
      if (entry.room.botStep(decided)) this.changed(entry);
      // 想的时候局面变了（比如有人离开、重新开局）：这一步作废，重新安排
      else if (decided) this.scheduleBots(entry);
    } catch (e) {
      this.log(`房间 ${entry.room.code} 机器人出错：${errorText(e)}`);
    }
  }

  private dispose(entry: Entry): void {
    clearTimeout(entry.botTimer);
    clearTimeout(entry.saveTimer);
    entry.botTimer = undefined;
    entry.saveTimer = undefined;
  }
}
