import { identify, parseCards, type Pattern, type RuleConfig } from '../src';

/** 识别结果简写成 "type:rank"，方便断言 */
export const shapes = (patterns: readonly Pattern[]) => patterns.map((p) => `${p.type}:${p.rank}`);

export const id = (text: string, level: number, rules?: RuleConfig) => identify(parseCards(text), level, rules);

/** 取最强的那种解释；不成牌型时直接报错，避免测试里拿到 undefined */
export function best(text: string, level: number, rules?: RuleConfig): Pattern {
  const [p] = id(text, level, rules);
  if (!p) throw new Error(`不成牌型：${text}`);
  return p;
}
