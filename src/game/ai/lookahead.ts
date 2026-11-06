/**
 * 出牌前推演（蒙特卡洛）：只用公开信息，随机猜几种「别人手里可能是什么牌」，
 * 把每种候选出法接着往后打完（四家都按困难机器人的打法），挑平均升级最多的。
 * 机器人看不到别人的牌：猜牌只用自己的手牌、出牌记录和每人剩余张数（BotView）。
 */
import { SEATS, createDeck, createRng, partnerOf, shuffle, teamOf, type Card, type Seat } from '../../cards';
import { isBomb, type Pattern } from '../../patterns';
import { enumeratePlays, findBeatingPlays } from '../../search';
import { PASS, comparePlayCost, toMove, type BotDecision, type BotMove } from '../bot';
import { passTurn, playCards, type RoundState, type SeatAction } from '../flow';
import { planHand } from './plan';
import { HARD_BOT_PARAMS, decideMove, type BotParams, type Difficulty } from './strategy';
import { botViewOf, type BotView } from './view';

export interface LookaheadOptions {
  /** 每步猜几种别人的手牌 */
  readonly samples: number;
  /** 最多比较几种出法（困难机器人自己的选择一定在里面） */
  readonly maxCandidates: number;
  /** 场上有人（包括自己）剩这么多张或更少时才推演；否则直接按困难机器人出 */
  readonly startAt: number;
  /** 别的出法平均要比困难机器人自己的选择多赢这么多级，才换 */
  readonly margin: number;
  /** 推演时四家用的参数 */
  readonly params?: BotParams;
  /** 每步推演最多模拟这么多步（所有推演加起来），到了就用已经猜完的那些牌来定；不写就不限 */
  readonly maxSteps?: number;
  /** 到这个时刻（Date.now() 毫秒）就停（线上兜底，防止排队时太慢）；至少猜完一种牌 */
  readonly deadline?: number;
  /** 步数或时间到了、猜的牌还不到这么多种时，结果太靠运气，照困难机器人原来的选择出 */
  readonly minSamples?: number;
  /** 猜牌时参考「谁没接过哪种牌」：每有一处矛盾，这副牌被采用的机会乘以它（0 就是不要有矛盾的）；不写就不参考 */
  readonly inferWeight?: number;
  /** 参考没接记录时，每种猜牌最多重发几次 */
  readonly inferTries?: number;
  /**
   * 怎么判断矛盾：decline（默认）= 现在手里就有同类型更大的牌；
   * policy = 把猜的牌放回当时的局面，困难机器人会不会过（故意不压也算进去）
   */
  readonly inferMode?: 'decline' | 'policy';
  /** policy：看最近几次过牌 */
  readonly inferEvents?: number;
}

/** 推演统计（测速用） */
export const lookaheadStats = { decisions: 0, steps: 0, samples: 0 };

/**
 * 大师难度线上用的设置。复式验证：大师×2 对 困难×2，不限步数每局多升 0.149±0.019 级（4000 副新牌）；
 * 限 12000 步、至少猜 8 种牌：0.195±0.019（另一批 4000 副新牌）；在调设置用的那 2000 副上 0.169，同一批牌不限步数是 0.155。
 * 速度（本机 i9 单线程，加了出法缓存后）：每步推演平均 0.19 秒，99% 在 0.84 秒以内；服务器按慢 2.5 倍估。
 * 只限 3000 步时反而比困难差（-0.07）：猜的牌太少，结果全靠运气，所以要 minSamples。
 */
export const DEFAULT_LOOKAHEAD: LookaheadOptions = { samples: 24, maxCandidates: 8, startAt: 13, margin: 0.05, maxSteps: 12_000, minSamples: 8 };

/** 所有难度的出牌入口：大师推演，其余同 decideMove */
export function decideBot(view: BotView, difficulty: Difficulty, opts: LookaheadOptions = DEFAULT_LOOKAHEAD): BotDecision {
  return difficulty === 'master' ? lookaheadDecision(view, opts) : decideMove(view, difficulty);
}

const sameMove = (a: BotMove, b: BotMove) =>
  a.t === b.t && (a.t === 'pass' || (b.t === 'play' && a.cardIds.length === b.cardIds.length && a.cardIds.every((id) => b.cardIds.includes(id))));

/** 这一局 team 升几级（输了为负） */
function teamGain(finishOrder: readonly Seat[], team: number, upgrade: { teammateSecond: number; teammateThird: number; teammateLast: number }): number {
  const first = finishOrder[0];
  const place = finishOrder.indexOf(partnerOf(first));
  const up = [upgrade.teammateSecond, upgrade.teammateThird, upgrade.teammateLast][place - 1];
  return teamOf(first) === team ? up : -up;
}

/** 由公开信息定一个种子：同一个局面每次推演结果一样（方便复现和测试） */
function seedOf(view: BotView): number {
  let h = 2166136261 ^ view.seat;
  for (const c of view.hand) h = Math.imul(h ^ c.id, 16777619);
  h = Math.imul(h ^ view.history.length, 16777619);
  return h >>> 0;
}

/** 桌上那手牌之后已经过的座位 */
function passesOf(view: BotView): Seat[] {
  if (!view.table) return [];
  const out: Seat[] = [];
  for (let i = view.history.length - 1; i >= 0; i--) {
    const h = view.history[i];
    if (h.pattern) break;
    out.push(h.seat);
  }
  return out;
}

/** 候选出法：跟牌是所有能压的（加过），先出是手牌规划里的每一手；按代价排序，困难机器人的选择放第一个 */
function candidatesOf(view: BotView, own: BotMove, max: number): BotMove[] {
  const { hand, table, level, rules } = view;
  let pats: Pattern[];
  if (table) pats = findBeatingPlays(hand, table.pattern, level, rules);
  else {
    const plan = planHand(hand, level, rules).patterns;
    // 规划里的每一手，再加上不在规划里的单张、对子（比如拆对子出单张）
    const extra = enumeratePlays(hand, level, rules).filter((p) => p.type === 'single' || p.type === 'pair');
    pats = [...plan, ...extra];
  }
  pats = [...pats].sort((a, b) => comparePlayCost(a, b, level, rules));
  const moves: BotMove[] = [own];
  if (table && own.t !== 'pass') moves.push(PASS);
  for (const p of pats) {
    if (moves.length >= max) break;
    const m = toMove(p);
    if (!moves.some((x) => sameMove(x, m))) moves.push(m);
  }
  return moves;
}

function apply(round: RoundState, seat: Seat, move: BotMove, view: BotView): RoundState {
  return move.t === 'pass' ? passTurn(round, seat) : playCards(round, seat, move.cardIds, view.rules, move.choice);
}

/** 从 round 起四家都按困难机器人打完，返回 team 升了几级 */
function rollout(start: RoundState, view: BotView, params: BotParams, counter: { steps: number }): number {
  let round = start;
  for (let step = 0; step < 2000 && round.phase !== 'over'; step++) {
    counter.steps++;
    const s = round.turn;
    const v = botViewOf(round, s, view.rules);
    let move = decideMove(v, 'hard', params).move;
    try {
      round = apply(round, s, move, view);
    } catch {
      move = decideMove(v, 'easy').move;
      round = apply(round, s, move, view);
    }
  }
  return teamGain(round.finishOrder, teamOf(view.seat), view.rules.upgrade);
}

/** 某个座位在对手出这手牌（不是炸弹）时过了：他当时大概率没有同类型、更大的牌 */
interface Decline {
  readonly seat: Seat;
  readonly pattern: Pattern;
}

/** 每个座位、每种牌型（类型 + 张数）只记他没接的最小的那手（最小的那手最能说明问题） */
function declinesOf(view: BotView): Decline[] {
  const best = new Map<string, Decline>();
  for (const h of view.history) {
    const against = h.against;
    if (h.pattern || !against || h.seat === view.seat || view.counts[h.seat] === 0) continue;
    if (teamOf(against.seat) === teamOf(h.seat) || isBomb(against.pattern)) continue;
    const key = `${h.seat}:${against.pattern.type}:${against.pattern.length}`;
    const prev = best.get(key);
    if (!prev || against.pattern.rank < prev.pattern.rank) best.set(key, { seat: h.seat, pattern: against.pattern });
  }
  return [...best.values()];
}

/** 猜的这副牌和「没接」的记录矛盾几处：他现在手里的牌当时也在手里，现在就能用同类型的牌压住，就算一处 */
function declineConflicts(hands: readonly (readonly Card[])[], declines: readonly Decline[], view: BotView): number {
  let n = 0;
  for (const d of declines) {
    if (findBeatingPlays(hands[d.seat], d.pattern, view.level, view.rules).some((p) => !isBomb(p))) n++;
  }
  return n;
}

/** 别人在对手出牌后过的一次：当时的局面（除了他的手牌），用来重放「拿着猜的牌，困难机器人当时会不会过」 */
interface PassEvent {
  readonly seat: Seat;
  /** 他在这之后出过的牌：猜的手牌加上这些，就是他当时的手牌 */
  readonly playedAfter: readonly Card[];
  readonly view: Omit<BotView, 'hand'>;
}

/** 最近 limit 次别人在对手出牌后的过牌（越近越能说明他现在的牌） */
function passEventsOf(view: BotView, limit: number): PassEvent[] {
  const out: PassEvent[] = [];
  const playedAfter: Card[][] = [[], [], [], []];
  for (let i = view.history.length - 1; i >= 0 && out.length < limit; i--) {
    const h = view.history[i];
    if (h.pattern) {
      playedAfter[h.seat].push(...h.pattern.cards);
      continue;
    }
    const against = h.against;
    if (!against || h.seat === view.seat || view.counts[h.seat] === 0 || teamOf(against.seat) === teamOf(h.seat)) continue;
    const counts = view.counts.map((n, s) => n + playedAfter[s].length);
    out.push({
      seat: h.seat,
      playedAfter: [...playedAfter[h.seat]],
      view: {
        seat: h.seat,
        level: view.level,
        rules: view.rules,
        table: against,
        counts,
        finishOrder: view.finishOrder.filter((s) => counts[s] === 0),
        history: view.history.slice(0, i),
      },
    });
  }
  return out;
}

/** 猜的这副牌和过牌记录矛盾几处：拿着猜的牌（加上后来出的），困难机器人当时不会过 */
function passConflicts(hands: readonly (readonly Card[])[], events: readonly PassEvent[], params: BotParams): number {
  let n = 0;
  for (const e of events) {
    const hand = [...hands[e.seat], ...e.playedAfter];
    if (decideMove({ ...e.view, hand }, 'hard', params).move.t !== 'pass') n++;
  }
  return n;
}

/**
 * 猜别人的手牌。opts.inferWeight（0~1）不写时就是随机发；写了就参考「谁没接过哪种牌」：
 * 每有一处矛盾，这副牌被采用的机会乘以 inferWeight（过牌也可能是故意不压，所以不是一律排除）。
 * 最多试 inferTries 次，都没被采用就用矛盾最少的那副。
 */
function guessHands(
  view: BotView,
  unseen: readonly Card[],
  others: readonly Seat[],
  conflicts: ((hands: readonly (readonly Card[])[]) => number) | null,
  rng: () => number,
  opts: LookaheadOptions,
): Card[][] {
  let fallback: { hands: Card[][]; n: number } | null = null;
  const tries = conflicts === null ? 1 : (opts.inferTries ?? 10);
  for (let t = 0; t < tries; t++) {
    const deck = shuffle(unseen, rng);
    const hands: Card[][] = [[], [], [], []];
    hands[view.seat] = [...view.hand];
    let at = 0;
    for (const s of others) {
      hands[s] = deck.slice(at, at + view.counts[s]);
      at += view.counts[s];
    }
    if (conflicts === null) return hands;
    const n = conflicts(hands);
    if (n === 0 || rng() < Math.pow(opts.inferWeight ?? 1, n)) return hands;
    if (!fallback || n < fallback.n) fallback = { hands, n };
  }
  return fallback!.hands;
}

/** 困难机器人 + 推演。返回的 reason 里写明推演结果（开发模式打印） */
export function lookaheadDecision(view: BotView, opts: LookaheadOptions = DEFAULT_LOOKAHEAD): BotDecision {
  const params = opts.params ?? HARD_BOT_PARAMS;
  const own = decideMove(view, 'hard', params);
  const minCount = Math.min(...view.counts.filter((n) => n > 0));
  if (minCount > opts.startAt) return own;
  const cands = candidatesOf(view, own.move, opts.maxCandidates);
  if (cands.length <= 1) return own;

  // 没见过的牌：整副牌去掉自己的手牌和已经出过的牌
  const known = new Set(view.hand.map((c) => c.id));
  for (const h of view.history) for (const c of h.pattern?.cards ?? []) known.add(c.id);
  const unseen = createDeck().filter((c) => !known.has(c.id));
  const others = SEATS.filter((s) => s !== view.seat);
  if (others.reduce<number>((n, s) => n + view.counts[s], 0) !== unseen.length) return own;

  const rng = createRng(seedOf(view));
  let conflicts: ((hands: readonly (readonly Card[])[]) => number) | null = null;
  if (opts.inferWeight !== undefined && opts.inferMode === 'policy') {
    const events = passEventsOf(view, opts.inferEvents ?? 8);
    if (events.length > 0) conflicts = (hands) => passConflicts(hands, events, params);
  } else if (opts.inferWeight !== undefined) {
    const declines = declinesOf(view);
    if (declines.length > 0) conflicts = (hands) => declineConflicts(hands, declines, view);
  }
  const base = {
    level: view.level,
    phase: 'playing' as const,
    turn: view.seat,
    table: view.table,
    passes: passesOf(view),
    actions: [null, null, null, null] as readonly SeatAction[],
    finishOrder: view.finishOrder,
    tributePlan: null,
    pendingTributes: [],
    tributeChoices: [],
    tribute: null,
    pendingReturns: [],
    returned: [],
    history: view.history,
  };
  const totals = cands.map(() => 0);
  const counter = { steps: 0 };
  let done = 0;
  for (let i = 0; i < opts.samples; i++) {
    if (i > 0 && opts.maxSteps !== undefined && counter.steps >= opts.maxSteps) break;
    if (i > 0 && opts.deadline !== undefined && Date.now() >= opts.deadline) break;
    const hands = guessHands(view, unseen, others, conflicts, rng, opts);
    const round: RoundState = { ...base, hands };
    cands.forEach((m, j) => {
      totals[j] += rollout(apply(round, view.seat, m, view), view, params, counter);
    });
    done++;
  }
  lookaheadStats.decisions++;
  lookaheadStats.steps += counter.steps;
  lookaheadStats.samples += done;
  if (done < (opts.minSamples ?? 1)) return { move: own.move, reason: `${own.reason}（来不及推演，只猜了 ${done} 种牌）` };
  const means = totals.map((t) => t / done);
  let best = 0;
  for (let j = 1; j < cands.length; j++) if (means[j] > means[best]) best = j;
  if (best === 0 || means[best] - means[0] < opts.margin) {
    return { move: own.move, reason: `${own.reason}（推演 ${cands.length} 种出法：这样最好）` };
  }
  return {
    move: cands[best],
    reason: `推演 ${cands.length} 种出法、${done} 种猜牌：这样平均 ${means[best].toFixed(2)} 级，比原来的选择多 ${(means[best] - means[0]).toFixed(2)}`,
  };
}
