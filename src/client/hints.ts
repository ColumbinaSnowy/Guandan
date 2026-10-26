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
 * 手里某个花色能组成的所有同花顺，每种给出一组具体的牌。
 * 红桃级牌（逢人配）可以补缺的牌；A 可以当 1（A2345）也可以当 14（10JQKA）。
 * 排序：少用逢人配的在前，同样多时大的在前。同一张牌有两张时优先用没锁定的（avoid 里的尽量不用）。
 */
export function straightFlushOptions(
  hand: readonly Card[],
  suit: Suit,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
  avoid: ReadonlySet<number> = new Set(),
): Card[][] {
  const wilds = hand.filter((c) => isWildcard(c, level, rules));
  const pool = hand.filter((c) => c.suit === suit && !isWildcard(c, level, rules));
  const pick = (rank: number) =>
    pool.find((c) => c.rank === rank && !avoid.has(c.id)) ?? pool.find((c) => c.rank === rank);
  const options: { cards: Card[]; wilds: number; top: number }[] = [];
  for (let start = rules.aceLowInSequences ? 1 : 2; start + 4 <= ACE; start++) {
    const cards: Card[] = [];
    let missing = 0;
    for (let r = start; r < start + 5; r++) {
      const card = pick(r === 1 ? ACE : r);
      if (card) cards.push(card);
      else missing++;
    }
    // 至少要有一张这个花色的自然牌，不能全靠逢人配
    if (missing > wilds.length || missing === 5) continue;
    options.push({ cards: [...cards, ...wilds.slice(0, missing)], wilds: missing, top: start + 4 });
  }
  return options.sort((a, b) => a.wilds - b.wilds || b.top - a.top).map((o) => o.cards);
}

/**
 * 手里能组成同花顺的花色（按 ♠ ♥ ♣ ♦ 的顺序）。
 */
export function straightFlushSuits(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Suit[] {
  return SUITS.filter((suit) => straightFlushOptions(hand, suit, level, rules).length > 0);
}
