//! 普通 / 困难机器人。对应 src/game/ai/strategy.ts，逐步一致（包括理由文字）。

use std::cmp::Ordering;
use std::rc::Rc;

use serde::Deserialize;

use super::memory::*;
use super::plan::*;
use crate::bot::{compare_play_cost, easy_decision, next_active_seat, to_move, BotMove, BotView};
use crate::cards::*;
use crate::flow::{HistoryEntry, RoundState};
use crate::patterns::{is_bomb, Pattern, PatternType};
use crate::rules::RuleConfig;
use crate::search::find_beating_plays;
use crate::tribute::{return_candidates, tribute_candidates};

pub const URGENT_AT: f64 = 6.0;
pub const BOMB_ONLY_AT: usize = 4;
const EARLY_PLAYED: usize = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Difficulty {
    Easy,
    Normal,
    Hard,
}

impl Difficulty {
    pub fn from_name(s: &str) -> Option<Difficulty> {
        match s {
            "easy" => Some(Difficulty::Easy),
            "normal" => Some(Difficulty::Normal),
            "hard" => Some(Difficulty::Hard),
            _ => None,
        }
    }
}

/// 可调的阈值和权重，字段和 TypeScript 的 BotParams 一样（JSON 可以直接读）
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotParams {
    pub break_at: f64,
    pub big_cards_at: f64,
    pub loose_at: f64,
    pub extra_hands: f64,
    pub small_table_max: f64,
    pub bomb_at: f64,
    pub bomb_finish_hands: f64,
    pub safe_four_bomb_hands: f64,
    pub over_bomb_check_hands: f64,
    pub overtake_partner_hands: f64,
    pub block_next_at: f64,
    pub sure_lead_hands: f64,
    pub help_partner_at: f64,
    pub lead_loose_penalty: f64,
    pub lead_blocked_bonus: f64,
}

/// 参数名（和 TypeScript、Python 那边的顺序一致）
pub const PARAM_NAMES: [&str; 15] = [
    "breakAt",
    "bigCardsAt",
    "looseAt",
    "extraHands",
    "smallTableMax",
    "bombAt",
    "bombFinishHands",
    "safeFourBombHands",
    "overBombCheckHands",
    "overtakePartnerHands",
    "blockNextAt",
    "sureLeadHands",
    "helpPartnerAt",
    "leadLoosePenalty",
    "leadBlockedBonus",
];

impl BotParams {
    pub fn to_array(&self) -> [f64; 15] {
        [
            self.break_at,
            self.big_cards_at,
            self.loose_at,
            self.extra_hands,
            self.small_table_max,
            self.bomb_at,
            self.bomb_finish_hands,
            self.safe_four_bomb_hands,
            self.over_bomb_check_hands,
            self.overtake_partner_hands,
            self.block_next_at,
            self.sure_lead_hands,
            self.help_partner_at,
            self.lead_loose_penalty,
            self.lead_blocked_bonus,
        ]
    }

    pub fn from_array(a: &[f64; 15]) -> BotParams {
        BotParams {
            break_at: a[0],
            big_cards_at: a[1],
            loose_at: a[2],
            extra_hands: a[3],
            small_table_max: a[4],
            bomb_at: a[5],
            bomb_finish_hands: a[6],
            safe_four_bomb_hands: a[7],
            over_bomb_check_hands: a[8],
            overtake_partner_hands: a[9],
            block_next_at: a[10],
            sure_lead_hands: a[11],
            help_partner_at: a[12],
            lead_loose_penalty: a[13],
            lead_blocked_bonus: a[14],
        }
    }
}

pub const DEFAULT_BOT_PARAMS: BotParams = BotParams {
    break_at: 6.0,
    big_cards_at: 6.0,
    loose_at: 6.0,
    extra_hands: 0.0,
    small_table_max: 10.0,
    bomb_at: 6.0,
    bomb_finish_hands: 2.0,
    safe_four_bomb_hands: 0.0,
    over_bomb_check_hands: 1.0,
    overtake_partner_hands: 1.0,
    block_next_at: 2.0,
    sure_lead_hands: 3.0,
    help_partner_at: 5.0,
    lead_loose_penalty: 1.0,
    lead_blocked_bonus: 5.0,
};

/// 线上困难机器人的参数（2026-10-30 hard-r2）
pub const HARD_BOT_PARAMS: BotParams = BotParams {
    break_at: 6.0,
    big_cards_at: 5.0,
    loose_at: 7.0,
    extra_hands: 0.0,
    small_table_max: 2.0,
    bomb_at: 13.0,
    bomb_finish_hands: 1.0,
    safe_four_bomb_hands: 1.0,
    over_bomb_check_hands: 0.0,
    overtake_partner_hands: 0.0,
    block_next_at: 1.0,
    sure_lead_hands: 0.0,
    help_partner_at: 1.0,
    lead_loose_penalty: -4.98,
    lead_blocked_bonus: -0.14,
};

pub fn params_of(d: Difficulty) -> BotParams {
    if d == Difficulty::Hard {
        HARD_BOT_PARAMS
    } else {
        DEFAULT_BOT_PARAMS
    }
}

pub struct Decision {
    pub mv: BotMove,
    pub reason: String,
}

fn top_value(p: &Pattern, level: i32) -> i32 {
    p.cards.iter().map(|c| card_value(c, level)).max().unwrap()
}

fn is_big(c: &Card, level: i32) -> bool {
    card_value(c, level) >= LEVEL_VALUE
}

/// JS 里 Infinity 的整数显示
fn show(n: f64) -> String {
    if n.is_infinite() {
        "Infinity".into()
    } else {
        format!("{}", n as i64)
    }
}

struct Opt {
    p: Pattern,
    plan: Rc<HandPlan>,
    breaks: bool,
}

struct Thinker<'a> {
    seat: Seat,
    level: i32,
    rules: &'a RuleConfig,
    hand: &'a [Card],
    table: Option<(Seat, &'a Pattern)>,
    counts: [usize; 4],
    history: &'a [HistoryEntry],
    hard: bool,
    k: BotParams,
    partner: Seat,
    opponents: Vec<Seat>,
    min_opp: f64,
    plan: Rc<HandPlan>,
    memory: Memory,
}

fn play(p: &Pattern, reason: impl Into<String>) -> Decision {
    Decision { mv: to_move(p), reason: reason.into() }
}

fn pass(reason: impl Into<String>) -> Decision {
    Decision { mv: BotMove::Pass, reason: reason.into() }
}

impl<'a> Thinker<'a> {
    fn new(round: &'a RoundState, seat: Seat, rules: &'a RuleConfig, hard: bool, k: BotParams) -> Self {
        let counts = [0, 1, 2, 3].map(|s| round.hands[s].len());
        let opponents: Vec<Seat> = [1u8, 3].iter().map(|d| (seat + d) % 4).filter(|&s| counts[s as usize] > 0).collect();
        let min_opp = opponents.iter().map(|&s| counts[s as usize] as f64).fold(f64::INFINITY, f64::min);
        let hand = &round.hands[seat as usize][..];
        Thinker {
            seat,
            level: round.level,
            rules,
            hand,
            table: round.table.as_ref().map(|t| (t.seat, &t.pattern)),
            counts,
            history: &round.history,
            hard,
            k,
            partner: partner_of(seat),
            opponents,
            min_opp,
            plan: plan_hand(hand, round.level, rules),
            memory: build_memory(hand, &round.history, round.level, rules),
        }
    }

    fn decide(&self) -> Decision {
        if self.table.is_some() {
            self.follow()
        } else {
            self.lead()
        }
    }

    fn urgent(&self) -> bool {
        self.min_opp <= URGENT_AT
    }

    fn early(&self) -> bool {
        let played: usize = self.history.iter().map(|h| h.pattern.as_ref().map_or(0, |p| p.cards.len())).sum();
        played < EARLY_PLAYED
    }

    fn option(&self, p: Pattern) -> Opt {
        let rest: Vec<Card> = self.hand.iter().copied().filter(|c| !p.cards.iter().any(|x| x.id == c.id)).collect();
        let plan = plan_hand(&rest, self.level, self.rules);
        let kept = structure_count(&self.plan) as i64 - if is_bomb(&p) || p.ty == PatternType::Straight { 1 } else { 0 };
        let breaks = (structure_count(&plan) as i64) < kept;
        Opt { p, plan, breaks }
    }

    fn by_cost(&self, a: &Opt, b: &Opt) -> Ordering {
        a.plan.hands.cmp(&b.plan.hands).then_with(|| compare_play_cost(&a.p, &b.p, self.level, self.rules))
    }

    fn cheapest<'o>(&self, options: &[&'o Opt]) -> &'o Opt {
        let mut v: Vec<&Opt> = options.to_vec();
        v.sort_by(|a, b| self.by_cost(a, b));
        v[0]
    }

    fn unbeatable(&self, p: &Pattern) -> bool {
        if self.hard {
            return !could_be_beaten(&self.memory, p, self.level, self.rules.straight_flush_above_bomb_size);
        }
        if p.ty == PatternType::JokerBomb {
            return true;
        }
        if p.ty == PatternType::Single || p.ty == PatternType::Pair {
            return top_value(p, self.level) >= 17;
        }
        false
    }

    // ---------- 跟牌 ----------

    fn follow(&self) -> Decision {
        let (table_seat, table) = self.table.unwrap();
        let plays = find_beating_plays(self.hand, Some(table), self.level, self.rules);
        if plays.is_empty() {
            return pass("压不过，过牌");
        }
        if let Some(f) = plays.iter().find(|p| p.cards.len() == self.hand.len()) {
            return play(f, "这一手出完就走");
        }
        let options: Vec<Opt> = plays.into_iter().map(|p| self.option(p)).collect();
        if team_of(table_seat) == team_of(self.seat) {
            return self.follow_partner(&options);
        }

        let k = &self.k;
        let mut candidates: Vec<&Opt> = options.iter().filter(|o| !is_bomb(&o.p)).collect();
        let mut why = "";
        if self.min_opp > k.break_at {
            let keep: Vec<&Opt> = candidates.iter().copied().filter(|o| !o.breaks).collect();
            if !candidates.is_empty() && keep.is_empty() {
                why = "只有拆散炸弹、同花顺或顺子才能压，过牌";
            }
            candidates = keep;
        }
        if self.min_opp > k.big_cards_at && (top_value(table, self.level) as f64) <= k.small_table_max {
            let small: Vec<&Opt> = candidates.iter().copied().filter(|o| !o.p.cards.iter().any(|c| is_big(c, self.level))).collect();
            if !candidates.is_empty() && small.is_empty() {
                why = "对手的牌很小，不用王和级牌去压，保留大牌";
            }
            candidates = small;
        }
        if self.min_opp > k.loose_at {
            let limit = self.plan.hands as f64 + k.extra_hands;
            let fine: Vec<&Opt> = candidates.iter().copied().filter(|o| (o.plan.hands as f64) <= limit).collect();
            if !candidates.is_empty() && fine.is_empty() {
                why = "压了会把手牌拆散（多出一手），过牌";
            }
            candidates = fine;
        }
        if !candidates.is_empty() {
            let best = self.cheapest(&candidates);
            return if self.urgent() {
                play(&best.p, format!("对手只剩 {} 张，必须压", show(self.min_opp)))
            } else {
                play(&best.p, "用最合适的牌压过")
            };
        }

        let bombs: Vec<&Opt> = options.iter().filter(|o| is_bomb(&o.p)).collect();
        if let Some(d) = self.choose_bomb(&bombs) {
            return d;
        }
        if !why.is_empty() {
            return pass(why);
        }
        pass(if !bombs.is_empty() && self.early() { "局面还早，对手出的是普通牌，不炸" } else { "不值得用炸弹，过牌" })
    }

    fn follow_partner(&self, options: &[Opt]) -> Decision {
        let run_out: Vec<&Opt> =
            options.iter().filter(|o| !is_bomb(&o.p) && (o.plan.hands as f64) <= self.k.overtake_partner_hands).collect();
        if !run_out.is_empty() {
            return play(&self.cheapest(&run_out).p, "压过队友后剩下的牌能一手出完");
        }
        let next = next_active_seat(&self.counts, self.seat);
        if team_of(next) != team_of(self.seat) && (self.counts[next as usize] as f64) <= self.k.block_next_at {
            let mut blocks: Vec<&Opt> = options.iter().filter(|o| !is_bomb(&o.p)).collect();
            blocks.sort_by(|a, b| (b.p.rank - a.p.rank).cmp(&0));
            if let Some(b) = blocks.first() {
                return play(&b.p, format!("下家只剩 {} 张，顶住不让他接", self.counts[next as usize]));
            }
        }
        pass("队友最大，过牌")
    }

    fn bomb_threat(&self) -> f64 {
        self.opponents
            .iter()
            .map(|&s| self.counts[s as usize])
            .filter(|&n| (n as f64) <= self.k.bomb_at && n != BOMB_ONLY_AT)
            .map(|n| n as f64)
            .fold(f64::INFINITY, f64::min)
    }

    fn choose_bomb(&self, bombs: &[&Opt]) -> Option<Decision> {
        if bombs.is_empty() {
            return None;
        }
        let smallest = self.cheapest(bombs);
        let threat = self.bomb_threat();
        let urgent = threat != f64::INFINITY;
        let finish_soon = (smallest.plan.hands as f64) <= self.k.bomb_finish_hands;
        if !urgent && !finish_soon && self.safe_four_bomb(smallest) {
            return Some(play(&smallest.p, "对手剩 4 张，推算不可能是炸弹，炸掉不让他出"));
        }
        if !urgent && !finish_soon {
            return if self.min_opp == BOMB_ONLY_AT as f64 {
                Some(pass("对手剩 4 张，只有炸弹才能一次出完，先不炸（炸 5 不炸 4）"))
            } else {
                None
            };
        }
        if self.hard
            && !urgent
            && (smallest.plan.hands as f64) > self.k.over_bomb_check_hands
            && could_be_over_bombed(&self.memory, &smallest.p, self.level, self.rules.straight_flush_above_bomb_size)
        {
            return Some(pass("推算对手可能有更大的炸弹会反压，先不炸"));
        }
        Some(if urgent {
            play(&smallest.p, format!("对手只剩 {} 张，用最小的炸弹抢回主动权", show(threat)))
        } else {
            play(&smallest.p, format!("炸了之后只剩 {} 手，可以炸", smallest.plan.hands))
        })
    }

    fn safe_four_bomb(&self, bomb: &Opt) -> bool {
        if !self.hard || (bomb.plan.hands as f64) > self.k.safe_four_bomb_hands {
            return false;
        }
        let four = self.opponents.iter().any(|&s| self.counts[s as usize] == BOMB_ONLY_AT);
        four && !could_be_bomb_of(&self.memory, BOMB_ONLY_AT as i32)
    }

    // ---------- 先出 ----------

    fn lead(&self) -> Decision {
        let level = self.level;
        let rules = self.rules;
        let cost = |a: &&Pattern, b: &&Pattern| compare_play_cost(a, b, level, rules);
        let groups: Vec<&Pattern> = self.plan.patterns.iter().collect();
        if groups.len() == 1 {
            return play(groups[0], "最后一手，出完");
        }

        // 必走（用户指出的）：除了别人压不住的牌，最多只剩一手，就先出压不住的，最后出那一手。
        // 例如剩 23456、明大的一对 Q、大王：先出 QQ，再出大王，最后出顺子
        {
            let plain: Vec<&Pattern> = groups.iter().copied().filter(|g| !is_bomb(g)).collect();
            let mut sure: Vec<&Pattern> = plain.iter().copied().filter(|g| self.unbeatable(g)).collect();
            sure.sort_by(cost);
            if !sure.is_empty() && plain.len() - sure.len() <= 1 {
                return play(sure[0], "除了压不住的牌只剩一手：先出压不住的，最后出那一手");
            }
        }

        if (groups.len() as f64) <= self.k.sure_lead_hands {
            let mut sure: Vec<&Pattern> = groups.iter().copied().filter(|g| !is_bomb(g) && self.unbeatable(g)).collect();
            sure.sort_by(cost);
            if let Some(s) = sure.first() {
                return play(s, format!("还剩 {} 手：先出别人压不住的牌保住主动权", groups.len()));
            }
        }

        let mut candidates: Vec<&Pattern> = groups.iter().copied().filter(|g| !is_bomb(g)).collect();
        if candidates.is_empty() {
            let mut all = groups.clone();
            all.sort_by(cost);
            return play(all[0], "只剩炸弹，出最小的");
        }

        let opp_counts: Vec<usize> = self.opponents.iter().map(|&s| self.counts[s as usize]).collect();
        let avoid = |g: &Pattern| {
            (g.ty == PatternType::Single && opp_counts.contains(&1)) || (g.ty == PatternType::Pair && opp_counts.contains(&2))
        };
        let safe: Vec<&Pattern> = candidates.iter().copied().filter(|g| !avoid(g)).collect();
        if !safe.is_empty() {
            candidates = safe;
        } else if opp_counts.contains(&1) {
            let mut v = candidates.clone();
            v.sort_by(|a, b| (top_value(b, level) - top_value(a, level)).cmp(&0));
            return play(v[0], "对手只剩一张，只能出单张时出最大的");
        }

        let pc = self.counts[self.partner as usize];
        if pc > 0 && (pc as f64) <= self.k.help_partner_at {
            let mut small: Vec<&Pattern> = candidates
                .iter()
                .copied()
                .filter(|g| {
                    (g.ty == PatternType::Single || g.ty == PatternType::Pair) && !likely_cannot_beat(&self.memory, self.partner, g)
                })
                .collect();
            small.sort_by(|a, b| (top_value(a, level) - top_value(b, level)).cmp(&0));
            if let Some(s) = small.first() {
                return play(s, format!("队友只剩 {} 张，出小牌让他接", pc));
            }
        }

        let blocked = |g: &Pattern| !self.opponents.is_empty() && self.opponents.iter().all(|&s| likely_cannot_beat(&self.memory, s, g));
        let score = |g: &Pattern| {
            let loose = if g.ty == PatternType::Single || g.ty == PatternType::Pair { 0.0 } else { self.k.lead_loose_penalty };
            top_value(g, level) as f64 + loose - if blocked(g) { self.k.lead_blocked_bonus } else { 0.0 }
        };
        let mut v = candidates.clone();
        v.sort_by(|a, b| {
            let d = score(a) - score(b);
            if d != 0.0 && !d.is_nan() {
                crate::patterns::js_order(d)
            } else {
                compare_play_cost(a, b, level, rules)
            }
        });
        let best = v[0];
        play(best, if blocked(best) { "对手之前都没接过这种牌型，先出它" } else { "先出最小、最难单独处理的牌" })
    }
}

/// 出牌决策；params 只对普通、困难有效
pub fn decide_move(round: &RoundState, seat: Seat, rules: &RuleConfig, difficulty: Difficulty, params: &BotParams) -> Decision {
    if difficulty == Difficulty::Easy {
        let view = BotView {
            seat,
            level: round.level,
            rules,
            hand: &round.hands[seat as usize],
            table: round.table.as_ref(),
            counts: [0, 1, 2, 3].map(|s| round.hands[s].len()),
        };
        let d = easy_decision(&view);
        return Decision { mv: d.mv, reason: d.reason.to_string() };
    }
    Thinker::new(round, seat, rules, difficulty == Difficulty::Hard, *params).decide()
}

fn best_to_give(hand: &[Card], candidates: &[Card], level: i32, rules: &RuleConfig) -> Card {
    let mut scored: Vec<(Card, usize, usize, i32)> = candidates
        .iter()
        .map(|c| {
            let rest: Vec<Card> = hand.iter().copied().filter(|x| x.id != c.id).collect();
            let plan = plan_hand(&rest, level, rules);
            (*c, plan.hands, structure_score(&plan), card_value(c, level))
        })
        .collect();
    scored.sort_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2)).then(a.3.cmp(&b.3)));
    scored[0].0
}

/// 进贡：同样大的牌里，选拿走后手数最少的那张
pub fn decide_tribute(hand: &[Card], level: i32, rules: &RuleConfig, difficulty: Difficulty) -> Card {
    let candidates = tribute_candidates(hand, level, rules);
    if difficulty == Difficulty::Easy || candidates.len() == 1 {
        return candidates[0];
    }
    best_to_give(hand, &candidates, level, rules)
}

/// 还贡：能还的牌里，选拿走后手数最少的那张；简单难度还最小的
pub fn decide_return(hand: &[Card], level: i32, rules: &RuleConfig, difficulty: Difficulty) -> Card {
    let mut candidates = return_candidates(hand, level, rules);
    if difficulty == Difficulty::Easy {
        candidates.sort_by(|a, b| card_value(a, level).cmp(&card_value(b, level)));
        return candidates[0];
    }
    best_to_give(hand, &candidates, level, rules)
}
