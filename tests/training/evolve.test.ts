import { describe, expect, it } from 'vitest';
import { CMAES, eigenSymmetric } from '../../training/evolve/cmaes';
import { playDuplicate, setupOf, teamScore } from '../../training/evolve/match';
import { DEFAULT_ENCODED, decode, encode } from '../../training/evolve/space';
import { cpuTempFromLhm } from '../../training/evolve/thermal';
import { DEFAULT_BOT_PARAMS } from '../../src/game/ai/strategy';

describe('CMA-ES', () => {
  it('特征分解能还原对称矩阵', () => {
    const m = [
      [4, 1, 0.5],
      [1, 3, 0.2],
      [0.5, 0.2, 2],
    ];
    const { values, vectors } = eigenSymmetric(m);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        let v = 0;
        for (let k = 0; k < 3; k++) v += vectors[i][k] * values[k] * vectors[j][k];
        expect(v).toBeCloseTo(m[i][j], 10);
      }
    }
  });

  it('能找到偏移的二次函数的最小值', () => {
    const target = [0.3, -1, 2, 0.5, -0.2, 1.5];
    const f = (x: readonly number[]) => x.reduce((s, v, i) => s + (i + 1) * (v - target[i]) ** 2, 0);
    const es = new CMAES(new Array(6).fill(0), 0.5, { seed: 7 });
    for (let g = 0; g < 300; g++) {
      const xs = es.ask();
      es.tell(xs, xs.map(f));
    }
    es.mean.forEach((v, i) => expect(v).toBeCloseTo(target[i], 3));
  });

  it('存检查点再读回来，后面的结果完全一样', () => {
    const f = (x: readonly number[]) => x.reduce((s, v) => s + v * v, 0);
    const a = new CMAES([1, 2, 3], 0.3, { seed: 3 });
    for (let g = 0; g < 5; g++) {
      const xs = a.ask();
      a.tell(xs, xs.map(f));
    }
    const b = CMAES.fromJSON(JSON.parse(JSON.stringify(a.toJSON())));
    expect(b.ask()).toEqual(a.ask());
  });
});

describe('参数空间', () => {
  it('默认参数编码再解码不变，没有越界惩罚', () => {
    const { params, penalty } = decode(DEFAULT_ENCODED);
    expect(penalty).toBe(0);
    for (const [k, v] of Object.entries(DEFAULT_BOT_PARAMS)) expect(params[k as keyof typeof params]).toBeCloseTo(v, 10);
  });

  it('越界的值截回边界并扣分', () => {
    const u = encode(DEFAULT_BOT_PARAMS).map(() => 1.5);
    const { params, penalty } = decode(u);
    expect(params.breakAt).toBe(15);
    expect(penalty).toBeGreaterThan(0);
  });
});

describe('复式对局', () => {
  it('同一个种子发出同样的牌', () => {
    expect(setupOf(42)).toEqual(setupOf(42));
  });

  it('升级数：双上 +3，队友三游 +2，末游 +1；输的队记负数', () => {
    expect(teamScore([0, 2, 1, 3], 0)).toBe(3);
    expect(teamScore([0, 1, 2, 3], 0)).toBe(2);
    expect(teamScore([0, 1, 3, 2], 0)).toBe(1);
    expect(teamScore([0, 1, 3, 2], 1)).toBe(-1);
  });

  it('同一个种子的复式对局结果可以复现', () => {
    const lineup = { us: [{ difficulty: 'normal' }, { difficulty: 'normal' }], them: [{ difficulty: 'normal' }, { difficulty: 'normal' }] } as const;
    expect(playDuplicate(5, lineup)).toEqual(playDuplicate(5, lineup));
  });

  it('普通机器人打简单机器人，复式下明显占优', () => {
    const lineup = { us: [{ difficulty: 'normal' }, { difficulty: 'normal' }], them: [{ difficulty: 'easy' }, { difficulty: 'easy' }] } as const;
    let score = 0;
    let rounds = 0;
    for (let s = 1; s <= 30; s++) {
      const r = playDuplicate(s, lineup);
      score += r.score;
      rounds += r.rounds;
      expect(r.errors).toBe(0);
    }
    expect(rounds).toBe(60);
    expect(score / rounds).toBeGreaterThan(0.3);
  });
});

describe('温度', () => {
  it('从 LibreHardwareMonitor 的 data.json 里找出 CPU 温度', () => {
    const tree = {
      Text: 'Sensor',
      Children: [
        {
          Text: 'PC',
          Children: [
            {
              Text: 'Intel Core i9-14900K',
              Children: [
                { Text: 'Clocks', Children: [{ Text: 'CPU Package', Value: '5700 MHz' }] },
                {
                  Text: 'Temperatures',
                  Children: [
                    { Text: 'CPU Core #1', Value: '70.0 °C' },
                    { Text: 'CPU Package', Value: '78.0 °C' },
                    { Text: 'Core Max', Value: '81,0 °C' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(cpuTempFromLhm(tree)).toBe(81);
    expect(cpuTempFromLhm({ Text: 'Sensor', Children: [] })).toBeNull();
  });
});
