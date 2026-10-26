/**
 * 机器人自动对战：两队机器人按完整规则（升级、进贡、还贡、打 A）连续打很多局，统计胜率和升级数。
 */
import { createRng, deal, teamOf, type Seat, type Team } from '../cards';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import { newMatch, settleRound, type RoundSettlement } from '../round';
import { decideMove, decideReturn, decideTribute, type Difficulty } from './ai/strategy';
import { botViewOf } from './ai/view';
import { createRound, passTurn, payTribute, playCards, returnTribute, type RoundState } from './flow';

export interface SimulationOptions {
  /** 一共打多少局（一局 = 发一次牌） */
  readonly rounds: number;
  /** 两种难度：前一半局 A 队用 a、B 队用 b，后一半交换，抵消座位和先手的影响 */
  readonly a: Difficulty;
  readonly b: Difficulty;
  readonly seed?: number;
  readonly rules?: RuleConfig;
}

export interface DifficultyStats {
  readonly difficulty: Difficulty;
  /** 拿到头游（本局获胜）的局数 */
  roundsWon: number;
  /** 获胜时升的级数之和 */
  levelsGained: number;
  /** 过 A 赢下整场比赛的次数 */
  matchesWon: number;
}

export interface SimulationResult {
  readonly rounds: number;
  readonly a: DifficultyStats;
  readonly b: DifficultyStats;
  /** 机器人决策出错、退回简单策略的次数（应为 0） */
  readonly errors: number;
}

function playOut(round: RoundState, difficultyOf: (seat: Seat) => Difficulty, rules: RuleConfig): { round: RoundState; errors: number } {
  let errors = 0;
  for (let step = 0; step < 10_000 && round.phase !== 'over'; step++) {
    const ctx = { level: round.level, rules };
    if (round.phase === 'tributing') {
      const seat = round.pendingTributes[0];
      round = payTribute(round, seat, decideTribute(round.hands[seat], ctx, difficultyOf(seat)).id, rules);
    } else if (round.phase === 'returning') {
      const seat = round.pendingReturns[0].from;
      round = returnTribute(round, seat, decideReturn(round.hands[seat], ctx, difficultyOf(seat)).id, rules);
    } else {
      const seat = round.turn;
      const view = botViewOf(round, seat, rules);
      let move = decideMove(view, difficultyOf(seat)).move;
      try {
        round = move.t === 'pass' ? passTurn(round, seat) : playCards(round, seat, move.cardIds, rules, move.choice);
      } catch {
        errors++;
        move = decideMove(view, 'easy').move;
        round = move.t === 'pass' ? passTurn(round, seat) : playCards(round, seat, move.cardIds, rules, move.choice);
      }
    }
  }
  if (round.phase !== 'over') throw new Error('一局打了一万步还没结束');
  return { round, errors };
}

export function simulate({ rounds, a, b, seed = 1, rules = DEFAULT_RULES }: SimulationOptions): SimulationResult {
  const rng = createRng(seed);
  const stats = {
    a: { difficulty: a, roundsWon: 0, levelsGained: 0, matchesWon: 0 },
    b: { difficulty: b, roundsWon: 0, levelsGained: 0, matchesWon: 0 },
  };
  let errors = 0;
  let match = newMatch(rules);
  let prev: RoundSettlement | null = null;
  const half = Math.floor(rounds / 2);

  for (let n = 0; n < rounds; n++) {
    // 换边时重新开一场
    if (n === half) {
      match = newMatch(rules);
      prev = null;
    }
    const swapped = n >= half;
    const teamDifficulty = (team: Team): Difficulty => ((team === 0) !== swapped ? a : b);
    const statsOf = (team: Team) => ((team === 0) !== swapped ? stats.a : stats.b);

    const level = match.levels[match.declarer ?? 0];
    const leader = prev ? prev.tribute.leader : (Math.floor(rng() * 4) as Seat);
    const start = createRound({ level, hands: deal(rng), leader, tribute: prev?.tribute, rules });
    const out = playOut(start, (seat) => teamDifficulty(teamOf(seat)), rules);
    errors += out.errors;

    const result = settleRound(match, out.round.finishOrder, rules);
    const winner = statsOf(result.winnerTeam);
    winner.roundsWon++;
    if (!result.gameOver) winner.levelsGained += Math.max(0, result.state.levels[result.winnerTeam] - match.levels[result.winnerTeam]);
    if (result.gameOver) {
      winner.matchesWon++;
      match = newMatch(rules);
      prev = null;
    } else {
      match = result.state;
      prev = result;
    }
  }
  return { rounds, a: stats.a, b: stats.b, errors };
}
