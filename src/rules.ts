/** 打 A 成功的条件 */
export type AceWinCondition =
  | 'teammateNotLast' // 头游且队友不是末游（默认）
  | 'teammateSecond' // 必须一二名（双上）
  | 'firstOnly'; // 拿到头游即可

/** 头游和末游是队友时由谁进贡 */
export type FirstLastTeammatesTribute =
  | 'lastPays' // 照字面：末游向头游进贡（默认）
  | 'thirdPays' // 由输方中名次较差的三游进贡
  | 'none'; // 不进贡

export interface RuleConfig {
  /** 逢人配：红桃级牌可以当除大小王外的任意牌 */
  readonly wildcards: boolean;
  /** 同花顺比 N 张炸弹大、比 N+1 张炸弹小（默认 5） */
  readonly straightFlushAboveBombSize: number;
  /** 顺子、三连对、钢板里 A 能否当 1 用（A2345、AA2233、AAA222） */
  readonly aceLowInSequences: boolean;
  /** 三带二的对子能否是一对王 */
  readonly fullHouseJokerPair: boolean;
  /** 开局双方都从几打起 */
  readonly startLevel: number;
  /** 头游所在队按队友名次升几级 */
  readonly upgrade: {
    readonly teammateSecond: number;
    readonly teammateThird: number;
    readonly teammateLast: number;
  };
  readonly ace: {
    readonly winCondition: AceWinCondition;
    /** 是否必须在本队的 A 局（本局打的是本队的级）才算过 A */
    readonly mustBeOwnRound: boolean;
    /** 打 A 失败多少次后退回 resetLevel；0 表示不限次数 */
    readonly maxFailures: number;
    readonly resetLevel: number;
  };
  readonly tribute: {
    readonly enabled: boolean;
    /** 进贡方合计持有这么多张大王即可抗贡；0 表示不允许抗贡 */
    readonly antiTributeBigJokers: number;
    /** 还贡的牌点数不能超过这个值（级牌已被提到 A 之上，因此不能拿来还贡） */
    readonly returnMaxRank: number;
    readonly firstAndLastTeammates: FirstLastTeammatesTribute;
  };
}

export const DEFAULT_RULES: RuleConfig = {
  wildcards: true,
  straightFlushAboveBombSize: 5,
  aceLowInSequences: true,
  fullHouseJokerPair: true,
  startLevel: 2,
  upgrade: { teammateSecond: 3, teammateThird: 2, teammateLast: 1 },
  ace: { winCondition: 'teammateNotLast', mustBeOwnRound: true, maxFailures: 3, resetLevel: 2 },
  tribute: { enabled: true, antiTributeBigJokers: 2, returnMaxRank: 10, firstAndLastTeammates: 'lastPays' },
};

export type RuleOverrides = {
  [K in keyof RuleConfig]?: RuleConfig[K] extends object ? Partial<RuleConfig[K]> : RuleConfig[K];
};

function check(ok: boolean, message: string): void {
  if (!ok) throw new Error(`规则配置错误：${message}`);
}

const isInt = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** 在默认规则上覆盖部分选项，并校验取值 */
export function defineRules(overrides: RuleOverrides = {}): RuleConfig {
  const rules: RuleConfig = {
    ...DEFAULT_RULES,
    ...overrides,
    upgrade: { ...DEFAULT_RULES.upgrade, ...overrides.upgrade },
    ace: { ...DEFAULT_RULES.ace, ...overrides.ace },
    tribute: { ...DEFAULT_RULES.tribute, ...overrides.tribute },
  };
  check(isInt(rules.straightFlushAboveBombSize, 3, 10), 'straightFlushAboveBombSize 必须是 3-10 的整数');
  check(isInt(rules.startLevel, 2, 14), 'startLevel 必须是 2-14');
  check(isInt(rules.ace.resetLevel, 2, 14), 'ace.resetLevel 必须是 2-14');
  check(isInt(rules.ace.maxFailures, 0, 99), 'ace.maxFailures 必须是非负整数');
  for (const [k, v] of Object.entries(rules.upgrade)) check(isInt(v, 0, 12), `upgrade.${k} 必须是 0-12 的整数`);
  check(isInt(rules.tribute.antiTributeBigJokers, 0, 2), 'tribute.antiTributeBigJokers 必须是 0-2');
  check(isInt(rules.tribute.returnMaxRank, 2, 14), 'tribute.returnMaxRank 必须是 2-14');
  return rules;
}
