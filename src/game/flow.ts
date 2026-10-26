import { SEATS, partnerOf, type Card, type Seat } from '../cards';
import { playableInterpretations } from '../compare';
import type { Pattern, PatternType } from '../patterns';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import {
  applyReturn,
  isAntiTribute,
  resolveTribute,
  transferCards,
  tributeCandidates,
  type CardTransfer,
  type PendingReturn,
  type TributePlan,
  type TributeResolution,
} from '../tribute';

/** 玩家的操作不合规（不是程序错误），消息可以直接显示给玩家 */
export class GameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GameError';
  }
}

/** 本轮里每个座位最近一次的动作，用来显示桌面 */
export type SeatAction = { readonly kind: 'play'; readonly pattern: Pattern } | { readonly kind: 'pass' } | null;

export interface TablePlay {
  readonly seat: Seat;
  readonly pattern: Pattern;
}

/** 本局公开的出牌记录：出牌时 pattern 为出的牌；过牌时 pattern 为 null，against 为当时桌上的牌 */
export interface HistoryEntry {
  readonly seat: Seat;
  readonly pattern: Pattern | null;
  readonly against: TablePlay | null;
}

export interface PatternChoice {
  readonly type: PatternType;
  readonly rank: number;
}

export interface RoundState {
  readonly level: number;
  readonly hands: readonly (readonly Card[])[];
  /** tributing：等待进贡方选牌；returning：等待还贡；playing：出牌中；over：本局结束 */
  readonly phase: 'tributing' | 'returning' | 'playing' | 'over';
  readonly turn: Seat;
  /** 本轮目前最大的一手牌；null 表示轮到 turn 自由出牌 */
  readonly table: TablePlay | null;
  /** 桌上那手牌之后已经过的座位 */
  readonly passes: readonly Seat[];
  readonly actions: readonly SeatAction[];
  /** 出完牌的名次；本局结束时补全为 4 个座位 */
  readonly finishOrder: readonly Seat[];
  /** 本局的进贡关系（进贡阶段用） */
  readonly tributePlan: TributePlan | null;
  /** 还没选好贡牌的座位 */
  readonly pendingTributes: readonly Seat[];
  /** 已经选好的贡牌（全部选好之前不公开） */
  readonly tributeChoices: readonly { readonly seat: Seat; readonly cardId: number }[];
  /** 进贡结果（全部选好后才有；抗贡时开局就有） */
  readonly tribute: TributeResolution | null;
  readonly pendingReturns: readonly PendingReturn[];
  /** 已经完成的还贡（公开：大家都能看到还了哪张牌） */
  readonly returned: readonly CardTransfer[];
  readonly history: readonly HistoryEntry[];
}

export interface RoundSetup {
  readonly level: number;
  readonly hands: readonly (readonly Card[])[];
  /** 没有进贡（或抗贡）时谁先出 */
  readonly leader: Seat;
  /** 上一局结算出的进贡关系；第一局不传 */
  readonly tribute?: TributePlan;
  readonly rules?: RuleConfig;
}

const NO_ACTIONS: readonly SeatAction[] = [null, null, null, null];

/** 新一局：发好牌后，有进贡就先进入进贡阶段（抗贡则直接开始） */
export function createRound({ level, hands, leader, tribute, rules = DEFAULT_RULES }: RoundSetup): RoundState {
  if (hands.length !== 4) throw new Error('需要 4 手牌');
  const base: RoundState = {
    level,
    hands,
    phase: 'playing',
    turn: leader,
    table: null,
    passes: [],
    actions: NO_ACTIONS,
    finishOrder: [],
    tributePlan: null,
    pendingTributes: [],
    tributeChoices: [],
    tribute: null,
    pendingReturns: [],
    returned: [],
    history: [],
  };
  if (!tribute || tribute.kind === 'none') return base;
  if (isAntiTribute(tribute, hands, rules)) {
    return { ...base, turn: tribute.leader, tribute: { antiTribute: true, tributes: [], returns: [], firstPlayer: tribute.leader } };
  }
  return { ...base, phase: 'tributing', turn: tribute.leader, tributePlan: tribute, pendingTributes: [...tribute.payers] };
}

/** 进贡：玩家自己选一张牌，必须是除红桃级牌以外最大的牌；所有进贡方选好后一起交换 */
export function payTribute(state: RoundState, seat: Seat, cardId: number, rules: RuleConfig = DEFAULT_RULES): RoundState {
  if (state.phase !== 'tributing' || !state.tributePlan) throw new GameError('现在不需要进贡');
  if (!state.pendingTributes.includes(seat)) throw new GameError('你不需要进贡');
  const hand = state.hands[seat];
  if (!hand.some((c) => c.id === cardId)) throw new GameError('手里没有这张牌');
  if (!tributeCandidates(hand, state.level, rules).some((c) => c.id === cardId)) {
    throw new GameError('不合规定：必须进贡除红桃级牌以外最大的牌');
  }
  const tributeChoices = [...state.tributeChoices, { seat, cardId }];
  const pendingTributes = state.pendingTributes.filter((s) => s !== seat);
  if (pendingTributes.length > 0) return { ...state, tributeChoices, pendingTributes };

  const chosen: Partial<Record<Seat, Card>> = {};
  for (const c of tributeChoices) chosen[c.seat] = state.hands[c.seat].find((x) => x.id === c.cardId);
  const resolution = resolveTribute(state.tributePlan, state.hands, state.level, rules, chosen);
  return {
    ...state,
    hands: transferCards(state.hands, resolution.tributes),
    tribute: resolution,
    tributeChoices: [],
    pendingTributes: [],
    pendingReturns: resolution.returns,
    phase: resolution.returns.length > 0 ? 'returning' : 'playing',
    turn: resolution.firstPlayer,
  };
}

export function returnTribute(state: RoundState, seat: Seat, cardId: number, rules: RuleConfig = DEFAULT_RULES): RoundState {
  if (state.phase !== 'returning') throw new GameError('现在不需要还贡');
  const pending = state.pendingReturns.find((p) => p.from === seat);
  if (!pending) throw new GameError('你不需要还贡');
  const card = state.hands[seat].find((c) => c.id === cardId);
  if (!card) throw new GameError('手里没有这张牌');
  let hands: Card[][];
  try {
    hands = applyReturn(state.hands, pending, card, state.level, rules);
  } catch (e) {
    throw new GameError(e instanceof Error ? e.message : String(e));
  }
  const pendingReturns = state.pendingReturns.filter((p) => p !== pending);
  return {
    ...state,
    hands,
    pendingReturns,
    returned: [...state.returned, { from: seat, to: pending.to, card }],
    phase: pendingReturns.length > 0 ? 'returning' : 'playing',
  };
}

function assertTurn(state: RoundState, seat: Seat): void {
  if (state.phase === 'tributing') throw new GameError('还在等待进贡');
  if (state.phase === 'returning') throw new GameError('还在等待还贡');
  if (state.phase !== 'playing') throw new GameError('本局已经结束');
  if (state.turn !== seat) throw new GameError('还没轮到你');
}

/** 按出牌顺序找下一个还有牌的座位 */
function nextActive(state: RoundState, from: Seat): Seat {
  for (let i = 1; i <= 3; i++) {
    const seat = ((from + i) % 4) as Seat;
    if (state.hands[seat].length > 0) return seat;
  }
  return from;
}

/** 有人出完牌：记名次；某一队两人都出完时本局结束，剩下的人按座位顺序补在后面 */
function finish(state: RoundState, seat: Seat): RoundState {
  const order = [...state.finishOrder, seat];
  const teamDone = order.some((s) => order.includes(partnerOf(s)));
  if (!teamDone) return { ...state, finishOrder: order };
  return { ...state, phase: 'over', finishOrder: [...order, ...SEATS.filter((s) => !order.includes(s))] };
}

/**
 * 出牌。choice 指定逢人配有多种解释时按哪种出；不指定则取能压过桌面的最强解释。
 */
export function playCards(
  state: RoundState,
  seat: Seat,
  cardIds: readonly number[],
  rules: RuleConfig = DEFAULT_RULES,
  choice?: PatternChoice,
): RoundState {
  assertTurn(state, seat);
  if (cardIds.length === 0) throw new GameError('请选择要出的牌');
  if (new Set(cardIds).size !== cardIds.length) throw new GameError('同一张牌选了两次');
  const hand = state.hands[seat];
  const cards = cardIds.map((id) => {
    const card = hand.find((c) => c.id === id);
    if (!card) throw new GameError('手里没有这张牌');
    return card;
  });

  const options = playableInterpretations(cards, state.table?.pattern ?? null, state.level, rules);
  if (options.length === 0) throw new GameError(state.table ? '这手牌压不过桌上的牌' : '不成牌型');
  const pattern = choice ? options.find((p) => p.type === choice.type && p.rank === choice.rank) : options[0];
  if (!pattern) throw new GameError('选择的牌型不成立或压不过桌上的牌');

  const hands = state.hands.map((h, s) => (s === seat ? h.filter((c) => !cardIds.includes(c.id)) : h));
  const actions = [...state.actions];
  actions[seat] = { kind: 'play', pattern };
  const history = [...state.history, { seat, pattern, against: null }];

  let next: RoundState = { ...state, hands, table: { seat, pattern }, passes: [], actions, history };
  if (hands[seat].length === 0) next = finish(next, seat);
  return next.phase === 'over' ? next : { ...next, turn: nextActive(next, seat) };
}

/**
 * 过。桌上那手牌之后其余还有牌的人都过了，就由出那手牌的人重新出；
 * 他已经出完时由他的对家接风。
 */
export function passTurn(state: RoundState, seat: Seat): RoundState {
  assertTurn(state, seat);
  if (!state.table) throw new GameError('你是首家，必须出牌');
  const passes = [...state.passes, seat];
  const actions = [...state.actions];
  actions[seat] = { kind: 'pass' };
  const history = [...state.history, { seat, pattern: null, against: state.table }];

  const owner = state.table.seat;
  const waiting = SEATS.filter((s) => s !== owner && state.hands[s].length > 0 && !passes.includes(s));
  if (waiting.length === 0) {
    // 新一轮开始：清空桌面
    const leader = state.hands[owner].length > 0 ? owner : partnerOf(owner);
    return { ...state, table: null, passes: [], actions: NO_ACTIONS, turn: leader, history };
  }
  return { ...state, passes, actions, history, turn: nextActive(state, seat) };
}
