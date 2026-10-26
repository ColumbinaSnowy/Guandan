import { DEFAULT_RULES, type RuleConfig } from './rules';

export type Suit = 'S' | 'H' | 'C' | 'D';
export type CardSuit = Suit | 'JOKER';

export interface Card {
  readonly id: number;
  readonly suit: CardSuit;
  /** 自然点数：2-10，J=11，Q=12，K=13，A=14，小王=16，大王=17 */
  readonly rank: number;
}

/** 座位 0-3 按出牌顺序排列，0 和 2、1 和 3 是对家 */
export type Seat = 0 | 1 | 2 | 3;
export type Team = 0 | 1;
/** 返回 [0, 1) 的随机数，签名和 Math.random 一致 */
export type Rng = () => number;

export const SUITS: readonly Suit[] = ['S', 'H', 'C', 'D'];
export const SEATS: readonly Seat[] = [0, 1, 2, 3];
export const ACE = 14;
/** 级牌被提到 A 之上后的牌值 */
export const LEVEL_VALUE = 15;
export const SMALL_JOKER = 16;
export const BIG_JOKER = 17;
export const NATURAL_RANKS: readonly number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export const teamOf = (seat: Seat): Team => (seat % 2) as Team;
export const partnerOf = (seat: Seat): Seat => ((seat + 2) % 4) as Seat;
/** 下家（按出牌顺序的下一个座位） */
export const nextSeat = (seat: Seat): Seat => ((seat + 1) % 4) as Seat;

export const isJoker = (card: Card): boolean => card.suit === 'JOKER';

/** 单张、对子、炸弹等比较时用的牌值：级牌为 15，小王 16，大王 17，其余为自然点数 */
export function rankValue(rank: number, level: number): number {
  if (rank >= SMALL_JOKER) return rank;
  return rank === level ? LEVEL_VALUE : rank;
}

export const cardValue = (card: Card, level: number): number => rankValue(card.rank, level);

/** 逢人配：红桃级牌 */
export function isWildcard(card: Card, level: number, rules: RuleConfig = DEFAULT_RULES): boolean {
  return rules.wildcards && card.suit === 'H' && card.rank === level;
}

/** 两副牌共 108 张，id 为 0-107 */
export function createDeck(): Card[] {
  const deck: Card[] = [];
  let id = 0;
  for (let d = 0; d < 2; d++) {
    for (const suit of SUITS) for (const rank of NATURAL_RANKS) deck.push({ id: id++, suit, rank });
    deck.push({ id: id++, suit: 'JOKER', rank: SMALL_JOKER });
    deck.push({ id: id++, suit: 'JOKER', rank: BIG_JOKER });
  }
  return deck;
}

/** Fisher-Yates 洗牌，返回新数组，不修改入参 */
export function shuffle<T>(items: readonly T[], rng: Rng = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 可复现的伪随机数（mulberry32），方便测试和回放 */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 洗牌后轮流发给 4 个座位，每人 27 张 */
export function deal(rng: Rng = Math.random): [Card[], Card[], Card[], Card[]] {
  const hands: [Card[], Card[], Card[], Card[]] = [[], [], [], []];
  shuffle(createDeck(), rng).forEach((card, i) => hands[i % 4].push(card));
  return hands;
}

/** 从大到小理牌 */
export function sortHand(hand: readonly Card[], level: number): Card[] {
  const suitOrder = (c: Card) => (c.suit === 'JOKER' ? -1 : SUITS.indexOf(c.suit));
  return [...hand].sort(
    (a, b) => cardValue(b, level) - cardValue(a, level) || suitOrder(a) - suitOrder(b) || a.id - b.id,
  );
}

export function assertFinishOrder(order: readonly number[]): void {
  if (order.length !== 4 || new Set(order).size !== 4 || order.some((s) => !SEATS.includes(s as Seat))) {
    throw new Error(`名次必须是 0-3 四个座位各出现一次，收到：[${order.join(', ')}]`);
  }
}

const RANK_NAMES: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SUIT_SYMBOLS: Record<Suit, string> = { S: '♠', H: '♥', C: '♣', D: '♦' };
const SYMBOL_SUITS: Record<string, Suit> = { '♠': 'S', '♥': 'H', '♣': 'C', '♦': 'D', S: 'S', H: 'H', C: 'C', D: 'D' };
const NAME_RANKS: Record<string, number> = { J: 11, Q: 12, K: 13, A: 14 };

/** 点数名：2-10、J、Q、K、A */
export function rankName(rank: number): string {
  return RANK_NAMES[rank] ?? String(rank);
}

export function cardLabel(card: Card): string {
  if (card.rank === SMALL_JOKER) return '小王';
  if (card.rank === BIG_JOKER) return '大王';
  return SUIT_SYMBOLS[card.suit as Suit] + (RANK_NAMES[card.rank] ?? String(card.rank));
}

let nextParsedId = 1000;

/**
 * 调试 / 测试用：把 "♠A ♥10 S3 小王 大王" 解析成牌。
 * 每次解析出的牌都会拿到新的唯一 id（从 1000 起，不和整副牌的 0-107 冲突）。
 */
export function parseCards(text: string): Card[] {
  return text
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map((token) => {
      const id = nextParsedId++;
      if (token === '小王') return { id, suit: 'JOKER', rank: SMALL_JOKER };
      if (token === '大王') return { id, suit: 'JOKER', rank: BIG_JOKER };
      const m = /^([SHCD♠♥♣♦])(10|[2-9JQKA])$/i.exec(token);
      if (!m) throw new Error(`无法识别的牌：${token}`);
      const rankText = m[2].toUpperCase();
      return { id, suit: SYMBOL_SUITS[m[1].toUpperCase()], rank: NAME_RANKS[rankText] ?? Number(rankText) };
    });
}
