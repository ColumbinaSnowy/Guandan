//! 简单难度机器人。对应 src/game/bot.ts 的 easyDecision、comparePlayCost、chooseBotReturn。

use std::cmp::Ordering;

use crate::cards::*;
use crate::flow::{RoundState, TablePlay};
use crate::patterns::{bomb_tier, identify, is_bomb, Pattern, PatternType};
use crate::rules::RuleConfig;
use crate::search::find_beating_plays;
use crate::tribute::{return_candidates, tribute_candidates};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BotMove {
    Play { card_ids: Vec<u8>, ty: PatternType, rank: i32 },
    Pass,
}

pub fn to_move(p: &Pattern) -> BotMove {
    BotMove::Play { card_ids: p.cards.iter().map(|c| c.id).collect(), ty: p.ty, rank: p.rank }
}

/// 下家（对手）剩这么多张或更少时，会顶掉队友的牌
pub const BLOCK_NEXT_AT: usize = 5;

/// 机器人能看到的信息（对应 BotView）
pub struct BotView<'a> {
    pub seat: Seat,
    pub level: i32,
    pub rules: &'a RuleConfig,
    pub hand: &'a [Card],
    pub table: Option<&'a TablePlay>,
    pub counts: [usize; 4],
}

pub fn bot_view_of<'a>(round: &'a RoundState, seat: Seat, rules: &'a RuleConfig) -> BotView<'a> {
    BotView {
        seat,
        level: round.level,
        rules,
        hand: &round.hands[seat as usize],
        table: round.table.as_ref(),
        counts: [0, 1, 2, 3].map(|s| round.hands[s].len()),
    }
}

pub fn next_active_seat(counts: &[usize; 4], seat: Seat) -> Seat {
    for i in 1..=3 {
        let s = (seat + i) % 4;
        if counts[s as usize] > 0 {
            return s;
        }
    }
    seat
}

/// 先出时：出最小的牌，有两张就出对子（尽量不动逢人配）
fn lead_pattern(hand: &[Card], level: i32, rules: &RuleConfig) -> Pattern {
    let naturals: Vec<Card> = hand.iter().copied().filter(|c| !is_wildcard(c, level, rules)).collect();
    let pool: &[Card] = if naturals.is_empty() { hand } else { &naturals };
    let min = pool.iter().map(|c| card_value(c, level)).min().unwrap();
    let lowest: Vec<Card> = pool.iter().copied().filter(|c| card_value(c, level) == min).collect();
    let take = lowest.len().min(2);
    identify(&lowest[..take], level, rules).swap_remove(0)
}

/// 出法的「代价」排序，从小到大：非炸弹 → 炸弹档位低 → 少用逢人配 → 用到的最大牌值小 → 牌型大小 → 张数
pub fn compare_play_cost(a: &Pattern, b: &Pattern, level: i32, rules: &RuleConfig) -> Ordering {
    let cost = |p: &Pattern| -> [f64; 6] {
        [
            if is_bomb(p) { 1.0 } else { 0.0 },
            bomb_tier(p, rules),
            p.cards.iter().filter(|c| is_wildcard(c, level, rules)).count() as f64,
            p.cards.iter().map(|c| card_value(c, level)).max().unwrap() as f64,
            p.rank as f64,
            p.length as f64,
        ]
    };
    let (ca, cb) = (cost(a), cost(b));
    for i in 0..6 {
        // JS 里 Infinity !== Infinity 为假，相等时跳过
        if ca[i] != cb[i] {
            return if ca[i] < cb[i] { Ordering::Less } else { Ordering::Greater };
        }
    }
    Ordering::Equal
}

pub struct Decision {
    pub mv: BotMove,
    pub reason: &'static str,
}

/// 简单难度：先出最小的单张或对子；跟牌出能压过的最小牌型，压不过就过。
/// 一般不压队友，除非下家是对手且快出完了
pub fn easy_decision(view: &BotView) -> Decision {
    let BotView { hand, table, level, rules, seat, .. } = *view;
    let Some(table) = table else {
        return Decision { mv: to_move(&lead_pattern(hand, level, rules)), reason: "先出最小的单张或对子" };
    };

    let mut plays = find_beating_plays(hand, Some(&table.pattern), level, rules);
    if team_of(table.seat) == team_of(seat) {
        let next = next_active_seat(&view.counts, seat);
        if team_of(next) == team_of(seat) || view.counts[next as usize] > BLOCK_NEXT_AT {
            return Decision { mv: BotMove::Pass, reason: "队友最大，过牌" };
        }
        let mut blocks: Vec<Pattern> = plays.into_iter().filter(|p| !is_bomb(p)).collect();
        blocks.sort_by(|a, b| (b.rank - a.rank).cmp(&0));
        return match blocks.first() {
            Some(p) => Decision { mv: to_move(p), reason: "下家快出完了，顶掉队友的牌" },
            None => Decision { mv: BotMove::Pass, reason: "队友最大，过牌" },
        };
    }
    if plays.is_empty() {
        return Decision { mv: BotMove::Pass, reason: "压不过" };
    }
    plays.sort_by(|a, b| compare_play_cost(a, b, level, rules));
    Decision { mv: to_move(&plays[0]), reason: "出能压过的最小牌" }
}

/// 简单难度进贡：可以进贡的牌里第一张
pub fn easy_tribute(hand: &[Card], level: i32, rules: &RuleConfig) -> Card {
    tribute_candidates(hand, level, rules)[0]
}

/// 还贡：还能还的牌里最小的一张
pub fn choose_bot_return(hand: &[Card], level: i32, rules: &RuleConfig) -> Card {
    let mut candidates = return_candidates(hand, level, rules);
    candidates.sort_by(|a, b| card_value(a, level).cmp(&card_value(b, level)));
    candidates[0]
}
