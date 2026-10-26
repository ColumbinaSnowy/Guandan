import type { Card } from './cards';
import { bombTier, identify, type Pattern } from './patterns';
import { DEFAULT_RULES, type RuleConfig } from './rules';

/**
 * 比较两手牌：a 大返回 1，一样大返回 0，a 小返回 -1；
 * 两手都不是炸弹且牌型或张数不同时无法比较，返回 null。
 */
export function comparePatterns(a: Pattern, b: Pattern, rules: RuleConfig = DEFAULT_RULES): number | null {
  const ta = bombTier(a, rules);
  const tb = bombTier(b, rules);
  if (ta > 0 || tb > 0) {
    if (ta !== tb) return ta > tb ? 1 : -1;
    return Math.sign(a.rank - b.rank);
  }
  if (a.type !== b.type || a.length !== b.length) return null;
  return Math.sign(a.rank - b.rank);
}

/** play 能否压过桌上的 table；table 为 null 表示自己首出，任何牌型都可以 */
export function canBeat(play: Pattern, table: Pattern | null, rules: RuleConfig = DEFAULT_RULES): boolean {
  if (!table) return true;
  const result = comparePatterns(play, table, rules);
  return result !== null && result > 0;
}

/** 玩家选中的这些牌，有哪些解释能压过桌上的牌（为空则不能出） */
export function playableInterpretations(
  cards: readonly Card[],
  table: Pattern | null,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): Pattern[] {
  return identify(cards, level, rules).filter((p) => canBeat(p, table, rules));
}
