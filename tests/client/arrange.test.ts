import { describe, expect, it } from 'vitest';
import {
  EMPTY_ARRANGEMENT,
  autoArrange,
  breaksGroup,
  cardLabel,
  handSegments,
  lockCards,
  moveGroup,
  parseCards,
  patternName,
  reconcile,
  selectionFor,
  suggestPlays,
  unlockAll,
  unlockGroup,
  unlockSelected,
  type Arrangement,
  type Card,
  type Pattern,
} from '../../src';
import { best } from '../helpers';

const L = 2; // ♥2 是逢人配

const pick = (hand: readonly Card[], labels: string) => {
  const used = new Set<number>();
  return labels.split(' ').map((label) => {
    const card = hand.find((c) => cardLabel(c) === label && !used.has(c.id));
    if (!card) throw new Error(`手里没有 ${label}`);
    used.add(card.id);
    return card.id;
  });
};

function locked(arr: Arrangement, hand: readonly Card[], labels: string): Arrangement {
  const r = lockCards(arr, hand, pick(hand, labels), L);
  if (r.kind !== 'locked') throw new Error(`锁定失败：${r.kind}`);
  return r.arrangement;
}

const labelsOf = (hand: readonly Card[], ids: readonly number[]) =>
  ids.map((id) => cardLabel(hand.find((c) => c.id === id)!)).join(' ');

describe('锁定判定', () => {
  const hand = parseCards('♠3 ♣4 ♦5 ♠6 ♣7 ♠9 ♣9 ♦9 ♥9 ♠K ♣K ♠A');

  it('合法牌型锁定成功，返回牌型', () => {
    const r = lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♠3 ♣4 ♦5 ♠6 ♣7'), L);
    expect(r.kind).toBe('locked');
    if (r.kind !== 'locked') return;
    expect(patternName(r.pattern)).toBe('顺子');
    expect(r.arrangement.groups).toHaveLength(1);
    expect(r.group.type).toBe('straight');

    const bomb = lockCards(r.arrangement, hand, pick(hand, '♠9 ♣9 ♦9 ♥9'), L);
    expect(bomb.kind === 'locked' && patternName(bomb.pattern)).toBe('4张炸弹');
  });

  it('不成牌型：理牌不符合规则', () => {
    expect(lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♠3 ♣4 ♠K'), L).kind).toBe('invalid');
  });

  it('少于 2 张', () => {
    expect(lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♠3'), L).kind).toBe('tooFew');
    expect(lockCards(EMPTY_ARRANGEMENT, hand, [], L).kind).toBe('tooFew');
  });

  it('已锁定的牌不能再选进新组', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    expect(lockCards(arr, hand, pick(hand, '♠K ♣K'), L).kind).toBe('alreadyLocked');
    expect(lockCards(arr, hand, pick(hand, '♠K ♠A'), L).kind).toBe('alreadyLocked');
  });

  it('不同组颜色不同，解锁后颜色可以复用', () => {
    let arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    arr = locked(arr, hand, '♠9 ♣9 ♦9 ♥9');
    const [a, b] = arr.groups;
    expect(a.color).not.toBe(b.color);
    arr = unlockGroup(arr, a.id);
    arr = locked(arr, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    expect(arr.groups.map((g) => g.color).sort()).toEqual([0, 1]);
    expect(unlockAll(arr).groups).toEqual([]);
  });

  it('只解锁选中的牌所在的组，其他组保留', () => {
    let arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    arr = locked(arr, hand, '♠9 ♣9 ♦9 ♥9');
    arr = locked(arr, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    const [pair, bomb, straight] = arr.groups;
    // 点一下组里的牌会选中整组：只解锁炸弹
    const r = unlockSelected(arr, bomb.cardIds);
    expect(r.unlocked).toEqual([bomb]);
    expect(r.arrangement.groups).toEqual([pair, straight]);
    // 选中的牌跨两个组，还夹着一张散牌：两个组都解锁
    const two = unlockSelected(arr, [...pick(hand, '♠K ♠3'), ...pick(hand, '♠A')]);
    expect(two.unlocked).toEqual([pair, straight]);
    expect(two.arrangement.groups).toEqual([bomb]);
    // 只选了散牌：什么都不解锁
    expect(unlockSelected(arr, pick(hand, '♠A')).unlocked).toEqual([]);
  });
});

describe('逢人配多牌型选择', () => {
  const hand = parseCards('♥2 ♠5 ♣5 ♠6 ♣6 ♠3 ♠4 ♠7 ♠8');

  it('可以组成多种牌型时返回选项，最大的在前', () => {
    const r = lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♥2 ♠5 ♣5 ♠6 ♣6'), L);
    expect(r.kind).toBe('choose');
    if (r.kind !== 'choose') return;
    expect(r.options.map((p) => `${p.type}:${p.rank}`)).toEqual(['fullHouse:6', 'fullHouse:5']);
  });

  it('按玩家的选择锁定，并记下红桃级牌当作了哪张', () => {
    const r = lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♥2 ♠5 ♣5 ♠6 ♣6'), L, undefined, { type: 'fullHouse', rank: 5 });
    expect(r.kind).toBe('locked');
    if (r.kind !== 'locked') return;
    expect(r.group.rank).toBe(5);
    expect(r.group.substitutions).toHaveLength(1);
    expect(r.group.substitutions[0].rank).toBe(5);
  });

  it('选择了不成立的牌型时拒绝', () => {
    const r = lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♥2 ♠5 ♣5 ♠6 ♣6'), L, undefined, { type: 'fullHouse', rank: 9 });
    expect(r.kind).toBe('invalid');
  });

  it('只有一种牌型时直接锁定（同花顺里红桃级牌当 ♠5）', () => {
    const r = lockCards(EMPTY_ARRANGEMENT, hand, pick(hand, '♥2 ♠3 ♠4 ♠6 ♠7'), L);
    expect(r.kind).toBe('locked');
    if (r.kind !== 'locked') return;
    expect(r.group.type).toBe('straightFlush');
    expect(r.group.substitutions[0]).toMatchObject({ rank: 5, suit: 'S' });
    // 组内按顺子的位置排：7 6 5(逢人配) 4 3
    expect(labelsOf(hand, r.group.cardIds)).toBe('♠7 ♠6 ♥2 ♠4 ♠3');
  });

  it('A 当 1 的顺子在组内排在最后', () => {
    const h = parseCards('♠A ♣2 ♦3 ♠4 ♣5');
    const r = lockCards(EMPTY_ARRANGEMENT, h, h.map((c) => c.id), L);
    expect(r.kind === 'locked' && labelsOf(h, r.group.cardIds)).toBe('♣5 ♠4 ♦3 ♣2 ♠A');
  });
});

describe('出牌后自动解锁', () => {
  const hand = parseCards('♠3 ♣4 ♦5 ♠6 ♣7 ♠K ♣K ♠A');

  it('整组出掉：组消失', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    const after = hand.filter((c) => !['♠K', '♣K'].includes(cardLabel(c)));
    const r = reconcile(arr, after);
    expect(r.arrangement.groups).toEqual([]);
    expect(r.dissolved).toEqual([]);
  });

  it('只出掉一部分：剩下的牌自动解锁', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    const after = hand.filter((c) => cardLabel(c) !== '♠3');
    const r = reconcile(arr, after);
    expect(r.arrangement.groups).toEqual([]);
    expect(r.dissolved).toHaveLength(1);
    // 剩下的 4 张回到散牌里
    const segs = handSegments(r.arrangement, after, L);
    expect(segs).toHaveLength(1);
    expect(segs[0].cards).toHaveLength(7);
  });

  it('没动到的组保持不变', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    const r = reconcile(arr, hand.filter((c) => cardLabel(c) !== '♠A'));
    expect(r.arrangement).toBe(arr);
  });
});

describe('手牌显示和选择', () => {
  const hand = parseCards('♠3 ♣4 ♦5 ♠6 ♣7 ♠K ♣K ♠A ♦9');

  it('锁定组按设定顺序排在前面，其余的牌照常从大到小排序', () => {
    let arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    arr = locked(arr, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    const segs = handSegments(arr, hand, L);
    expect(segs.map((s) => s.kind)).toEqual(['group', 'group', 'loose']);
    expect(segs[2].cards.map(cardLabel)).toEqual(['♠A', '♦9']);

    const moved = moveGroup(arr, arr.groups[1].id, 0);
    expect(handSegments(moved, hand, L)[0].cards.map(cardLabel)).toEqual(['♣7', '♠6', '♦5', '♣4', '♠3']);
  });

  it('点锁定组里任意一张牌：整组选中', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    const [k] = pick(hand, '♣K');
    expect(labelsOf(hand, selectionFor(arr, k))).toBe('♠K ♣K');
    const [a] = pick(hand, '♠A');
    expect(selectionFor(arr, a)).toEqual([a]);
  });

  it('判断一手牌是否拆组', () => {
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠K ♣K');
    expect(breaksGroup(arr, pick(hand, '♠K'))).toBe(true);
    expect(breaksGroup(arr, pick(hand, '♠K ♣K'))).toBe(false);
    expect(breaksGroup(arr, pick(hand, '♠A'))).toBe(false);
  });
});

describe('一键理牌', () => {
  it('锁定炸弹、同花顺和顺子，单张不锁，不动逢人配', () => {
    const hand = parseCards('♠9 ♣9 ♦9 ♥9 ♥3 ♥4 ♥5 ♥6 ♥7 ♣J ♦Q ♠K ♣A ♦10 ♥2 ♠3');
    const r = autoArrange(EMPTY_ARRANGEMENT, hand, L);
    const kinds = r.added.map((g) => `${g.type}:${g.rank}`);
    // 炸弹类按大小排：同花顺比 4 张炸弹大
    expect(kinds).toEqual(['straightFlush:7', 'bomb:9', 'straight:14']);
    const wild = hand.find((c) => cardLabel(c) === '♥2')!;
    expect(r.arrangement.groups.some((g) => g.cardIds.includes(wild.id))).toBe(false);
  });

  it('除单张、对子以外的牌型都锁定：钢板、三连对、三带二', () => {
    const hand = parseCards('♠5 ♣5 ♦5 ♠6 ♣6 ♦6 ♠8 ♣8 ♠9 ♣9 ♠10 ♣10 ♠Q ♣Q ♦Q ♠K ♣K ♠3');
    const r = autoArrange(EMPTY_ARRANGEMENT, hand, L);
    expect(r.added.map((g) => `${g.type}:${g.rank}`)).toEqual(['plate:6', 'tube:10', 'fullHouse:12']);
  });

  it('手数一样时多留炸弹：同花顺不拆成顺子', () => {
    // ♠34567 + ♣8：组同花顺或组顺子 45678 都是 2 手，留同花顺
    const hand = parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♣8');
    const r = autoArrange(EMPTY_ARRANGEMENT, hand, L);
    expect(r.added.map((g) => `${g.type}:${g.rank}`)).toEqual(['straightFlush:7']);
  });

  it('可以同时理出两个同花顺', () => {
    const hand = parseCards('♠3 ♠4 ♠5 ♠6 ♠7 ♣9 ♣10 ♣J ♣Q ♣K');
    const r = autoArrange(EMPTY_ARRANGEMENT, hand, L);
    expect(r.added.map((g) => `${g.type}:${g.rank}`).sort()).toEqual(['straightFlush:13', 'straightFlush:7']);
  });

  it('已经锁定的牌不会被重新理', () => {
    const hand = parseCards('♠9 ♣9 ♦9 ♥9 ♠K ♣K');
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠9 ♣9');
    expect(autoArrange(arr, hand, L).added).toEqual([]);
  });

  it('没有可理的牌型时什么都不加', () => {
    expect(autoArrange(EMPTY_ARRANGEMENT, parseCards('♠3 ♣5 ♦9'), L).added).toEqual([]);
  });
});

describe('提示优先不拆锁定组', () => {
  const shapes = (ps: Pattern[]) => ps.map((p) => `${p.type}:${p.rank}`);

  it('能用散牌压就先推荐散牌，拆组的出法排在后面', () => {
    // ♠6 锁在顺子里；散牌里有 ♣6
    const hand = parseCards('♠3 ♣4 ♦5 ♠6 ♣7 ♣6 ♠K');
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    const plays = suggestPlays(hand, arr, best('♠5', L), L);
    expect(shapes(plays).slice(0, 2)).toEqual(['single:6', 'single:13']);
    expect(plays[0].cards.map(cardLabel)).toEqual(['♣6']);
    // 拆组的出法（例如单出 ♣7）排在不拆组的后面
    const firstBreaking = plays.findIndex((p) => breaksGroup(arr, p.cards.map((c) => c.id)));
    expect(firstBreaking).toBeGreaterThanOrEqual(2);
  });

  it('先出时从小牌开始推荐，不会先推荐用掉级牌和逢人配的大牌型', () => {
    // 打 2：AAA222 钢板按自身大小只有「2」，但用掉了级牌和逢人配
    const hand = parseCards('♠A ♥A ♣A ♠2 ♥2 ♦2 ♠3 ♣9');
    const plays = suggestPlays(hand, EMPTY_ARRANGEMENT, null, L);
    expect(plays[0].cards.map(cardLabel)).toEqual(['♠3']);
    const plate = plays.findIndex((p) => p.type === 'plate');
    expect(plate).toBeGreaterThan(plays.findIndex((p) => p.cards.length === 1 && cardLabel(p.cards[0]) === '♣9'));
  });

  it('整组能压时推荐整组', () => {
    const hand = parseCards('♠3 ♣4 ♦5 ♠6 ♣7 ♠K');
    const arr = locked(EMPTY_ARRANGEMENT, hand, '♠3 ♣4 ♦5 ♠6 ♣7');
    const plays = suggestPlays(hand, arr, best('♠2 ♣3 ♠4 ♠5 ♦6', 9), L);
    expect(shapes(plays)[0]).toBe('straight:7');
    expect(breaksGroup(arr, plays[0].cards.map((c) => c.id))).toBe(false);
  });
});
