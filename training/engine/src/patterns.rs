//! 牌型识别（含逢人配的替代方案）。对应 src/patterns.ts。

use std::cmp::Ordering;

use crate::cards::*;
use crate::rules::RuleConfig;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PatternType {
    Single,
    Pair,
    Triple,
    FullHouse,
    Straight,
    Tube,
    Plate,
    Bomb,
    StraightFlush,
    JokerBomb,
}

pub const PATTERN_TYPES: [PatternType; 10] = [
    PatternType::Single,
    PatternType::Pair,
    PatternType::Triple,
    PatternType::FullHouse,
    PatternType::Straight,
    PatternType::Tube,
    PatternType::Plate,
    PatternType::Bomb,
    PatternType::StraightFlush,
    PatternType::JokerBomb,
];

impl PatternType {
    /// TypeScript 里的名字
    pub fn name(self) -> &'static str {
        match self {
            PatternType::Single => "single",
            PatternType::Pair => "pair",
            PatternType::Triple => "triple",
            PatternType::FullHouse => "fullHouse",
            PatternType::Straight => "straight",
            PatternType::Tube => "tube",
            PatternType::Plate => "plate",
            PatternType::Bomb => "bomb",
            PatternType::StraightFlush => "straightFlush",
            PatternType::JokerBomb => "jokerBomb",
        }
    }

    pub fn from_name(name: &str) -> Option<PatternType> {
        PATTERN_TYPES.iter().copied().find(|t| t.name() == name)
    }
}

/// 一张逢人配被当成了什么牌
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Substitution {
    pub card_id: u8,
    pub rank: u8,
    pub suit: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pattern {
    pub ty: PatternType,
    /// 同牌型比较用的大小，见 TypeScript 的注释
    pub rank: i32,
    pub length: usize,
    pub cards: Vec<Card>,
    pub substitutions: Vec<Substitution>,
}

#[inline]
pub fn is_bomb(p: &Pattern) -> bool {
    matches!(p.ty, PatternType::Bomb | PatternType::StraightFlush | PatternType::JokerBomb)
}

/// 炸弹档位：非炸弹 0；N 张炸弹为 N；同花顺夹在两档之间；天王炸无穷大
#[inline]
pub fn bomb_tier(p: &Pattern, rules: &RuleConfig) -> f64 {
    match p.ty {
        PatternType::Bomb => p.length as f64,
        PatternType::StraightFlush => rules.straight_flush_above_bomb_size as f64 + 0.5,
        PatternType::JokerBomb => f64::INFINITY,
        _ => 0.0,
    }
}

/// JS 比较函数的返回值转成 Ordering：正数表示 a 排在 b 后面；NaN 和 0 一样当作相等
#[inline]
pub fn js_order(d: f64) -> Ordering {
    if d > 0.0 {
        Ordering::Greater
    } else if d < 0.0 {
        Ordering::Less
    } else {
        Ordering::Equal
    }
}

/// 强的在前（稳定排序，和 JS 的 Array.prototype.sort 一样）
pub fn sort_patterns(patterns: &mut [Pattern], rules: &RuleConfig) {
    patterns.sort_by(|a, b| {
        // Infinity - Infinity 为 NaN，落到按 rank 比较
        let d = bomb_tier(b, rules) - bomb_tier(a, rules);
        if d != 0.0 && !d.is_nan() {
            js_order(d)
        } else {
            (b.rank - a.rank).cmp(&0)
        }
    });
}

/// 这些点数（互不相同）能否连成一串，能则返回最高一张的点数。A 可以当 14，也可以（允许时）当 1
pub fn sequence_top(ranks: &[u8], ace_low: bool) -> Option<i32> {
    fn top_of(values: &mut [i32]) -> Option<i32> {
        values.sort_unstable();
        for i in 0..values.len() {
            if values[i] != values[0] + i as i32 {
                return None;
            }
        }
        values.last().copied()
    }
    let mut high: Vec<i32> = ranks.iter().map(|&r| r as i32).collect();
    if let Some(t) = top_of(&mut high) {
        return Some(t);
    }
    if ace_low && ranks.contains(&ACE) {
        let mut low: Vec<i32> = ranks.iter().map(|&r| if r == ACE { 1 } else { r as i32 }).collect();
        return top_of(&mut low);
    }
    None
}

/// (点数, 花色)
type Face = (u8, u8);

/// 判断一组已经确定点数和花色的牌是什么牌型
fn classify(faces: &[Face], level: i32, rules: &RuleConfig) -> Option<(PatternType, i32)> {
    let n = faces.len();
    let mut counts = [0u8; 18];
    let mut distinct: [u8; 10] = [0; 10];
    let mut size = 0usize;
    for &(r, _) in faces {
        if counts[r as usize] == 0 {
            if size < distinct.len() {
                distinct[size] = r;
            }
            size += 1;
        }
        counts[r as usize] += 1;
    }
    let small = counts[SMALL_JOKER as usize];
    let big = counts[BIG_JOKER as usize];

    if n == 4 && small == 2 && big == 2 {
        return Some((PatternType::JokerBomb, BIG_JOKER as i32));
    }

    if size == 1 {
        let rank = faces[0].0;
        let value = rank_value(rank, level);
        return match n {
            1 => Some((PatternType::Single, value)),
            2 => Some((PatternType::Pair, value)),
            3 => Some((PatternType::Triple, value)),
            _ if rank < SMALL_JOKER => Some((PatternType::Bomb, value)),
            _ => None,
        };
    }

    if n == 5 && size == 2 {
        let ranks = &distinct[..2];
        let triple = ranks.iter().find(|&&r| counts[r as usize] == 3)?;
        let pair = ranks.iter().find(|&&r| counts[r as usize] == 2)?;
        if *triple >= SMALL_JOKER {
            return None;
        }
        if *pair >= SMALL_JOKER && !rules.full_house_joker_pair {
            return None;
        }
        return Some((PatternType::FullHouse, rank_value(*triple, level)));
    }

    // 剩下的都是连牌，王不能参与
    if small + big > 0 {
        return None;
    }
    if size > distinct.len() {
        return None;
    }
    let ranks = &distinct[..size];

    if n == 5 && size == 5 {
        let top = sequence_top(ranks, rules.ace_low_in_sequences)?;
        let flush = faces.iter().all(|f| f.1 == faces[0].1);
        return Some((if flush { PatternType::StraightFlush } else { PatternType::Straight }, top));
    }

    if n == 6 {
        let ty = if size == 3 && ranks.iter().all(|&r| counts[r as usize] == 2) {
            PatternType::Tube
        } else if size == 2 && ranks.iter().all(|&r| counts[r as usize] == 3) {
            PatternType::Plate
        } else {
            return None;
        };
        let top = sequence_top(ranks, rules.ace_low_in_sequences)?;
        return Some((ty, top));
    }

    None
}

/// 识别一手牌的所有可能牌型（逢人配可能有多种解释），强的在前；同一牌型同一大小只给一种解释
pub fn identify(cards: &[Card], level: i32, rules: &RuleConfig) -> Vec<Pattern> {
    if cards.is_empty() {
        return Vec::new();
    }
    let mut wilds: Vec<Card> = Vec::new();
    let mut naturals: Vec<Card> = Vec::new();
    for c in cards {
        if is_wildcard(c, level, rules) {
            wilds.push(*c);
        } else {
            naturals.push(*c);
        }
    }

    let build = |ty: PatternType, rank: i32, substitutions: Vec<Substitution>| Pattern {
        ty,
        rank,
        length: cards.len(),
        cards: cards.to_vec(),
        substitutions,
    };

    // 没有逢人配，或者除了王以外全是逢人配：逢人配就当它本身
    if wilds.is_empty() || naturals.iter().all(is_joker) {
        let faces: Vec<Face> = cards.iter().map(|c| (c.rank, c.suit)).collect();
        return match classify(&faces, level, rules) {
            Some((ty, rank)) => vec![build(ty, rank, Vec::new())],
            None => Vec::new(),
        };
    }

    // 花色只影响同花顺：其余牌同花时逢人配取这个花色，否则保持红桃
    let mut suit_seen = [false; 4];
    for c in naturals.iter().filter(|c| !is_joker(c)) {
        suit_seen[c.suit as usize] = true;
    }
    let suit_count = suit_seen.iter().filter(|&&s| s).count();
    let wild_suit = if suit_count == 1 { suit_seen.iter().position(|&s| s).unwrap() as u8 } else { H };
    // 先试当作级牌本身，这样能不替代时就不记替代
    let mut rank_options: Vec<u8> = Vec::with_capacity(13);
    rank_options.push(level as u8);
    rank_options.extend(NATURAL_RANKS.iter().copied().filter(|&r| r as i32 != level));

    let mut faces: Vec<Face> = naturals.iter().map(|c| (c.rank, c.suit)).collect();
    let base = faces.len();
    let mut found: Vec<Pattern> = Vec::new();

    fn assign(
        depth: usize,
        faces: &mut Vec<Face>,
        base: usize,
        wilds: &[Card],
        rank_options: &[u8],
        wild_suit: u8,
        level: i32,
        rules: &RuleConfig,
        found: &mut Vec<Pattern>,
        build: &dyn Fn(PatternType, i32, Vec<Substitution>) -> Pattern,
    ) {
        if depth == wilds.len() {
            let Some((ty, rank)) = classify(faces, level, rules) else { return };
            if found.iter().any(|p| p.ty == ty && p.rank == rank) {
                return;
            }
            // 当成级牌本身不算替代；只有同花顺里花色才有意义
            let substitutions = wilds
                .iter()
                .enumerate()
                .map(|(i, w)| Substitution { card_id: w.id, rank: faces[base + i].0, suit: faces[base + i].1 })
                .filter(|s| !(s.rank as i32 == level && (s.suit == H || ty != PatternType::StraightFlush)))
                .collect();
            found.push(build(ty, rank, substitutions));
            return;
        }
        for &rank in rank_options {
            faces.push((rank, wild_suit));
            assign(depth + 1, faces, base, wilds, rank_options, wild_suit, level, rules, found, build);
            faces.pop();
        }
    }
    assign(0, &mut faces, base, &wilds, &rank_options, wild_suit, level, rules, &mut found, &build);

    sort_patterns(&mut found, rules);
    found
}
