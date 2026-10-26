import { cardValue, isWildcard, teamOf, type Card, type Seat } from '../cards';
import { bombTier, identify, isBomb, type Pattern, type PatternType } from '../patterns';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import { findBeatingPlays } from '../search';
import { returnCandidates } from '../tribute';
import type { RoundState } from './flow';

export type BotMove =
  | { readonly t: 'play'; readonly cardIds: number[]; readonly choice: { type: PatternType; rank: number } }
  | { readonly t: 'pass' };

const toMove = (p: Pattern): BotMove => ({
  t: 'play',
  cardIds: p.cards.map((c) => c.id),
  choice: { type: p.type, rank: p.rank },
});

/** 先出时：出最小的牌，有两张就出对子（尽量不动逢人配） */
function leadPattern(hand: readonly Card[], level: number, rules: RuleConfig): Pattern {
  const naturals = hand.filter((c) => !isWildcard(c, level, rules));
  const pool = naturals.length > 0 ? naturals : hand;
  const min = Math.min(...pool.map((c) => cardValue(c, level)));
  const lowest = pool.filter((c) => cardValue(c, level) === min);
  // 同一牌值的一张或两张一定能组成单张或对子
  return identify(lowest.slice(0, Math.min(2, lowest.length)), level, rules)[0];
}

/** 下家（对手）剩这么多张或更少时，机器人会顶掉队友的牌，不让下家接着出 */
export const BLOCK_NEXT_AT = 5;

/** 按出牌顺序的下一个还有牌的座位 */
function nextActive(round: RoundState, seat: Seat): Seat {
  for (let i = 1; i <= 3; i++) {
    const s = ((seat + i) % 4) as Seat;
    if (round.hands[s].length > 0) return s;
  }
  return seat;
}

/**
 * 简单策略：先出时出最小的单张或对子；跟牌时出能压过的最小牌型（炸弹留到最后），压不过就过。
 * 一般不压队友，除非下家是对手且快出完了：这时用最大的非炸弹顶住，不让他接着出。
 */
export function chooseBotMove(round: RoundState, seat: Seat, rules: RuleConfig = DEFAULT_RULES): BotMove {
  const hand = round.hands[seat];
  const table = round.table;
  if (!table) return toMove(leadPattern(hand, round.level, rules));

  const plays = findBeatingPlays(hand, table.pattern, round.level, rules);
  if (teamOf(table.seat) === teamOf(seat)) {
    const next = nextActive(round, seat);
    if (teamOf(next) === teamOf(seat) || round.hands[next].length > BLOCK_NEXT_AT) return { t: 'pass' };
    const blocks = plays.filter((p) => !isBomb(p)).sort((a, b) => b.rank - a.rank);
    return blocks.length > 0 ? toMove(blocks[0]) : { t: 'pass' };
  }
  if (plays.length === 0) return { t: 'pass' };
  const cost = (p: Pattern) => [isBomb(p) ? 1 : 0, bombTier(p, rules), p.rank, p.length];
  plays.sort((a, b) => {
    const ca = cost(a);
    const cb = cost(b);
    for (let i = 0; i < ca.length; i++) if (ca[i] !== cb[i]) return ca[i] - cb[i];
    return 0;
  });
  return toMove(plays[0]);
}

/** 还贡：还能还的牌里最小的一张 */
export function chooseBotReturn(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Card {
  const candidates = returnCandidates(hand, level, rules);
  return [...candidates].sort((a, b) => cardValue(a, level) - cardValue(b, level))[0];
}
