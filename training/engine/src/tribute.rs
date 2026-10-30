//! 进贡、抗贡、还贡。对应 src/tribute.ts。

use crate::cards::*;
use crate::rules::{FirstLastTeammatesTribute, RuleConfig};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TributeKind {
    None,
    Single,
    Double,
}

impl TributeKind {
    pub fn name(self) -> &'static str {
        match self {
            TributeKind::None => "none",
            TributeKind::Single => "single",
            TributeKind::Double => "double",
        }
    }
}

/// 下一局的进贡关系：payers[i] 原则上向 receivers[i] 进贡
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TributePlan {
    pub kind: TributeKind,
    pub payers: Vec<Seat>,
    pub receivers: Vec<Seat>,
    /// 上一局头游
    pub leader: Seat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CardTransfer {
    pub from: Seat,
    pub to: Seat,
    pub card: Card,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PendingReturn {
    pub from: Seat,
    pub to: Seat,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TributeResolution {
    pub anti_tribute: bool,
    pub tributes: Vec<CardTransfer>,
    pub returns: Vec<PendingReturn>,
    pub first_player: Seat,
}

pub type Hands = [Vec<Card>; 4];

/// 根据上一局名次（头游在前）决定进贡关系
pub fn plan_tribute(order: &[i32], rules: &RuleConfig) -> Result<TributePlan, String> {
    assert_finish_order(order)?;
    let [first, second, third, last] = [order[0] as Seat, order[1] as Seat, order[2] as Seat, order[3] as Seat];
    let none = TributePlan { kind: TributeKind::None, payers: vec![], receivers: vec![], leader: first };
    if !rules.tribute.enabled {
        return Ok(none);
    }
    if team_of(first) == team_of(second) {
        return Ok(TributePlan { kind: TributeKind::Double, payers: vec![third, last], receivers: vec![first, second], leader: first });
    }
    if team_of(first) != team_of(last) {
        return Ok(TributePlan { kind: TributeKind::Single, payers: vec![last], receivers: vec![first], leader: first });
    }
    Ok(match rules.tribute.first_and_last_teammates {
        FirstLastTeammatesTribute::LastPays => TributePlan { kind: TributeKind::Single, payers: vec![last], receivers: vec![first], leader: first },
        FirstLastTeammatesTribute::ThirdPays => TributePlan { kind: TributeKind::Single, payers: vec![third], receivers: vec![first], leader: first },
        FirstLastTeammatesTribute::None => none,
    })
}

/// 进贡方合计持有足够多的大王时抗贡
pub fn is_anti_tribute(plan: &TributePlan, hands: &Hands, rules: &RuleConfig) -> bool {
    if plan.kind == TributeKind::None {
        return false;
    }
    let needed = rules.tribute.anti_tribute_big_jokers;
    let big: usize = plan.payers.iter().map(|&s| hands[s as usize].iter().filter(|c| c.rank == BIG_JOKER).count()).sum();
    needed > 0 && big >= needed
}

/// 可以拿来进贡的牌：除红桃级牌以外最大的牌（同样大的都列出）
pub fn tribute_candidates(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Card> {
    let pool: Vec<Card> = hand.iter().copied().filter(|c| !is_wildcard(c, level, rules)).collect();
    let Some(max) = pool.iter().map(|c| card_value(c, level)).max() else { return vec![] };
    pool.into_iter().filter(|c| card_value(c, level) == max).collect()
}

/// 可以拿来还贡的牌：不超过 returnMaxRank 的非王牌；一张都没有时允许还最小的牌
pub fn return_candidates(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Card> {
    let ok: Vec<Card> = hand
        .iter()
        .copied()
        .filter(|c| !is_joker(c) && card_value(c, level) <= rules.tribute.return_max_rank)
        .collect();
    if !ok.is_empty() || hand.is_empty() {
        return ok;
    }
    let min = hand.iter().map(|c| card_value(c, level)).min().unwrap();
    hand.iter().copied().filter(|c| card_value(c, level) == min).collect()
}

/// 发完牌后执行进贡。chosen[座位] 指定进贡者挑哪一张，不指定取第一张
pub fn resolve_tribute(
    plan: &TributePlan,
    hands: &Hands,
    level: i32,
    rules: &RuleConfig,
    chosen: &[Option<Card>; 4],
) -> Result<TributeResolution, String> {
    let skip = |anti| TributeResolution { anti_tribute: anti, tributes: vec![], returns: vec![], first_player: plan.leader };
    if plan.kind == TributeKind::None {
        return Ok(skip(false));
    }
    if is_anti_tribute(plan, hands, rules) {
        return Ok(skip(true));
    }

    let mut offers: Vec<(Seat, Card)> = Vec::with_capacity(2);
    for &seat in &plan.payers {
        let candidates = tribute_candidates(&hands[seat as usize], level, rules);
        if candidates.is_empty() {
            return Err(format!("座位 {} 没有可以进贡的牌", seat));
        }
        let card = match chosen[seat as usize] {
            Some(pick) => {
                if !candidates.iter().any(|c| c.id == pick.id) {
                    return Err(format!("座位 {} 必须进贡最大的牌，不能进贡 {}", seat, card_label(&pick)));
                }
                pick
            }
            None => candidates[0],
        };
        offers.push((seat, card));
    }

    // 双下：大的贡给头游，小的贡给二游；一样大时由头游的下家贡给头游
    if plan.kind == TributeKind::Double {
        let downstream = next_seat(plan.leader);
        offers.sort_by(|a, b| {
            let d = card_value(&b.1, level) - card_value(&a.1, level);
            if d != 0 {
                d.cmp(&0)
            } else if a.0 == downstream {
                std::cmp::Ordering::Less
            } else if b.0 == downstream {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        });
    }

    let tributes: Vec<CardTransfer> = offers
        .iter()
        .enumerate()
        .map(|(i, &(seat, card))| CardTransfer { from: seat, to: plan.receivers[i], card })
        .collect();
    let returns = tributes.iter().map(|t| PendingReturn { from: t.to, to: t.from }).collect();
    let first_player = tributes[0].from;
    Ok(TributeResolution { anti_tribute: false, tributes, returns, first_player })
}

/// 按转移列表移动牌（原地修改）。出错时 hands 可能已经部分改动，调用方应传副本
pub fn transfer_cards(hands: &mut Hands, moves: &[CardTransfer]) -> Result<(), String> {
    for m in moves {
        let Some(i) = hands[m.from as usize].iter().position(|c| c.id == m.card.id) else {
            return Err(format!("座位 {} 手里没有 {}", m.from, card_label(&m.card)));
        };
        let c = hands[m.from as usize].remove(i);
        hands[m.to as usize].push(c);
    }
    Ok(())
}

/// 还贡：校验这张牌能不能还，再移过去
pub fn apply_return(hands: &mut Hands, pending: PendingReturn, card: Card, level: i32, rules: &RuleConfig) -> Result<(), String> {
    if !return_candidates(&hands[pending.from as usize], level, rules).iter().any(|c| c.id == card.id) {
        return Err(format!("不能用 {} 还贡，须还 {} 及以下的牌", card_label(&card), rules.tribute.return_max_rank));
    }
    transfer_cards(hands, &[CardTransfer { from: pending.from, to: pending.to, card }])
}
