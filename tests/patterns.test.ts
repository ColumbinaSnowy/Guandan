import { describe, expect, it } from 'vitest';
import { defineRules, identify, parseCards } from '../src';
import { id, shapes } from './helpers';

// 不涉及逢人配的用例打 9，避免 ♥2 之类意外成为万能牌
const L = 9;

describe('基本牌型', () => {
  it('单张，包括级牌和王', () => {
    expect(shapes(id('♠3', L))).toEqual(['single:3']);
    expect(shapes(id('♠9', L))).toEqual(['single:15']);
    expect(shapes(id('小王', L))).toEqual(['single:16']);
    expect(shapes(id('大王', L))).toEqual(['single:17']);
  });

  it('对子；一对王必须同为大王或同为小王', () => {
    expect(shapes(id('♠8 ♥8', L))).toEqual(['pair:8']);
    expect(shapes(id('小王 小王', L))).toEqual(['pair:16']);
    expect(id('小王 大王', L)).toEqual([]);
    expect(id('♠8 ♥7', L)).toEqual([]);
  });

  it('三张', () => {
    expect(shapes(id('♠8 ♥8 ♣8', L))).toEqual(['triple:8']);
  });

  it('三带二按三张的大小记', () => {
    expect(shapes(id('♠8 ♥8 ♣8 ♠4 ♣4', L))).toEqual(['fullHouse:8']);
    expect(shapes(id('♠4 ♣4 ♠K ♥K ♣K', L))).toEqual(['fullHouse:13']);
    expect(id('♠8 ♥8 ♣8 ♠4 ♣5', L)).toEqual([]);
  });

  it('三张和对子同点数就是 5 张炸弹，不算三带二', () => {
    expect(shapes(id('♠8 ♥8 ♣8 ♠8 ♣8', L))).toEqual(['bomb:8']);
    // 逢人配补出来的也一样
    expect(shapes(id('♥2 ♠8 ♥8 ♣8 ♠8', 2))).toEqual(['bomb:8']);
  });

  it('三带二带一对王：默认允许，可配置关闭', () => {
    expect(shapes(id('♠8 ♥8 ♣8 小王 小王', L))).toEqual(['fullHouse:8']);
    expect(id('♠8 ♥8 ♣8 小王 小王', L, defineRules({ fullHouseJokerPair: false }))).toEqual([]);
    expect(id('♠8 ♥8 ♣8 小王 大王', L)).toEqual([]);
  });

  it('顺子必须正好 5 张', () => {
    expect(shapes(id('♠3 ♥4 ♣5 ♠6 ♦7', L))).toEqual(['straight:7']);
    expect(id('♠3 ♥4 ♣5 ♠6', L)).toEqual([]);
    expect(id('♠3 ♥4 ♣5 ♠6 ♦7 ♣8', L)).toEqual([]);
    expect(id('♠3 ♥4 ♣5 ♠6 ♦8', L)).toEqual([]);
  });

  it('三连对', () => {
    expect(shapes(id('♠3 ♥3 ♠4 ♥4 ♠5 ♥5', L))).toEqual(['tube:5']);
    expect(id('♠3 ♥3 ♠4 ♥4 ♠6 ♥6', L)).toEqual([]);
    expect(id('♠3 ♥3 ♠4 ♥4', L)).toEqual([]);
  });

  it('钢板', () => {
    expect(shapes(id('♠7 ♥7 ♣7 ♠8 ♥8 ♣8', L))).toEqual(['plate:8']);
    expect(id('♠7 ♥7 ♣7 ♠10 ♥10 ♣10', L)).toEqual([]);
  });

  it('炸弹 4 到 8 张，张数记在 length', () => {
    const four = id('♠8 ♥8 ♣8 ♦8', L);
    expect(shapes(four)).toEqual(['bomb:8']);
    expect(four[0].length).toBe(4);
    const eight = id('♠8 ♠8 ♥8 ♥8 ♣8 ♣8 ♦8 ♦8', L);
    expect(shapes(eight)).toEqual(['bomb:8']);
    expect(eight[0].length).toBe(8);
  });

  it('同花顺只算同花顺（炸弹），不再另算普通顺子', () => {
    expect(shapes(id('♠3 ♠4 ♠5 ♠6 ♠7', L))).toEqual(['straightFlush:7']);
  });

  it('四个王是天王炸', () => {
    expect(shapes(id('小王 小王 大王 大王', L))).toEqual(['jokerBomb:17']);
    expect(id('小王 小王 大王', L)).toEqual([]);
  });

  it('王不能进顺子、连对、钢板', () => {
    expect(id('♠10 ♠J ♠Q ♠K 小王', L)).toEqual([]);
    expect(id('♠K ♥K 小王 小王 大王 大王', L)).toEqual([]);
  });

  it('其它组合不成牌型', () => {
    expect(id('♠3 ♠3 ♠4 ♠4', L)).toEqual([]);
    expect(id('♠3 ♠3 ♠3 ♠4', L)).toEqual([]);
    expect(id('', L)).toEqual([]);
  });
});

describe('A 在顺子、连对、钢板里的位置', () => {
  it('A 可以在顶端：10JQKA 是最大的顺子', () => {
    expect(shapes(id('♠10 ♥J ♣Q ♠K ♦A', L))).toEqual(['straight:14']);
  });

  it('A 可以当 1：A2345 是最小的顺子，记为 5', () => {
    expect(shapes(id('♠A ♣2 ♣3 ♠4 ♦5', L))).toEqual(['straight:5']);
  });

  it('不能绕过 2 首尾相接', () => {
    expect(id('♠J ♥Q ♣K ♠A ♦2', L)).toEqual([]);
    expect(id('♠Q ♥K ♣A ♠2 ♦3', L)).toEqual([]);
    expect(id('♠K ♥A ♣2 ♠3 ♦4', L)).toEqual([]);
  });

  it('关闭 aceLowInSequences 后 A2345 不成顺子', () => {
    const rules = defineRules({ aceLowInSequences: false });
    expect(id('♠A ♣2 ♣3 ♠4 ♦5', L, rules)).toEqual([]);
    expect(shapes(id('♠10 ♥J ♣Q ♠K ♦A', L, rules))).toEqual(['straight:14']);
  });

  it('三连对：AA2233 和 QQKKAA 可以，KKAA22 不行', () => {
    expect(shapes(id('♠A ♥A ♠2 ♣2 ♠3 ♥3', L))).toEqual(['tube:3']);
    expect(shapes(id('♠Q ♥Q ♠K ♥K ♠A ♥A', L))).toEqual(['tube:14']);
    expect(id('♠K ♥K ♠A ♥A ♠2 ♣2', L)).toEqual([]);
  });

  it('钢板：AAA222 和 KKKAAA 可以', () => {
    expect(shapes(id('♠A ♥A ♣A ♠2 ♣2 ♦2', L))).toEqual(['plate:2']);
    expect(shapes(id('♠K ♥K ♣K ♠A ♥A ♣A', L))).toEqual(['plate:14']);
  });

  it('A 同花顺：♠10JQKA 与 ♠A2345', () => {
    expect(shapes(id('♠10 ♠J ♠Q ♠K ♠A', L))).toEqual(['straightFlush:14']);
    expect(shapes(id('♠A ♠2 ♠3 ♠4 ♠5', L))).toEqual(['straightFlush:5']);
  });
});

describe('级牌', () => {
  it('单张、对子、炸弹里级牌比 A 大', () => {
    expect(shapes(id('♠5', 5))).toEqual(['single:15']);
    expect(shapes(id('♠5 ♣5', 5))).toEqual(['pair:15']);
    expect(shapes(id('♠5 ♣5 ♦5 ♦5', 5))).toEqual(['bomb:15']);
  });

  it('在顺子里级牌回到原来的位置', () => {
    expect(shapes(id('♠3 ♣4 ♠5 ♠6 ♦7', 5))).toEqual(['straight:7']);
    expect(shapes(id('♠10 ♣J ♠Q ♠K ♦A', 14))).toEqual(['straight:14']);
  });
});

describe('逢人配（红桃级牌）', () => {
  it('配成对子，并记录替代方式', () => {
    const [p, ...rest] = id('♥5 ♠9', 5);
    expect(rest).toEqual([]);
    expect(p.type).toBe('pair');
    expect(p.rank).toBe(9);
    expect(p.substitutions).toHaveLength(1);
    expect(p.substitutions[0].rank).toBe(9);
  });

  it('单出或只出逢人配时就当级牌本身', () => {
    expect(shapes(id('♥5', 5))).toEqual(['single:15']);
    expect(shapes(id('♥5 ♥5', 5))).toEqual(['pair:15']);
    expect(shapes(id('♥5 ♠5', 5))).toEqual(['pair:15']);
    expect(id('♥5 ♠5', 5)[0].substitutions).toEqual([]);
  });

  it('不能当大小王', () => {
    expect(id('♥5 小王', 5)).toEqual([]);
    expect(id('♥5 小王 小王', 5)).toEqual([]);
    expect(id('♥5 小王 小王 大王', 5)).toEqual([]);
  });

  it('补成炸弹，最多 10 张', () => {
    const four = id('♥2 ♠7 ♣7 ♦7', 2);
    expect(shapes(four)).toEqual(['bomb:7']);
    expect(four[0].length).toBe(4);
    const ten = id('♠9 ♠9 ♥9 ♥9 ♣9 ♣9 ♦9 ♦9 ♥2 ♥2', 2);
    expect(shapes(ten)).toEqual(['bomb:9']);
    expect(ten[0].length).toBe(10);
  });

  it('补成同花顺：替代的花色跟着其余四张走', () => {
    const [p, ...rest] = id('♥5 ♠3 ♠4 ♠6 ♠7', 5);
    expect(rest).toEqual([]);
    expect(p.type).toBe('straightFlush');
    expect(p.rank).toBe(7);
    expect(p.substitutions[0]).toMatchObject({ rank: 5, suit: 'S' });
  });

  it('其余四张不同花时只能是普通顺子', () => {
    expect(shapes(id('♥5 ♠3 ♣4 ♠6 ♠7', 5))).toEqual(['straight:7']);
  });

  it('补在顺子两端或中间：返回所有可能', () => {
    // 两张逢人配 + ♠3♠4♠6：可以是 ♠3-♠7 或 ♠2-♠6
    expect(shapes(id('♥5 ♥5 ♠3 ♠4 ♠6', 5))).toEqual(['straightFlush:7', 'straightFlush:6']);
  });

  it('一手牌可以配成多种三带二', () => {
    expect(shapes(id('♥2 ♠5 ♣5 ♠6 ♣6', 2))).toEqual(['fullHouse:6', 'fullHouse:5']);
  });

  it('两张逢人配可以组成连对或钢板', () => {
    const result = shapes(id('♥2 ♥2 ♠4 ♣4 ♠5 ♣5', 2));
    expect(result).toHaveLength(3);
    expect(result).toEqual(expect.arrayContaining(['tube:6', 'tube:5', 'plate:5']));
  });

  it('逢人配可以配 A 当 1 的顺子', () => {
    expect(shapes(id('♥7 ♠A ♣2 ♠3 ♦4', 7))).toEqual(['straight:5']);
  });

  it('关闭逢人配后红桃级牌只是普通级牌', () => {
    const rules = defineRules({ wildcards: false });
    expect(identify(parseCards('♥2 ♠9'), 2, rules)).toEqual([]);
    expect(shapes(identify(parseCards('♥2 ♠2'), 2, rules))).toEqual(['pair:15']);
  });

  it('只有当前级的红桃才是逢人配', () => {
    // 打 2 时 ♥5 是普通的 5
    expect(id('♥5 ♠9', 2)).toEqual([]);
  });
});
