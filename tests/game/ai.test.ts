import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BOT_PARAMS,
  DEFAULT_RULES,
  HARD_BOT_PARAMS,
  paramsOf,
  botViewOf,
  createDeck,
  identify,
  cardLabel,
  createRound,
  decideMove,
  decideReturn,
  decideTribute,
  parseCards,
  planHand,
  simulate,
  type BotParams,
  type BotView,
  type Difficulty,
  type HistoryEntry,
  type Seat,
} from '../../src';
import { best } from '../helpers';

// 打 2：用例里不出现 2，避免级牌和逢人配干扰（专门测逢人配的用例除外）
const L = 2;

interface ViewOptions {
  hand: string;
  table?: { seat: Seat; cards: string };
  /** 四个座位的剩余张数；默认自己的张数 + 其他人各 20 张 */
  counts?: number[];
  history?: HistoryEntry[];
}

/** 座位 0 是机器人；座位 2 是队友，1、3 是对手 */
function view({ hand, table, counts, history = [] }: ViewOptions): BotView {
  const cards = parseCards(hand);
  return {
    seat: 0,
    level: L,
    rules: DEFAULT_RULES,
    hand: cards,
    table: table ? { seat: table.seat, pattern: best(table.cards, L) } : null,
    counts: counts ?? [cards.length, 20, 20, 20],
    finishOrder: [],
    history,
  };
}

/** 决策结果：过牌为 'pass'，出牌为排好序的牌面；params 不传就按难度取线上的参数 */
function decide(v: BotView, difficulty: Difficulty = 'normal', params?: BotParams) {
  const d = decideMove(v, difficulty, params);
  const what =
    d.move.t === 'pass'
      ? 'pass'
      : d.move.cardIds
          .map((id) => cardLabel(v.hand.find((c) => c.id === id)!))
          .sort()
          .join(' ');
  return { what, reason: d.reason };
}

const sorted = (labels: string) => labels.split(' ').sort().join(' ');

describe('手牌规划：拆成最少的手数', () => {
  const plan = (hand: string, level = L) => planHand(parseCards(hand), level);
  const types = (hand: string, level = L) => plan(hand, level).patterns.map((p) => p.type).sort();

  it('顺子 + 对子 + 单张', () => {
    expect(plan('♠3 ♣4 ♦5 ♠6 ♣7 ♠9 ♣9 ♥K').hands).toBe(3);
    expect(types('♠3 ♣4 ♦5 ♠6 ♣7 ♠9 ♣9 ♥K')).toEqual(['pair', 'single', 'straight']);
  });

  it('三张带对子算一手', () => {
    expect(types('♠5 ♣5 ♦5 ♠9 ♣9')).toEqual(['fullHouse']);
  });

  it('红桃级牌放在最能减少手数的位置：补顺子的缺口', () => {
    const p = plan('♥2 ♠3 ♣4 ♠6 ♦7 ♠K ♣K');
    expect(p.hands).toBe(2);
    const straight = p.patterns.find((x) => x.type === 'straight')!;
    expect(straight.cards.map(cardLabel)).toContain('♥2');
  });

  it('不拆炸弹，即使拆了手数更少', () => {
    // 拆一张 8 可以组成 7-J 的顺子，但炸弹要保留
    const p = plan('♠8 ♣8 ♦8 ♥8 ♣9 ♦10 ♠J ♥Q ♣7');
    const bomb = p.patterns.find((x) => x.type === 'bomb');
    expect(bomb?.cards.map(cardLabel).sort()).toEqual(['♠8', '♣8', '♦8', '♥8'].sort());
  });

  it('能组成同花顺时优先保留同花顺', () => {
    expect(types('♠3 ♠4 ♠5 ♠6 ♠7 ♣K')).toEqual(['single', 'straightFlush']);
  });

  it('每一手都是合法牌型，合起来正好是整手牌', () => {
    const hand = parseCards('♥2 ♠3 ♣3 ♦4 ♠5 ♠6 ♦7 ♣9 ♠9 ♦9 ♠J ♣Q 小王 大王 ♠A');
    const p = planHand(hand, L);
    const ids = p.patterns.flatMap((x) => x.cards.map((c) => c.id)).sort();
    expect(ids).toEqual(hand.map((c) => c.id).sort());
  });
});

describe('什么时候过牌', () => {
  it('队友出的牌最大时过牌', () => {
    const r = decide(view({ hand: '♠6 ♠K ♣Q ♦9', table: { seat: 2, cards: '♠5' } }));
    expect(r.what).toBe('pass');
    expect(r.reason).toContain('队友');
  });

  it('例外：压过队友后剩下的牌能一手出完', () => {
    expect(decide(view({ hand: '♠6 ♣K ♦K', table: { seat: 2, cards: '♠5' } })).what).toBe('♠6');
  });

  it('例外：这一手出完就走', () => {
    expect(decide(view({ hand: '♠6', table: { seat: 2, cards: '♠5' } })).what).toBe('♠6');
  });

  // 炸了之后还剩 4 手，不满足「炸了能很快出完」
  const jBomb = '♠J ♣J ♦J ♥J ♠3 ♣5 ♦7 ♠9';

  // 用户实战里遇到的：有 3333、999、AA 时，三带二带了一对 3，把炸弹拆了
  it.each(['easy', 'normal', 'hard'] as const)('三带二不从炸弹里拆对子带（%s）', (difficulty) => {
    const hand = '♠3 ♣3 ♦3 ♥3 ♠9 ♣9 ♦9 ♠A ♣A 大王';
    const r = decide(view({ hand, table: { seat: 1, cards: '♠7 ♣7 ♦7 ♠4 ♣4' }, counts: [10, 6, 20, 6] }), difficulty);
    expect(r.what).toBe(sorted('♠9 ♣9 ♦9 ♠A ♣A'));
  });

  it.each(['easy', 'normal', 'hard'] as const)('三带二只有拆炸弹才能组成时，不拆着出，要压就直接炸（%s）', (difficulty) => {
    const hand = '♠3 ♣3 ♦3 ♥3 ♠9 ♣9 ♦9 ♠K';
    for (const opp of [20, 5]) {
      const r = decide(view({ hand, table: { seat: 1, cards: '♠7 ♣7 ♦7 ♠4 ♣4' }, counts: [8, opp, 20, opp] }), difficulty);
      expect(['pass', sorted('♠3 ♣3 ♦3 ♥3')]).toContain(r.what);
    }
  });

  it('只有拆散炸弹才能压时过牌', () => {
    const r = decide(view({ hand: jBomb, table: { seat: 1, cards: '♠10' } }));
    expect(r.what).toBe('pass');
    expect(r.reason).toContain('拆散');
  });

  it('只有拆散顺子才能压时过牌', () => {
    // 能压 ♠5 的只有顺子里的 6、7
    const r = decide(view({ hand: '♠3 ♣4 ♦5 ♠6 ♣7 ♥3 ♦4', table: { seat: 1, cards: '♠5' } }));
    expect(r.what).toBe('pass');
    expect(r.reason).toContain('拆散');
  });

  it('对手快出完时，拆炸弹也要压', () => {
    const r = decide(view({ hand: jBomb, table: { seat: 1, cards: '♠10' }, counts: [8, 3, 20, 20] }));
    expect(r.what).toMatch(/^.J$/);
  });

  it('不为了压一张小单张用掉大王', () => {
    const r = decide(view({ hand: '大王 ♠3 ♣3 ♦4 ♣4', table: { seat: 1, cards: '♠5' } }));
    expect(r.what).toBe('pass');
    expect(r.reason).toContain('保留大牌');
  });

  it('局势需要时（对手快出完）可以用大王', () => {
    expect(decide(view({ hand: '大王 ♠3 ♣3 ♦4 ♣4', table: { seat: 1, cards: '♠5' }, counts: [5, 2, 20, 20] })).what).toBe('大王');
  });
});

describe('什么时候用炸弹', () => {
  const big = '♠9 ♣9 ♦9 ♥9 ♠3 ♠3 ♣3 ♦3 ♥3 ♠5 ♣7';

  it('对手快出完时用最小的、足以压过的炸弹（不从五个 3 里拆四个出来）', () => {
    const r = decide(view({ hand: big, table: { seat: 1, cards: '♠A' }, counts: [11, 5, 20, 20] }));
    expect(r.what).toBe(sorted('♠9 ♣9 ♦9 ♥9'));
  });

  it('有两个同样完整的炸弹时用小的那个', () => {
    const r = decide(view({ hand: '♠9 ♣9 ♦9 ♥9 ♠5 ♣5 ♦5 ♥5 ♠7 ♣8', table: { seat: 1, cards: '♠A' }, counts: [10, 5, 20, 20] }));
    expect(r.what).toBe(sorted('♠5 ♣5 ♦5 ♥5'));
  });

  it('炸 5 不炸 4：对手剩 4 张时不炸，剩 5 张时炸', () => {
    const four = decide(view({ hand: big, table: { seat: 1, cards: '♠A' }, counts: [11, 4, 20, 20] }));
    expect(four.what).toBe('pass');
    expect(four.reason).toContain('炸 5 不炸 4');
    const five = decide(view({ hand: big, table: { seat: 1, cards: '♠A' }, counts: [11, 5, 20, 20] }));
    expect(five.what).toBe(sorted('♠9 ♣9 ♦9 ♥9'));
  });

  it('破「炸 5 不炸 4」（困难，可调）：记牌推算对手那 4 张不可能是炸弹时，炸掉不让他出', () => {
    const hand = '♠9 ♣9 ♦9 ♥9 ♠K ♣Q ♦J';
    // 出牌记录：两张逢人配（♥2）、一张大王都出过了，每种点数外面最多还剩 3 张，凑不出 4 张的炸弹
    const handCards = parseCards(hand);
    const unseen = new Map<number, number>();
    const history: HistoryEntry[] = [];
    let seat = 1;
    for (const card of createDeck()) {
      const wild = card.suit === 'H' && card.rank === L;
      const left = unseen.get(card.rank) ?? 0;
      const inHand = handCards.filter((c) => c.rank === card.rank).length;
      const keep = card.rank === 17 ? 1 : card.rank === 16 ? 2 : 3 - inHand;
      if (!wild && left < keep) {
        unseen.set(card.rank, left + 1);
        continue;
      }
      history.push({ seat: seat as Seat, pattern: identify([card], L)[0], against: null });
      seat = (seat % 3) + 1;
    }
    const counts = [7, 4, 20, 20];
    const table = { seat: 1 as Seat, cards: '♠A' };
    const tuned = { ...DEFAULT_BOT_PARAMS, safeFourBombHands: 3 };
    const safe = view({ hand, table, counts, history });
    expect(decideMove(safe, 'hard').move.t).toBe('pass');
    const d = decideMove(safe, 'hard', tuned);
    expect(d.move.t).toBe('play');
    expect(d.reason).toContain('不可能是炸弹');
    // 不记牌就推算不了：普通照套路不炸；没有出牌记录时困难也不炸
    expect(decideMove(safe, 'normal', tuned).move.t).toBe('pass');
    expect(decideMove(view({ hand, table, counts }), 'hard', tuned).move.t).toBe('pass');
  });

  it('炸 5 不炸 4：另一个对手剩得更少（3 张）时照样要炸', () => {
    const r = decide(view({ hand: big, table: { seat: 1, cards: '♠A' }, counts: [11, 4, 20, 3] }));
    expect(r.what).toBe(sorted('♠9 ♣9 ♦9 ♥9'));
  });

  it('局面早期、对手出普通牌型时不炸', () => {
    expect(decide(view({ hand: big, table: { seat: 1, cards: '♠A' } })).what).toBe('pass');
  });

  it('炸了之后自己能很快出完就炸', () => {
    expect(decide(view({ hand: '♠9 ♣9 ♦9 ♥9 ♠K ♣K', table: { seat: 1, cards: '♠A' } })).what).toBe(sorted('♠9 ♣9 ♦9 ♥9'));
  });

  // 按原来的参数测这条逻辑（进化后的困难机器人炸完剩 1 手以内才不急也炸，走不到这里）
  it('困难：推算对手可能有更大的炸弹会反压时先不炸', () => {
    const v = view({ hand: '♠3 ♣3 ♦3 ♥3 ♠K ♣K ♠7', table: { seat: 1, cards: '♠A' } });
    expect(decide(v, 'normal').what).toBe(sorted('♠3 ♣3 ♦3 ♥3'));
    const hard = decide(v, 'hard', DEFAULT_BOT_PARAMS);
    expect(hard.what).toBe('pass');
    expect(hard.reason).toContain('反压');
  });
});

describe('自己先出时出什么', () => {
  it('先出最小、最难单独处理的牌', () => {
    expect(decide(view({ hand: '♠3 ♠8 ♣8 ♠10 ♣J ♦Q ♠K ♦A ♥A' })).what).toBe('♠3');
  });

  // 用户实战里遇到的：剩顺子、明大的对子、大王，先出顺子被上家（剩 5 张）压住放跑
  it.each(['normal', 'hard'] as const)('除了压不住的牌只剩一手：先出压不住的，最后出那一手（%s）', (difficulty) => {
    const hand = '♠3 ♣4 ♦5 ♠6 ♣7 大王 大王';
    const r = decide(view({ hand, counts: [7, 1, 20, 5] }), difficulty);
    expect(r.what).toBe('大王 大王');
    expect(r.reason).toContain('压不住');
    // 关掉开关时困难机器人会先出顺子（对比测试用）
    if (difficulty === 'hard') {
      const off = decide(view({ hand, counts: [7, 1, 20, 5] }), 'hard', { ...HARD_BOT_PARAMS, sureFinish: 0 });
      expect(off.what).toBe(sorted('♠3 ♣4 ♦5 ♠6 ♣7'));
    }
  });

  it('对手只剩 1 张时不出单张', () => {
    expect(decide(view({ hand: '♠3 ♠9 ♣9 ♦K ♣K' })).what).toBe('♠3');
    expect(decide(view({ hand: '♠3 ♠9 ♣9 ♦K ♣K', counts: [5, 1, 20, 20] })).what).toBe(sorted('♠9 ♣9'));
  });

  it('对手只剩 2 张时不出对子', () => {
    expect(decide(view({ hand: '♠3 ♣3 ♠K', counts: [3, 20, 20, 2] })).what).toBe('♠K');
  });

  it('队友快出完时出他可能接得住的小对子、小单张', () => {
    const hand = '♠3 ♠4 ♠5 ♠6 ♦7 ♠9 ♣9';
    expect(decide(view({ hand })).what).toBe(sorted('♠3 ♠4 ♠5 ♠6 ♦7'));
    const r = decide(view({ hand, counts: [7, 20, 3, 20] }));
    expect(r.what).toBe(sorted('♠9 ♣9'));
    expect(r.reason).toContain('队友');
  });

  it('最后几手：先出别人压不住的', () => {
    const r = decide(view({ hand: '大王 ♠3' }));
    expect(r.what).toBe('大王');
  });

  it('最后几手：没有压不住的，就先出小的、最后留一手最大的', () => {
    expect(decide(view({ hand: '♠K ♣K ♠3' })).what).toBe('♠3');
  });

  it('接风（队友已出完）时按自己先出处理', () => {
    expect(decide(view({ hand: '♠3 ♠K ♣K', counts: [3, 10, 0, 10] })).what).toBe('♠3');
  });
});

describe('配合与记牌', () => {
  // 队友（座位 2）出了一对 4，两个对手都没接
  const declinedPairs: HistoryEntry[] = [
    { seat: 2, pattern: best('♠4 ♣4', L), against: null },
    { seat: 3, pattern: null, against: { seat: 2, pattern: best('♠4 ♣4', L) } },
    { seat: 0, pattern: null, against: { seat: 2, pattern: best('♠4 ♣4', L) } },
    { seat: 1, pattern: null, against: { seat: 2, pattern: best('♠4 ♣4', L) } },
  ];

  it('记住对手没接过的牌型，先出对手接不住的', () => {
    expect(decide(view({ hand: '♠5 ♠9 ♣9' })).what).toBe('♠5');
    const r = decide(view({ hand: '♠5 ♠9 ♣9', history: declinedPairs }));
    expect(r.what).toBe(sorted('♠9 ♣9'));
    expect(r.reason).toContain('没接过');
  });

  it('困难：记牌推算出两个大王都打过了，小王就是最大的单张', () => {
    const jokersGone: HistoryEntry[] = [
      { seat: 1, pattern: best('大王', L), against: null },
      { seat: 3, pattern: best('大王', L), against: null },
    ];
    const v = view({ hand: '小王 ♠3', history: jokersGone });
    expect(decide(v, 'normal').what).toBe('♠3');
    // 按原来的参数测这条逻辑（进化后的困难机器人不再用「剩几手时先出压不住的牌」）
    expect(decide(v, 'hard', DEFAULT_BOT_PARAMS).what).toBe('小王');
  });

  it('困难机器人默认用进化出来的参数，普通用原来的', () => {
    expect(paramsOf('hard')).toBe(HARD_BOT_PARAMS);
    expect(paramsOf('normal')).toBe(DEFAULT_BOT_PARAMS);
    // 进化出来的打法之一：先出时先走三带二这类长牌型，不先甩小单张
    const v = view({ hand: '♠9 ♣9 ♦9 ♠3 ♣3 ♥6 ♦J ♣K' });
    expect(decide(v, 'hard').what).toBe(sorted('♠9 ♣9 ♦9 ♠3 ♣3'));
    expect(decide(v, 'hard', DEFAULT_BOT_PARAMS).what).toBe('♥6');
  });
});

describe('公平性：只用能知道的信息', () => {
  it('机器人看到的信息里没有其他人的手牌', () => {
    const hands = ['♠3 ♣4 ♠K', '♠5 ♠6', '♠7 ♠8', '♠9 ♠10'].map(parseCards);
    const v = botViewOf(createRound({ level: L, hands, leader: 0 }), 0);
    expect(Object.keys(v).sort()).toEqual(['counts', 'finishOrder', 'hand', 'history', 'level', 'rules', 'seat', 'table']);
    const json = JSON.stringify(v);
    for (const c of hands.slice(1).flat()) expect(json).not.toContain(`"id":${c.id},`);
  });

  it('别人的手牌不同，机器人的决策也完全一样', () => {
    const mine = '♠3 ♣4 ♦5 ♠6 ♣7 ♠9 ♣9 ♥K ♠A';
    const decisions = ['♠5 ♠6 ♠J', '大王 大王 小王', '♣10 ♦10 ♥10'].map((other) => {
      const hands = [mine, other, '♣J ♦J ♥J', '♣Q ♦Q ♥Q'].map(parseCards);
      const round = createRound({ level: L, hands, leader: 0 });
      return decide(botViewOf(round, 0)).what;
    });
    expect(new Set(decisions).size).toBe(1);
  });
});

describe('自动对战', () => {
  it('三种难度互相打几十局：每一步都合法、不卡死', { timeout: 60_000 }, () => {
    for (const [a, b] of [['normal', 'easy'], ['hard', 'normal']] as const) {
      const r = simulate({ rounds: 30, a, b, seed: 3 });
      expect(r.errors).toBe(0);
      expect(r.a.roundsWon + r.b.roundsWon).toBe(30);
    }
  });
});

describe('进贡和还贡', () => {
  const ctx = { level: L, rules: DEFAULT_RULES };

  it('进贡：同样大的牌里选不拆同花顺的那张', () => {
    const hand = parseCards('♠10 ♠J ♠Q ♠K ♠A ♣A ♠3');
    expect(cardLabel(decideTribute(hand, ctx, 'normal'))).toBe('♣A');
  });

  it('还贡：普通难度还拿走后不影响牌型的牌，简单难度还最小的', () => {
    const hand = parseCards('♠3 ♠4 ♠5 ♠6 ♦7 ♣9');
    expect(cardLabel(decideReturn(hand, ctx, 'normal'))).toBe('♣9');
    expect(cardLabel(decideReturn(hand, ctx, 'easy'))).toBe('♠3');
  });
});
