import { describe, expect, it } from 'vitest';
import {
  GameError,
  cardLabel,
  createRound,
  parseCards,
  passTurn,
  payTribute,
  planTribute,
  playCards,
  returnTribute,
  type RoundState,
  type Seat,
} from '../../src';

// 打 2：测试里不出现 ♥2，避免意外的逢人配
const round = (texts: string[], leader: Seat = 0): RoundState =>
  createRound({ level: 2, hands: texts.map(parseCards), leader });

const ids = (r: RoundState, seat: Seat, labels: string[]) =>
  labels.map((label) => {
    const card = r.hands[seat].find((c) => cardLabel(c) === label);
    if (!card) throw new Error(`座位 ${seat} 没有 ${label}`);
    return card.id;
  });

const play = (r: RoundState, seat: Seat, ...labels: string[]) => playCards(r, seat, ids(r, seat, labels));

describe('轮转', () => {
  it('按座位顺序轮流出牌，没轮到的人不能出', () => {
    const r0 = round(['♠3 ♠9', '♠4 ♠10', '♠5 ♠J', '♠6 ♠Q']);
    const r1 = play(r0, 0, '♠3');
    expect(r1.turn).toBe(1);
    expect(r1.table).toMatchObject({ seat: 0, pattern: { type: 'single', rank: 3 } });
    expect(() => play(r1, 2, '♠5')).toThrow(GameError);
    expect(play(r1, 1, '♠4').turn).toBe(2);
  });

  it('首家不能过', () => {
    expect(() => passTurn(round(['♠3', '♠4', '♠5', '♠6']), 0)).toThrow('首家');
  });

  it('出牌后从手牌里移除', () => {
    const r = play(round(['♠3 ♠9', '♠4', '♠5', '♠6']), 0, '♠9');
    expect(r.hands[0].map(cardLabel)).toEqual(['♠3']);
  });
});

describe('所有人都过后由最后出牌者重新出', () => {
  it('其余三人都过，出牌者获得新一轮的出牌权', () => {
    let r = round(['♠3 ♠K ♠4', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10']);
    r = play(r, 0, '♠K');
    r = passTurn(r, 1);
    r = passTurn(r, 2);
    expect(r.table).not.toBeNull();
    r = passTurn(r, 3);
    expect(r.table).toBeNull();
    expect(r.turn).toBe(0);
    expect(r.passes).toEqual([]);
    // 新一轮开始时清空桌面
    expect(r.actions).toEqual([null, null, null, null]);
    r = play(r, 0, '♠3');
    expect(r.actions[0]).toMatchObject({ kind: 'play' });
    expect(r.actions[1]).toBeNull();
  });

  it('有人压牌后过牌重新计数', () => {
    let r = round(['♠3 ♠4', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10']);
    r = play(r, 0, '♠3');
    r = passTurn(r, 1);
    r = play(r, 2, '♠7');
    r = passTurn(r, 3);
    r = passTurn(r, 0);
    // 座位 1 之前过的是 ♠3，还没对 ♠7 表态
    expect(r.table).not.toBeNull();
    expect(r.turn).toBe(1);
    r = passTurn(r, 1);
    expect(r.table).toBeNull();
    expect(r.turn).toBe(2);
  });
});

describe('出完牌与接风', () => {
  it('头游出完后其余人都过：由对家接风', () => {
    let r = round(['♠A', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10']);
    r = play(r, 0, '♠A');
    expect(r.finishOrder).toEqual([0]);
    expect(r.turn).toBe(1);
    r = passTurn(passTurn(passTurn(r, 1), 2), 3);
    expect(r.table).toBeNull();
    expect(r.turn).toBe(2);
  });

  it('出完的人在轮转中被跳过', () => {
    let r = round(['♠A', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10']);
    r = passTurn(passTurn(passTurn(play(r, 0, '♠A'), 1), 2), 3);
    r = play(r, 2, '♠7');
    expect(r.turn).toBe(3);
    r = play(r, 3, '♠9');
    expect(r.turn).toBe(1);
  });

  it('头游的牌被压过，就照常由压牌的人获得出牌权', () => {
    let r = round(['♠3', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10']);
    r = play(r, 0, '♠3');
    r = play(r, 1, '♠5');
    r = passTurn(passTurn(r, 2), 3);
    expect(r.table).toBeNull();
    expect(r.turn).toBe(1);
  });

  it('同队两人先出完：本局结束（双下）', () => {
    let r = round(['♠A', '♠5 ♠6', '♠K', '♠9 ♠10']);
    r = passTurn(passTurn(passTurn(play(r, 0, '♠A'), 1), 2), 3);
    r = play(r, 2, '♠K');
    expect(r.phase).toBe('over');
    expect(r.finishOrder).toEqual([0, 2, 1, 3]);
  });

  it('前三名决出后本局结束', () => {
    let r = round(['♠3', '♠5', '♠K ♠4', '♠6 ♠7']);
    r = play(r, 0, '♠3');
    r = play(r, 1, '♠5');
    expect(r.finishOrder).toEqual([0, 1]);
    r = play(r, 2, '♠K');
    expect(r.turn).toBe(3);
    r = passTurn(r, 3);
    expect(r.turn).toBe(2);
    r = play(r, 2, '♠4');
    expect(r.phase).toBe('over');
    expect(r.finishOrder).toEqual([0, 1, 2, 3]);
    expect(() => passTurn(r, 3)).toThrow('结束');
  });
});

describe('出牌校验', () => {
  it('不能出别人的牌或不存在的牌', () => {
    const r = round(['♠3', '♠4', '♠5', '♠6']);
    expect(() => playCards(r, 0, r.hands[1].map((c) => c.id))).toThrow('手里没有');
    expect(() => playCards(r, 0, [])).toThrow(GameError);
  });

  it('不成牌型、压不过都会被拒绝', () => {
    const r = round(['♠3 ♠9', '♠4 ♠10', '♠5', '♠6']);
    expect(() => play(r, 0, '♠3', '♠9')).toThrow('不成牌型');
    expect(() => play(play(r, 0, '♠9'), 1, '♠4')).toThrow('压不过');
  });

  it('逢人配有多种解释时按玩家指定的出，默认取最强的', () => {
    const hands = ['♥2 ♠5 ♣5 ♠6 ♣6', '♠3', '♠4', '♠7'];
    const r = round(hands);
    const all = r.hands[0].map((c) => c.id);
    expect(playCards(r, 0, all).table?.pattern.rank).toBe(6);
    expect(playCards(r, 0, all, undefined, { type: 'fullHouse', rank: 5 }).table?.pattern.rank).toBe(5);
    expect(() => playCards(r, 0, all, undefined, { type: 'fullHouse', rank: 7 })).toThrow(GameError);
  });
});

describe('开局进贡', () => {
  const plan = planTribute([0, 1, 2, 3]);
  const hands = () => ['♠3 ♠4 ♠J', '♠5', '♠6', '♠A ♠K ♠7'].map(parseCards);

  it('进贡方手动选牌：不是最大的牌提示不合规定', () => {
    let r = createRound({ level: 2, hands: hands(), leader: 0, tribute: plan });
    expect(r.phase).toBe('tributing');
    expect(r.pendingTributes).toEqual([3]);
    expect(() => play(r, 0, '♠3')).toThrow('进贡');
    expect(() => payTribute(r, 3, ids(r, 3, ['♠K'])[0])).toThrow('不合规定');
    expect(() => payTribute(r, 0, ids(r, 0, ['♠3'])[0])).toThrow('不需要进贡');
    r = payTribute(r, 3, ids(r, 3, ['♠A'])[0]);
    expect(r.phase).toBe('returning');
    expect(r.tribute?.tributes.map((t) => cardLabel(t.card))).toEqual(['♠A']);
  });

  it('双下时两人都选好才交换，贡牌按大小分配', () => {
    const double = planTribute([0, 2, 1, 3]);
    let r = createRound({ level: 2, hands: ['♠3', '♠K ♠4', '♠5', '♠A ♠6'].map(parseCards), leader: 0, tribute: double });
    r = payTribute(r, 1, ids(r, 1, ['♠K'])[0]);
    // 一人选好时还不交换
    expect(r.phase).toBe('tributing');
    expect(r.hands[1]).toHaveLength(2);
    r = payTribute(r, 3, ids(r, 3, ['♠A'])[0]);
    expect(r.tribute?.tributes.map((t) => [t.from, t.to, cardLabel(t.card)])).toEqual([
      [3, 0, '♠A'],
      [1, 2, '♠K'],
    ]);
    expect(r.phase).toBe('returning');
    expect(r.turn).toBe(3);
  });

  it('进贡后等收贡的人还贡才能出牌，进贡者先出', () => {
    let r = createRound({ level: 2, hands: hands(), leader: 0, tribute: plan });
    r = payTribute(r, 3, ids(r, 3, ['♠A'])[0]);
    expect(r.phase).toBe('returning');
    expect(r.turn).toBe(3);
    expect(r.hands[0].map(cardLabel)).toContain('♠A');
    expect(r.pendingReturns).toEqual([{ from: 0, to: 3 }]);
    expect(() => play(r, 3, '♠K')).toThrow('还贡');
    expect(() => returnTribute(r, 1, r.hands[1][0].id)).toThrow('不需要还贡');
    expect(() => returnTribute(r, 0, ids(r, 0, ['♠J'])[0])).toThrow(GameError);

    r = returnTribute(r, 0, ids(r, 0, ['♠4'])[0]);
    expect(r.phase).toBe('playing');
    expect(r.hands[3].map(cardLabel)).toContain('♠4');
    // 还贡的牌公开记录下来
    expect(r.returned.map((x) => [x.from, x.to, cardLabel(x.card)])).toEqual([[0, 3, '♠4']]);
    expect(play(r, 3, '♠K').turn).toBe(0);
  });

  it('抗贡：不进贡，头游先出', () => {
    const anti = ['♠3', '♠5', '♠6', '大王 大王 ♠7'].map(parseCards);
    const r = createRound({ level: 2, hands: anti, leader: 0, tribute: plan });
    expect(r.phase).toBe('playing');
    expect(r.tribute?.antiTribute).toBe(true);
    expect(r.turn).toBe(0);
  });
});
