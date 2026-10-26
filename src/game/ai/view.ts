import type { Card, Seat } from '../../cards';
import { DEFAULT_RULES, type RuleConfig } from '../../rules';
import type { HistoryEntry, RoundState, TablePlay } from '../flow';

/**
 * 机器人能看到的全部信息：自己的手牌、所有人出过的牌（公开记录）、每人剩余张数、当前级牌。
 * 策略函数只接收这个对象，拿不到其他人的手牌。
 */
export interface BotView {
  readonly seat: Seat;
  readonly level: number;
  readonly rules: RuleConfig;
  readonly hand: readonly Card[];
  readonly table: TablePlay | null;
  /** 每个座位剩余张数 */
  readonly counts: readonly number[];
  readonly finishOrder: readonly Seat[];
  readonly history: readonly HistoryEntry[];
}

export function botViewOf(round: RoundState, seat: Seat, rules: RuleConfig = DEFAULT_RULES): BotView {
  return {
    seat,
    level: round.level,
    rules,
    hand: round.hands[seat],
    table: round.table,
    counts: round.hands.map((h) => h.length),
    finishOrder: round.finishOrder,
    history: round.history,
  };
}
