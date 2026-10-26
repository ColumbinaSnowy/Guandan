import type { Card, Seat } from '../cards';
import type { PatternType } from '../patterns';
import type { MatchState, RoundSettlement } from '../round';
import type { CardTransfer } from '../tribute';
import type { RoundState, SeatAction, TablePlay } from './flow';

/** 客户端 → 主机 */
export type ClientMessage =
  | { t: 'hello'; playerId: string; name: string }
  | { t: 'ping' }
  | { t: 'sit'; seat: Seat }
  | { t: 'stand' }
  | { t: 'ready'; ready: boolean }
  | { t: 'setBot'; seat: Seat; bot: boolean }
  | { t: 'play'; cardIds: number[]; choice?: { type: PatternType; rank: number } }
  | { t: 'pass' }
  | { t: 'return'; cardId: number };

/** 主机 → 客户端 */
export type HostMessage =
  | { t: 'welcome'; playerId: string }
  | { t: 'state'; view: PlayerView }
  | { t: 'error'; message: string }
  | { t: 'ping' };

export type RoomPhase = 'lobby' | 'playing' | 'roundOver' | 'matchOver';

export interface SeatView {
  readonly seat: Seat;
  readonly kind: 'empty' | 'human' | 'bot';
  readonly name: string;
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
  /** 你需要还贡给谁；不需要为 null */
  readonly mustReturnTo: Seat | null;
  /** 还有哪些座位没还贡 */
  readonly waitingReturns: readonly Seat[];
}

/** 发给某个玩家的视图：只包含他自己的手牌，其他人只有张数 */
export interface PlayerView {
  readonly code: string;
  readonly you: { readonly playerId: string; readonly name: string; readonly seat: Seat | null; readonly isHost: boolean };
  readonly phase: RoomPhase;
  readonly roundNo: number;
  readonly seats: readonly SeatView[];
  readonly match: MatchState;
  readonly round: RoundView | null;
  readonly hand: readonly Card[];
  readonly lastResult: RoundSettlement | null;
  readonly log: readonly string[];
}

const PATTERN_TYPES: readonly PatternType[] = [
  'single', 'pair', 'triple', 'fullHouse', 'straight', 'tube', 'plate', 'bomb', 'straightFlush', 'jokerBomb',
];

const isSeat = (v: unknown): v is Seat => v === 0 || v === 1 || v === 2 || v === 3;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** 校验来自网络的消息（不可信），不合法返回 null */
export function parseClientMessage(raw: unknown): ClientMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  switch (m.t) {
    case 'hello':
      return typeof m.playerId === 'string' && m.playerId.length > 0 && m.playerId.length <= 64 && typeof m.name === 'string'
        ? { t: 'hello', playerId: m.playerId, name: m.name.slice(0, 32) }
        : null;
    case 'ping':
      return { t: 'ping' };
    case 'sit':
      return isSeat(m.seat) ? { t: 'sit', seat: m.seat } : null;
    case 'stand':
      return { t: 'stand' };
    case 'ready':
      return typeof m.ready === 'boolean' ? { t: 'ready', ready: m.ready } : null;
    case 'setBot':
      return isSeat(m.seat) && typeof m.bot === 'boolean' ? { t: 'setBot', seat: m.seat, bot: m.bot } : null;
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
