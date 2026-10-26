import { describe, expect, it } from 'vitest';
import { canBeat, comparePatterns, defineRules, parseCards, playableInterpretations } from '../src';
import { best, shapes } from './helpers';

// 打 7：♥7 是逢人配
const L = 7;
const beats = (a: string, b: string, rules = defineRules()) => canBeat(best(a, L, rules), best(b, L, rules), rules);

describe('单张大小', () => {
  it('A < 级牌 < 小王 < 大王', () => {
    expect(beats('♠7', '♠A')).toBe(true);
    expect(beats('♠A', '♠7')).toBe(false);
    expect(beats('小王', '♠7')).toBe(true);
    expect(beats('大王', '小王')).toBe(true);
    expect(beats('♠8', '♠6')).toBe(true);
  });

  it('一样大不能压', () => {
    expect(beats('♠8 ♣8', '♥8 ♦8')).toBe(false);
    expect(comparePatterns(best('♠8 ♣8', L), best('♥8 ♦8', L))).toBe(0);
  });
});

describe('非炸弹只能同牌型同张数相比', () => {
  it('不同牌型不能比较', () => {
    expect(comparePatterns(best('♠9 ♣9', L), best('♠3', L))).toBeNull();
    expect(beats('♠9 ♣9', '♠3')).toBe(false);
    expect(beats('♠3 ♥3 ♠4 ♥4 ♠5 ♥5', '♠9 ♥9 ♣9 ♠10 ♥10 ♣10')).toBe(false);
    expect(beats('♠9 ♥9 ♣9 ♠10 ♥10 ♣10', '♠3 ♥3 ♠4 ♥4 ♠5 ♥5')).toBe(false);
  });

  it('三带二只看三张', () => {
    expect(beats('♠4 ♣4 ♦4 ♠2 ♣2', '♠3 ♣3 ♦3 ♠A ♣A')).toBe(true);
    expect(beats('♠3 ♣3 ♦3 ♠A ♣A', '♠4 ♣4 ♦4 ♠2 ♣2')).toBe(false);
  });

  it('顺子：A2345 最小，10JQKA 最大', () => {
    expect(beats('♠2 ♣3 ♠4 ♠5 ♦6', '♠A ♣2 ♠3 ♠4 ♦5')).toBe(true);
    expect(beats('♠10 ♣J ♠Q ♠K ♦A', '♠9 ♣10 ♠J ♠Q ♦K')).toBe(true);
    expect(beats('♠A ♣2 ♠3 ♠4 ♦5', '♠2 ♣3 ♠4 ♠5 ♦6')).toBe(false);
  });

  it('顺子里级牌按原位置比较', () => {
    // 打 7 时 3-7 仍然小于 4-8
    expect(beats('♠4 ♣5 ♠6 ♠7 ♦8', '♠3 ♣4 ♠5 ♠6 ♦7')).toBe(true);
  });
});

describe('炸弹', () => {
  it('炸弹能压任何非炸弹牌型，非炸弹压不了炸弹', () => {
    expect(beats('♠3 ♣3 ♦3 ♥3', '大王')).toBe(true);
    expect(beats('♠3 ♣3 ♦3 ♥3', '♠10 ♣J ♠Q ♠K ♦A')).toBe(true);
    expect(beats('♠3 ♣3 ♦3 ♥3', '♠K ♥K ♣K ♠A ♥A ♣A')).toBe(true);
    expect(beats('大王', '♠3 ♣3 ♦3 ♥3')).toBe(false);
  });

  it('张数多的大；张数相同比点数，级牌炸弹比 A 炸弹大', () => {
    expect(beats('♠3 ♣3 ♦3 ♥3 ♠3', '♠A ♣A ♦A ♥A')).toBe(true);
    expect(beats('♠7 ♣7 ♦7 ♦7', '♠A ♣A ♦A ♥A')).toBe(true);
    expect(beats('♠A ♣A ♦A ♥A', '♠7 ♣7 ♦7 ♦7')).toBe(false);
    expect(beats('♠3 ♣3 ♦3 ♥3 ♠3', '♠7 ♣7 ♦7 ♦7')).toBe(true);
  });
});

describe('同花顺与炸弹的大小关系', () => {
  const sf = '♠8 ♠9 ♠10 ♠J ♠Q';
  const five = '♠A ♠A ♥A ♣A ♦A';
  const six = '♠3 ♠3 ♥3 ♥3 ♣3 ♦3';
  const seven = '♠3 ♠3 ♥3 ♥3 ♣3 ♦3 ♦3';

  it('默认：同花顺比 5 张炸弹大，比 6 张炸弹小', () => {
    expect(beats(sf, five)).toBe(true);
    expect(beats(five, sf)).toBe(false);
    expect(beats(six, sf)).toBe(true);
    expect(beats(sf, six)).toBe(false);
    expect(beats(sf, '♠K ♣K ♦K ♥K')).toBe(true);
  });

  it('可配置：同花顺只比 4 张炸弹大', () => {
    const rules = defineRules({ straightFlushAboveBombSize: 4 });
    expect(beats(five, sf, rules)).toBe(true);
    expect(beats(sf, '♠K ♣K ♦K ♥K', rules)).toBe(true);
  });

  it('可配置：同花顺比 6 张炸弹大、比 7 张小', () => {
    const rules = defineRules({ straightFlushAboveBombSize: 6 });
    expect(beats(sf, six, rules)).toBe(true);
    expect(beats(seven, sf, rules)).toBe(true);
  });

  it('同花顺之间比最高一张，花色不分大小', () => {
    expect(beats('♠9 ♠10 ♠J ♠Q ♠K', sf)).toBe(true);
    expect(beats('♥8 ♥9 ♥10 ♥J ♥Q', sf)).toBe(false);
    expect(beats('♠10 ♠J ♠Q ♠K ♠A', '♠9 ♠10 ♠J ♠Q ♠K')).toBe(true);
    expect(beats('♠2 ♠3 ♠4 ♠5 ♠6', '♣A ♣2 ♣3 ♣4 ♣5')).toBe(true);
  });

  it('逢人配补出的同花顺和普通同花顺一样比较', () => {
    // ♥7 配成 ♠K
    expect(beats('♥7 ♠9 ♠10 ♠J ♠Q', sf)).toBe(true);
  });
});

describe('天王炸', () => {
  const jokers = '小王 小王 大王 大王';
  const ten = '♠A ♠A ♥A ♥A ♣A ♣A ♦A ♦A ♥7 ♥7';

  it('比 10 张炸弹和同花顺都大', () => {
    expect(best(ten, L).length).toBe(10);
    expect(beats(jokers, ten)).toBe(true);
    expect(beats(jokers, '♠10 ♠J ♠Q ♠K ♠A')).toBe(true);
  });

  it('什么都压不了天王炸', () => {
    expect(beats(ten, jokers)).toBe(false);
    expect(beats('♠10 ♠J ♠Q ♠K ♠A', jokers)).toBe(false);
  });
});

describe('选中的牌能否压过桌上的牌', () => {
  it('首出时任何牌型都可以', () => {
    expect(canBeat(best('♠3', L), null)).toBe(true);
  });

  it('逢人配有多种解释时，只返回能压过的那些', () => {
    const table = best('♠5 ♦5 ♣5 ♠3 ♣3', 2);
    const result = playableInterpretations(parseCards('♥2 ♠5 ♣5 ♠6 ♣6'), table, 2);
    expect(shapes(result)).toEqual(['fullHouse:6']);
  });

  it('不成牌型或压不过时返回空', () => {
    const table = best('♠K ♣K', L);
    expect(playableInterpretations(parseCards('♠3 ♠4'), table, L)).toEqual([]);
    expect(playableInterpretations(parseCards('♠Q ♣Q'), table, L)).toEqual([]);
  });
});
