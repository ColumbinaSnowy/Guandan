import { describe, expect, it } from 'vitest';
import {
  applyReturn,
  cardLabel,
  defineRules,
  parseCards,
  planTribute,
  resolveTribute,
  returnCandidates,
  settleRound,
  newMatch,
  transferCards,
  tributeCandidates,
  type Card,
} from '../src';

// 打 5：♥5 是逢人配
const L = 5;
const labels = (cards: readonly Card[]) => cards.map(cardLabel);
const hands = (...texts: string[]) => texts.map(parseCards);

describe('进贡关系', () => {
  it('双下：三游、末游都要进贡', () => {
    expect(planTribute([0, 2, 1, 3])).toEqual({ kind: 'double', payers: [1, 3], receivers: [0, 2], leader: 0 });
  });

  it('单下：末游向头游进贡', () => {
    expect(planTribute([0, 1, 2, 3])).toEqual({ kind: 'single', payers: [3], receivers: [0], leader: 0 });
  });

  it('头游和末游同队：默认按字面由末游进贡，可配置', () => {
    expect(planTribute([0, 1, 3, 2])).toMatchObject({ kind: 'single', payers: [2], receivers: [0] });
    const third = defineRules({ tribute: { firstAndLastTeammates: 'thirdPays' } });
    expect(planTribute([0, 1, 3, 2], third)).toMatchObject({ kind: 'single', payers: [3], receivers: [0] });
    const none = defineRules({ tribute: { firstAndLastTeammates: 'none' } });
    expect(planTribute([0, 1, 3, 2], none).kind).toBe('none');
  });

  it('可以整体关闭进贡', () => {
    expect(planTribute([0, 2, 1, 3], defineRules({ tribute: { enabled: false } })).kind).toBe('none');
  });

  it('结算结果里带着下一局的进贡关系', () => {
    expect(settleRound(newMatch(), [1, 3, 2, 0]).tribute).toMatchObject({ kind: 'double', payers: [2, 0] });
  });
});

describe('贡牌', () => {
  it('进贡最大的牌，红桃级牌除外', () => {
    expect(labels(tributeCandidates(parseCards('♥5 ♠5 ♠A ♠3'), L))).toEqual(['♠5']);
    expect(labels(tributeCandidates(parseCards('♥5 ♠A ♠3'), L))).toEqual(['♠A']);
    expect(labels(tributeCandidates(parseCards('♥5 大王 ♠A'), L))).toEqual(['大王']);
    expect(labels(tributeCandidates(parseCards('♥5 ♠A ♣A ♠3'), L))).toEqual(['♠A', '♣A']);
  });

  it('关闭逢人配后红桃级牌也要进贡', () => {
    expect(labels(tributeCandidates(parseCards('♥5 ♠A'), L, defineRules({ wildcards: false })))).toEqual(['♥5']);
  });

  it('还贡只能还 10 及以下，级牌不行', () => {
    expect(labels(returnCandidates(parseCards('♠3 ♠10 ♠J ♠5 小王'), L))).toEqual(['♠3', '♠10']);
  });

  it('没有 10 及以下的牌时可以还最小的', () => {
    expect(labels(returnCandidates(parseCards('♠Q ♠J ♣J ♠5'), L))).toEqual(['♠J', '♣J']);
  });
});

describe('单贡流程', () => {
  const setup = () => hands('♠3 ♠4 ♠J ♠5', '♠6', '♠7', '♥5 ♠A ♠K ♠3');
  const plan = planTribute([0, 1, 2, 3]);

  it('末游把最大的牌贡给头游，进贡者先出', () => {
    const h = setup();
    const res = resolveTribute(plan, h, L);
    expect(res.antiTribute).toBe(false);
    expect(res.tributes.map((t) => [t.from, t.to, cardLabel(t.card)])).toEqual([[3, 0, '♠A']]);
    expect(res.returns).toEqual([{ from: 0, to: 3 }]);
    expect(res.firstPlayer).toBe(3);

    const after = transferCards(h, res.tributes);
    expect(labels(after[3])).toEqual(['♥5', '♠K', '♠3']);
    expect(labels(after[0])).toContain('♠A');
    // 不修改入参
    expect(h[3]).toHaveLength(4);
  });

  it('还贡：10 及以下可以，J 和级牌不行', () => {
    const before = setup();
    const res = resolveTribute(plan, before, L);
    const h = transferCards(before, res.tributes);
    const [ret] = res.returns;
    const [three, four, jack, five] = h[0];
    expect(() => applyReturn(h, ret, jack, L)).toThrow();
    expect(() => applyReturn(h, ret, five, L)).toThrow();
    const after = applyReturn(h, ret, four, L);
    expect(labels(after[3])).toContain('♠4');
    expect(after[0]).not.toContain(four);
    expect(after[0]).toContain(three);
  });

  it('同样大的牌可以自己挑，但不能挑小的', () => {
    const h = hands('♠3', '♠6', '♠7', '♠A ♣A ♠3');
    expect(cardLabel(resolveTribute(plan, h, L, undefined, { 3: h[3][1] }).tributes[0].card)).toBe('♣A');
    expect(() => resolveTribute(plan, h, L, undefined, { 3: h[3][2] })).toThrow();
  });
});

describe('双下流程', () => {
  const plan = planTribute([0, 2, 1, 3]);

  it('大的贡给头游，小的贡给二游，贡大牌的先出', () => {
    const h = hands('♠3', '♠K ♠3', '♠4', '大王 ♠4');
    const res = resolveTribute(plan, h, L);
    expect(res.tributes.map((t) => [t.from, t.to, cardLabel(t.card)])).toEqual([
      [3, 0, '大王'],
      [1, 2, '♠K'],
    ]);
    expect(res.returns).toEqual([
      { from: 0, to: 3 },
      { from: 2, to: 1 },
    ]);
    expect(res.firstPlayer).toBe(3);
  });

  it('贡牌一样大：头游的下家贡给头游', () => {
    const res = resolveTribute(plan, hands('♠3', '♠A', '♠4', '♣A'), L);
    expect(res.tributes.map((t) => [t.from, t.to])).toEqual([
      [1, 0],
      [3, 2],
    ]);
    expect(res.firstPlayer).toBe(1);

    // 头游是座位 1 时，下家是座位 2
    const res2 = resolveTribute(planTribute([1, 3, 0, 2]), hands('♠A', '♠3', '♣A', '♠4'), L);
    expect(res2.tributes.map((t) => [t.from, t.to])).toEqual([
      [2, 1],
      [0, 3],
    ]);
  });
});

describe('抗贡', () => {
  it('单下：末游一人有两个大王', () => {
    const res = resolveTribute(planTribute([0, 1, 2, 3]), hands('♠3', '♠4', '♠6', '大王 大王 ♠3'), L);
    expect(res).toEqual({ antiTribute: true, tributes: [], returns: [], firstPlayer: 0 });
  });

  it('双下：两人合计两个大王', () => {
    const res = resolveTribute(planTribute([0, 2, 1, 3]), hands('♠3', '大王 ♠3', '♠4', '大王 ♠4'), L);
    expect(res.antiTribute).toBe(true);
    expect(res.firstPlayer).toBe(0);
  });

  it('只有一个大王：照常进贡，贡的就是大王', () => {
    const res = resolveTribute(planTribute([0, 1, 2, 3]), hands('♠3', '♠4', '♠6', '大王 小王 ♠3'), L);
    expect(res.antiTribute).toBe(false);
    expect(cardLabel(res.tributes[0].card)).toBe('大王');
  });

  it('头游和末游同队：末游有两个大王也能抗贡，三游不进贡', () => {
    const plan = planTribute([0, 1, 3, 2]);
    expect(plan.payers).toEqual([2]);
    const anti = resolveTribute(plan, hands('♠3', '♠A', '大王 大王 ♠4', '♠K'), L);
    expect(anti).toEqual({ antiTribute: true, tributes: [], returns: [], firstPlayer: 0 });
    // 两个大王在三游手里不算，末游照常进贡
    const paid = resolveTribute(plan, hands('♠3', '大王 大王', '♠A ♠4', '♠K'), L);
    expect(paid.tributes.map((t) => [t.from, t.to, cardLabel(t.card)])).toEqual([[2, 0, '♠A']]);
  });

  it('赢家手里的大王不算', () => {
    const res = resolveTribute(planTribute([0, 1, 2, 3]), hands('大王', '大王', '♠6', '♠A ♠3'), L);
    expect(res.antiTribute).toBe(false);
  });

  it('可以关闭抗贡', () => {
    const rules = defineRules({ tribute: { antiTributeBigJokers: 0 } });
    const res = resolveTribute(planTribute([0, 1, 2, 3]), hands('♠3', '♠4', '♠6', '大王 大王 ♠3'), L, rules);
    expect(res.antiTribute).toBe(false);
    expect(cardLabel(res.tributes[0].card)).toBe('大王');
  });
});
