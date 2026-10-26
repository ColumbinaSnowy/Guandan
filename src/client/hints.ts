/**
 * 手牌提示（纯函数，界面层显示）。
 */
import { ACE, BIG_JOKER, SMALL_JOKER, SUITS, isWildcard, type Card, type Suit } from '../cards';
import { DEFAULT_RULES, type RuleConfig } from '../rules';

/** 记牌器：外面（别人手里）还剩几张大王、小王、级牌、逢人配 */
export interface CardCounter {
  readonly bigJoker: number;
  readonly smallJoker: number;
  /** 非红桃的级牌（关闭逢人配时包括红桃级牌） */
  readonly level: number;
  /** 红桃级牌（逢人配）；关闭逢人配时为 0 */
  readonly wild: number;
}

/**
 * 记牌器：一张牌不在自己手里、也还没被打出来，就算在外面。
 * 只用自己的手牌和公开打出的牌，不需要知道别人的手牌。
 */
export function countOutside(
  hand: readonly Card[],
  played: readonly Card[],
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): CardCounter {
  const seen = [...hand, ...played];
  const count = (pred: (c: Card) => boolean) => seen.filter(pred).length;
  const wildTotal = rules.wildcards ? 2 : 0;
  return {
    bigJoker: 2 - count((c) => c.rank === BIG_JOKER),
    smallJoker: 2 - count((c) => c.rank === SMALL_JOKER),
    level: 8 - wildTotal - count((c) => c.rank === level && !isWildcard(c, level, rules)),
    wild: wildTotal - count((c) => isWildcard(c, level, rules)),
  };
}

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
