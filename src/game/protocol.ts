import type { Card, Seat } from '../cards';
import type { CardCounter } from '../client/hints';
import type { PatternType } from '../patterns';
import type { MatchState, RoundSettlement } from '../round';
import type { CardTransfer } from '../tribute';
import type { Difficulty } from './ai/strategy';
import { isAvatar, type AvatarId } from './avatars';
import type { HistoryEntry, RoundState, SeatAction, TablePlay } from './flow';

/** 客户端 → 服务器（hello 和 create 是连上后的第一条消息，其余交给房间处理） */
export type ClientMessage =
  | { t: 'hello'; playerId: string; name: string; code: string; avatar?: AvatarId }
  | {
      t: 'create';
      playerId: string;
      name: string;
      avatar?: AvatarId;
      turnSeconds?: number;
      /** 机器人每步固定等多久（测试用，服务器允许时才生效） */
      botDelayMs?: number;
    }
  | { t: 'ping' }
  | { t: 'sit'; seat: Seat }
  | { t: 'stand' }
  | { t: 'ready'; ready: boolean }
  | { t: 'setBot'; seat: Seat; bot: boolean; difficulty?: Difficulty }
  | { t: 'tribute'; cardId: number }
  | { t: 'avatar'; avatar: AvatarId }
  | { t: 'watch'; slot: number }
  | { t: 'unwatch' }
  | { t: 'start' }
  | { t: 'settings'; turnSeconds?: number; cardCounter?: boolean; allowWatch?: boolean }
  | { t: 'play'; cardIds: number[]; choice?: { type: PatternType; rank: number } }
  | { t: 'pass' }
  | { t: 'return'; cardId: number };

/** 服务器 → 客户端 */
export type HostMessage =
  | { t: 'welcome'; playerId: string; code: string }
  | { t: 'state'; view: PlayerView }
  | { t: 'error'; message: string }
  | { t: 'ping' };

export type RoomPhase = 'lobby' | 'playing' | 'roundOver' | 'matchOver';

export interface RoomSettings {
  /** 每次出牌的时限（秒），0 表示不限时 */
  readonly turnSeconds: number;
  /** 记牌器：显示外面还剩几张大小王和级牌 */
  readonly cardCounter: boolean;
  /** 允许观战：关闭时没有人能坐观战位（观战的人能看到全场手牌，可能给玩家报牌） */
  readonly allowWatch: boolean;
}

export interface SeatView {
  readonly seat: Seat;
  readonly kind: 'empty' | 'human' | 'bot';
  readonly name: string;
  /** 真人选的头像；机器人、空位、没选过为 null */
  readonly avatar: AvatarId | null;
  readonly isHost: boolean;
  /** 机器人的难度；不是机器人为 null */
  readonly difficulty: Difficulty | null;
  readonly connected: boolean;
  readonly ready: boolean;
  readonly cardCount: number;
  /** 本局名次 1-4，还没出完为 null */
  readonly place: number | null;
  readonly action: SeatAction;
}

export interface RoundView {
  readonly level: number;
  readonly turn: Seat;
  readonly phase: RoundState['phase'];
  readonly table: TablePlay | null;
  readonly finishOrder: readonly Seat[];
  readonly tributes: readonly CardTransfer[];
  readonly antiTribute: boolean;
  /** 你需要进贡（还没选好贡牌） */
  readonly mustTribute: boolean;
  /** 还有哪些座位没选好贡牌 */
  readonly waitingTributes: readonly Seat[];
  /** 你要向谁进贡（进贡阶段才有） */
  readonly tributeTo: Seat | null;
  /** 你需要还贡给谁；不需要为 null */
  readonly mustReturnTo: Seat | null;
  /** 还有哪些座位没还贡 */
  readonly waitingReturns: readonly Seat[];
  /** 已经完成的还贡，和进贡一样公开 */
  readonly returned: readonly CardTransfer[];
  /** 当前这一步还剩多少毫秒（按主机生成视图时计算；不限时为 null） */
  readonly deadlineIn: number | null;
}

/** 观战位上的人 */
export interface WatcherView {
  readonly name: string;
  readonly avatar: AvatarId | null;
  readonly connected: boolean;
}

/** 只发给观战位上的人：全场手牌和本局全部出牌记录 */
export interface SpectateView {
  /** 按座位排列，已排好序 */
  readonly hands: readonly (readonly Card[])[];
  readonly history: readonly HistoryEntry[];
}

/** 发给某个玩家的视图：只包含他自己的手牌，其他人只有张数（观战位上的人另外能看到全场） */
export interface PlayerView {
  readonly code: string;
  readonly you: {
    readonly playerId: string;
    readonly name: string;
    readonly avatar: AvatarId | null;
    readonly seat: Seat | null;
    readonly isHost: boolean;
    /** 你坐在第几个观战位（0、1）；没有为 null */
    readonly watchSlot: number | null;
  };
  /** 两个观战位，空位为 null */
  readonly watchers: readonly (WatcherView | null)[];
  readonly spectate: SpectateView | null;
  readonly phase: RoomPhase;
  readonly roundNo: number;
  readonly seats: readonly SeatView[];
  readonly match: MatchState;
  readonly round: RoundView | null;
  readonly hand: readonly Card[];
  /** 你出完牌后、牌局还在进行时，可以看队友的手牌；其他时候为 null */
  readonly partnerHand: readonly Card[] | null;
  readonly lastResult: RoundSettlement | null;
  readonly settings: RoomSettings;
  /** 记牌器（房主开启、并且你入座了才有） */
  readonly counter: CardCounter | null;
  readonly log: readonly string[];
  /** 记录总条数（log 只保留最近几十条），客户端据此找出新增的记录 */
  readonly logSeq: number;
}

const PATTERN_TYPES: readonly PatternType[] = [
  'single', 'pair', 'triple', 'fullHouse', 'straight', 'tube', 'plate', 'bomb', 'straightFlush', 'jokerBomb',
];

const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard'];

const isSeat = (v: unknown): v is Seat => v === 0 || v === 1 || v === 2 || v === 3;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isPlayerId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);
export const isRoomCode = (v: unknown): v is string => typeof v === 'string' && /^\d{6}$/.test(v);

/** 校验来自网络的消息（不可信），不合法返回 null */
export function parseClientMessage(raw: unknown): ClientMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  switch (m.t) {
    case 'hello':
      if (!isPlayerId(m.playerId) || typeof m.name !== 'string' || !isRoomCode(m.code)) return null;
      // 头像不认识（例如旧版本或乱填）就当没选，不拒绝进房
      return { t: 'hello', playerId: m.playerId, name: m.name.slice(0, 32), code: m.code, ...(isAvatar(m.avatar) ? { avatar: m.avatar } : {}) };
    case 'create': {
      if (!isPlayerId(m.playerId) || typeof m.name !== 'string') return null;
      const msg: Extract<ClientMessage, { t: 'create' }> = { t: 'create', playerId: m.playerId, name: m.name.slice(0, 32) };
      if (isAvatar(m.avatar)) msg.avatar = m.avatar;
      if (m.turnSeconds !== undefined) {
        if (!isInt(m.turnSeconds) || m.turnSeconds < 0 || m.turnSeconds > 300) return null;
        msg.turnSeconds = m.turnSeconds;
      }
      if (m.botDelayMs !== undefined) {
        if (!isInt(m.botDelayMs) || m.botDelayMs < 0 || m.botDelayMs > 10_000) return null;
        msg.botDelayMs = m.botDelayMs;
      }
      return msg;
    }
    case 'ping':
      return { t: 'ping' };
    case 'sit':
      return isSeat(m.seat) ? { t: 'sit', seat: m.seat } : null;
    case 'stand':
      return { t: 'stand' };
    case 'ready':
      return typeof m.ready === 'boolean' ? { t: 'ready', ready: m.ready } : null;
    case 'setBot': {
      if (!isSeat(m.seat) || typeof m.bot !== 'boolean') return null;
      if (m.difficulty === undefined) return { t: 'setBot', seat: m.seat, bot: m.bot };
      return DIFFICULTIES.includes(m.difficulty as Difficulty)
        ? { t: 'setBot', seat: m.seat, bot: m.bot, difficulty: m.difficulty as Difficulty }
        : null;
    }
    case 'tribute':
      return isInt(m.cardId) ? { t: 'tribute', cardId: m.cardId } : null;
    case 'avatar':
      return isAvatar(m.avatar) ? { t: 'avatar', avatar: m.avatar } : null;
    case 'watch':
      return m.slot === 0 || m.slot === 1 ? { t: 'watch', slot: m.slot } : null;
    case 'unwatch':
      return { t: 'unwatch' };
    case 'start':
      return { t: 'start' };
    case 'settings': {
      const turnOk = m.turnSeconds === undefined || (isInt(m.turnSeconds) && m.turnSeconds >= 0 && m.turnSeconds <= 300);
      const counterOk = m.cardCounter === undefined || typeof m.cardCounter === 'boolean';
      const watchOk = m.allowWatch === undefined || typeof m.allowWatch === 'boolean';
      if (!turnOk || !counterOk || !watchOk) return null;
      if (m.turnSeconds === undefined && m.cardCounter === undefined && m.allowWatch === undefined) return null;
      const msg: { t: 'settings'; turnSeconds?: number; cardCounter?: boolean; allowWatch?: boolean } = { t: 'settings' };
      if (m.turnSeconds !== undefined) msg.turnSeconds = m.turnSeconds as number;
      if (m.cardCounter !== undefined) msg.cardCounter = m.cardCounter as boolean;
      if (m.allowWatch !== undefined) msg.allowWatch = m.allowWatch as boolean;
      return msg;
    }
    case 'play': {
      if (!Array.isArray(m.cardIds) || m.cardIds.length > 27 || !m.cardIds.every(isInt)) return null;
      if (m.choice === undefined) return { t: 'play', cardIds: m.cardIds };
      const c = m.choice as Record<string, unknown> | null;
      if (!c || !PATTERN_TYPES.includes(c.type as PatternType) || !isInt(c.rank)) return null;
      return { t: 'play', cardIds: m.cardIds, choice: { type: c.type as PatternType, rank: c.rank } };
    }
    case 'pass':
      return { t: 'pass' };
    case 'return':
      return isInt(m.cardId) ? { t: 'return', cardId: m.cardId } : null;
    default:
      return null;
  }
}
