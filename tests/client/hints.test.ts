import { describe, expect, it } from 'vitest';
import {
  cardLabel,
  countOutside,
  defineRules,
  identify,
  parseCards,
  straightFlushOptions,
  straightFlushSuits,
  type Card,
} from '../../src';

const labels = (cards: readonly Card[]) => cards.map(cardLabel).join(' ');

const L = 2; // ♥2 是逢人配

describe('记牌器', () => {
  it('开局：外面是除了自己手里以外的全部大小王和级牌', () => {
    const hand = parseCards('大王 ♠2 ♥2 ♠3');
    expect(countOutside(hand, [], L)).toEqual({ bigJoker: 1, smallJoker: 2, level: 5, wild: 1 });
  });

  it('打出去的牌不再算在外面', () => {
    const played = parseCards('大王 小王 小王 ♣2 ♦2 ♥2');
    expect(countOutside(parseCards('♠3'), played, L)).toEqual({ bigJoker: 1, smallJoker: 0, level: 4, wild: 1 });
  });

  it('全部出完或在自己手里时为 0', () => {
    const hand = parseCards('大王 大王 小王 小王 ♠2 ♠2 ♣2 ♣2 ♦2 ♦2 ♥2 ♥2');
    expect(countOutside(hand, [], L)).toEqual({ bigJoker: 0, smallJoker: 0, level: 0, wild: 0 });
  });

  it('关掉逢人配时红桃级牌算普通级牌', () => {
    expect(countOutside(parseCards('♥2'), [], L, defineRules({ wildcards: false }))).toEqual({
      bigJoker: 2,
      smallJoker: 2,
      level: 7,
      wild: 0,
    });
  });
});

describe('同花顺提示', () => {
  it('五张同花色连续的牌：对应花色亮起', () => {
    expect(straightFlushSuits(parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♣9'), L)).toEqual(['S']);
  });

  it('同时有几个花色的同花顺，按 ♠ ♥ ♣ ♦ 的顺序列出', () => {
    const hand = parseCards('♦8 ♦9 ♦10 ♦J ♦Q ♥3 ♥4 ♥5 ♥6 ♥7');
    expect(straightFlushSuits(hand, L)).toEqual(['H', 'D']);
  });

  it('差一张时，红桃级牌可以补上', () => {
    expect(straightFlushSuits(parseCards('♣3 ♣4 ♣6 ♣7'), L)).toEqual([]);
    expect(straightFlushSuits(parseCards('♣3 ♣4 ♣6 ♣7 ♥2'), L)).toEqual(['C']);
  });

  it('两张逢人配可以补两张', () => {
    expect(straightFlushSuits(parseCards('♦9 ♦J ♦K ♥2 ♥2'), L)).toEqual(['D']);
  });

  it('A 可以当 1 或 14，不能绕过 2', () => {
    expect(straightFlushSuits(parseCards('♠A ♠2 ♠3 ♠4 ♠5'), 9)).toEqual(['S']);
    expect(straightFlushSuits(parseCards('♠10 ♠J ♠Q ♠K ♠A'), L)).toEqual(['S']);
    expect(straightFlushSuits(parseCards('♠Q ♠K ♠A ♠2 ♠3'), 9)).toEqual([]);
  });

  it('级牌在同花顺里按原来的点数算', () => {
    // 打 5：♠5 是级牌，仍然能和 3、4、6、7 组成同花顺
    expect(straightFlushSuits(parseCards('♠3 ♠4 ♠5 ♠6 ♠7'), 5)).toEqual(['S']);
  });

  it('关掉逢人配后红桃级牌不能补牌', () => {
    expect(straightFlushSuits(parseCards('♣3 ♣4 ♣6 ♣7 ♥2'), L, defineRules({ wildcards: false }))).toEqual([]);
  });

  it('点亮起的花色选中的牌：正好是那个花色的同花顺', () => {
    const hand = parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♠8 ♣9 ♥K');
    const options = straightFlushOptions(hand, 'S', L);
    // ♠4-8 和 ♠3-7 两种，大的在前
    expect(options.map(labels)).toEqual(['♠4 ♠5 ♠6 ♠7 ♠8', '♠3 ♠4 ♠5 ♠6 ♠7']);
    for (const cards of options) expect(identify(cards, L).map((p) => p.type)).toContain('straightFlush');
  });

  it('不用逢人配的组法排在前面', () => {
    const hand = parseCards('♦9 ♦10 ♦J ♦Q ♦K ♦5 ♦6 ♦8 ♥2');
    const options = straightFlushOptions(hand, 'D', L);
    // 不用逢人配的里面最大的是 ♦9-K
    expect(labels(options[0])).toBe('♦9 ♦10 ♦J ♦Q ♦K');
    // 用了逢人配的组法都排在不用的后面
    const usesWild = options.map((cards) => cards.some((c) => cardLabel(c) === '♥2'));
    expect(usesWild).toContain(true);
    expect(usesWild.indexOf(true)).toBeGreaterThan(usesWild.lastIndexOf(false));
  });

  it('同一张牌有两张时优先用没锁定的', () => {
    const hand = parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♠7');
    const lockedSeven = hand[4];
    const [cards] = straightFlushOptions(hand, 'S', L, undefined, new Set([lockedSeven.id]));
    expect(cards.map((c) => c.id)).toContain(hand[5].id);
    expect(cards.map((c) => c.id)).not.toContain(lockedSeven.id);
  });

  it('组不成的花色没有选项', () => {
    expect(straightFlushOptions(parseCards('♠3 ♠4 ♠6 ♠8'), 'S', L)).toEqual([]);
  });

  it('和规则引擎的判断一致：提示亮起的花色确实能组成同花顺', () => {
    const hand = parseCards('♣3 ♣4 ♣6 ♣7 ♥2');
    expect(straightFlushSuits(hand, L)).toEqual(['C']);
    expect(identify(hand, L).map((p) => p.type)).toContain('straightFlush');
  });
});
