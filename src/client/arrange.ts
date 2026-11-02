/**
 * 理牌（锁定组）：纯客户端本地状态，不发送给主机。
 * 这里只有纯函数，界面层负责保存 Arrangement 并在每局重新发牌时清空。
 */
import { ACE, isWildcard, sortHand, cardValue, rankValue, type Card } from '../cards';
import { planArrangement } from '../game/ai/plan';
import { playableInterpretations } from '../compare';
import { comparePlayCost } from '../game/bot';
import { identify, type Pattern, type PatternType, type Substitution } from '../patterns';
import { DEFAULT_RULES, type RuleConfig } from '../rules';
import { enumeratePlays, findBeatingPlays } from '../search';

export const GROUP_COLORS = 6;

export interface LockGroup {
  readonly id: number;
  /** 按显示顺序排列 */
  readonly cardIds: readonly number[];
  readonly type: PatternType;
  readonly rank: number;
  readonly substitutions: readonly Substitution[];
  /** 0 ~ GROUP_COLORS-1，同时存在的组颜色不同 */
  readonly color: number;
}

export interface Arrangement {
  /** 从左到右的显示顺序 */
  readonly groups: readonly LockGroup[];
  readonly nextId: number;
}

export const EMPTY_ARRANGEMENT: Arrangement = { groups: [], nextId: 1 };

export type LockResult =
  | { readonly kind: 'locked'; readonly arrangement: Arrangement; readonly group: LockGroup; readonly pattern: Pattern }
  /** 有逢人配、能组成多种牌型：让玩家选，options[0] 是最大的 */
  | { readonly kind: 'choose'; readonly options: readonly Pattern[] }
  | { readonly kind: 'tooFew' }
  | { readonly kind: 'alreadyLocked' }
  | { readonly kind: 'invalid' };

export function lockedIds(arr: Arrangement): Set<number> {
  return new Set(arr.groups.flatMap((g) => g.cardIds));
}

export function groupOf(arr: Arrangement, cardId: number): LockGroup | undefined {
  return arr.groups.find((g) => g.cardIds.includes(cardId));
}

/** 点一张牌时应该选中哪些牌：锁定组里的牌整组选中 */
export function selectionFor(arr: Arrangement, cardId: number): readonly number[] {
  return groupOf(arr, cardId)?.cardIds ?? [cardId];
}

/** 组内显示顺序：连牌按在牌型里的位置从大到小（A 当 1 时排最后），其余按牌值 */
function orderInGroup(pattern: Pattern, level: number): Card[] {
  const sub = new Map(pattern.substitutions.map((s) => [s.cardId, s]));
  const distinct = { straight: 5, straightFlush: 5, tube: 3, plate: 2 }[pattern.type as string];
  const sequence = distinct !== undefined;
  // A 当 1 的连牌（A2345、AA2233、AAA222）最高一张正好等于点数个数
  const lowAce = sequence && pattern.rank === distinct;
  const key = (c: Card) => {
    const rank = sub.get(c.id)?.rank ?? c.rank;
    if (!sequence) return sub.has(c.id) ? cardValue({ ...c, rank }, level) : cardValue(c, level);
    return lowAce && rank === ACE ? 1 : rank;
  };
  return [...pattern.cards].sort((a, b) => key(b) - key(a) || a.id - b.id);
}

function addGroup(arr: Arrangement, pattern: Pattern, level: number): { arrangement: Arrangement; group: LockGroup } {
  const used = new Set(arr.groups.map((g) => g.color));
  // 颜色都用过时（组很多），至少和左边相邻的两组不同
  const near = new Set(arr.groups.slice(-2).map((g) => g.color));
  const color =
    [...Array(GROUP_COLORS).keys()].find((c) => !used.has(c)) ??
    [...Array(GROUP_COLORS).keys()].map((k) => (arr.nextId + k) % GROUP_COLORS).find((c) => !near.has(c))!;
  const group: LockGroup = {
    id: arr.nextId,
    cardIds: orderInGroup(pattern, level).map((c) => c.id),
    type: pattern.type,
    rank: pattern.rank,
    substitutions: pattern.substitutions,
    color,
  };
  return { arrangement: { groups: [...arr.groups, group], nextId: arr.nextId + 1 }, group };
}

/**
 * 把选中的牌锁成一组。choice 用于逢人配有多种牌型时指定锁成哪一种；
 * 不指定且有多种可能时返回 'choose'，由界面弹出菜单。
 */
export function lockCards(
  arr: Arrangement,
  hand: readonly Card[],
  cardIds: readonly number[],
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
  choice?: { type: PatternType; rank: number },
): LockResult {
  if (cardIds.length < 2) return { kind: 'tooFew' };
  const locked = lockedIds(arr);
  if (cardIds.some((id) => locked.has(id))) return { kind: 'alreadyLocked' };
  const cards = cardIds.map((id) => hand.find((c) => c.id === id));
  if (cards.some((c) => !c)) return { kind: 'invalid' };
  const options = identify(cards as Card[], level, rules);
  if (options.length === 0) return { kind: 'invalid' };
  let pattern = options[0];
  if (choice) {
    const picked = options.find((p) => p.type === choice.type && p.rank === choice.rank);
    if (!picked) return { kind: 'invalid' };
    pattern = picked;
  } else if (options.length > 1) {
    return { kind: 'choose', options };
  }
  return { kind: 'locked', pattern, ...addGroup(arr, pattern, level) };
}

export function unlockGroup(arr: Arrangement, groupId: number): Arrangement {
  return { ...arr, groups: arr.groups.filter((g) => g.id !== groupId) };
}

/** 解锁选中的牌所在的组（选中的牌可能跨几个组），其他组不动 */
export function unlockSelected(arr: Arrangement, cardIds: readonly number[]): { arrangement: Arrangement; unlocked: LockGroup[] } {
  const ids = new Set(cardIds);
  const unlocked = arr.groups.filter((g) => g.cardIds.some((id) => ids.has(id)));
  return { arrangement: { ...arr, groups: arr.groups.filter((g) => !unlocked.includes(g)) }, unlocked };
}

export function unlockAll(arr: Arrangement): Arrangement {
  return { ...arr, groups: [] };
}

/** 把一个组移到第 index 个位置（拖动排序） */
export function moveGroup(arr: Arrangement, groupId: number, index: number): Arrangement {
  const group = arr.groups.find((g) => g.id === groupId);
  if (!group) return arr;
  const rest = arr.groups.filter((g) => g.id !== groupId);
  const at = Math.max(0, Math.min(rest.length, index));
  return { ...arr, groups: [...rest.slice(0, at), group, ...rest.slice(at)] };
}

/**
 * 手牌变化后（出牌、进贡、还贡）整理锁定组：整组出掉的组消失；
 * 只出掉一部分的组解散，剩下的牌自动解锁（dissolved 里返回这些组，界面可以提示）。
 */
export function reconcile(arr: Arrangement, hand: readonly Card[]): { arrangement: Arrangement; dissolved: LockGroup[] } {
  const ids = new Set(hand.map((c) => c.id));
  const keep: LockGroup[] = [];
  const dissolved: LockGroup[] = [];
  for (const g of arr.groups) {
    const left = g.cardIds.filter((id) => ids.has(id)).length;
    if (left === g.cardIds.length) keep.push(g);
    else if (left > 0) dissolved.push(g);
  }
  return { arrangement: keep.length === arr.groups.length ? arr : { ...arr, groups: keep }, dissolved };
}

/** 一键理牌时组的先后：炸弹类按大小在前，然后连牌，最后三带二、三张 */
function groupOrder(p: Pattern, rules: RuleConfig): number {
  switch (p.type) {
    case 'jokerBomb':
      return 100;
    case 'bomb':
      return p.cards.length > rules.straightFlushAboveBombSize ? 50 + p.cards.length : 40 + p.cards.length;
    case 'straightFlush':
      return 40 + rules.straightFlushAboveBombSize + 0.5;
    case 'plate':
      return 22;
    case 'tube':
      return 21;
    case 'straight':
      return 20;
    case 'fullHouse':
      return 11;
    case 'triple':
      return 10;
    default:
      return 0;
  }
}

/**
 * 一键理牌：把没锁定的牌（逢人配除外）按「手数最少、同样手数时炸弹最多」拆开（planArrangement），
 * 单张、对子以外的每一手都锁成一组：天王炸、炸弹、同花顺、钢板、三连对、顺子、三带二、三张。
 * 逢人配不动，留给玩家自己决定配到哪里。
 */
export function autoArrange(
  arr: Arrangement,
  hand: readonly Card[],
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): { arrangement: Arrangement; added: LockGroup[] } {
  const locked = lockedIds(arr);
  const free = hand.filter((c) => !locked.has(c.id) && !isWildcard(c, level, rules));
  const plan = planArrangement(free, level, rules);
  const keep = plan.patterns
    .filter((p) => p.type !== 'single' && p.type !== 'pair')
    .sort((a, b) => groupOrder(b, rules) - groupOrder(a, rules) || rankValue(b.rank, level) - rankValue(a.rank, level));
  let current = arr;
  const added: LockGroup[] = [];
  for (const pattern of keep) {
    const r = addGroup(current, pattern, level);
    current = r.arrangement;
    added.push(r.group);
  }
  return { arrangement: current, added };
}

export type HandSegment =
  | { readonly kind: 'group'; readonly group: LockGroup; readonly cards: readonly Card[] }
  | { readonly kind: 'loose'; readonly cards: readonly Card[] };

/** 手牌的显示分段：锁定组按玩家设定的顺序在前，其余的牌照常排序在后 */
export function handSegments(arr: Arrangement, hand: readonly Card[], level: number): HandSegment[] {
  const byId = new Map(hand.map((c) => [c.id, c]));
  const segments: HandSegment[] = arr.groups.map((group) => ({
    kind: 'group',
    group,
    cards: group.cardIds.map((id) => byId.get(id)).filter((c): c is Card => !!c),
  }));
  const locked = lockedIds(arr);
  const loose = sortHand(hand.filter((c) => !locked.has(c.id)), level);
  if (loose.length > 0) segments.push({ kind: 'loose', cards: loose });
  return segments;
}

/** 这手牌会不会拆散某个锁定组（只用了组里的一部分） */
export function breaksGroup(arr: Arrangement, cardIds: readonly number[]): boolean {
  const ids = new Set(cardIds);
  return arr.groups.some((g) => {
    const used = g.cardIds.filter((id) => ids.has(id)).length;
    return used > 0 && used < g.cardIds.length;
  });
}

/**
 * 「提示」的候选出法，按顺序轮流推荐：
 * 先是不拆散锁定组的出法（整组出、只用散牌），按从小到大；再是会拆组的出法。
 */
export function suggestPlays(
  hand: readonly Card[],
  arr: Arrangement,
  table: Pattern | null,
  level: number,
  rules: RuleConfig = DEFAULT_RULES,
): Pattern[] {
  const locked = lockedIds(arr);
  const byId = new Map(hand.map((c) => [c.id, c]));
  const whole = arr.groups.flatMap((g) => {
    const cards = g.cardIds.map((id) => byId.get(id)).filter((c): c is Card => !!c);
    const p = playableInterpretations(cards, table, level, rules).find((x) => x.type === g.type && x.rank === g.rank);
    return p ? [p] : [];
  });
  const loose = findBeatingPlays(hand.filter((c) => !locked.has(c.id)), table, level, rules);
  const all = findBeatingPlays(hand, table, level, rules).filter((p) => breaksGroup(arr, p.cards.map((c) => c.id)));

  const out: Pattern[] = [];
  const seen = new Set<string>();
  const add = (list: Pattern[]) => {
    for (const p of [...list].sort((a, b) => comparePlayCost(a, b, level, rules))) {
      const key = `${p.type}:${p.rank}:${p.length}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
  };
  add([...whole, ...loose]);
  add(all);
  return out;
}
