import {
  BIG_JOKER,
  assertFinishOrder,
  cardLabel,
  cardValue,
  isJoker,
  isWildcard,
  nextSeat,
  teamOf,
  type Card,
  type Seat,
} from './cards';
import { DEFAULT_RULES, type RuleConfig } from './rules';

/** 下一局的进贡关系：payers[i] 原则上向 receivers[i] 进贡（双下时按贡牌大小重新分配） */
export interface TributePlan {
  readonly kind: 'none' | 'single' | 'double';
  readonly payers: readonly Seat[];
  readonly receivers: readonly Seat[];
  /** 上一局头游：不进贡或抗贡时由他先出 */
  readonly leader: Seat;
}

export interface CardTransfer {
  readonly from: Seat;
  readonly to: Seat;
  readonly card: Card;
}

export interface PendingReturn {
  readonly from: Seat;
  readonly to: Seat;
}

export interface TributeResolution {
  readonly antiTribute: boolean;
  readonly tributes: readonly CardTransfer[];
  /** 收到贡牌的人需要还一张牌给进贡者 */
  readonly returns: readonly PendingReturn[];
  /** 新一局谁先出 */
  readonly firstPlayer: Seat;
}

/** 根据上一局名次（头游在前）决定进贡关系 */
export function planTribute(finishOrder: readonly Seat[], rules: RuleConfig = DEFAULT_RULES): TributePlan {
  assertFinishOrder(finishOrder);
  const [first, second, third, last] = finishOrder;
  const none: TributePlan = { kind: 'none', payers: [], receivers: [], leader: first };
  if (!rules.tribute.enabled) return none;
  if (teamOf(first) === teamOf(second)) {
    return { kind: 'double', payers: [third, last], receivers: [first, second], leader: first };
  }
  if (teamOf(first) !== teamOf(last)) return { kind: 'single', payers: [last], receivers: [first], leader: first };
  switch (rules.tribute.firstAndLastTeammates) {
    case 'lastPays':
      return { kind: 'single', payers: [last], receivers: [first], leader: first };
    case 'thirdPays':
      return { kind: 'single', payers: [third], receivers: [first], leader: first };
    case 'none':
      return none;
  }
}

/** 进贡方合计持有足够多的大王时抗贡 */
export function isAntiTribute(
  plan: TributePlan,
  hands: readonly (readonly Card[])[],
  rules: RuleConfig = DEFAULT_RULES,
): boolean {
  if (plan.kind === 'none') return false;
  const needed = rules.tribute.antiTributeBigJokers;
  const bigJokers = plan.payers.reduce<number>((n, s) => n + hands[s].filter((c) => c.rank === BIG_JOKER).length, 0);
  return needed > 0 && bigJokers >= needed;
}

/** 可以拿来进贡的牌：除红桃级牌以外最大的牌（同样大的都列出，由进贡者挑） */
export function tributeCandidates(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Card[] {
  const pool = hand.filter((c) => !isWildcard(c, level, rules));
  if (pool.length === 0) return [];
  const max = Math.max(...pool.map((c) => cardValue(c, level)));
  return pool.filter((c) => cardValue(c, level) === max);
}

/** 可以拿来还贡的牌：牌值不超过 returnMaxRank 的非王牌；一张都没有时退而求其次，允许还最小的牌 */
export function returnCandidates(hand: readonly Card[], level: number, rules: RuleConfig = DEFAULT_RULES): Card[] {
  const ok = hand.filter((c) => !isJoker(c) && cardValue(c, level) <= rules.tribute.returnMaxRank);
  if (ok.length > 0 || hand.length === 0) return ok;
  const min = Math.min(...hand.map((c) => cardValue(c, level)));
  return hand.filter((c) => cardValue(c, level) === min);
}

/**
 * 新一局发完牌后执行进贡：判断抗贡，确定每人进贡哪张、给谁，以及谁先出。
 * chosen 可以指定进贡者在同样大的牌里挑哪一张，不指定则取第一张。
 */
export function resolveTribute(
  plan: TributePlan,
  hands: readonly (readonly Card[])[],
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
  chosen: Partial<Record<Seat, Card>> = {},
): TributeResolution {
  const skip = (antiTribute: boolean): TributeResolution => ({
    antiTribute,
    tributes: [],
    returns: [],
    firstPlayer: plan.leader,
  });
  if (plan.kind === 'none') return skip(false);

  if (isAntiTribute(plan, hands, rules)) return skip(true);

  const offers = plan.payers.map((seat) => {
    const candidates = tributeCandidates(hands[seat], level, rules);
    if (candidates.length === 0) throw new Error(`座位 ${seat} 没有可以进贡的牌`);
    const pick = chosen[seat];
    if (pick && !candidates.some((c) => c.id === pick.id)) {
      throw new Error(`座位 ${seat} 必须进贡最大的牌，不能进贡 ${cardLabel(pick)}`);
    }
    return { seat, card: pick ?? candidates[0] };
  });

  // 双下：大的贡给头游，小的贡给二游；一样大时由头游的下家贡给头游
  if (plan.kind === 'double') {
    const downstream = nextSeat(plan.leader);
    offers.sort(
      (a, b) =>
        cardValue(b.card, level) - cardValue(a.card, level) ||
        (a.seat === downstream ? -1 : b.seat === downstream ? 1 : 0),
    );
  }

  const tributes = offers.map((o, i) => ({ from: o.seat, to: plan.receivers[i], card: o.card }));
  return {
    antiTribute: false,
    tributes,
    returns: tributes.map((t) => ({ from: t.to, to: t.from })),
    // 向头游进贡的人先出
    firstPlayer: tributes[0].from,
  };
}

/** 按转移列表移动牌，返回新的四手牌，不修改入参 */
export function transferCards(hands: readonly (readonly Card[])[], moves: readonly CardTransfer[]): Card[][] {
  const next = hands.map((h) => [...h]);
  for (const m of moves) {
    const i = next[m.from].findIndex((c) => c.id === m.card.id);
    if (i < 0) throw new Error(`座位 ${m.from} 手里没有 ${cardLabel(m.card)}`);
    next[m.to].push(...next[m.from].splice(i, 1));
  }
  return next;
}

/** 还贡：校验这张牌能不能还，然后返回新的四手牌 */
export function applyReturn(
  hands: readonly (readonly Card[])[],
  pending: PendingReturn,
  card: Card,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): Card[][] {
  if (!returnCandidates(hands[pending.from], level, rules).some((c) => c.id === card.id)) {
    throw new Error(`不能用 ${cardLabel(card)} 还贡，须还 ${rules.tribute.returnMaxRank} 及以下的牌`);
  }
  return transferCards(hands, [{ ...pending, card }]);
}
