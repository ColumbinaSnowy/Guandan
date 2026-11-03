import { describe, expect, it } from 'vitest';
import { createRng, deal, enumeratePlays, findBeatingPlays, hasBeatingPlay, identify, isBomb, parseCards } from '../src';
import { best, shapes } from './helpers';

describe('在手牌里找能压过桌面的出法', () => {
  it('桌上是大王时只能用炸弹', () => {
    const hand = parseCards('♠3 ♠9 ♣9 ♦9 ♥9 ♠K');
    const plays = findBeatingPlays(hand, best('大王', 2), 2);
    expect(plays.length).toBeGreaterThan(0);
    expect(plays.every(isBomb)).toBe(true);
    expect(shapes(plays)).toContain('bomb:9');
  });

  it('压不过时返回 false', () => {
    expect(hasBeatingPlay(parseCards('♠3 ♠4'), best('小王 小王 大王 大王', 2), 2)).toBe(false);
    // 打 2 时 ♠2 是级牌，♠A 压不过
    expect(hasBeatingPlay(parseCards('♠A ♠K'), best('♠2', 2), 2)).toBe(false);
  });

  it('三带二不从炸弹里拆牌带', () => {
    const fh = (hand: string) =>
      findBeatingPlays(parseCards(hand), best('♠7 ♣7 ♦7 ♠4 ♣4', 2), 2)
        .filter((p) => p.type === 'fullHouse' && p.rank === 9)
        .map((p) => p.cards.map((c) => c.rank).sort((a, b) => a - b).join(','));
    expect(fh('♠3 ♣3 ♦3 ♥3 ♠9 ♣9 ♦9 ♠A ♣A 大王')).toEqual(['9,9,9,14,14']);
    // 四个王也是炸弹，不拆王对子带
    expect(fh('小王 小王 大王 大王 ♠9 ♣9 ♦9 ♠A ♣A')).toEqual(['9,9,9,14,14']);
    // 只有炸弹里的对子可以带：不列出来（要压就直接炸）
    expect(fh('♠3 ♣3 ♦3 ♥3 ♠9 ♣9 ♦9 ♠K')).toEqual([]);
  });

  it('会用逢人配凑对子', () => {
    const plays = findBeatingPlays(parseCards('♥2 ♠K ♠3'), best('♠Q ♣Q', 2), 2);
    expect(shapes(plays)).toEqual(['pair:13']);
  });

  it('会用逢人配补顺子', () => {
    const plays = findBeatingPlays(parseCards('♥2 ♠3 ♣4 ♠6 ♦7 ♠9'), best('♠2 ♣3 ♠4 ♠5 ♦6', 2), 2);
    expect(shapes(plays)).toContain('straight:7');
  });

  it('能找出同花顺，也能用别的花色凑普通顺子', () => {
    const result = shapes(enumeratePlays(parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♣8'), 2));
    expect(result).toContain('straightFlush:7');
    expect(result).toContain('straight:8');
  });

  it('首出时能找到天王炸', () => {
    expect(shapes(enumeratePlays(parseCards('小王 小王 大王 大王 ♠3'), 2))).toContain('jokerBomb:17');
  });

  it('真实手牌：每种出法都来自手牌、确实成立且不重复', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const level = 2 + seed;
      for (const hand of deal(createRng(seed))) {
        const ids = new Set(hand.map((c) => c.id));
        const plays = enumeratePlays(hand, level);
        const keys = plays.map((p) => `${p.type}:${p.rank}:${p.length}`);
        expect(new Set(keys).size).toBe(keys.length);
        for (const p of plays) {
          expect(p.cards.every((c) => ids.has(c.id))).toBe(true);
          expect(new Set(p.cards.map((c) => c.id)).size).toBe(p.cards.length);
          expect(shapes(identify(p.cards, level))).toContain(`${p.type}:${p.rank}`);
        }
      }
    }
  });
});
