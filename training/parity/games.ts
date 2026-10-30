/**
 * 整场对照：同一个种子从发牌开始打整场比赛，每一步按种子从合法动作里随机选一个（或让简单机器人出），
 * 中间故意插入非法操作。每一步写一行局面摘要。
 *
 * Rust 那边（training/engine/src/games.rs）要逐行照抄这里的逻辑，包括每次用多少个随机数，
 * 否则两边会走岔。改这里必须同时改那边。
 */
import { createRng, deal, type Rng, type Seat } from '../../src/cards';
import type { PatternType } from '../../src/patterns';
import type { RuleConfig } from '../../src/rules';
import { currentLevel, newMatch, settleRound, type RoundSettlement } from '../../src/round';
import { findBeatingPlays } from '../../src/search';
import { returnCandidates, tributeCandidates } from '../../src/tribute';
import { chooseBotReturn, easyDecision } from '../../src/game/bot';
import { botViewOf } from '../../src/game/ai/view';
import { createRound, passTurn, payTribute, playCards, returnTribute, type RoundState } from '../../src/game/flow';
import { errorOf, ids, pat, pats, roundState, settlement } from './canon';
import { RULES } from './cases';

/** random：随机合法动作夹杂非法操作；randomLegal：只走合法动作（测速用）；easy：简单机器人 */
export type GameMode = 'random' | 'randomLegal' | 'easy';

/** 第 i 场比赛的种子、规则和打法（Rust 用同样的公式） */
export function gameCase(base: number, i: number): { seed: number; rules: RuleConfig; rulesIndex: number; mode: GameMode } {
  const seed = (Math.imul(i + 1, 2654435761) ^ base) >>> 0;
  const rulesIndex = i % 2 === 0 ? 0 : 1 + ((i >> 1) % (RULES.length - 1));
  return { seed, rules: RULES[rulesIndex], rulesIndex, mode: i % 4 === 3 ? 'easy' : 'random' };
}

export const MAX_ROUNDS = 12;
const ILLEGAL_RATE = 0.05;
const MAX_STEPS = 5000;
const TYPES: PatternType[] = ['single', 'pair', 'triple', 'fullHouse', 'straight', 'tube', 'plate', 'bomb', 'straightFlush', 'jokerBomb'];

export interface GameStats {
  rounds: number;
  steps: number;
}

const floorN = (rng: Rng, n: number) => Math.floor(rng() * n);

/** 手里随机挑 1-5 张（不重复）；手里没牌时返回空 */
function randomSubset(state: RoundState, seat: Seat, rng: Rng): number[] {
  const hand = state.hands[seat].map((c) => c.id);
  const k = 1 + floorN(rng, Math.min(5, Math.max(1, hand.length)));
  const n = Math.min(k, hand.length);
  for (let i = 0; i < n; i++) {
    const j = i + floorN(rng, hand.length - i);
    [hand[i], hand[j]] = [hand[j], hand[i]];
  }
  return hand.slice(0, n);
}

const randomCardId = (state: RoundState, seat: Seat, rng: Rng) => {
  const hand = state.hands[seat];
  return hand.length > 0 ? hand[floorN(rng, hand.length)].id : 202;
};

/** 一次（多半）不合规的操作；碰巧合规就照常执行 */
function illegal(state: RoundState, rng: Rng, rules: RuleConfig): { text: string; next: RoundState | null } {
  const kind = floorN(rng, 8);
  const seat = floorN(rng, 4) as Seat;
  const run = (fn: () => RoundState) => {
    try {
      const next = fn();
      return { text: `${kind}|${seat}|ok`, next };
    } catch (e) {
      return { text: `${kind}|${seat}|${errorOf(e)}`, next: null };
    }
  };
  switch (kind) {
    case 0: {
      const cards = randomSubset(state, seat, rng);
      return run(() => playCards(state, seat, cards, rules));
    }
    case 1:
      return run(() => passTurn(state, seat));
    case 2: {
      const other = ((seat + 1 + floorN(rng, 3)) % 4) as Seat;
      const id = state.hands[other][0]?.id ?? 200;
      return run(() => playCards(state, seat, [id], rules));
    }
    case 3: {
      const id = state.hands[seat][0]?.id ?? 201;
      return run(() => playCards(state, seat, [id, id], rules));
    }
    case 4:
      return run(() => playCards(state, seat, [], rules));
    case 5: {
      const id = randomCardId(state, seat, rng);
      return run(() => payTribute(state, seat, id, rules));
    }
    case 6: {
      const id = randomCardId(state, seat, rng);
      return run(() => returnTribute(state, seat, id, rules));
    }
    default: {
      const cards = randomSubset(state, seat, rng);
      const choice = { type: TYPES[floorN(rng, TYPES.length)], rank: 2 + floorN(rng, 16) };
      return run(() => playCards(state, seat, cards, rules, choice));
    }
  }
}

/** 打一场比赛。emit 为空时不生成摘要（测速用）；出错时写一行「!类名:消息」 */
export function runMatch(
  c: { seed: number; rules: RuleConfig; mode: GameMode },
  emit: ((line: string) => void) | null,
  stats: GameStats,
): void {
  try {
    playMatch(c, emit, stats);
  } catch (e) {
    emit?.(errorOf(e));
  }
}

function playMatch(
  c: { seed: number; rules: RuleConfig; mode: GameMode },
  emit: ((line: string) => void) | null,
  stats: GameStats,
): void {
  const { rules, mode } = c;
  const rng = createRng(c.seed);
  let match = newMatch(rules);
  let prev: RoundSettlement | null = null;

  for (let r = 0; r < MAX_ROUNDS; r++) {
    const level = currentLevel(match);
    const leader = prev ? prev.tribute.leader : (floorN(rng, 4) as Seat);
    let state = createRound({ level, hands: deal(rng), leader, tribute: prev?.tribute, rules });
    emit?.(`R|${r}|${level}|${leader}|${roundState(state)}`);

    for (let step = 0; state.phase !== 'over'; step++) {
      if (step >= MAX_STEPS) throw new Error(`一局走了 ${MAX_STEPS} 步还没结束`);
      stats.steps++;
      if (mode === 'random' && rng() < ILLEGAL_RATE) {
        const out = illegal(state, rng, rules);
        emit?.(`X|${out.text}`);
        if (out.next) {
          state = out.next;
          emit?.(`S|${roundState(state)}`);
        }
        continue;
      }
      if (state.phase === 'tributing') {
        const seat = mode === 'easy' ? state.pendingTributes[0] : state.pendingTributes[floorN(rng, state.pendingTributes.length)];
        const cands = tributeCandidates(state.hands[seat], state.level, rules);
        const card = mode === 'easy' ? cands[0] : cands[floorN(rng, cands.length)];
        emit?.(`T|${seat}|${ids(cands)}`);
        state = payTribute(state, seat, card.id, rules);
      } else if (state.phase === 'returning') {
        const p = mode === 'easy' ? state.pendingReturns[0] : state.pendingReturns[floorN(rng, state.pendingReturns.length)];
        const hand = state.hands[p.from];
        let card;
        if (mode === 'easy') {
          card = chooseBotReturn(hand, state.level, rules);
          emit?.(`B|${p.from}|${card.id}`);
        } else {
          const cands = returnCandidates(hand, state.level, rules);
          card = cands[floorN(rng, cands.length)];
          emit?.(`B|${p.from}|${ids(cands)}`);
        }
        state = returnTribute(state, p.from, card.id, rules);
      } else {
        const seat = state.turn;
        if (mode === 'easy') {
          const { move, reason } = easyDecision(botViewOf(state, seat, rules));
          if (move.t === 'pass') {
            emit?.(`E|${seat}|pass|${reason}`);
            state = passTurn(state, seat);
          } else {
            emit?.(`E|${seat}|${move.cardIds.join('.')},${move.choice.type},${move.choice.rank}|${reason}`);
            state = playCards(state, seat, move.cardIds, rules, move.choice);
          }
        } else {
          const plays = findBeatingPlays(state.hands[seat], state.table?.pattern ?? null, state.level, rules);
          const i = floorN(rng, plays.length + (state.table ? 1 : 0));
          emit?.(`L|${seat}|${i}|${pats(plays)}`);
          if (i === plays.length) {
            state = passTurn(state, seat);
          } else {
            const p = plays[i];
            const choice = rng() < 0.8 ? { type: p.type, rank: p.rank } : undefined;
            state = playCards(state, seat, p.cards.map((x) => x.id), rules, choice);
            if (emit && !choice) emit(`N|${pat(p)}`);
          }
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
