import {
  ACE,
  BIG_JOKER,
  NATURAL_RANKS,
  SMALL_JOKER,
  SUITS,
  isWildcard,
  type Card,
  type CardSuit,
  type Suit,
} from './cards';
import { canBeat } from './compare';
import { identify, sortPatterns, type Pattern } from './patterns';
import { DEFAULT_RULES, type RuleConfig } from './rules';

const sequenceCache = new Map<string, number[][]>();

/** 所有长度为 len 的连续点数组合（A 当 1 时用 14 表示）；结果固定，算一次就记下来 */
function sequences(len: number, rules: RuleConfig): number[][] {
  const key = `${len}:${rules.aceLowInSequences}`;
  let out = sequenceCache.get(key);
  if (!out) sequenceCache.set(key, (out = buildSequences(len, rules)));
  return out;
}

function buildSequences(len: number, rules: RuleConfig): number[][] {
  const out: number[][] = [];
  for (let start = rules.aceLowInSequences ? 1 : 2; start + len - 1 <= ACE; start++) {
    out.push(Array.from({ length: len }, (_, i) => (start + i === 1 ? ACE : start + i)));
  }
  return out;
}

/**
 * 列出一手牌里能出的所有牌型，每种「牌型 + 大小 + 张数」只给一种出法（三带二尽量不拆炸弹，尽量少用逢人配），强的在前。
 * 用来做提示、判断能不能管上，以及托管 / 机器人。
 */
export function enumeratePlays(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Pattern[] {
  // 机器人推演时同一手牌会被问很多遍（比如过牌后下一轮手牌没变）：按「牌的顺序 + 级牌」记下结果。
  // 结果只和手牌（含顺序）、级牌、规则有关；返回副本，调用方改了也不影响缓存
  let byRules = playCache.get(rules);
  if (!byRules) playCache.set(rules, (byRules = new Map()));
  // 键里带上花色和点数：手写的牌（测试、界面）编号不一定唯一
  const key = `${level}:${hand.map((c) => `${c.id}${c.suit}${c.rank}`).join(',')}`;
  let plays = byRules.get(key);
  if (!plays) {
    if (byRules.size >= PLAY_CACHE_SIZE) byRules.clear();
    byRules.set(key, (plays = computePlays(hand, level, rules)));
  }
  return [...plays];
}

const PLAY_CACHE_SIZE = 5000;
const playCache = new WeakMap<RuleConfig, Map<string, readonly Pattern[]>>();

function computePlays(hand: readonly Card[], level: number, rules: RuleConfig): Pattern[] {
  const wilds = hand.filter((c) => isWildcard(c, level, rules));
  const byRank = new Map<number, Card[]>();
  for (const c of hand) {
    if (wilds.includes(c)) continue;
    byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c]);
  }
  const own = (rank: number, suit?: Suit) => (byRank.get(rank) ?? []).filter((c) => !suit || c.suit === suit);

  // 每项 [点数, 张数]：先用自然牌，不够的用逢人配补
  const fill = (reqs: ReadonlyArray<readonly [number, number]>, suit?: Suit): Card[] | null => {
    const picked: Card[] = [];
    let missing = 0;
    for (const [rank, count] of reqs) {
      const take = own(rank, suit).slice(0, count);
      picked.push(...take);
      missing += count - take.length;
    }
    return missing <= wilds.length ? [...picked, ...wilds.slice(0, missing)] : null;
  };

  // 普通顺子尽量混用花色，避免凑成同花顺
  const pickStraight = (ranks: readonly number[]): Card[] | null => {
    const picked: Card[] = [];
    let missing = 0;
    let firstSuit: CardSuit | undefined;
    for (const rank of ranks) {
      const pool = own(rank);
      if (pool.length === 0) {
        missing++;
        continue;
      }
      const card = pool.find((c) => firstSuit !== undefined && c.suit !== firstSuit) ?? pool[0];
      if (firstSuit === undefined) firstSuit = card.suit;
      picked.push(card);
    }
    return missing <= wilds.length ? [...picked, ...wilds.slice(0, missing)] : null;
  };

  const candidates: Card[][] = [];
  const push = (set: Card[] | null) => {
    if (set) candidates.push(set);
  };

  for (const cards of byRank.values()) push([cards[0]]);
  if (wilds.length > 0) push([wilds[0]]);

  // 对子、三张、炸弹
  for (const rank of NATURAL_RANKS) {
    if (own(rank).length === 0 && rank !== level) continue;
    for (let size = 2; size <= own(rank).length + wilds.length; size++) push(fill([[rank, size]]));
  }
  for (const joker of [SMALL_JOKER, BIG_JOKER]) if (own(joker).length >= 2) push(own(joker).slice(0, 2));
  if (own(SMALL_JOKER).length === 2 && own(BIG_JOKER).length === 2) push([...own(SMALL_JOKER), ...own(BIG_JOKER)]);

  // 三带二
  const pairRanks = rules.fullHouseJokerPair ? [...NATURAL_RANKS, SMALL_JOKER, BIG_JOKER] : NATURAL_RANKS;
  for (const t of NATURAL_RANKS) {
    for (const p of pairRanks) {
      if (p === t) continue;
      if (p >= SMALL_JOKER) {
        const triple = fill([[t, 3]]);
        if (triple && own(p).length >= 2) push([...triple, ...own(p).slice(0, 2)]);
      } else {
        push(fill([[t, 3], [p, 2]]));
      }
    }
  }

  // 顺子、同花顺、三连对、钢板
  for (const ranks of sequences(5, rules)) {
    push(pickStraight(ranks));
    for (const suit of SUITS) push(fill(ranks.map((r) => [r, 1] as const), suit));
  }
  for (const ranks of sequences(3, rules)) push(fill(ranks.map((r) => [r, 2] as const)));
  for (const ranks of sequences(2, rules)) push(fill(ranks.map((r) => [r, 3] as const)));

  const wildCount = (p: Pattern) => p.cards.filter((c) => isWildcard(c, level, rules)).length;
  // 三带二不拆炸弹（用户要求）：例如有 3333、999、AA 时出 999AA，不出 99933；
  // 只有 3333、999、K 时也不出 99933：反正要用掉这几张 3，直接炸更稳，剩下的牌也更好。
  // 拆炸弹指用了 4 张及以上同点数里的一部分，或四个王里的一部分
  const jokerBomb = own(SMALL_JOKER).length === 2 && own(BIG_JOKER).length === 2;
  const splitsBomb = (p: Pattern) =>
    p.type === 'fullHouse' &&
    p.cards.some((c) => !isWildcard(c, level, rules) && (c.rank >= SMALL_JOKER ? jokerBomb : own(c.rank).length >= 4));
  const best = new Map<string, Pattern>();
  for (const set of candidates) {
    for (const p of identify(set, level, rules)) {
      if (splitsBomb(p)) continue;
      const key = `${p.type}:${p.rank}:${p.length}`;
      const prev = best.get(key);
      if (!prev || wildCount(p) < wildCount(prev)) best.set(key, p);
    }
  }
  return sortPatterns([...best.values()], rules);
}

/** 手牌里所有能压过桌上牌的出法 */
export function findBeatingPlays(
  hand: readonly Card[],
  table: Pattern | null,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): Pattern[] {
  return enumeratePlays(hand, level, rules).filter((p) => canBeat(p, table, rules));
}

/** 手牌能否压过桌上的牌（不能则只能过） */
export function hasBeatingPlay(
  hand: readonly Card[],
  table: Pattern | null,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): boolean {
  return findBeatingPlays(hand, table, level, rules).length > 0;
}
