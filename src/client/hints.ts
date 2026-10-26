/**
 * 手牌提示（纯函数，界面层显示）。
 */
import { ACE, SUITS, isWildcard, type Card, type Suit } from '../cards';
import { DEFAULT_RULES, type RuleConfig } from '../rules';

/**
 * 手里能组成同花顺的花色（按 ♠ ♥ ♣ ♦ 的顺序）。
 * 红桃级牌（逢人配）可以补同花顺里缺的牌；A 可以当 1（A2345）也可以当 14（10JQKA）。
 */
export function straightFlushSuits(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Suit[] {
  const wilds = hand.filter((c) => isWildcard(c, level, rules)).length;
  return SUITS.filter((suit) => {
    const ranks = new Set(hand.filter((c) => c.suit === suit && !isWildcard(c, level, rules)).map((c) => c.rank));
    for (let start = rules.aceLowInSequences ? 1 : 2; start + 4 <= ACE; start++) {
      let missing = 0;
      for (let r = start; r < start + 5; r++) if (!ranks.has(r === 1 ? ACE : r)) missing++;
      // 至少要有一张这个花色的自然牌，不能全靠逢人配
      if (missing <= wilds && missing < 5) return true;
    }
    return false;
  });
}
