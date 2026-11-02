//! 网络的输入特征。只用这个座位合理能看到的信息（PLAN.md 阶段 2「状态特征」）：
//! 自己的手牌、级牌、每人剩几张、每人出过的牌、外面还没出的牌、桌面、谁过过什么牌、名次。
//! 别人的手牌不进特征。
//!
//! 牌的编号（0-53）：自然牌 (点数-2)*4 + 花色（♠♥♣♦），小王 52，大王 53。逢人配按它本来的牌（红桃级牌）编号，
//! 网络从级牌那一组特征知道它是逢人配。

use crate::ai::memory::build_memory;
use crate::ai::plan::{plan_hand, structure_count};
use crate::cards::*;
use crate::flow::{Phase, RoundState};
use crate::patterns::{Pattern, PATTERN_TYPES};
use crate::round::MatchState;
use crate::rules::RuleConfig;

use super::actions::{key_of_move, ActKind, Action, Key};

pub const CARD_KINDS: usize = 54;

#[inline]
pub fn card_index(c: &Card) -> usize {
    match c.rank {
        SMALL_JOKER => 52,
        BIG_JOKER => 53,
        r => (r as usize - 2) * 4 + c.suit as usize,
    }
}

fn add_cards(out: &mut [f32], cards: &[Card], scale: f32) {
    for c in cards {
        out[card_index(c)] += scale;
    }
}

fn type_index(p: &Pattern) -> usize {
    PATTERN_TYPES.iter().position(|t| *t == p.ty).unwrap()
}

/// 状态特征的长度
pub const STATE_DIM: usize = 54 // 手牌
    + 54 // 外面还没出的牌
    + 4 * 54 // 四个座位（自己、下家、对家、上家）出过的牌
    + 13 // 本局级牌
    + 13 + 13 + 1 // 我方、对方打到几，本局是不是打我方的级
    + 4 * 12 // 四个座位剩几张：张数/27 + 0-10 张的独热
    + 1 + 4 + 10 + 2 + 54 // 桌面：有没有、谁出的、牌型、大小和张数、具体的牌
    + 3 // 阶段：进贡、还贡、出牌
    + 4 // 谁已经出完
    + 3 * 10 * 2 // 其他三人在哪种牌型面前过过（有没有、最小的大小）
    + 4 // 桌面那手牌之后谁已经过了
    + 2 // 自己的手牌最少几手、有几个炸弹/同花顺/顺子（规则机器人最依赖的两个量）
    + SEQ_DIM; // 出牌顺序（阶段 2 加的，接在最后，旧网络的权重对得上前面）

/// 每人最近几手牌
pub const SEQ_PLAYS: usize = 6;
/// 每手：牌型 10 + 大小 + 张数 + 是不是首出 + 离现在多久
const SEQ_ITEM: usize = 10 + 4;
/// 四个座位最近几手 + 每人首出了几次
pub const SEQ_DIM: usize = 4 * SEQ_PLAYS * SEQ_ITEM + 4;

/// 整局的出牌（不含过），按先后顺序：(座位, 牌型, 是不是首出)。
/// 「首出」= 出牌时桌上没牌（新一轮由他领出，包括接风）。按 flow.rs 过牌的规则重放：
/// 除桌面那手的主人外，还有牌的人都过了，这一轮就结束
pub fn plays_in_order(history: &[crate::flow::HistoryEntry]) -> Vec<(Seat, &Pattern, bool)> {
    let mut left = [27usize; 4];
    let mut owner: Option<Seat> = None;
    let mut passed: Vec<Seat> = Vec::new();
    let mut out = Vec::new();
    for e in history {
        match &e.pattern {
            Some(p) => {
                out.push((e.seat, p, owner.is_none()));
                left[e.seat as usize] = left[e.seat as usize].saturating_sub(p.cards.len());
                owner = Some(e.seat);
                passed.clear();
            }
            None => {
                passed.push(e.seat);
                if let Some(o) = owner {
                    let waiting = (0..4u8).any(|s| s != o && left[s as usize] > 0 && !passed.contains(&s));
                    if !waiting {
                        owner = None;
                        passed.clear();
                    }
                }
            }
        }
    }
    out
}

/// 动作特征的长度
pub const ACTION_DIM: usize = 54 + 11 + 3 + 2 + 2 + 7;

/// 一个决策里所有候选共用的东西：现在的手牌规划
pub struct Context {
    plan_hands: usize,
    structures: usize,
    plan_keys: Vec<Key>,
}

pub fn context(hand: &[Card], level: i32, rules: &RuleConfig) -> Context {
    let plan = plan_hand(hand, level, rules);
    let plan_keys = plan
        .patterns
        .iter()
        .map(|p| key_of_move(&p.cards.iter().map(|c| c.id).collect::<Vec<_>>(), p.ty, p.rank, hand, level, rules))
        .collect();
    Context { plan_hands: plan.hands, structures: structure_count(&plan), plan_keys }
}

/// 相对座位：0 自己，1 下家，2 对家，3 上家
#[inline]
fn rel(seat: Seat, other: Seat) -> usize {
    ((other + 4 - seat) % 4) as usize
}

pub fn state_features(round: &RoundState, seat: Seat, m: &MatchState, rules: &RuleConfig, out: &mut Vec<f32>) {
    let start = out.len();
    out.resize(start + STATE_DIM, 0.0);
    let f = &mut out[start..];
    let mut o = 0;
    let level = round.level;
    let hand = &round.hands[seat as usize];

    // 手牌
    add_cards(&mut f[o..o + 54], hand, 1.0);
    o += 54;
    // 外面还没出的牌 = 两副牌 - 自己的手牌 - 已经出过的牌
    let unseen = o;
    for i in 0..54 {
        f[unseen + i] = 2.0;
    }
    add_cards(&mut f[unseen..unseen + 54], hand, -1.0);
    o += 54;
    let played = o;
    for e in &round.history {
        if let Some(p) = &e.pattern {
            let r = rel(seat, e.seat);
            add_cards(&mut f[played + r * 54..played + r * 54 + 54], &p.cards, 1.0);
            add_cards(&mut f[unseen..unseen + 54], &p.cards, -1.0);
        }
    }
    o += 4 * 54;
    for i in 0..54 {
        f[unseen + i] = f[unseen + i].max(0.0) / 2.0;
    }

    f[o + (level as usize - 2)] = 1.0;
    o += 13;
    let my_team = team_of(seat) as usize;
    f[o + (m.levels[my_team] as usize - 2)] = 1.0;
    o += 13;
    f[o + (m.levels[1 - my_team] as usize - 2)] = 1.0;
    o += 13;
    f[o] = if m.declarer.map_or(true, |d| d as usize == my_team) { 1.0 } else { 0.0 };
    o += 1;

    for s in 0..4u8 {
        let n = round.hands[s as usize].len();
        let b = o + rel(seat, s) * 12;
        f[b] = n as f32 / 27.0;
        if n <= 10 {
            f[b + 1 + n] = 1.0;
        }
    }
    o += 48;

    if let Some(t) = &round.table {
        f[o] = 1.0;
        f[o + 1 + rel(seat, t.seat)] = 1.0;
        f[o + 5 + type_index(&t.pattern)] = 1.0;
        f[o + 15] = t.pattern.rank as f32 / 17.0;
        f[o + 16] = t.pattern.length as f32 / 10.0;
        add_cards(&mut f[o + 17..o + 17 + 54], &t.pattern.cards, 1.0);
    }
    o += 1 + 4 + 10 + 2 + 54;

    let phase = match round.phase {
        Phase::Tributing => 0,
        Phase::Returning => 1,
        _ => 2,
    };
    f[o + phase] = 1.0;
    o += 3;

    for &s in &round.finish_order {
        f[o + rel(seat, s)] = 1.0;
    }
    o += 4;

    let mem = build_memory(hand, &round.history, level, rules);
    for s in 0..4u8 {
        let r = rel(seat, s);
        if r == 0 {
            continue;
        }
        for ((ty, _len), rank) in &mem.declined[s as usize] {
            let ti = PATTERN_TYPES.iter().position(|t| t == ty).unwrap();
            let b = o + (r - 1) * 20 + ti * 2;
            let v = *rank as f32 / 17.0;
            if f[b] == 0.0 || v < f[b + 1] {
                f[b] = 1.0;
                f[b + 1] = v;
            }
        }
    }
    o += 60;

    for &s in &round.passes {
        f[o + rel(seat, s)] = 1.0;
    }
    o += 4;

    let plan = plan_hand(hand, level, rules);
    f[o] = plan.hands as f32 / 27.0;
    f[o + 1] = structure_count(&plan) as f32 / 5.0;
    o += 2;

    // 出牌顺序：暗示和读牌都靠这个（比如对家一拿到牌权就出小对子）
    let plays = plays_in_order(&round.history);
    let total = plays.len();
    for (i, (s, p, lead)) in plays.iter().enumerate().rev() {
        let r = rel(seat, *s);
        let rank_in_seat = plays[i + 1..].iter().filter(|(x, _, _)| x == s).count();
        if rank_in_seat < SEQ_PLAYS {
            let b = o + (r * SEQ_PLAYS + rank_in_seat) * SEQ_ITEM;
            f[b + type_index(p)] = 1.0;
            f[b + 10] = p.rank as f32 / 17.0;
            f[b + 11] = p.length as f32 / 10.0;
            f[b + 12] = if *lead { 1.0 } else { 0.0 };
            f[b + 13] = ((total - 1 - i) as f32 / 40.0).min(1.0);
        }
    }
    o += 4 * SEQ_PLAYS * SEQ_ITEM;
    for (s, _, lead) in &plays {
        if *lead {
            f[o + rel(seat, *s)] += 0.1;
        }
    }
    o += 4;
    debug_assert_eq!(o, STATE_DIM);
}

pub fn action_features(a: &Action, hand: &[Card], ctx: &Context, level: i32, rules: &RuleConfig, out: &mut Vec<f32>) {
    let hand_len = hand.len();
    let start = out.len();
    out.resize(start + ACTION_DIM, 0.0);
    let f = &mut out[start..];
    add_cards(&mut f[0..54], &a.cards, 1.0);
    let mut o = 54;
    // 牌型（10 种 + 过）
    let (rank, length) = match (&a.kind, &a.pattern) {
        (ActKind::Play, Some(p)) => {
            f[o + type_index(p)] = 1.0;
            (p.rank as f32 / 17.0, p.length as f32 / 10.0)
        }
        (ActKind::Pass, _) => {
            f[o + 10] = 1.0;
            (0.0, 0.0)
        }
        // 进贡、还贡：一张牌
        _ => (a.cards[0].rank as f32 / 17.0, 0.1),
    };
    o += 11;
    f[o] = rank;
    f[o + 1] = length;
    f[o + 2] = a.wilds as f32 / 2.0;
    o += 3;
    f[o] = if a.kind == ActKind::Tribute { 1.0 } else { 0.0 };
    f[o + 1] = if a.kind == ActKind::Return { 1.0 } else { 0.0 };
    o += 2;
    let left = hand_len.saturating_sub(a.cards.len());
    f[o] = left as f32 / 27.0;
    f[o + 1] = if a.kind == ActKind::Play && left == 0 { 1.0 } else { 0.0 };
    o += 2;

    // 出了这手（或进贡、还贡这张）之后剩下的牌怎么拆：规则机器人几乎每一步都看这个
    let rest: Vec<Card> = hand.iter().copied().filter(|c| !a.cards.iter().any(|x| x.id == c.id)).collect();
    let rp = plan_hand(&rest, level, rules);
    let played_structure = a.pattern.as_ref().is_some_and(|p| crate::patterns::is_bomb(p) || p.ty == crate::patterns::PatternType::Straight);
    let kept = ctx.structures as i64 - played_structure as i64;
    f[o] = rp.hands as f32 / 27.0;
    f[o + 1] = ((rp.hands as f32 - ctx.plan_hands as f32) / 5.0).clamp(-1.0, 1.0);
    f[o + 2] = if (structure_count(&rp) as i64) < kept { 1.0 } else { 0.0 };
    f[o + 3] = if a.key().is_some_and(|k| ctx.plan_keys.contains(&k)) { 1.0 } else { 0.0 };
    let top = a.cards.iter().map(|c| card_value(c, level)).max().unwrap_or(0);
    f[o + 4] = top as f32 / 17.0;
    f[o + 5] = if top >= LEVEL_VALUE { 1.0 } else { 0.0 };
    f[o + 6] = if a.pattern.as_ref().is_some_and(crate::patterns::is_bomb) { 1.0 } else { 0.0 };
    o += 7;
    debug_assert_eq!(o, ACTION_DIM);
}
