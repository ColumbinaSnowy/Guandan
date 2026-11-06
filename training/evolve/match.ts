/**
 * 复式对局：同一副牌（同样的级牌、先手、进贡关系）打两遍，第二遍两队交换，抵消手气。
 * 分数用「本队这一局升了几级」：赢的队 +3 / +2 / +1，输的队记负数。两名队友共享分数。
 */
import { createRng, deal, partnerOf, shuffle, teamOf, type Seat, type Team } from '../../src/cards';
import { DEFAULT_RULES } from '../../src/rules';
import { planTribute, type TributePlan } from '../../src/tribute';
import { createRound, passTurn, payTribute, playCards, returnTribute, type RoundState } from '../../src/game/flow';
import { botViewOf } from '../../src/game/ai/view';
import { decideMove, decideReturn, decideTribute, type BotParams, type Difficulty } from '../../src/game/ai/strategy';
import { BLOCK_NEXT_AT, nextActiveSeat } from '../../src/game/bot';
import { lookaheadDecision, type LookaheadOptions } from '../../src/game/ai/lookahead';

export interface Policy {
  readonly difficulty: Difficulty;
  readonly params?: BotParams;
  /** 困难 + 出牌前推演 */
  readonly lookahead?: LookaheadOptions;
}

/** 一局的开局条件，完全由种子决定 */
export interface Setup {
  readonly level: number;
  readonly hands: ReturnType<typeof deal>;
  readonly leader: Seat;
  readonly tribute?: TributePlan;
}

/** 级牌 2-A 随机；一半的局带进贡（随机一个上一局的名次） */
export function setupOf(seed: number): Setup {
  const rng = createRng(seed);
  const level = 2 + Math.floor(rng() * 13);
  const hands = deal(rng);
  const leader = Math.floor(rng() * 4) as Seat;
  if (rng() < 0.5) return { level, hands, leader };
  const order = shuffle([0, 1, 2, 3] as Seat[], rng);
  return { level, hands, leader: order[0], tribute: planTribute(order) };
}

export interface RoundStats {
  /** 名次，头游在前 */
  readonly finishOrder: readonly Seat[];
  /** 决策出错、改用简单策略的次数（应为 0） */
  readonly errors: number;
  /** 每个座位：桌上是队友的牌、自己能压时，压了几次 / 一共几次 */
  readonly overtakes: readonly number[];
  readonly partnerChances: readonly number[];
  /** 其中「不必要」的：这手出不完，下家也不是快出完（剩 BLOCK_NEXT_AT 张以内）的对手 */
  readonly needless: readonly number[];
}

/** 压队友是不是不必要的：这手出不完，下家也不是快出完的对手（用户确认过：为了不让下家出牌才压） */
export function isNeedlessOvertake(round: RoundState, seat: Seat, cardCount: number): boolean {
  const counts = round.hands.map((h) => h.length);
  if (cardCount === counts[seat]) return false;
  const next = nextActiveSeat(counts, seat);
  return !(teamOf(next) !== teamOf(seat) && counts[next] <= BLOCK_NEXT_AT);
}

export function playRound(setup: Setup, policyOf: (seat: Seat) => Policy): RoundStats {
  const rules = DEFAULT_RULES;
  let round: RoundState = createRound({ ...setup, rules });
  let errors = 0;
  const overtakes = [0, 0, 0, 0];
  const partnerChances = [0, 0, 0, 0];
  const needless = [0, 0, 0, 0];
  for (let step = 0; step < 10_000 && round.phase !== 'over'; step++) {
    const ctx = { level: round.level, rules };
    if (round.phase === 'tributing') {
      const seat = round.pendingTributes[0];
      round = payTribute(round, seat, decideTribute(round.hands[seat], ctx, policyOf(seat).difficulty).id, rules);
    } else if (round.phase === 'returning') {
      const seat = round.pendingReturns[0].from;
      round = returnTribute(round, seat, decideReturn(round.hands[seat], ctx, policyOf(seat).difficulty).id, rules);
    } else {
      const seat = round.turn;
      const policy = policyOf(seat);
      const view = botViewOf(round, seat, rules);
      let move = (policy.lookahead ? lookaheadDecision(view, policy.lookahead) : decideMove(view, policy.difficulty, policy.params)).move;
      if (round.table && round.table.seat === partnerOf(seat)) {
        partnerChances[seat]++;
        if (move.t === 'play') {
          overtakes[seat]++;
          if (isNeedlessOvertake(round, seat, move.cardIds.length)) needless[seat]++;
        }
      }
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
  return { finishOrder: round.finishOrder, errors, overtakes, partnerChances, needless };
}

/** 这一局 team 升了几级（输了为负） */
export function teamScore(finishOrder: readonly Seat[], team: Team): number {
  const first = finishOrder[0];
  const partnerPlace = finishOrder.indexOf(partnerOf(first));
  const { teammateSecond, teammateThird, teammateLast } = DEFAULT_RULES.upgrade;
  const up = [teammateSecond, teammateThird, teammateLast][partnerPlace - 1];
  return teamOf(first) === team ? up : -up;
}

/**
 * 一桌的阵容：座位 0、2 是「我方」，1、3 是对方。
 * 测「和别的机器人搭档」时，我方的一个座位放候选，另一个放默认机器人。
 */
export interface Lineup {
  readonly us: readonly [Policy, Policy];
  readonly them: readonly [Policy, Policy];
}

export interface DuplicateResult {
  /** 我方两遍合计升级数（输了为负） */
  score: number;
  /** 每副复式（两遍合计）分数的平方和，用来算标准误 */
  sq: number;
  pairs: number;
  rounds: number;
  /** 我方拿头游的局数 */
  wins: number;
  /** 我方双上的局数 */
  doubles: number;
  /** 对方双上的局数 */
  doubled: number;
  errors: number;
  /** 我方座位压队友的次数 / 机会（只统计 us[0] 那个座位，也就是候选本人） */
  overtakes: number;
  partnerChances: number;
  /** 其中不必要的压队友次数 */
  needless: number;
}

export const emptyResult = (): DuplicateResult => ({
  score: 0,
  sq: 0,
  pairs: 0,
  rounds: 0,
  wins: 0,
  doubles: 0,
  doubled: 0,
  errors: 0,
  overtakes: 0,
  partnerChances: 0,
  needless: 0,
});

export function addResult(a: DuplicateResult, b: DuplicateResult): DuplicateResult {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof DuplicateResult)[]) out[k] += b[k];
  return out;
}

/** 同一副牌打两遍：第一遍我方坐 0、2，第二遍我方坐 1、3 */
export function playDuplicate(seed: number, lineup: Lineup): DuplicateResult {
  const setup = setupOf(seed);
  const res = emptyResult();
  for (const ourTeam of [0, 1] as const) {
    // 每队座位号小的那个（0 或 1）坐 [0]，大的（2 或 3）坐 [1]；所以 us[0] 坐 ourTeam 号座位
    const policyOf = (seat: Seat): Policy => {
      const slot = seat < 2 ? 0 : 1;
      return teamOf(seat) === ourTeam ? lineup.us[slot] : lineup.them[slot];
    };
    const r = playRound(setup, policyOf);
    const s = teamScore(r.finishOrder, ourTeam);
    res.score += s;
    res.rounds++;
    if (s > 0) res.wins++;
    if (s === 3) res.doubles++;
    if (s === -3) res.doubled++;
    res.errors += r.errors;
    const candidateSeat = ourTeam as Seat;
    res.overtakes += r.overtakes[candidateSeat];
    res.partnerChances += r.partnerChances[candidateSeat];
    res.needless += r.needless[candidateSeat];
  }
  res.pairs = 1;
  res.sq = res.score * res.score;
  return res;
}
