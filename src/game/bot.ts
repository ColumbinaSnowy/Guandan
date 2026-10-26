import { cardValue, isWildcard, teamOf, type Card, type Seat } from '../cards';
import { bombTier, identify, isBomb, type Pattern, type PatternType } from '../patterns';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import { findBeatingPlays } from '../search';
import { returnCandidates } from '../tribute';
import { botViewOf, type BotView } from './ai/view';
import type { RoundState } from './flow';

export type BotMove =
  | { readonly t: 'play'; readonly cardIds: number[]; readonly choice: { type: PatternType; rank: number } }
  | { readonly t: 'pass' };

/** 机器人的一步决策和理由（开发模式下打印到控制台） */
export interface BotDecision {
  readonly move: BotMove;
  readonly reason: string;
}

export const toMove = (p: Pattern): BotMove => ({
  t: 'play',
  cardIds: p.cards.map((c) => c.id),
  choice: { type: p.type, rank: p.rank },
});

export const PASS: BotMove = { t: 'pass' };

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
export function nextActiveSeat(counts: readonly number[], seat: Seat): Seat {
  for (let i = 1; i <= 3; i++) {
    const s = ((seat + i) % 4) as Seat;
    if (counts[s] > 0) return s;
  }
  return seat;
}

/**
 * 简单难度：先出时出最小的单张或对子；跟牌时出能压过的最小牌型（炸弹留到最后），压不过就过。
 * 一般不压队友，除非下家是对手且快出完了：这时用最大的非炸弹顶住，不让他接着出。
 */
export function easyDecision(view: BotView): BotDecision {
  const { hand, table, level, rules, seat } = view;
  if (!table) return { move: toMove(leadPattern(hand, level, rules)), reason: '先出最小的单张或对子' };

  const plays = findBeatingPlays(hand, table.pattern, level, rules);
  if (teamOf(table.seat) === teamOf(seat)) {
    const next = nextActiveSeat(view.counts, seat);
    if (teamOf(next) === teamOf(seat) || view.counts[next] > BLOCK_NEXT_AT) return { move: PASS, reason: '队友最大，过牌' };
    const blocks = plays.filter((p) => !isBomb(p)).sort((a, b) => b.rank - a.rank);
    return blocks.length > 0
      ? { move: toMove(blocks[0]), reason: '下家快出完了，顶掉队友的牌' }
      : { move: PASS, reason: '队友最大，过牌' };
  }
  if (plays.length === 0) return { move: PASS, reason: '压不过' };
  plays.sort((a, b) => comparePlayCost(a, b, level, rules));
  return { move: toMove(plays[0]), reason: '出能压过的最小牌' };
}

/** 简单难度的出牌（兼容旧接口） */
export function chooseBotMove(round: RoundState, seat: Seat, rules: RuleConfig = DEFAULT_RULES): BotMove {
  return easyDecision(botViewOf(round, seat, rules)).move;
}

/** 最小的单张（尽量不用逢人配），用于先出时超时自动出牌 */
export function smallestSingle(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): BotMove {
  const naturals = hand.filter((c) => !isWildcard(c, level, rules));
  const pool = naturals.length > 0 ? naturals : hand;
  const card = pool.reduce((a, b) => (cardValue(b, level) < cardValue(a, level) ? b : a));
  return toMove(identify([card], level, rules)[0]);
}

/**
 * 出法的「代价」排序，从小到大（机器人和「提示」共用）：
 * 先非炸弹 → 炸弹档位低的 → 少用逢人配 → 用到的最大牌值小的 → 牌型大小 → 张数。
 * 「最大牌值」让 AAA222 这种用掉级牌的钢板排在小单张后面，而不是按钢板自身大小（2）排在最前。
 */
export function comparePlayCost(a: Pattern, b: Pattern, level: number, rules: RuleConfig = DEFAULT_RULES): number {
  const cost = (p: Pattern) => [
    isBomb(p) ? 1 : 0,
    bombTier(p, rules),
    p.cards.filter((c) => isWildcard(c, level, rules)).length,
    Math.max(...p.cards.map((c) => cardValue(c, level))),
    p.rank,
    p.length,
  ];
  const ca = cost(a);
  const cb = cost(b);
  for (let i = 0; i < ca.length; i++) if (ca[i] !== cb[i]) return ca[i] - cb[i];
  return 0;
}

/** 还贡：还能还的牌里最小的一张 */
export function chooseBotReturn(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Card {
  const candidates = returnCandidates(hand, level, rules);
  return [...candidates].sort((a, b) => cardValue(a, level) - cardValue(b, level))[0];
}
