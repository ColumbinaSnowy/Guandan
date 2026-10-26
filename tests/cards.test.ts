import { describe, expect, it } from 'vitest';
import {
  BIG_JOKER,
  SMALL_JOKER,
  cardLabel,
  createDeck,
  createRng,
  deal,
  parseCards,
  rankValue,
  shuffle,
  sortHand,
} from '../src';

describe('牌堆', () => {
  it('两副牌共 108 张，id 唯一', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(108);
    expect(new Set(deck.map((c) => c.id)).size).toBe(108);
  });

  it('每个点数 8 张，大小王各 2 张，每种花色 26 张', () => {
    const deck = createDeck();
    for (let rank = 2; rank <= 14; rank++) expect(deck.filter((c) => c.rank === rank)).toHaveLength(8);
    expect(deck.filter((c) => c.rank === SMALL_JOKER)).toHaveLength(2);
    expect(deck.filter((c) => c.rank === BIG_JOKER)).toHaveLength(2);
    for (const suit of ['S', 'H', 'C', 'D']) expect(deck.filter((c) => c.suit === suit)).toHaveLength(26);
  });
});

describe('洗牌和发牌', () => {
  it('每人 27 张，合起来正好是一整副', () => {
    const hands = deal(createRng(1));
    expect(hands.map((h) => h.length)).toEqual([27, 27, 27, 27]);
    const ids = hands.flat().map((c) => c.id).sort((a, b) => a - b);
    expect(ids).toEqual(createDeck().map((c) => c.id));
  });

  it('同一个种子发出同样的牌，不同种子不同', () => {
    const ids = (seed: number) => deal(createRng(seed)).map((h) => h.map((c) => c.id));
    expect(ids(42)).toEqual(ids(42));
    expect(ids(42)).not.toEqual(ids(43));
  });

  it('shuffle 不修改入参', () => {
    const deck = createDeck();
    const before = deck.map((c) => c.id);
    const shuffled = shuffle(deck, createRng(7));
    expect(deck.map((c) => c.id)).toEqual(before);
    expect(shuffled.map((c) => c.id)).not.toEqual(before);
  });
});

describe('牌值', () => {
  it('2 < … < A < 级牌 < 小王 < 大王', () => {
    expect(rankValue(14, 7)).toBe(14);
    expect(rankValue(7, 7)).toBe(15);
    expect(rankValue(SMALL_JOKER, 7)).toBe(16);
    expect(rankValue(BIG_JOKER, 7)).toBe(17);
    // 级牌离开原位置：打 7 时 8 仍然是 8
    expect(rankValue(8, 7)).toBe(8);
  });

  it('理牌从大到小，级牌排在 A 前面', () => {
    const hand = sortHand(parseCards('♠3 ♠A 大王 ♣7 小王 ♦K'), 7);
    expect(hand.map(cardLabel)).toEqual(['大王', '小王', '♣7', '♠A', '♦K', '♠3']);
  });

  it('parseCards 支持字母和符号花色，拒绝非法牌', () => {
    expect(parseCards('S10 h3 ♦Q').map(cardLabel)).toEqual(['♠10', '♥3', '♦Q']);
    expect(() => parseCards('X5')).toThrow();
  });
});
