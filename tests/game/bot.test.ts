import { describe, expect, it } from 'vitest';
import { cardLabel, chooseBotMove, chooseBotReturn, createRound, parseCards, type RoundState, type Seat } from '../../src';
import { best } from '../helpers';

const L = 2;

const MANY = '♣3 ♣4 ♣5 ♣6 ♣7 ♣8';

/** 座位 0 是机器人，桌上是 owner 出的 table；nextHand 是下家（座位 1）的手牌 */
function state(hand: string, table?: { owner: Seat; cards: string }, nextHand = MANY): RoundState {
  const r = createRound({ level: L, hands: [hand, nextHand, MANY, MANY].map(parseCards), leader: 0 });
  return table ? { ...r, table: { seat: table.owner, pattern: best(table.cards, L) } } : r;
}

const moveLabels = (r: RoundState) => {
  const m = chooseBotMove(r, 0);
  return m.t === 'pass' ? 'pass' : m.cardIds.map((id) => cardLabel(r.hands[0].find((c) => c.id === id)!)).join(' ');
};

describe('机器人', () => {
  it('先出时出最小的对子或单张', () => {
    expect(moveLabels(state('♠3 ♣3 ♠9 大王'))).toBe('♠3 ♣3');
    expect(moveLabels(state('♠4 ♠9 ♣9'))).toBe('♠4');
  });

  it('先出时不动逢人配', () => {
    expect(moveLabels(state('♥2 ♠3 ♠9'))).toBe('♠3');
    expect(moveLabels(state('♥2'))).toBe('♥2');
  });

  it('跟牌出能压过的最小牌，不先用炸弹', () => {
    expect(moveLabels(state('♠6 ♠K ♠9 ♣9 ♦9 ♥9', { owner: 1, cards: '♠5' }))).toBe('♠6');
  });

  it('只有炸弹能压时用最小的炸弹（先比张数再比点数）', () => {
    // 有四个 9 和五个 3：最小的是 4 张 3
    expect(moveLabels(state('♠9 ♣9 ♦9 ♥9 ♠3 ♠3 ♣3 ♦3 ♥3', { owner: 1, cards: '大王' }))).toBe('♠3 ♠3 ♣3 ♦3');
    expect(moveLabels(state('♠9 ♣9 ♦9 ♥9 ♠3 ♠3 ♣3', { owner: 1, cards: '大王' }))).toBe('♠9 ♣9 ♦9 ♥9');
  });

  it('压不过就过，队友的牌不压', () => {
    expect(moveLabels(state('♠3 ♠4', { owner: 1, cards: '♠K' }))).toBe('pass');
    expect(moveLabels(state('♠A', { owner: 2, cards: '♠K' }))).toBe('pass');
  });

  it('下家快出完时顶掉队友的牌：用最大的非炸弹', () => {
    const partner = { owner: 2 as Seat, cards: '♠5' };
    expect(moveLabels(state('♠6 ♠K ♠A', partner, '♦3 ♦4 ♦5'))).toBe('♠A');
    // 下家牌还多：不压队友
    expect(moveLabels(state('♠6 ♠K ♠A', partner))).toBe('pass');
    // 只有炸弹能压：不炸队友
    expect(moveLabels(state('♠9 ♣9 ♦9 ♥9', { owner: 2, cards: '大王' }, '♦3'))).toBe('pass');
  });

  it('下家是队友时（对手已出完）不压队友', () => {
    const r = state('♠A', { owner: 2, cards: '♠5' }, '');
    // 座位 1 已出完，下家变成座位 2（队友）；座位 3 牌多
    expect(moveLabels(r)).toBe('pass');
  });

  it('还贡还最小的牌', () => {
    expect(cardLabel(chooseBotReturn(parseCards('♠A ♠10 ♠3 ♠J'), L))).toBe('♠3');
  });
});
