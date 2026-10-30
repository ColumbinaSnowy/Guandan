//! 牌型大小比较。对应 src/compare.ts。

use crate::cards::Card;
use crate::patterns::{bomb_tier, identify, Pattern};
use crate::rules::RuleConfig;

/// a 大返回 1，一样大 0，a 小 -1；两手都不是炸弹且牌型或张数不同时无法比较，返回 None
pub fn compare_patterns(a: &Pattern, b: &Pattern, rules: &RuleConfig) -> Option<i32> {
    let ta = bomb_tier(a, rules);
    let tb = bomb_tier(b, rules);
    if ta > 0.0 || tb > 0.0 {
        if ta != tb {
            return Some(if ta > tb { 1 } else { -1 });
        }
        return Some((a.rank - b.rank).signum());
    }
    if a.ty != b.ty || a.length != b.length {
        return None;
    }
    Some((a.rank - b.rank).signum())
}

/// play 能否压过桌上的 table；table 为 None 表示首出
pub fn can_beat(play: &Pattern, table: Option<&Pattern>, rules: &RuleConfig) -> bool {
    match table {
        None => true,
        Some(t) => matches!(compare_patterns(play, t, rules), Some(r) if r > 0),
    }
}

/// 选中的这些牌有哪些解释能压过桌上的牌
pub fn playable_interpretations(cards: &[Card], table: Option<&Pattern>, level: i32, rules: &RuleConfig) -> Vec<Pattern> {
    let mut out = identify(cards, level, rules);
    out.retain(|p| can_beat(p, table, rules));
    out
}
