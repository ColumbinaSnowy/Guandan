/**
 * 参数空间：CMA-ES 在每个参数都归一化到 [0, 1] 的空间里搜索，这里负责来回换算。
 * 超出范围的值先截回边界，再按超出的距离扣分，让分布自己退回范围内。
 */
import { DEFAULT_BOT_PARAMS, type BotParams } from '../../src/game/ai/strategy';

/** sureFinish 只是对比测试用的开关，不进化 */
export type ParamKey = Exclude<keyof BotParams, 'sureFinish'>;

/** 每个参数的取值范围（原来写死的默认值都在范围内） */
export const BOUNDS: Record<ParamKey, readonly [number, number]> = {
  breakAt: [0, 15],
  bigCardsAt: [0, 15],
  looseAt: [0, 15],
  extraHands: [-1, 3],
  smallTableMax: [2, 17],
  bombAt: [0, 15],
  bombFinishHands: [0, 6],
  safeFourBombHands: [0, 12],
  overBombCheckHands: [0, 6],
  overtakePartnerHands: [0, 4],
  blockNextAt: [0, 10],
  sureLeadHands: [0, 8],
  helpPartnerAt: [0, 15],
  leadLoosePenalty: [-5, 8],
  leadBlockedBonus: [-5, 15],
};

export const KEYS = Object.keys(BOUNDS) as ParamKey[];

/** 超出 [0, 1] 时每单位距离平方扣多少分（分数单位是「每局升级数」） */
const OUT_OF_BOUNDS_PENALTY = 1;

export function encode(params: BotParams): number[] {
  return KEYS.map((k) => {
    const [lo, hi] = BOUNDS[k];
    return (params[k] - lo) / (hi - lo);
  });
}

export function decode(u: readonly number[]): { params: BotParams; penalty: number } {
  let penalty = 0;
  const out: Record<string, number> = {};
  KEYS.forEach((k, i) => {
    const [lo, hi] = BOUNDS[k];
    const clipped = Math.min(1, Math.max(0, u[i]));
    penalty += (u[i] - clipped) ** 2 * OUT_OF_BOUNDS_PENALTY;
    out[k] = lo + clipped * (hi - lo);
  });
  return { params: out as unknown as BotParams, penalty };
}

export const DEFAULT_ENCODED = encode(DEFAULT_BOT_PARAMS);

/** 参数文件里只写和默认值不同的部分也可以 */
export function withDefaults(partial: Partial<BotParams>): BotParams {
  return { ...DEFAULT_BOT_PARAMS, ...partial };
}

export function formatParams(params: BotParams): string {
  return KEYS.map((k) => {
    const v = params[k];
    const d = DEFAULT_BOT_PARAMS[k];
    return `  ${k.padEnd(22)} ${v.toFixed(2).padStart(7)}   (原来 ${d})`;
  }).join('\n');
}
