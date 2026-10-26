import { describe, expect, it } from 'vitest';
import { defineRules, newMatch, settleRound, type MatchState, type Seat } from '../src';

const at = (levels: [number, number], declarer: 0 | 1 | null, aceFailures: [number, number] = [0, 0]): MatchState => ({
  levels,
  declarer,
  aceFailures,
  winner: null,
});

describe('升级', () => {
  it('新比赛双方都从 2 打起', () => {
    expect(newMatch()).toEqual({ levels: [2, 2], declarer: null, aceFailures: [0, 0], winner: null });
    expect(newMatch(defineRules({ startLevel: 5 })).levels).toEqual([5, 5]);
  });

  it.each<[Seat[], number]>([
    [[0, 2, 1, 3], 3], // 头游二游同队
    [[0, 1, 2, 3], 2], // 头游三游同队
    [[0, 1, 3, 2], 1], // 头游末游同队
  ])('名次 %j 升 %i 级', (order, up) => {
    const r = settleRound(newMatch(), order);
    expect(r.levelUp).toBe(up);
    expect(r.state.levels).toEqual([2 + up, 2]);
    expect(r.winnerTeam).toBe(0);
  });

  it('座位 1、3 一队', () => {
    const r = settleRound(newMatch(), [1, 3, 0, 2]);
    expect(r.state.levels).toEqual([2, 5]);
    expect(r.state.declarer).toBe(1);
    expect(r.nextLevel).toBe(5);
  });

  it('下一局打头游所在队的级', () => {
    const r = settleRound(at([5, 2], 0), [3, 0, 1, 2]);
    expect(r.state.levels).toEqual([5, 4]);
    expect(r.state.declarer).toBe(1);
    expect(r.nextLevel).toBe(4);
  });

  it('最多升到 A', () => {
    expect(settleRound(at([12, 2], 0), [0, 2, 1, 3]).state.levels).toEqual([14, 2]);
  });

  it('升级数可配置', () => {
    const rules = defineRules({ upgrade: { teammateSecond: 4 } });
    expect(settleRound(newMatch(rules), [0, 2, 1, 3], rules).state.levels).toEqual([6, 2]);
    expect(settleRound(newMatch(rules), [0, 1, 2, 3], rules).state.levels).toEqual([4, 2]);
  });
});

describe('打 A', () => {
  const aRound = (failures: [number, number] = [0, 0]) => at([14, 6], 0, failures);

  it('头游且队友二游或三游：赢得比赛', () => {
    for (const order of [[0, 2, 1, 3], [0, 1, 2, 3]] as Seat[][]) {
      const r = settleRound(aRound(), order);
      expect(r.gameOver).toBe(true);
      expect(r.state.winner).toBe(0);
      expect(r.aceAttempts).toEqual([{ team: 0, success: true, failures: 0, reset: false }]);
      expect(r.tribute.kind).toBe('none');
    }
  });

  it('头游但队友末游：失败一次，仍打 A', () => {
    const r = settleRound(aRound(), [0, 1, 3, 2]);
    expect(r.gameOver).toBe(false);
    expect(r.state.levels).toEqual([14, 6]);
    expect(r.state.aceFailures).toEqual([1, 0]);
    expect(r.nextLevel).toBe(14);
  });

  it('对手拿头游：失败一次，对手正常升级', () => {
    const r = settleRound(aRound(), [1, 0, 3, 2]);
    expect(r.state.aceFailures).toEqual([1, 0]);
    expect(r.state.levels).toEqual([14, 8]);
    expect(r.state.declarer).toBe(1);
  });

  it('默认失败 3 次退回 2', () => {
    const r = settleRound(aRound([2, 0]), [1, 3, 0, 2]);
    expect(r.aceAttempts).toEqual([{ team: 0, success: false, failures: 3, reset: true }]);
    expect(r.state.levels).toEqual([2, 9]);
    expect(r.state.aceFailures).toEqual([0, 0]);
  });

  it('自己拿头游但第 3 次失败：退回 2 再升 1，下一局打本方的 3', () => {
    const r = settleRound(aRound([2, 0]), [0, 1, 3, 2]);
    expect(r.aceAttempts).toEqual([{ team: 0, success: false, failures: 3, reset: true }]);
    expect(r.state.levels).toEqual([3, 6]);
    expect(r.state.declarer).toBe(0);
    expect(r.nextLevel).toBe(3);
  });

  it('失败次数上限和退回的级可配置，0 表示不限', () => {
    const rules = defineRules({ ace: { maxFailures: 2, resetLevel: 10 } });
    expect(settleRound(aRound([1, 0]), [1, 3, 0, 2], rules).state.levels).toEqual([10, 9]);

    const unlimited = defineRules({ ace: { maxFailures: 0 } });
    const r = settleRound(aRound([10, 0]), [1, 3, 0, 2], unlimited);
    expect(r.state.levels).toEqual([14, 9]);
    expect(r.state.aceFailures).toEqual([11, 0]);
  });

  it('默认必须在本队的 A 局才能过 A', () => {
    // 本局打的是对手的 6，自己虽然在 A 且双上，也不算过 A
    const r = settleRound(at([14, 6], 1), [0, 2, 1, 3]);
    expect(r.gameOver).toBe(false);
    expect(r.aceAttempts).toEqual([]);
    expect(r.state.levels).toEqual([14, 6]);
    expect(r.nextLevel).toBe(14);
  });

  it('关闭 mustBeOwnRound 后在对手的局也能过 A', () => {
    const rules = defineRules({ ace: { mustBeOwnRound: false } });
    expect(settleRound(at([14, 6], 1), [0, 2, 1, 3], rules).gameOver).toBe(true);
  });

  it('过 A 条件可配置', () => {
    const strict = defineRules({ ace: { winCondition: 'teammateSecond' } });
    expect(settleRound(aRound(), [0, 1, 2, 3], strict).gameOver).toBe(false);
    expect(settleRound(aRound(), [0, 2, 1, 3], strict).gameOver).toBe(true);

    const loose = defineRules({ ace: { winCondition: 'firstOnly' } });
    expect(settleRound(aRound(), [0, 1, 3, 2], loose).gameOver).toBe(true);
  });

  it('比赛结束后不能再结算', () => {
    const { state } = settleRound(aRound(), [0, 2, 1, 3]);
    expect(() => settleRound(state, [0, 2, 1, 3])).toThrow();
  });
});

describe('参数校验', () => {
  it('名次必须是四个不同座位', () => {
    expect(() => settleRound(newMatch(), [0, 0, 1, 2] as Seat[])).toThrow();
    expect(() => settleRound(newMatch(), [0, 1, 2] as Seat[])).toThrow();
  });

  it('非法规则配置报错', () => {
    expect(() => defineRules({ straightFlushAboveBombSize: 11 })).toThrow();
    expect(() => defineRules({ ace: { resetLevel: 1 } })).toThrow();
  });
});
