/**
 * 手牌规划：把手牌拆成「手数」最少的组合（炸弹、同花顺、顺子、三连对、钢板、三带二、对子、单张）。
 * 规则：
 * - 4 张及以上同点数的牌整体当炸弹，不拆；四个王当天王炸
 * - 同花顺可选：用与不用都算一遍，取手数少的
 * - 连牌（顺子、三连对、钢板）用深度搜索枚举，红桃级牌可以补连牌里缺的牌
 * - 剩下的牌按单张、对子、三张统计，三张带最小的对子；多余的红桃级牌优先和最小的单张配成对子
 * 手数相同时单张少的方案更好。
 */
import { ACE, BIG_JOKER, SMALL_JOKER, SUITS, isWildcard, rankValue, type Card, type Suit } from '../../cards';
import { identify, type Pattern, type PatternType } from '../../patterns';
import { DEFAULT_RULES, type RuleConfig } from '../../rules';

export interface HandPlan {
  /** 规划出的每一手牌 */
  readonly patterns: readonly Pattern[];
  readonly hands: number;
}

/** 规划里的一组：用到的自然牌点数（可重复）+ 用了几张红桃级牌 */
interface Spec {
  readonly type: PatternType;
  readonly ranks: readonly number[];
  readonly wilds: number;
  readonly suit?: Suit;
}

interface SearchResult {
  readonly hands: number;
  readonly singles: number;
  readonly specs: readonly Spec[];
}

interface SeqSpec {
  readonly type: 'straight' | 'tube' | 'plate';
  readonly ranks: readonly number[];
  readonly need: number;
}

const STRUCTURE_TYPES = new Set<PatternType>(['bomb', 'straightFlush', 'jokerBomb', 'straight']);

/** 炸弹、同花顺、顺子：规划时尽量不拆 */
export const isStructure = (type: PatternType): boolean => STRUCTURE_TYPES.has(type);

const seqCache = new Map<boolean, SeqSpec[]>();

function sequenceSpecs(aceLow: boolean): SeqSpec[] {
  const cached = seqCache.get(aceLow);
  if (cached) return cached;
  const out: SeqSpec[] = [];
  const shapes: [SeqSpec['type'], number, number][] = [
    ['straight', 5, 1],
    ['tube', 3, 2],
    ['plate', 2, 3],
  ];
  for (const [type, len, need] of shapes) {
    for (let start = aceLow ? 1 : 2; start + len - 1 <= ACE; start++) {
      out.push({ type, need, ranks: Array.from({ length: len }, (_, i) => (start + i === 1 ? ACE : start + i)) });
    }
  }
  seqCache.set(aceLow, out);
  return out;
}

const handsOf = (singles: number, pairs: number, triples: number, carriers: number) =>
  triples + pairs + singles - Math.min(triples, carriers);

/** 不用连牌时的拆法：单张、对子、三张（带对子），红桃级牌补到最省手数的地方 */
function baseline(c: readonly number[], w: number, level: number): SearchResult {
  const byValue = (a: number, b: number) => rankValue(a, level) - rankValue(b, level);
  const singles: number[] = [];
  const pairs: number[] = [];
  const triples: number[] = [];
  for (let r = 2; r <= BIG_JOKER; r++) {
    if (c[r] === 1) singles.push(r);
    else if (c[r] === 2) pairs.push(r);
    else if (c[r] === 3) triples.push(r);
  }
  singles.sort(byValue);
  pairs.sort(byValue);
  triples.sort(byValue);
  const wildOn = new Map<number, number>();
  let wilds = w;
  const isCarrier = (r: number) => r < SMALL_JOKER;
  while (wilds > 0) {
    const carriers = pairs.filter(isCarrier).length;
    const now = handsOf(singles.length, pairs.length, triples.length, carriers);
    // 和最小的单张配成对子
    const si = singles.findIndex((r) => r < SMALL_JOKER);
    if (si >= 0) {
      const [r] = singles.splice(si, 1);
      pairs.push(r);
      pairs.sort(byValue);
      wildOn.set(r, 1);
      wilds--;
      continue;
    }
    // 把对子补成三张，能少一手才补
    const pi = pairs.findIndex((r) => isCarrier(r) && !wildOn.has(r));
    if (pi >= 0 && handsOf(singles.length, pairs.length - 1, triples.length + 1, carriers - 1) < now) {
      const [r] = pairs.splice(pi, 1);
      triples.push(r);
      triples.sort(byValue);
      wildOn.set(r, 1);
      wilds--;
      continue;
    }
    break;
  }

  const specs: Spec[] = [];
  const natural = (r: number, total: number) => {
    const wildUsed = wildOn.get(r) ?? 0;
    return { ranks: Array<number>(total - wildUsed).fill(r), wilds: wildUsed };
  };
  // 三张带最小的对子（王对子不拿来带）
  const carriers = pairs.filter(isCarrier);
  const fh = Math.min(triples.length, carriers.length);
  const usedPairs = new Set(carriers.slice(0, fh));
  triples.forEach((t, i) => {
    const tri = natural(t, 3);
    if (i < fh) {
      const p = natural(carriers[i], 2);
      specs.push({ type: 'fullHouse', ranks: [...tri.ranks, ...p.ranks], wilds: tri.wilds + p.wilds });
    } else {
      specs.push({ type: 'triple', ...tri });
    }
  });
  for (const p of pairs) if (!usedPairs.has(p)) specs.push({ type: 'pair', ...natural(p, 2) });
  for (const s of singles) specs.push({ type: 'single', ranks: [s], wilds: 0 });
  if (wilds === 2) specs.push({ type: 'pair', ranks: [], wilds: 2 });
  else if (wilds === 1) specs.push({ type: 'single', ranks: [], wilds: 1 });
  return { hands: specs.length, singles: specs.filter((s) => s.type === 'single').length, specs };
}

const better = (a: SearchResult, b: SearchResult) => a.hands < b.hands || (a.hands === b.hands && a.singles < b.singles);

function search(c: number[], w: number, from: number, seqs: readonly SeqSpec[], level: number, memo: Map<string, SearchResult>): SearchResult {
  const key = `${c.join(',')}|${w}|${from}`;
  const hit = memo.get(key);
  if (hit) return hit;
  let best = baseline(c, w, level);
  for (let i = from; i < seqs.length; i++) {
    const s = seqs[i];
    let missing = 0;
    for (const r of s.ranks) missing += Math.max(0, s.need - c[r]);
    if (missing > w || missing >= s.ranks.length) continue;
    const ranks: number[] = [];
    const next = c.slice();
    for (const r of s.ranks) {
      const take = Math.min(c[r], s.need);
      next[r] -= take;
      for (let k = 0; k < take; k++) ranks.push(r);
    }
    const sub = search(next, w - missing, i, seqs, level, memo);
    const cand: SearchResult = {
      hands: sub.hands + 1,
      singles: sub.singles,
      specs: [{ type: s.type, ranks, wilds: missing }, ...sub.specs],
    };
    if (better(cand, best)) best = cand;
  }
  memo.set(key, best);
  return best;
}

/** 手里能组成的同花顺（可以用红桃级牌补一张缺的） */
function straightFlushOptions(naturals: readonly Card[], wilds: number, rules: RuleConfig): Spec[] {
  const out: Spec[] = [];
  for (const suit of SUITS) {
    const has = new Set(naturals.filter((c) => c.suit === suit).map((c) => c.rank));
    if (has.size + wilds < 5) continue;
    for (let start = rules.aceLowInSequences ? 1 : 2; start + 4 <= ACE; start++) {
      const ranks = Array.from({ length: 5 }, (_, i) => (start + i === 1 ? ACE : start + i));
      const present = ranks.filter((r) => has.has(r));
      const missing = 5 - present.length;
      if (missing <= wilds && missing <= 1) out.push({ type: 'straightFlush', ranks: present, wilds: missing, suit });
    }
  }
  return out;
}

/** 按规划把具体的牌分到每一手里 */
function materialize(specs: readonly Spec[], naturals: readonly Card[], wildCards: readonly Card[], level: number, rules: RuleConfig): Pattern[] {
  const pool = new Map<number, Card[]>();
  for (const c of naturals) pool.set(c.rank, [...(pool.get(c.rank) ?? []), c]);
  const wilds = [...wildCards];
  const take = (rank: number, suit?: Suit): Card | undefined => {
    const list = pool.get(rank) ?? [];
    const i = suit ? list.findIndex((c) => c.suit === suit) : 0;
    if (i < 0 || i >= list.length) return undefined;
    return list.splice(i, 1)[0];
  };
  const out: Pattern[] = [];
  // 同花顺先拿指定花色的牌
  const ordered = [...specs].sort((a, b) => Number(!!b.suit) - Number(!!a.suit));
  for (const spec of ordered) {
    const cards: Card[] = [];
    for (const r of spec.ranks) {
      const card = take(r, spec.suit);
      if (card) cards.push(card);
    }
    cards.push(...wilds.splice(0, spec.wilds));
    const options = identify(cards, level, rules);
    const pattern = options.find((p) => p.type === spec.type) ?? options[0];
    if (pattern) out.push(pattern);
    else for (const card of cards) out.push(identify([card], level, rules)[0]);
  }
  return out;
}

const CACHE_LIMIT = 4000;
const planCache = new Map<string, HandPlan>();

/**
 * 规划手牌（结果会缓存，同一手牌重复调用很快）。
 * 缓存的键按手牌原来的顺序：结果里每手牌用哪几张、牌的顺序跟着手牌顺序走，
 * 排序后当键会让同一组牌换个顺序时拿到上次的结果，机器人的出牌就会受之前算过什么影响。
 */
export function planHand(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): HandPlan {
  const flags = `${rules.wildcards ? 1 : 0}${rules.aceLowInSequences ? 1 : 0}${rules.fullHouseJokerPair ? 1 : 0}${rules.straightFlushAboveBombSize}`;
  const key = `${level}:${flags}:${hand.map((c) => c.id).join(',')}`;
  const hit = planCache.get(key);
  if (hit) return hit;

  const wildCards = hand.filter((c) => isWildcard(c, level, rules));
  const naturals = hand.filter((c) => !wildCards.includes(c));
  const counts = new Array<number>(BIG_JOKER + 1).fill(0);
  for (const c of naturals) counts[c.rank]++;

  const fixed: Spec[] = [];
  if (counts[SMALL_JOKER] === 2 && counts[BIG_JOKER] === 2) {
    fixed.push({ type: 'jokerBomb', ranks: [SMALL_JOKER, SMALL_JOKER, BIG_JOKER, BIG_JOKER], wilds: 0 });
    counts[SMALL_JOKER] = counts[BIG_JOKER] = 0;
  }

  const seqs = sequenceSpecs(rules.aceLowInSequences);
  let best: { hands: number; singles: number; specs: Spec[] } | null = null;
  for (const sf of [null, ...straightFlushOptions(naturals, wildCards.length, rules)]) {
    const c = counts.slice();
    let w = wildCards.length;
    const specs = [...fixed];
    if (sf) {
      for (const r of sf.ranks) c[r]--;
      w -= sf.wilds;
      specs.push(sf);
    }
    for (let r = 2; r <= ACE; r++) {
      if (c[r] >= 4) {
        specs.push({ type: 'bomb', ranks: Array<number>(c[r]).fill(r), wilds: 0 });
        c[r] = 0;
      }
    }
    const res = search(c, w, 0, seqs, level, new Map());
    const cand = { hands: specs.length + res.hands, singles: res.singles, specs: [...specs, ...res.specs] };
    // 手数相同时优先保留同花顺（同花顺是炸弹）
    if (!best || cand.hands < best.hands || (cand.hands === best.hands && cand.singles < best.singles)) best = cand;
  }

  const patterns = materialize(best!.specs, naturals, wildCards, level, rules);
  const plan: HandPlan = { patterns, hands: patterns.length };
  if (planCache.size >= CACHE_LIMIT) planCache.clear();
  planCache.set(key, plan);
  return plan;
}

/** 规划里炸弹、同花顺、顺子的个数 */
export function structureCount(plan: HandPlan): number {
  return plan.patterns.filter((p) => isStructure(p.type)).length;
}

/** 规划的「实力」：炸弹类（炸弹、同花顺、天王炸）算 2，顺子算 1 */
export function structureScore(plan: HandPlan): number {
  return plan.patterns.reduce((n, p) => n + (p.type === 'straight' ? 1 : isStructure(p.type) ? 2 : 0), 0);
}

const BOMB_TYPES = new Set<PatternType>(['bomb', 'straightFlush', 'jokerBomb']);

/**
 * 一键理牌用的规划（机器人不用，机器人用 planHand）：
 * 手数最少；手数相同时炸弹（含同花顺、天王炸）多的优先；再相同时单张少的优先。
 * 和 planHand 的区别是可以同时组两个同花顺，并且按炸弹个数挑方案。
 */
export function planArrangement(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): HandPlan {
  const wildCards = hand.filter((c) => isWildcard(c, level, rules));
  const naturals = hand.filter((c) => !wildCards.includes(c));
  const counts = new Array<number>(BIG_JOKER + 1).fill(0);
  for (const c of naturals) counts[c.rank]++;
  const fixed: Spec[] = [];
  if (counts[SMALL_JOKER] === 2 && counts[BIG_JOKER] === 2) {
    fixed.push({ type: 'jokerBomb', ranks: [SMALL_JOKER, SMALL_JOKER, BIG_JOKER, BIG_JOKER], wilds: 0 });
    counts[SMALL_JOKER] = counts[BIG_JOKER] = 0;
  }

  // 同花顺的组合：不用、用一个、用两个（牌和逢人配都够才行）
  const options = straightFlushOptions(naturals, wildCards.length, rules);
  const bySuitRank = new Map<string, number>();
  for (const c of naturals) bySuitRank.set(`${c.suit}${c.rank}`, (bySuitRank.get(`${c.suit}${c.rank}`) ?? 0) + 1);
  const feasible = (set: readonly Spec[]) => {
    const left = new Map(bySuitRank);
    let w = wildCards.length;
    for (const sf of set) {
      w -= sf.wilds;
      for (const r of sf.ranks) {
        const k = `${sf.suit}${r}`;
        const n = left.get(k) ?? 0;
        if (n <= 0) return false;
        left.set(k, n - 1);
      }
    }
    return w >= 0;
  };
  const sets: Spec[][] = [[]];
  options.forEach((a, i) => {
    sets.push([a]);
    if (options.length <= 16) for (const b of options.slice(i + 1)) if (feasible([a, b])) sets.push([a, b]);
  });

  const seqs = sequenceSpecs(rules.aceLowInSequences);
  const memo = new Map<string, SearchResult>();
  let best: { hands: number; bombs: number; singles: number; specs: Spec[] } | null = null;
  for (const set of sets) {
    const c = counts.slice();
    let w = wildCards.length;
    const specs = [...fixed, ...set];
    for (const sf of set) {
      for (const r of sf.ranks) c[r]--;
      w -= sf.wilds;
    }
    for (let r = 2; r <= ACE; r++) {
      if (c[r] >= 4) {
        specs.push({ type: 'bomb', ranks: Array<number>(c[r]).fill(r), wilds: 0 });
        c[r] = 0;
      }
    }
    const res = search(c, w, 0, seqs, level, memo);
    const all = [...specs, ...res.specs];
    const cand = { hands: all.length, bombs: all.filter((s) => BOMB_TYPES.has(s.type)).length, singles: res.singles, specs: all };
    if (
      !best ||
      cand.hands < best.hands ||
      (cand.hands === best.hands && (cand.bombs > best.bombs || (cand.bombs === best.bombs && cand.singles < best.singles)))
    ) {
      best = cand;
    }
  }
  const patterns = materialize(best!.specs, naturals, wildCards, level, rules);
  return { patterns, hands: patterns.length };
}
