/**
 * 普通 / 困难机器人的对照：
 * - bots：四个座位各随机一个难度和一套参数，按 simulate 的流程打整场比赛，每一步写决策、理由和局面；
 * - dup：复式对局（training/evolve/match.ts 的 playDuplicate），比较每副牌的统计。
 * Rust 在 training/engine/src/botgames.rs，逻辑逐行对应（包括随机数的用法）。
 *
 * 机器人只在默认规则下用，这里也只用默认规则。
 */
import { createRng, deal, type Rng, type Seat } from '../../src/cards';
import { DEFAULT_RULES } from '../../src/rules';
import { currentLevel, newMatch, settleRound, type RoundSettlement } from '../../src/round';
import { botViewOf } from '../../src/game/ai/view';
import { DEFAULT_BOT_PARAMS, HARD_BOT_PARAMS, decideMove, decideReturn, decideTribute, type BotParams, type Difficulty } from '../../src/game/ai/strategy';
import type { BotMove } from '../../src/game/bot';
import { createRound, passTurn, playCards, payTribute, returnTribute, type RoundState } from '../../src/game/flow';
import { BOUNDS, KEYS } from '../evolve/space';
import { playDuplicate, type Lineup, type Policy } from '../evolve/match';
import { errorOf, roundState, settlement } from './canon';
import type { GameStats } from './games';

export const PARAMS_COUNT = 64;

/** 0 号默认参数，1 号线上困难参数，其余在进化的范围里随机（带小数） */
export const BOT_PARAMS: readonly BotParams[] = (() => {
  const rng = createRng(0xb075);
  const random = (): BotParams => {
    const out: Record<string, number> = {};
    for (const k of KEYS) {
      const [lo, hi] = BOUNDS[k];
      const v = lo + rng() * (hi - lo);
      // 一半取整数，一半保留小数（阈值和整数比较，小数的边界情况也要一致）
      out[k] = rng() < 0.5 ? Math.round(v) : Math.round(v * 100) / 100;
    }
    return out as unknown as BotParams;
  };
  return [DEFAULT_BOT_PARAMS, HARD_BOT_PARAMS, ...Array.from({ length: PARAMS_COUNT - 2 }, random)];
})();

export interface SeatPolicy {
  readonly difficulty: Difficulty;
  readonly params: BotParams;
  readonly index: number;
}

function randomPolicy(rng: Rng): SeatPolicy {
  const difficulty: Difficulty = rng() < 0.5 ? 'normal' : 'hard';
  const index = Math.floor(rng() * PARAMS_COUNT);
  return { difficulty, params: BOT_PARAMS[index], index };
}

/** 第 i 场：种子和四个座位的机器人 */
export function botCase(base: number, i: number): { seed: number; policies: SeatPolicy[] } {
  const seed = (Math.imul(i + 1, 2654435761) ^ base) >>> 0;
  const rng = createRng((seed ^ 0x5bd1e995) >>> 0);
  return { seed, policies: [0, 1, 2, 3].map(() => randomPolicy(rng)) };
}

const MAX_ROUNDS = 12;
const MAX_STEPS = 5000;

const moveText = (m: BotMove) => (m.t === 'pass' ? 'pass' : `${m.cardIds.join('.')},${m.choice.type},${m.choice.rank}`);

function apply(state: RoundState, seat: Seat, m: BotMove): RoundState {
  return m.t === 'pass' ? passTurn(state, seat) : playCards(state, seat, m.cardIds, DEFAULT_RULES, m.choice);
}

export function runBotMatch(c: { seed: number; policies: readonly SeatPolicy[] }, emit: ((l: string) => void) | null, stats: GameStats): void {
  try {
    playBotMatch(c, emit, stats);
  } catch (e) {
    emit?.(errorOf(e));
  }
}

function playBotMatch(c: { seed: number; policies: readonly SeatPolicy[] }, emit: ((l: string) => void) | null, stats: GameStats): void {
  const rules = DEFAULT_RULES;
  const rng = createRng(c.seed);
  let match = newMatch(rules);
  let prev: RoundSettlement | null = null;
  emit?.(`P|${c.policies.map((p) => `${p.difficulty}:${p.index}`).join(',')}`);
  for (let r = 0; r < MAX_ROUNDS; r++) {
    const level = currentLevel(match);
    const leader = prev ? prev.tribute.leader : (Math.floor(rng() * 4) as Seat);
    let state = createRound({ level, hands: deal(rng), leader, tribute: prev?.tribute, rules });
    emit?.(`R|${r}|${level}|${leader}|${roundState(state)}`);
    for (let step = 0; state.phase !== 'over'; step++) {
      if (step >= MAX_STEPS) throw new Error(`一局走了 ${MAX_STEPS} 步还没结束`);
      stats.steps++;
      const ctx = { level: state.level, rules };
      if (state.phase === 'tributing') {
        const seat = state.pendingTributes[0];
        const card = decideTribute(state.hands[seat], ctx, c.policies[seat].difficulty);
        emit?.(`T|${seat}|${card.id}`);
        state = payTribute(state, seat, card.id, rules);
      } else if (state.phase === 'returning') {
        const seat = state.pendingReturns[0].from;
        const card = decideReturn(state.hands[seat], ctx, c.policies[seat].difficulty);
        emit?.(`B|${seat}|${card.id}`);
        state = returnTribute(state, seat, card.id, rules);
      } else {
        const seat = state.turn;
        const p = c.policies[seat];
        const view = botViewOf(state, seat, rules);
        const d = decideMove(view, p.difficulty, p.params);
        emit?.(`D|${seat}|${moveText(d.move)}|${d.reason}`);
        try {
          state = apply(state, seat, d.move);
        } catch (e) {
          // 和 simulate 一样：决策不合规时退回简单策略
          emit?.(`F|${errorOf(e)}`);
          state = apply(state, seat, decideMove(view, 'easy').move);
        }
      }
      emit?.(`S|${roundState(state)}`);
    }
    stats.rounds++;
    const settled = settleRound(match, state.finishOrder, rules);
    emit?.(`M|${settlement(settled)}`);
    if (settled.gameOver) return;
    match = settled.state;
    prev = settled;
  }
}

/** 复式对照的第 i 副：种子和阵容 */
export function dupCase(base: number, i: number): { seed: number; lineup: Lineup; text: string } {
  const { seed, policies } = botCase(base, i);
  const pol = (p: SeatPolicy): Policy => ({ difficulty: p.difficulty, params: p.params });
  const lineup: Lineup = { us: [pol(policies[0]), pol(policies[1])], them: [pol(policies[2]), pol(policies[3])] };
  return { seed, lineup, text: policies.map((p) => `${p.difficulty}:${p.index}`).join(',') };
}

export function dupLine(base: number, i: number): string {
  const c = dupCase(base, i);
  try {
    const r = playDuplicate(c.seed, c.lineup);
    return [c.seed, c.text, r.score, r.rounds, r.wins, r.doubles, r.doubled, r.errors, r.overtakes, r.partnerChances, r.needless].join('|');
  } catch (e) {
    return `${c.seed}|${c.text}|${errorOf(e)}`;
  }
}
