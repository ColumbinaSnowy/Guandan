/**
 * 单函数对照：TypeScript 按种子生成输入（写成文本行交给 Rust），并算出自己的标准输出。
 * 输入只在这边生成，Rust 只读，所以生成方式可以随便改；输出格式两边必须一致。
 *
 * 每种用例按块生成：块号决定随机种子，所以多线程、只重跑某一块，结果都一样。
 */
import { SUITS, createDeck, createRng, deal, type Card, type Rng, type Seat, type Suit } from '../../src/cards';
import { canBeat, comparePatterns, playableInterpretations } from '../../src/compare';
import { identify, type Pattern } from '../../src/patterns';
import { DEFAULT_RULES, defineRules, type AceWinCondition, type FirstLastTeammatesTribute, type RuleConfig } from '../../src/rules';
import { settleRound, type MatchState } from '../../src/round';
import { enumeratePlays } from '../../src/search';
import {
  applyReturn,
  isAntiTribute,
  planTribute,
  resolveTribute,
  returnCandidates,
  transferCards,
  tributeCandidates,
} from '../../src/tribute';
import { attempt, hands as handsText, ids, pats, plan as planText, resolution, settlement } from './canon';

export const DECK: readonly Card[] = createDeck();

// ---------------- 规则表 ----------------

const WIN_CONDITIONS: AceWinCondition[] = ['teammateNotLast', 'teammateSecond', 'firstOnly'];
const FIRST_LAST: FirstLastTeammatesTribute[] = ['lastPays', 'thirdPays', 'none'];
export const RULES_COUNT = 64;

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)];
const int = (rng: Rng, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

function randomRules(rng: Rng): RuleConfig {
  return defineRules({
    wildcards: rng() < 0.8,
    straightFlushAboveBombSize: int(rng, 3, 10),
    aceLowInSequences: rng() < 0.7,
    fullHouseJokerPair: rng() < 0.7,
    startLevel: int(rng, 2, 14),
    upgrade: { teammateSecond: int(rng, 0, 5), teammateThird: int(rng, 0, 4), teammateLast: int(rng, 0, 3) },
    ace: { winCondition: pick(rng, WIN_CONDITIONS), mustBeOwnRound: rng() < 0.7, maxFailures: int(rng, 0, 4), resetLevel: int(rng, 2, 14) },
    tribute: {
      enabled: rng() < 0.85,
      antiTributeBigJokers: int(rng, 0, 2),
      returnMaxRank: int(rng, 2, 14),
      firstAndLastTeammates: pick(rng, FIRST_LAST),
    },
  });
}

/** 0 号是默认规则，其余随机 */
export const RULES: readonly RuleConfig[] = (() => {
  const rng = createRng(0x5eed);
  return [DEFAULT_RULES, ...Array.from({ length: RULES_COUNT - 1 }, () => randomRules(rng))];
})();

/** 一半用默认规则 */
const ruleIndex = (rng: Rng) => (rng() < 0.5 ? 0 : int(rng, 1, RULES_COUNT - 1));

// ---------------- 偏向特殊牌的随机牌 ----------------

/** 随机抽 n 张牌，特意多出同点数、连牌、同花、王和逢人配 */
function biasedCards(rng: Rng, level: number, n: number, used = new Set<number>()): Card[] {
  const out: Card[] = [];
  const take = (pred: (c: Card) => boolean): boolean => {
    const pool = DECK.filter((c) => !used.has(c.id) && pred(c));
    if (pool.length === 0) return false;
    const c = pick(rng, pool);
    used.add(c.id);
    out.push(c);
    return true;
  };
  const rankAt = (start: number, i: number) => (start + i === 1 ? 14 : start + i);
  const mode = Math.floor(rng() * 8);
  switch (mode) {
    case 1: {
      const r = int(rng, 2, 14);
      for (let i = 0; i < n; i++) take((c) => c.rank === r);
      break;
    }
    case 2: {
      const start = int(rng, 1, 10);
      const suit: Suit | null = rng() < 0.5 ? pick(rng, SUITS) : null;
      for (let i = 0; i < n && start + i <= 14; i++) take((c) => c.rank === rankAt(start, i) && (!suit || c.suit === suit));
      break;
    }
    case 3:
    case 4: {
      const width = mode === 3 ? 2 : 3;
      const start = int(rng, 1, 13);
      for (let i = 0; out.length < n && start + i <= 14; i++) for (let k = 0; k < width; k++) take((c) => c.rank === rankAt(start, i));
      break;
    }
    case 5: {
      const t = int(rng, 2, 14);
      const p = rng() < 0.2 ? pick(rng, [16, 17]) : int(rng, 2, 14);
      for (let i = 0; i < 3; i++) take((c) => c.rank === t);
      for (let i = 0; i < 2; i++) take((c) => c.rank === p);
      break;
    }
    case 6:
      for (let i = 0, k = int(rng, 1, 4); i < k; i++) take((c) => c.rank >= 16);
      break;
    default:
      break;
  }
  // 逢人配：换掉一张或两张
  for (const chance of [0.35, 0.12]) {
    if (rng() >= chance) continue;
    const wild = DECK.filter((c) => c.suit === 'H' && c.rank === level && !used.has(c.id));
    if (wild.length === 0) continue;
    const w = pick(rng, wild);
    used.add(w.id);
    if (out.length > 0 && out.length >= n) out[Math.floor(rng() * out.length)] = w;
    else out.push(w);
  }
  while (out.length < n && take(() => true));
  out.length = Math.min(out.length, n);
  // 打乱顺序：输出里牌的顺序跟着输入走，顺序不同也要一致
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 一手牌（最多 27 张）：一半纯随机，一半由几组特殊牌拼起来 */
function biasedHand(rng: Rng, level: number, n: number): Card[] {
  const used = new Set<number>();
  const out: Card[] = [];
  if (rng() < 0.5) {
    while (out.length < n) {
      const part = biasedCards(rng, level, Math.min(n - out.length, int(rng, 1, 8)), used);
      if (part.length === 0) break;
      out.push(...part);
    }
  }
  while (out.length < n) {
    const c = pick(rng, DECK.filter((x) => !used.has(x.id)));
    used.add(c.id);
    out.push(c);
  }
  return out.slice(0, n);
}

const byId = (text: string): Card[] => (text === '' ? [] : text.split('.').map((s) => DECK[Number(s)]));

// ---------------- 用例 ----------------

export type UnitSuite = 'identify' | 'enumerate' | 'compare' | 'tribute';

export interface SuiteInfo {
  readonly cases: number;
  readonly chunk: number;
}

export const FULL_SIZES: Record<UnitSuite, number> = {
  identify: 2_000_000,
  enumerate: 500_000,
  compare: 2_000_000,
  tribute: 500_000,
};

export const UNIT_CHUNK = 10_000;

const SUITE_SALT: Record<UnitSuite, number> = { identify: 0x1d, enumerate: 0xe0, compare: 0xc0, tribute: 0x7b };

export function chunkRng(suite: UnitSuite, chunk: number): Rng {
  return createRng((Math.imul(chunk + 1, 0x9e3779b1) ^ Math.imul(SUITE_SALT[suite], 0x85ebca6b)) >>> 0);
}

/** 生成一个用例：返回输入行（给 Rust）和标准输出行（输入也写进去，方便对照时看） */
export function makeCase(suite: UnitSuite, rng: Rng): { input: string; output: string } {
  switch (suite) {
    case 'identify':
      return identifyCase(rng);
    case 'enumerate':
      return enumerateCase(rng);
    case 'compare':
      return compareCase(rng);
    case 'tribute':
      return tributeCase(rng);
  }
}

/** 已有输入时算标准输出（对照失败后打印 TypeScript 这边的结果用） */
export function outputOf(suite: UnitSuite, input: string): string {
  const f = input.split(' ');
  const level = Number(f[0]);
  const rules = RULES[Number(f[1])];
  switch (suite) {
    case 'identify':
      return `${input}|${pats(identify(byId(f[2]), level, rules))}`;
    case 'enumerate':
      return `${input}|${pats(enumeratePlays(byId(f[2]), level, rules))}`;
    case 'compare':
      return `${input}|${compareOut(byId(f[2]), byId(f[3]), level, rules)}`;
    case 'tribute':
      return `${input}|${tributeOut(f, level, rules)}`;
  }
}

function identifyCase(rng: Rng) {
  const level = int(rng, 2, 14);
  const r = ruleIndex(rng);
  const cards = biasedCards(rng, level, int(rng, 1, 10));
  const input = `${level} ${r} ${ids(cards)}`;
  return { input, output: outputOf('identify', input) };
}

function enumerateCase(rng: Rng) {
  const level = int(rng, 2, 14);
  const r = ruleIndex(rng);
  const hand = biasedHand(rng, level, int(rng, 1, 27));
  const input = `${level} ${r} ${ids(hand)}`;
  return { input, output: outputOf('enumerate', input) };
}

function compareCase(rng: Rng) {
  const level = int(rng, 2, 14);
  const r = ruleIndex(rng);
  const rules = RULES[r];
  const handA = biasedHand(rng, level, 27);
  const handB = biasedHand(rng, level, 27);
  let a: readonly Card[];
  let b: readonly Card[];
  if (rng() < 0.1) {
    // 不一定成牌型
    a = biasedCards(rng, level, int(rng, 1, 8));
    b = biasedCards(rng, level, int(rng, 1, 8));
  } else {
    const playsA = enumeratePlays(handA, level, rules);
    const playsB = enumeratePlays(handB, level, rules);
    const pa = pick(rng, playsA);
    const same = playsB.filter((p) => p.type === pa.type && p.length === pa.length);
    const pb = same.length > 0 && rng() < 0.6 ? pick(rng, same) : pick(rng, playsB);
    a = pa.cards;
    b = pb.cards;
  }
  const input = `${level} ${r} ${ids(a)} ${ids(b)}`;
  return { input, output: outputOf('compare', input) };
}

function compareOut(a: readonly Card[], b: readonly Card[], level: number, rules: RuleConfig): string {
  const ia = identify(a, level, rules);
  const ib = identify(b, level, rules);
  const pairs: string[] = [];
  for (const x of ia) {
    for (const y of ib) {
      const c = comparePatterns(x, y, rules);
      pairs.push(`${c === null ? '-' : c}${canBeat(x, y, rules) ? 1 : 0}`);
    }
  }
  const lead = ia.map((x) => (canBeat(x, null, rules) ? 1 : 0)).join('');
  const table: Pattern | null = ib[0] ?? null;
  return `${ia.length},${ib.length}|${pairs.join('.')}|${lead}|${pats(playableInterpretations(a, table, level, rules))}`;
}

function tributeCase(rng: Rng) {
  const level = int(rng, 2, 14);
  const r = ruleIndex(rng);
  const dealSeed = Math.floor(rng() * 4294967296);
  const cut = [0, 1, 2, 3].map(() => (rng() < 0.7 ? 27 : int(rng, 0, 27)));
  const lvl = () => (rng() < 0.3 ? 14 : int(rng, 2, 14));
  const levels = [lvl(), lvl()];
  const declarer = rng() < 0.2 ? '-' : String(int(rng, 0, 1));
  const failures = [int(rng, 0, 3), int(rng, 0, 3)];
  const winner = rng() < 0.05 ? String(int(rng, 0, 1)) : '-';
  let order: number[];
  if (rng() < 0.97) {
    order = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } else {
    order = Array.from({ length: int(rng, 3, 5) }, () => int(rng, 0, 4));
  }
  const chosen = [0, 1, 2, 3].map(() => (rng() < 0.5 ? -1 : int(rng, 0, 26)));
  const rc = int(rng, 0, 26);
  const move = [int(rng, 0, 3), int(rng, 0, 3), int(rng, 0, 107)];
  const input = [
    level,
    r,
    dealSeed,
    cut.join(','),
    levels.join(','),
    declarer,
    failures.join(','),
    winner,
    order.join(','),
    chosen.join(','),
    rc,
    move.join(','),
  ].join(' ');
  return { input, output: outputOf('tribute', input) };
}

function tributeOut(f: readonly string[], level: number, rules: RuleConfig): string {
  const nums = (s: string) => s.split(',').map(Number);
  const opt = (s: string) => (s === '-' ? null : (Number(s) as 0 | 1));
  const cut = nums(f[3]);
  const hands = deal(createRng(Number(f[2]))).map((h, s) => h.slice(0, cut[s]));
  const [l0, l1] = nums(f[4]);
  const [f0, f1] = nums(f[6]);
  const state: MatchState = { levels: [l0, l1], declarer: opt(f[5]), aceFailures: [f0, f1], winner: opt(f[7]) };
  const order = nums(f[8]) as Seat[];
  const chosenIdx = nums(f[9]);
  const rc = Number(f[10]);
  const [mFrom, mTo, mId] = nums(f[11]);

  const out: string[] = [handsText(hands)];
  out.push(attempt(() => settlement(settleRound(state, order, rules))));
  out.push(hands.map((h) => ids(tributeCandidates(h, level, rules))).join('/'));
  out.push(hands.map((h) => ids(returnCandidates(h, level, rules))).join('/'));
  out.push(attempt(() => handsText(transferCards(hands, [{ from: mFrom as Seat, to: mTo as Seat, card: DECK[mId] }]))));
  let p;
  try {
    p = planTribute(order, rules);
  } catch (e) {
    out.push(attempt(() => {
      throw e;
    }));
    return out.join('|');
  }
  out.push(planText(p));
  out.push(isAntiTribute(p, hands, rules) ? '1' : '0');
  const chosen: Partial<Record<Seat, Card>> = {};
  chosenIdx.forEach((i, s) => {
    if (i >= 0 && hands[s].length > 0) chosen[s as Seat] = hands[s][i % hands[s].length];
  });
  // 一种指定贡牌，一种不指定
  out.push(attempt(() => resolution(resolveTribute(p, hands, level, rules))));
  out.push(
    attempt(() => {
      const res = resolveTribute(p, hands, level, rules, chosen);
      const after = transferCards(hands, res.tributes);
      let text = `${resolution(res)}#${handsText(after)}`;
      if (res.returns.length > 0) {
        const ret = res.returns[0];
        const own = after[ret.from];
        text += `#${attempt(() => handsText(applyReturn(after, ret, own[rc % own.length], level, rules)))}`;
      }
      return text;
    }),
  );
  return out.join('|');
}
