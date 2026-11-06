/**
 * 普通 / 困难难度的机器人：先把手牌规划成最少的手数，再按局势决定出什么、什么时候过、什么时候炸。
 * 困难难度在普通的基础上记牌：推算别人还可能有什么大牌和炸弹。
 */
import { LEVEL_VALUE, cardValue, partnerOf, teamOf, type Card, type Seat } from '../../cards';
import { isBomb, type Pattern } from '../../patterns';
import { findBeatingPlays } from '../../search';
import { returnCandidates, tributeCandidates } from '../../tribute';
import { PASS, comparePlayCost, easyDecision, nextActiveSeat, toMove, type BotDecision } from '../bot';
import { buildMemory, couldBeBeaten, couldBeBombOf, couldBeOverBombed, likelyCannotBeat, type Memory } from './memory';
import { planHand, structureCount, structureScore, type HandPlan } from './plan';
import type { BotView } from './view';

/** master（大师）= 困难 + 出牌前推演（lookahead.ts）；这里的 decideMove 对大师只按困难出，推演由 decideBot 做 */
export type Difficulty = 'easy' | 'normal' | 'hard' | 'master';

export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard', 'master'];

export const DIFFICULTY_NAMES: Record<Difficulty, string> = { easy: '简单', normal: '普通', hard: '困难', master: '大师' };

/** 对手剩这么多张或更少时视为「快出完了」，可以用炸弹、拆牌去拦 */
export const URGENT_AT = 6;
/** 对手剩这么多张时一般不炸：除非正好是一个 4 张炸弹，否则一手出不完（炸 5 不炸 4） */
export const BOMB_ONLY_AT = 4;
/** 队友剩这么多张或更少时，先出小牌帮他走 */
export const HELP_PARTNER_AT = 5;
/** 牌桌上出过的牌少于这个数时算「局面早期」 */
const EARLY_PLAYED = 30;

/**
 * 普通 / 困难机器人里可以调的阈值和权重（参数进化 training/evolve 调的就是这些）。
 * 默认值就是原来写死的数，不传参数时行为和以前完全一样。
 * 「炸 5 不炸 4」只是套路（用户说的）：困难机器人记牌推算出对手那 4 张不可能是炸弹时，可以破例（safeFourBombHands）。
 */
export interface BotParams {
  /** 跟对手的牌：对手剩这么多张或更少时，才肯拆炸弹、同花顺、顺子去压 */
  readonly breakAt: number;
  /** 跟对手的牌：对手剩这么多张或更少时，才肯用王和级牌压对手的小牌 */
  readonly bigCardsAt: number;
  /** 跟对手的牌：对手剩这么多张或更少时，才肯压了之后手牌变散（手数变多） */
  readonly looseAt: number;
  /** 不急时，压了之后手数最多比现在多几手 */
  readonly extraHands: number;
  /** 对手出的牌不超过这个牌值算「小牌」，不急时不用王和级牌压 */
  readonly smallTableMax: number;
  /** 对手剩这么多张或更少（剩 4 张除外）时，为他用炸弹 */
  readonly bombAt: number;
  /** 炸了之后自己剩下不超过这么多手，对手不急也炸 */
  readonly bombFinishHands: number;
  /**
   * 困难，破「炸 5 不炸 4」：对手剩 4 张、记牌推算这 4 张不可能是炸弹（炸了他也反炸不了）时，
   * 炸了之后自己剩不超过这么多手就炸，不让他出牌。0 表示不破例（照套路）。
   */
  readonly safeFourBombHands: number;
  /** 困难：炸了之后还剩超过这么多手时，推算对手可能有更大的炸弹就先不炸 */
  readonly overBombCheckHands: number;
  /** 队友的牌最大时：压过队友后剩下不超过这么多手（能很快走完）才压 */
  readonly overtakePartnerHands: number;
  /** 队友的牌最大时：下家对手剩这么多张或更少就顶住不让他接 */
  readonly blockNextAt: number;
  /** 先出：剩这么多手以内时，先出别人压不住的牌 */
  readonly sureLeadHands: number;
  /** 先出：队友剩这么多张或更少时，出小牌让他接 */
  readonly helpPartnerAt: number;
  /** 先出时给每手牌打分（分低的先出）：不是单张、对子的加几分 */
  readonly leadLoosePenalty: number;
  /** 先出时打分：对手都没接过这种牌型的减几分 */
  readonly leadBlockedBonus: number;
  /**
   * 先出「必走」：除了别人压不住的牌最多只剩一手时，先出压不住的。不写就是开；写 0 关掉，只用来对比测试。
   * 不在参数进化的参数里，Rust 版一直开着。
   */
  readonly sureFinish?: number;
}

export const DEFAULT_BOT_PARAMS: BotParams = {
  breakAt: URGENT_AT,
  bigCardsAt: URGENT_AT,
  looseAt: URGENT_AT,
  extraHands: 0,
  smallTableMax: 10,
  bombAt: URGENT_AT,
  bombFinishHands: 2,
  safeFourBombHands: 0,
  overBombCheckHands: 1,
  overtakePartnerHands: 1,
  blockNextAt: 2,
  sureLeadHands: 3,
  helpPartnerAt: HELP_PARTNER_AT,
  leadLoosePenalty: 1,
  leadBlockedBonus: 5,
};

const topValue = (p: Pattern, level: number) => Math.max(...p.cards.map((c) => cardValue(c, level)));
const isBig = (c: Card, level: number) => cardValue(c, level) >= LEVEL_VALUE;

interface Option {
  readonly p: Pattern;
  readonly rest: readonly Card[];
  readonly plan: HandPlan;
  /** 出了这手之后，炸弹/同花顺/顺子被拆散了 */
  readonly breaks: boolean;
}

class Thinker {
  private readonly partner: Seat;
  private readonly opponents: Seat[];
  private readonly minOpp: number;
  private readonly plan: HandPlan;
  private readonly memory: Memory;

  constructor(
    private readonly view: BotView,
    private readonly hard: boolean,
    private readonly k: BotParams = DEFAULT_BOT_PARAMS,
  ) {
    const { seat, counts } = view;
    this.partner = partnerOf(seat);
    this.opponents = ([1, 3] as const).map((d) => ((seat + d) % 4) as Seat).filter((s) => counts[s] > 0);
    this.minOpp = Math.min(Infinity, ...this.opponents.map((s) => counts[s]));
    this.plan = planHand(view.hand, view.level, view.rules);
    this.memory = buildMemory(view);
  }

  decide(): BotDecision {
    return this.view.table ? this.follow() : this.lead();
  }

  // ---------- 工具 ----------

  private get urgent(): boolean {
    return this.minOpp <= URGENT_AT;
  }

  private get early(): boolean {
    const played = this.view.history.reduce((n, h) => n + (h.pattern?.cards.length ?? 0), 0);
    return played < EARLY_PLAYED;
  }

  private option(p: Pattern): Option {
    const ids = new Set(p.cards.map((c) => c.id));
    const rest = this.view.hand.filter((c) => !ids.has(c.id));
    const plan = planHand(rest, this.view.level, this.view.rules);
    const kept = structureCount(this.plan) - (isBomb(p) || p.type === 'straight' ? 1 : 0);
    return { p, rest, plan, breaks: structureCount(plan) < kept };
  }

  private cheapest(options: readonly Option[]): Option {
    const { level, rules } = this.view;
    return [...options].sort((a, b) => a.plan.hands - b.plan.hands || comparePlayCost(a.p, b.p, level, rules))[0];
  }

  /** 这手牌别人大概率不能用同类型的牌压住（困难：按记牌推算；普通：只认最大的几种） */
  private unbeatable(p: Pattern): boolean {
    const { level, rules } = this.view;
    if (this.hard) return !couldBeBeaten(this.memory, p, level, rules.straightFlushAboveBombSize);
    if (p.type === 'jokerBomb') return true;
    if (p.type === 'single' || p.type === 'pair') return topValue(p, level) >= 17;
    return false;
  }

  private play(p: Pattern, reason: string): BotDecision {
    return { move: toMove(p), reason };
  }

  // ---------- 跟牌 ----------

  private follow(): BotDecision {
    const { hand, table, level, rules, seat } = this.view;
    const plays = findBeatingPlays(hand, table!.pattern, level, rules);
    if (plays.length === 0) return { move: PASS, reason: '压不过，过牌' };

    const finishing = plays.find((p) => p.cards.length === hand.length);
    if (finishing) return this.play(finishing, '这一手出完就走');

    const options = plays.map((p) => this.option(p));
    if (teamOf(table!.seat) === teamOf(seat)) return this.followPartner(options);

    const nonBombs = options.filter((o) => !isBomb(o.p));
    let candidates = nonBombs;
    let why = '';
    const k = this.k;
    if (this.minOpp > k.breakAt) {
      const keep = candidates.filter((o) => !o.breaks);
      if (candidates.length > 0 && keep.length === 0) why = '只有拆散炸弹、同花顺或顺子才能压，过牌';
      candidates = keep;
    }
    // 对手的牌很小：不为了压它用掉王和级牌
    if (this.minOpp > k.bigCardsAt && topValue(table!.pattern, level) <= k.smallTableMax) {
      const small = candidates.filter((o) => !o.p.cards.some((c) => isBig(c, level)));
      if (candidates.length > 0 && small.length === 0) why = '对手的牌很小，不用王和级牌去压，保留大牌';
      candidates = small;
    }
    // 压了不能让手牌变得更散（多出一手），否则不值得
    if (this.minOpp > k.looseAt) {
      const fine = candidates.filter((o) => o.plan.hands <= this.plan.hands + k.extraHands);
      if (candidates.length > 0 && fine.length === 0) why = '压了会把手牌拆散（多出一手），过牌';
      candidates = fine;
    }
    if (candidates.length > 0) {
      const best = this.cheapest(candidates);
      return this.play(best.p, this.urgent ? `对手只剩 ${this.minOpp} 张，必须压` : '用最合适的牌压过');
    }

    const bombs = options.filter((o) => isBomb(o.p));
    const bomb = this.chooseBomb(bombs);
    if (bomb) return bomb;
    if (why) return { move: PASS, reason: why };
    return { move: PASS, reason: bombs.length > 0 && this.early ? '局面还早，对手出的是普通牌，不炸' : '不值得用炸弹，过牌' };
  }

  /** 队友的牌目前最大：一般不压 */
  private followPartner(options: readonly Option[]): BotDecision {
    const runOut = options.filter((o) => !isBomb(o.p) && o.plan.hands <= this.k.overtakePartnerHands);
    if (runOut.length > 0) return this.play(this.cheapest(runOut).p, '压过队友后剩下的牌能一手出完');
    const next = nextActiveSeat(this.view.counts, this.view.seat);
    if (teamOf(next) !== teamOf(this.view.seat) && this.view.counts[next] <= this.k.blockNextAt) {
      const blocks = options.filter((o) => !isBomb(o.p)).sort((a, b) => b.p.rank - a.p.rank);
      if (blocks.length > 0) return this.play(blocks[0].p, `下家只剩 ${this.view.counts[next]} 张，顶住不让他接`);
    }
    return { move: PASS, reason: '队友最大，过牌' };
  }

  /**
   * 炸 5 不炸 4：对手剩 4 张时，除非正好是 4 张的炸弹，否则不可能一手出完，不值得为他用炸弹；
   * 剩 5 张可能是顺子、三带二、同花顺，一手就能走，要炸。
   * 返回快出完、值得为他用炸弹的对手中剩牌最少的张数（没有则为 Infinity）。
   */
  private get bombThreat(): number {
    const counts = this.opponents.map((s) => this.view.counts[s]).filter((n) => n <= this.k.bombAt && n !== BOMB_ONLY_AT);
    return Math.min(Infinity, ...counts);
  }

  /**
   * 要不要用炸弹：对手快出完（炸 5 不炸 4）、或者炸了之后自己能很快出完。
   * 用最小的够用的炸弹，但不拆更大的炸弹（例如有五个 3 时不拿其中四个当炸弹，留下一张单 3）。
   */
  private chooseBomb(bombs: readonly Option[]): BotDecision | null {
    if (bombs.length === 0) return null;
    const { level, rules } = this.view;
    const smallest = [...bombs].sort((a, b) => a.plan.hands - b.plan.hands || comparePlayCost(a.p, b.p, level, rules))[0];
    // 只在对手快出完、或者炸了自己能很快出完时才炸；局面早期这两条一般都不满足，自然不会炸
    const threat = this.bombThreat;
    const urgent = threat !== Infinity;
    const finishSoon = smallest.plan.hands <= this.k.bombFinishHands;
    if (!urgent && !finishSoon && this.safeFourBomb(smallest)) {
      return this.play(smallest.p, `对手剩 4 张，推算不可能是炸弹，炸掉不让他出`);
    }
    if (!urgent && !finishSoon) {
      return this.minOpp === BOMB_ONLY_AT
        ? { move: PASS, reason: '对手剩 4 张，只有炸弹才能一次出完，先不炸（炸 5 不炸 4）' }
        : null;
    }
    if (this.hard && !urgent && smallest.plan.hands > this.k.overBombCheckHands && couldBeOverBombed(this.memory, smallest.p, level, rules.straightFlushAboveBombSize)) {
      return { move: PASS, reason: '推算对手可能有更大的炸弹会反压，先不炸' };
    }
    return this.play(
      smallest.p,
      urgent ? `对手只剩 ${threat} 张，用最小的炸弹抢回主动权` : `炸了之后只剩 ${smallest.plan.hands} 手，可以炸`,
    );
  }

  /** 破「炸 5 不炸 4」：有对手剩 4 张、那 4 张不可能是炸弹，并且炸了之后自己剩的手数够少 */
  private safeFourBomb(bomb: Option): boolean {
    if (!this.hard || bomb.plan.hands > this.k.safeFourBombHands) return false;
    const four = this.opponents.some((s) => this.view.counts[s] === BOMB_ONLY_AT);
    return four && !couldBeBombOf(this.memory, BOMB_ONLY_AT);
  }

  // ---------- 先出 ----------

  private lead(): BotDecision {
    const { level, rules, counts } = this.view;
    const groups = [...this.plan.patterns];
    if (groups.length === 1) return this.play(groups[0], '最后一手，出完');

    // 必走（用户指出的）：除了别人压不住的牌，最多只剩一手，就先出压不住的，最后出那一手。
    // 例如剩 23456、明大的一对 Q、大王：先出 QQ，再出大王，最后出顺子；先出顺子会被对手压住放跑他
    if (this.k.sureFinish !== 0) {
      const plain = groups.filter((g) => !isBomb(g));
      const sure = plain.filter((g) => this.unbeatable(g)).sort((a, b) => comparePlayCost(a, b, level, rules));
      if (sure.length > 0 && plain.length - sure.length <= 1) {
        return this.play(sure[0], '除了压不住的牌只剩一手：先出压不住的，最后出那一手');
      }
    }

    // 最后几手：先出别人压不住的（拿回出牌权再出下一手）；没有的话下面的默认逻辑会先出小的、最后留一手最大的
    if (groups.length <= this.k.sureLeadHands) {
      const sure = groups.filter((g) => !isBomb(g) && this.unbeatable(g)).sort((a, b) => comparePlayCost(a, b, level, rules));
      if (sure.length > 0) return this.play(sure[0], `还剩 ${groups.length} 手：先出别人压不住的牌保住主动权`);
    }

    let candidates = groups.filter((g) => !isBomb(g));
    if (candidates.length === 0) {
      const bomb = groups.sort((a, b) => comparePlayCost(a, b, level, rules))[0];
      return this.play(bomb, '只剩炸弹，出最小的');
    }

    // 对手只剩 1 张不出单张，只剩 2 张不出对子
    const oppCounts = this.opponents.map((s) => counts[s]);
    const avoid = (g: Pattern) => (g.type === 'single' && oppCounts.includes(1)) || (g.type === 'pair' && oppCounts.includes(2));
    const safe = candidates.filter((g) => !avoid(g));
    if (safe.length > 0) candidates = safe;
    else if (oppCounts.includes(1)) {
      const biggest = [...candidates].sort((a, b) => topValue(b, level) - topValue(a, level))[0];
      return this.play(biggest, '对手只剩一张，只能出单张时出最大的');
    }

    // 队友快出完：出他可能接得住的小单张、小对子
    if (counts[this.partner] > 0 && counts[this.partner] <= this.k.helpPartnerAt) {
      const small = candidates
        .filter((g) => (g.type === 'single' || g.type === 'pair') && !likelyCannotBeat(this.memory, this.partner, g))
        .sort((a, b) => topValue(a, level) - topValue(b, level));
      if (small.length > 0) return this.play(small[0], `队友只剩 ${counts[this.partner]} 张，出小牌让他接`);
    }

    // 默认：先出最小、最难单独处理的牌；对手都接不住的牌型优先
    const score = (g: Pattern) => {
      const loose = g.type === 'single' || g.type === 'pair' ? 0 : this.k.leadLoosePenalty;
      const blocked = this.opponents.length > 0 && this.opponents.every((s) => likelyCannotBeat(this.memory, s, g));
      return topValue(g, level) + loose - (blocked ? this.k.leadBlockedBonus : 0);
    };
    const best = [...candidates].sort((a, b) => score(a) - score(b) || comparePlayCost(a, b, level, rules))[0];
    const blocked = this.opponents.length > 0 && this.opponents.every((s) => likelyCannotBeat(this.memory, s, best));
    return this.play(best, blocked ? '对手之前都没接过这种牌型，先出它' : '先出最小、最难单独处理的牌');
  }
}

/**
 * 困难机器人线上用的参数：2026-10-30 参数进化（training/evolve，运行 hard-r2）的结果。
 * 复式对局验证：对原来的普通机器人每局多升 0.37 级（原来的困难是 -0.11），和原来的机器人搭档也同样能赢。
 * 进化出来的是小数；阈值都是和整数（张数、手数、牌值）比，这里写成效果完全相同的整数，两个权重保留两位小数。
 */
export const HARD_BOT_PARAMS: BotParams = {
  breakAt: 6,
  bigCardsAt: 5,
  looseAt: 7,
  extraHands: 0,
  smallTableMax: 2,
  bombAt: 13,
  bombFinishHands: 1,
  safeFourBombHands: 1,
  overBombCheckHands: 0,
  overtakePartnerHands: 0,
  blockNextAt: 1,
  sureLeadHands: 0,
  helpPartnerAt: 1,
  leadLoosePenalty: -4.98,
  leadBlockedBonus: -0.14,
};

/** 各难度不传参数时用的参数：普通是原来写死的数，困难是进化出来的 */
export function paramsOf(difficulty: Difficulty): BotParams {
  return difficulty === 'hard' || difficulty === 'master' ? HARD_BOT_PARAMS : DEFAULT_BOT_PARAMS;
}

/** params 只对普通、困难有效；不传就按难度取（paramsOf）。大师在这里按困难出（不推演） */
export function decideMove(view: BotView, difficulty: Difficulty, params: BotParams = paramsOf(difficulty)): BotDecision {
  if (difficulty === 'easy') return easyDecision(view);
  return new Thinker(view, difficulty === 'hard' || difficulty === 'master', params).decide();
}

/** 进贡：同样大的牌里，选拿走后手数最少的那张（例如不拆同花顺） */
export function decideTribute(hand: readonly Card[], view: Pick<BotView, 'level' | 'rules'>, difficulty: Difficulty): Card {
  const candidates = tributeCandidates(hand, view.level, view.rules);
  if (difficulty === 'easy' || candidates.length === 1) return candidates[0];
  return bestToGive(hand, candidates, view);
}

/** 还贡：能还的牌里，选拿走后手数最少的那张；简单难度还最小的 */
export function decideReturn(hand: readonly Card[], view: Pick<BotView, 'level' | 'rules'>, difficulty: Difficulty): Card {
  const candidates = returnCandidates(hand, view.level, view.rules);
  if (difficulty === 'easy') return [...candidates].sort((a, b) => cardValue(a, view.level) - cardValue(b, view.level))[0];
  return bestToGive(hand, candidates, view);
}

function bestToGive(hand: readonly Card[], candidates: readonly Card[], { level, rules }: Pick<BotView, 'level' | 'rules'>): Card {
  const scored = candidates.map((c) => {
    const plan = planHand(hand.filter((x) => x.id !== c.id), level, rules);
    return { c, hands: plan.hands, structures: structureScore(plan), value: cardValue(c, level) };
  });
  scored.sort((a, b) => a.hands - b.hands || b.structures - a.structures || a.value - b.value);
  return scored[0].c;
}
