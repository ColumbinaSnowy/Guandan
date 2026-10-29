/**
 * 记牌：只用公开信息（出牌记录）和自己的手牌推算。
 */
import { BIG_JOKER, LEVEL_VALUE, NATURAL_RANKS, SMALL_JOKER, isWildcard, rankValue, teamOf, type Card, type Seat } from '../../cards';
import { isBomb, type Pattern, type PatternType } from '../../patterns';
import type { BotView } from './view';

/** 某个座位在对手出某种牌型时没有接（过牌）：记下他没接的最小的那手，说明他大概率没有更大的同类牌 */
export type Declined = Map<string, number>;

const declineKey = (type: PatternType, length: number) => `${type}:${length}`;

export interface Memory {
  /** 每个座位没接过的牌型 */
  readonly declined: readonly Declined[];
  /** 还没见过的牌（不在自己手里、也没被打出来）：按点数统计，逢人配和王单独统计 */
  readonly unseen: {
    readonly naturals: ReadonlyMap<number, number>;
    readonly wilds: number;
    readonly smallJokers: number;
    readonly bigJokers: number;
  };
}

export function buildMemory(view: BotView): Memory {
  const declined: Declined[] = [new Map(), new Map(), new Map(), new Map()];
  const played: Card[] = [];
  for (const h of view.history) {
    if (h.pattern) {
      played.push(...h.pattern.cards);
      continue;
    }
    // 只有对手出的牌没接才说明问题；队友的牌不接是正常的
    const against = h.against;
    if (!against || teamOf(against.seat) === teamOf(h.seat) || isBomb(against.pattern)) continue;
    const key = declineKey(against.pattern.type, against.pattern.length);
    const prev = declined[h.seat].get(key);
    if (prev === undefined || against.pattern.rank < prev) declined[h.seat].set(key, against.pattern.rank);
  }

  const { level, rules } = view;
  const known = [...view.hand, ...played];
  const naturals = new Map<number, number>();
  for (const r of NATURAL_RANKS) naturals.set(r, r === level && rules.wildcards ? 6 : 8);
  let wilds = rules.wildcards ? 2 : 0;
  let smallJokers = 2;
  let bigJokers = 2;
  for (const c of known) {
    if (c.rank === SMALL_JOKER) smallJokers--;
    else if (c.rank === BIG_JOKER) bigJokers--;
    else if (isWildcard(c, level, rules)) wilds--;
    else naturals.set(c.rank, (naturals.get(c.rank) ?? 0) - 1);
  }
  return { declined, unseen: { naturals, wilds, smallJokers, bigJokers } };
}

/** seat 大概率接不住这手牌（他曾经没接过同类型、不比它大的牌） */
export function likelyCannotBeat(memory: Memory, seat: Seat, p: Pattern): boolean {
  const limit = memory.declined[seat].get(declineKey(p.type, p.length));
  return limit !== undefined && p.rank >= limit;
}

/** 没见过的自然牌里能直接组成的炸弹（不算逢人配，只看比较确定的） */
function possibleBombs(memory: Memory, level: number): { size: number; value: number }[] {
  const { naturals, smallJokers, bigJokers } = memory.unseen;
  const out: { size: number; value: number }[] = [];
  for (const [rank, n] of naturals) if (n >= 4) out.push({ size: n, value: rankValue(rank, level) });
  if (smallJokers === 2 && bigJokers === 2) out.push({ size: Infinity, value: Infinity });
  return out;
}

/**
 * 没见过的牌里，有没有可能凑出正好 size 张的炸弹（四王算 4 张；逢人配可以补）。
 * 用来判断「对手剩 4 张，是不是一个炸弹」：没可能的话，他至少还要出两手。
 */
export function couldBeBombOf(memory: Memory, size: number): boolean {
  const { naturals, wilds, smallJokers, bigJokers } = memory.unseen;
  if (size === 4 && smallJokers === 2 && bigJokers === 2) return true;
  for (const n of naturals.values()) if (n >= 1 && n + wilds >= size) return true;
  return false;
}

/** 别人有没有可能用更大的炸弹反压我这个炸弹 */
export function couldBeOverBombed(memory: Memory, p: Pattern, level: number, straightFlushTier: number): boolean {
  if (p.type === 'jokerBomb') return false;
  const tier = p.type === 'bomb' ? p.length : straightFlushTier + 0.5;
  return possibleBombs(memory, level).some((b) => b.size > tier || (b.size === tier && b.value > p.rank));
}

/**
 * 没见过的牌（在别人手里）有没有可能用同类型的牌压过这手牌（不考虑炸弹）。
 * 只是推算：顺子类牌型除非是最大的（到 A），都当作可能被压。
 */
export function couldBeBeaten(memory: Memory, p: Pattern, level: number, straightFlushTier: number): boolean {
  const { naturals, wilds, smallJokers, bigJokers } = memory.unseen;
  if (p.type === 'jokerBomb') return false;
  if (p.type === 'bomb' || p.type === 'straightFlush') return couldBeOverBombed(memory, p, level, straightFlushTier);
  // 同牌型更大的
  const higher = (need: number) => {
    // 逢人配要和至少一张自然牌一起用；单独的逢人配就是一张级牌
    for (const [rank, n] of naturals) {
      if (rankValue(rank, level) > p.rank && (n >= need || (n >= 1 && n + wilds >= need))) return true;
    }
    if (wilds >= need && LEVEL_VALUE > p.rank) return true;
    if (need <= 2 && SMALL_JOKER > p.rank && smallJokers >= need) return true;
    if (need <= 2 && BIG_JOKER > p.rank && bigJokers >= need) return true;
    return false;
  };
  switch (p.type) {
    case 'single':
      return higher(1);
    case 'pair':
      return higher(2);
    case 'triple':
    case 'fullHouse':
      return higher(3);
    default:
      return p.rank < 14;
  }
}
