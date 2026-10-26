import {
  ACE,
  BIG_JOKER,
  NATURAL_RANKS,
  SMALL_JOKER,
  isJoker,
  isWildcard,
  rankValue,
  type Card,
  type CardSuit,
  type Suit,
} from './cards';
import { DEFAULT_RULES, type RuleConfig } from './rules';

export type PatternType =
  | 'single' // 单张
  | 'pair' // 对子
  | 'triple' // 三张
  | 'fullHouse' // 三带二
  | 'straight' // 顺子（5 张）
  | 'tube' // 三连对
  | 'plate' // 钢板（两个连续三张）
  | 'bomb' // 4 张及以上同点数
  | 'straightFlush' // 同花顺
  | 'jokerBomb'; // 四个王

/** 一张逢人配被当成了什么牌 */
export interface Substitution {
  readonly cardId: number;
  readonly rank: number;
  readonly suit: Suit;
}

export interface Pattern {
  readonly type: PatternType;
  /**
   * 同牌型比较用的大小。
   * 单张 / 对子 / 三张 / 三带二（看三张）/ 炸弹：按级牌规则的牌值（级牌 15、小王 16、大王 17）。
   * 顺子 / 三连对 / 钢板 / 同花顺：最高一张的自然点数，A 当 1 时 A2345 记为 5。
   */
  readonly rank: number;
  readonly length: number;
  readonly cards: readonly Card[];
  /** 逢人配的替代方式；当作自己（红桃级牌）使用时不列出 */
  readonly substitutions: readonly Substitution[];
}

interface Face {
  readonly rank: number;
  readonly suit: CardSuit;
}

interface Shape {
  readonly type: PatternType;
  readonly rank: number;
}

export function isBomb(p: Pattern): boolean {
  return p.type === 'bomb' || p.type === 'straightFlush' || p.type === 'jokerBomb';
}

/** 炸弹档位：非炸弹 0；N 张炸弹为 N；同花顺夹在两档之间；天王炸无穷大 */
export function bombTier(p: Pattern, rules: RuleConfig = DEFAULT_RULES): number {
  switch (p.type) {
    case 'bomb':
      return p.length;
    case 'straightFlush':
      return rules.straightFlushAboveBombSize + 0.5;
    case 'jokerBomb':
      return Infinity;
    default:
      return 0;
  }
}

/** 强的在前 */
export function sortPatterns(patterns: readonly Pattern[], rules: RuleConfig = DEFAULT_RULES): Pattern[] {
  // Infinity - Infinity 为 NaN，会落到按 rank 比较
  return [...patterns].sort((a, b) => bombTier(b, rules) - bombTier(a, rules) || b.rank - a.rank);
}

/**
 * 若这些点数（互不相同）能连成一串，返回最高一张的点数，否则返回 null。
 * A 可以当 14，也可以（允许时）当 1，但不能 K-A-2 这样绕圈。
 */
export function sequenceTop(ranks: readonly number[], aceLow: boolean): number | null {
  const topOf = (values: readonly number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.every((v, i) => v === sorted[0] + i) ? sorted[sorted.length - 1] : null;
  };
  const high = topOf(ranks);
  if (high !== null) return high;
  if (aceLow && ranks.includes(ACE)) return topOf(ranks.map((r) => (r === ACE ? 1 : r)));
  return null;
}

/** 判断一组已经确定了点数和花色的牌是什么牌型 */
function classify(faces: readonly Face[], level: number, rules: RuleConfig): Shape | null {
  const n = faces.length;
  const counts = new Map<number, number>();
  for (const f of faces) counts.set(f.rank, (counts.get(f.rank) ?? 0) + 1);
  const small = counts.get(SMALL_JOKER) ?? 0;
  const big = counts.get(BIG_JOKER) ?? 0;

  if (n === 4 && small === 2 && big === 2) return { type: 'jokerBomb', rank: BIG_JOKER };

  if (counts.size === 1) {
    const rank = faces[0].rank;
    const value = rankValue(rank, level);
    if (n === 1) return { type: 'single', rank: value };
    if (n === 2) return { type: 'pair', rank: value };
    if (n === 3) return { type: 'triple', rank: value };
    return rank < SMALL_JOKER ? { type: 'bomb', rank: value } : null;
  }

  if (n === 5 && counts.size === 2) {
    const entries = [...counts];
    const triple = entries.find(([, c]) => c === 3);
    const pair = entries.find(([, c]) => c === 2);
    if (!triple || !pair || triple[0] >= SMALL_JOKER) return null;
    if (pair[0] >= SMALL_JOKER && !rules.fullHouseJokerPair) return null;
    return { type: 'fullHouse', rank: rankValue(triple[0], level) };
  }

  // 剩下的都是连牌，王不能参与
  if (small + big > 0) return null;
  const ranks = [...counts.keys()];
  const sizes = [...counts.values()];

  if (n === 5 && counts.size === 5) {
    const top = sequenceTop(ranks, rules.aceLowInSequences);
    if (top === null) return null;
    const flush = faces.every((f) => f.suit === faces[0].suit);
    return { type: flush ? 'straightFlush' : 'straight', rank: top };
  }

  if (n === 6) {
    const type = counts.size === 3 && sizes.every((c) => c === 2) ? 'tube'
      : counts.size === 2 && sizes.every((c) => c === 3) ? 'plate'
      : null;
    const top = type && sequenceTop(ranks, rules.aceLowInSequences);
    return type && top !== null ? { type, rank: top } : null;
  }

  return null;
}

/**
 * 识别一手牌的所有可能牌型（逢人配可能让同一手牌有多种解释），强的在前。
 * 同一牌型同一大小只返回一种解释。不成牌型时返回空数组。
 */
export function identify(cards: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Pattern[] {
  if (cards.length === 0) return [];
  const wilds = cards.filter((c) => isWildcard(c, level, rules));
  const naturals = cards.filter((c) => !wilds.includes(c));
  const naturalFaces: Face[] = naturals.map((c) => ({ rank: c.rank, suit: c.suit }));

  const build = (shape: Shape, substitutions: Substitution[]): Pattern => ({
    ...shape,
    length: cards.length,
    cards,
    substitutions,
  });

  // 没有逢人配，或者除了王以外全是逢人配（例如单出、对出红桃级牌）：逢人配就当它本身
  if (wilds.length === 0 || naturals.every(isJoker)) {
    const shape = classify(cards.map((c) => ({ rank: c.rank, suit: c.suit })), level, rules);
    return shape ? [build(shape, [])] : [];
  }

  // 花色只影响同花顺：其余牌同花时逢人配取这个花色，否则保持红桃
  const suits = new Set(naturals.filter((c) => !isJoker(c)).map((c) => c.suit as Suit));
  const wildSuit: Suit = suits.size === 1 ? [...suits][0] : 'H';
  // 先试当作级牌本身，这样能不替代时就不记替代
  const rankOptions = [level, ...NATURAL_RANKS.filter((r) => r !== level)];

  const found = new Map<string, Pattern>();
  const assign = (subs: Face[]): void => {
    if (subs.length === wilds.length) {
      const shape = classify([...naturalFaces, ...subs], level, rules);
      if (!shape) return;
      const key = `${shape.type}:${shape.rank}`;
      if (found.has(key)) return;
      // 当成级牌本身不算替代；只有同花顺里花色才有意义
      const substitutions = wilds
        .map((w, i) => ({ cardId: w.id, rank: subs[i].rank, suit: subs[i].suit as Suit }))
        .filter((s) => !(s.rank === level && (s.suit === 'H' || shape.type !== 'straightFlush')));
      found.set(key, build(shape, substitutions));
      return;
    }
    for (const rank of rankOptions) assign([...subs, { rank, suit: wildSuit }]);
  };
  assign([]);

  return sortPatterns([...found.values()], rules);
}
