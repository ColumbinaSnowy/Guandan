//! 记牌：只用公开信息和自己的手牌推算。对应 src/game/ai/memory.ts。

use crate::cards::*;
use crate::flow::HistoryEntry;
use crate::patterns::{is_bomb, Pattern, PatternType};
use crate::rules::RuleConfig;

pub struct Memory {
    /// 每个座位没接过的牌型：(牌型, 张数) → 没接的最小大小
    pub declined: [Vec<((PatternType, usize), i32)>; 4],
    /// 还没见过的自然牌，按点数（下标 2-14）
    pub naturals: [i32; 15],
    pub wilds: i32,
    pub small_jokers: i32,
    pub big_jokers: i32,
}

pub fn build_memory(hand: &[Card], history: &[HistoryEntry], level: i32, rules: &RuleConfig) -> Memory {
    let mut declined: [Vec<((PatternType, usize), i32)>; 4] = Default::default();
    let mut played: Vec<Card> = Vec::new();
    for h in history {
        if let Some(p) = &h.pattern {
            played.extend_from_slice(&p.cards);
            continue;
        }
        // 只有对手出的牌没接才说明问题；队友的牌不接是正常的
        let Some(against) = &h.against else { continue };
        if team_of(against.seat) == team_of(h.seat) || is_bomb(&against.pattern) {
            continue;
        }
        let key = (against.pattern.ty, against.pattern.length);
        let list = &mut declined[h.seat as usize];
        match list.iter_mut().find(|(k, _)| *k == key) {
            Some(entry) => {
                if against.pattern.rank < entry.1 {
                    entry.1 = against.pattern.rank;
                }
            }
            None => list.push((key, against.pattern.rank)),
        }
    }

    let mut naturals = [0i32; 15];
    for &r in &NATURAL_RANKS {
        naturals[r as usize] = if r as i32 == level && rules.wildcards { 6 } else { 8 };
    }
    let mut wilds = if rules.wildcards { 2 } else { 0 };
    let mut small_jokers = 2;
    let mut big_jokers = 2;
    for c in hand.iter().chain(played.iter()) {
        if c.rank == SMALL_JOKER {
            small_jokers -= 1;
        } else if c.rank == BIG_JOKER {
            big_jokers -= 1;
        } else if is_wildcard(c, level, rules) {
            wilds -= 1;
        } else {
            naturals[c.rank as usize] -= 1;
        }
    }
    Memory { declined, naturals, wilds, small_jokers, big_jokers }
}

/// seat 大概率接不住这手牌（他曾经没接过同类型、不比它大的牌）
pub fn likely_cannot_beat(memory: &Memory, seat: Seat, p: &Pattern) -> bool {
    memory.declined[seat as usize]
        .iter()
        .find(|(k, _)| *k == (p.ty, p.length))
        .is_some_and(|&(_, limit)| p.rank >= limit)
}

/// 没见过的自然牌里能直接组成的炸弹：(张数, 牌值)，四王为无穷大
fn possible_bombs(memory: &Memory, level: i32) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    for &r in &NATURAL_RANKS {
        let n = memory.naturals[r as usize];
        if n >= 4 {
            out.push((n as f64, rank_value(r, level) as f64));
        }
    }
    if memory.small_jokers == 2 && memory.big_jokers == 2 {
        out.push((f64::INFINITY, f64::INFINITY));
    }
    out
}

/// 没见过的牌里有没有可能凑出正好 size 张的炸弹（四王算 4 张；逢人配可以补）
pub fn could_be_bomb_of(memory: &Memory, size: i32) -> bool {
    if size == 4 && memory.small_jokers == 2 && memory.big_jokers == 2 {
        return true;
    }
    NATURAL_RANKS.iter().any(|&r| {
        let n = memory.naturals[r as usize];
        n >= 1 && n + memory.wilds >= size
    })
}

/// 别人有没有可能用更大的炸弹反压我这个炸弹
pub fn could_be_over_bombed(memory: &Memory, p: &Pattern, level: i32, sf_tier: i32) -> bool {
    if p.ty == PatternType::JokerBomb {
        return false;
    }
    let tier = if p.ty == PatternType::Bomb { p.length as f64 } else { sf_tier as f64 + 0.5 };
    let rank = p.rank as f64;
    possible_bombs(memory, level).iter().any(|&(size, value)| size > tier || (size == tier && value > rank))
}

/// 没见过的牌有没有可能用同类型的牌压过这手牌（不考虑炸弹）
pub fn could_be_beaten(memory: &Memory, p: &Pattern, level: i32, sf_tier: i32) -> bool {
    if p.ty == PatternType::JokerBomb {
        return false;
    }
    if p.ty == PatternType::Bomb || p.ty == PatternType::StraightFlush {
        return could_be_over_bombed(memory, p, level, sf_tier);
    }
    let w = memory.wilds;
    let higher = |need: i32| -> bool {
        // 逢人配要和至少一张自然牌一起用；单独的逢人配就是一张级牌
        for &r in &NATURAL_RANKS {
            let n = memory.naturals[r as usize];
            if rank_value(r, level) > p.rank && (n >= need || (n >= 1 && n + w >= need)) {
                return true;
            }
        }
        if w >= need && LEVEL_VALUE > p.rank {
            return true;
        }
        if need <= 2 && (SMALL_JOKER as i32) > p.rank && memory.small_jokers >= need {
            return true;
        }
        if need <= 2 && (BIG_JOKER as i32) > p.rank && memory.big_jokers >= need {
            return true;
        }
        false
    };
    match p.ty {
        PatternType::Single => higher(1),
        PatternType::Pair => higher(2),
        PatternType::Triple | PatternType::FullHouse => higher(3),
        _ => p.rank < 14,
    }
}
