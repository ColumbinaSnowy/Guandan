import { ACE, assertFinishOrder, partnerOf, teamOf, type Seat, type Team } from './cards';
import { DEFAULT_RULES, type RuleConfig } from './rules';
import { planTribute, type TributePlan } from './tribute';

export interface MatchState {
  /** 两队各自打到几（2-14） */
  readonly levels: readonly [number, number];
  /** 本局打的是哪一队的级（上一局头游所在队）；第一局为 null */
  readonly declarer: Team | null;
  /** 两队累计打 A 失败次数 */
  readonly aceFailures: readonly [number, number];
  /** 过 A 获胜的队；未结束为 null */
  readonly winner: Team | null;
}

export interface AceAttempt {
  readonly team: Team;
  readonly success: boolean;
  /** 累计失败次数（含本局） */
  readonly failures: number;
  /** 本局是否因失败次数到上限而退回 */
  readonly reset: boolean;
}

export interface RoundSettlement {
  readonly state: MatchState;
  readonly winnerTeam: Team;
  /** 按名次应升的级数（打 A 成功时实际不升；被退回时从退回的级往上升） */
  readonly levelUp: number;
  readonly gameOver: boolean;
  readonly aceAttempts: readonly AceAttempt[];
  /** 下一局打几 */
  readonly nextLevel: number;
  readonly tribute: TributePlan;
}

export function newMatch(rules: RuleConfig = DEFAULT_RULES): MatchState {
  return { levels: [rules.startLevel, rules.startLevel], declarer: null, aceFailures: [0, 0], winner: null };
}

/** 本局打几 */
export function currentLevel(state: MatchState): number {
  return state.levels[state.declarer ?? 0];
}

/** 队友名次：1 二游，2 三游，3 末游 */
function meetsAceCondition(partnerPlace: number, rules: RuleConfig): boolean {
  switch (rules.ace.winCondition) {
    case 'teammateNotLast':
      return partnerPlace < 3;
    case 'teammateSecond':
      return partnerPlace === 1;
    case 'firstOnly':
      return true;
  }
}

/**
 * 一局结束后结算：升级、打 A 判定，以及下一局的进贡关系。
 * finishOrder 为名次，头游在前，例如 [2, 0, 1, 3]。
 */
export function settleRound(
  state: MatchState,
  finishOrder: readonly Seat[],
  rules: RuleConfig = DEFAULT_RULES,
): RoundSettlement {
  if (state.winner !== null) throw new Error('比赛已经结束');
  assertFinishOrder(finishOrder);

  const first = finishOrder[0];
  const winnerTeam = teamOf(first);
  const partnerPlace = finishOrder.indexOf(partnerOf(first));
  const { teammateSecond, teammateThird, teammateLast } = rules.upgrade;
  const levelUp = [teammateSecond, teammateThird, teammateLast][partnerPlace - 1];

  const levels: [number, number] = [state.levels[0], state.levels[1]];
  const failures: [number, number] = [state.aceFailures[0], state.aceFailures[1]];
  const isOwnRound = (t: Team) => state.declarer === null || state.declarer === t;
  const attempts: AceAttempt[] = [];
  let gameOver = false;

  if (
    levels[winnerTeam] === ACE &&
    (isOwnRound(winnerTeam) || !rules.ace.mustBeOwnRound) &&
    meetsAceCondition(partnerPlace, rules)
  ) {
    gameOver = true;
    attempts.push({ team: winnerTeam, success: true, failures: failures[winnerTeam], reset: false });
  } else {
    for (const t of [0, 1] as const) {
      if (levels[t] !== ACE || !isOwnRound(t)) continue;
      failures[t]++;
      const reset = rules.ace.maxFailures > 0 && failures[t] >= rules.ace.maxFailures;
      attempts.push({ team: t, success: false, failures: failures[t], reset });
      if (reset) {
        levels[t] = rules.ace.resetLevel;
        failures[t] = 0;
      }
    }
    // 先退回再升级：第 3 次失败但自己拿了头游（队友末游），退回 2 再升 1，下一局打 3
    levels[winnerTeam] = Math.min(ACE, levels[winnerTeam] + levelUp);
  }

  const next: MatchState = {
    levels,
    declarer: winnerTeam,
    aceFailures: failures,
    winner: gameOver ? winnerTeam : null,
  };
  return {
    state: next,
    winnerTeam,
    levelUp,
    gameOver,
    aceAttempts: attempts,
    nextLevel: currentLevel(next),
    tribute: gameOver
      ? { kind: 'none', payers: [], receivers: [], leader: first }
      : planTribute(finishOrder, rules),
  };
}
