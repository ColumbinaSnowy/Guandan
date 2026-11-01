//! 神经网络用的动作空间（PLAN.md 阶段 1 第 4 条）。
//!
//! 一个出牌动作 = 牌型 + 大小 + 张数 + 用几张逢人配 + 同花顺的花色。
//! 规则引擎的 enumeratePlays 每种「牌型 + 大小 + 张数」只给一种出法（尽量少用逢人配），
//! 这里把逢人配用几张、同花顺用哪个花色也分开，网络能学到「这张逢人配留着凑同花顺」。
//! 具体出哪几张由下面的固定规则挑：
//! - 同一点数有多张时，先出「凑同花顺潜力」低的那张，潜力高的留着；
//! - 多用的逢人配，换掉潜力最高的那张自然牌；
//! - 普通顺子尽量混用花色，避免变成同花顺。
//! 挑出来的牌都用 identify 核对过，确实是这个牌型和大小（identify 和 TypeScript 逐条一致）。

use std::collections::HashMap;

use crate::cards::*;
use crate::compare::can_beat;
use crate::patterns::{identify, Pattern, PatternType};
use crate::rules::RuleConfig;
use crate::tribute::{return_candidates, tribute_candidates};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActKind {
    Play,
    Pass,
    Tribute,
    Return,
}

/// (牌型, 大小, 张数, 逢人配张数, 同花顺花色；不是同花顺为 255)
pub type Key = (PatternType, i32, usize, u8, u8);

#[derive(Clone, Debug)]
pub struct Action {
    pub kind: ActKind,
    /// 出牌时是具体的牌型；过牌时为 None；进贡、还贡时 cards 只有一张
    pub pattern: Option<Pattern>,
    pub cards: Vec<Card>,
    pub wilds: u8,
    /// 同花顺的花色；其他为 255
    pub suit: u8,
}

impl Action {
    pub fn key(&self) -> Option<Key> {
        let p = self.pattern.as_ref()?;
        Some((p.ty, p.rank, p.cards.len(), self.wilds, self.suit))
    }
}

/// 一手牌按规则机器人的出牌（具体的牌）算出动作的键
pub fn key_of_move(card_ids: &[u8], ty: PatternType, rank: i32, hand: &[Card], level: i32, rules: &RuleConfig) -> Key {
    let cards: Vec<Card> = card_ids.iter().filter_map(|id| hand.iter().find(|c| c.id == *id).copied()).collect();
    let wilds = cards.iter().filter(|c| is_wildcard(c, level, rules)).count() as u8;
    let naturals: Vec<Card> = cards.iter().copied().filter(|c| !is_wildcard(c, level, rules)).collect();
    let suit = if ty == PatternType::StraightFlush { naturals.first().map_or(H, |c| c.suit) } else { 255 };
    (ty, rank, cards.len(), wilds, suit)
}

/// 每张自然牌「凑同花顺的潜力」：包含它的 5 张连续点数窗口里，手里同花色的点数最多有几个
fn keep_values(hand: &[Card], level: i32, rules: &RuleConfig) -> HashMap<u8, u8> {
    let mut has = [[false; 15]; 4];
    for c in hand.iter().filter(|c| !is_joker(c) && !is_wildcard(c, level, rules)) {
        has[c.suit as usize][c.rank as usize] = true;
    }
    let present = |suit: usize, r: u8| -> bool { has[suit][if r == 1 { ACE as usize } else { r as usize }] };
    let mut out = HashMap::new();
    for c in hand {
        if is_joker(c) || is_wildcard(c, level, rules) {
            out.insert(c.id, 0);
            continue;
        }
        let mut best = 0u8;
        let start_min = if rules.ace_low_in_sequences { 1 } else { 2 };
        for start in start_min..=10u8 {
            let covers = (start..start + 5).any(|r| r == c.rank || (r == 1 && c.rank == ACE));
            if !covers {
                continue;
            }
            let n = (start..start + 5).filter(|&r| present(c.suit as usize, r)).count() as u8;
            best = best.max(n);
        }
        out.insert(c.id, best);
    }
    out
}

struct Template {
    ty: PatternType,
    reqs: Vec<(u8, usize)>,
    suit: Option<u8>,
    rank: i32,
}

/// 所有出牌动作（不看桌面）。顺序固定：按模板生成顺序，去重时保留第一次
pub fn all_plays(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Action> {
    let wilds: Vec<Card> = hand.iter().copied().filter(|c| is_wildcard(c, level, rules)).collect();
    let mut by_rank: [Vec<Card>; 18] = Default::default();
    for c in hand.iter().filter(|c| !is_wildcard(c, level, rules)) {
        by_rank[c.rank as usize].push(*c);
    }
    let keep = keep_values(hand, level, rules);
    let w = wilds.len();
    let own = |r: u8| by_rank[r as usize].len();

    let mut templates: Vec<Template> = Vec::new();
    for r in 2..=BIG_JOKER {
        if r == 15 || own(r) == 0 {
            continue;
        }
        templates.push(Template { ty: PatternType::Single, reqs: vec![(r, 1)], suit: None, rank: rank_value(r, level) });
    }
    for &r in &NATURAL_RANKS {
        for size in 2..=own(r) + w {
            let ty = match size {
                2 => PatternType::Pair,
                3 => PatternType::Triple,
                _ => PatternType::Bomb,
            };
            templates.push(Template { ty, reqs: vec![(r, size)], suit: None, rank: rank_value(r, level) });
        }
    }
    for j in [SMALL_JOKER, BIG_JOKER] {
        if own(j) >= 2 {
            templates.push(Template { ty: PatternType::Pair, reqs: vec![(j, 2)], suit: None, rank: j as i32 });
        }
    }
    if own(SMALL_JOKER) == 2 && own(BIG_JOKER) == 2 {
        templates.push(Template {
            ty: PatternType::JokerBomb,
            reqs: vec![(SMALL_JOKER, 2), (BIG_JOKER, 2)],
            suit: None,
            rank: BIG_JOKER as i32,
        });
    }
    let mut pair_ranks: Vec<u8> = NATURAL_RANKS.to_vec();
    if rules.full_house_joker_pair {
        pair_ranks.extend([SMALL_JOKER, BIG_JOKER]);
    }
    for &t in &NATURAL_RANKS {
        for &p in &pair_ranks {
            if p != t {
                templates.push(Template { ty: PatternType::FullHouse, reqs: vec![(t, 3), (p, 2)], suit: None, rank: rank_value(t, level) });
            }
        }
    }
    let seq = |len: u8| -> Vec<(Vec<u8>, i32)> {
        let mut out = Vec::new();
        let mut start: u8 = if rules.ace_low_in_sequences { 1 } else { 2 };
        while start + len - 1 <= ACE {
            let ranks: Vec<u8> = (0..len).map(|i| if start + i == 1 { ACE } else { start + i }).collect();
            out.push((ranks, (start + len - 1) as i32));
            start += 1;
        }
        out
    };
    for (ranks, top) in seq(5) {
        templates.push(Template { ty: PatternType::Straight, reqs: ranks.iter().map(|&r| (r, 1)).collect(), suit: None, rank: top });
        for &s in &SUITS {
            templates.push(Template { ty: PatternType::StraightFlush, reqs: ranks.iter().map(|&r| (r, 1)).collect(), suit: Some(s), rank: top });
        }
    }
    for (ranks, top) in seq(3) {
        templates.push(Template { ty: PatternType::Tube, reqs: ranks.iter().map(|&r| (r, 2)).collect(), suit: None, rank: top });
    }
    for (ranks, top) in seq(2) {
        templates.push(Template { ty: PatternType::Plate, reqs: ranks.iter().map(|&r| (r, 3)).collect(), suit: None, rank: top });
    }

    let mut out: Vec<Action> = Vec::new();
    let mut seen: HashMap<Key, ()> = HashMap::new();
    let mut push = |a: Action, seen: &mut HashMap<Key, ()>| {
        let k = a.key().unwrap();
        if seen.insert(k, ()).is_none() {
            out.push(a);
        }
    };

    // 逢人配单出：就是一张级牌
    if let Some(&wc) = wilds.first() {
        if let Some(p) = identify(&[wc], level, rules).into_iter().next() {
            push(Action { kind: ActKind::Play, pattern: Some(p), cards: vec![wc], wilds: 1, suit: 255 }, &mut seen);
        }
    }

    for t in &templates {
        let total: usize = t.reqs.iter().map(|r| r.1).sum();
        for k in 0..=w.min(total) {
            if let Some(cards) = build(t, k, &by_rank, &wilds, &keep) {
                let Some(p) = identify(&cards, level, rules).into_iter().find(|p| p.ty == t.ty && p.rank == t.rank) else { continue };
                let suit = t.suit.unwrap_or(255);
                push(Action { kind: ActKind::Play, pattern: Some(p), cards, wilds: k as u8, suit }, &mut seen);
            }
        }
    }
    out
}

/// 按模板挑具体的牌，正好用 k 张逢人配；凑不出来返回 None
fn build(t: &Template, k: usize, by_rank: &[Vec<Card>; 18], wilds: &[Card], keep: &HashMap<u8, u8>) -> Option<Vec<Card>> {
    let kv = |c: &Card| keep.get(&c.id).copied().unwrap_or(0);
    let mut picked: Vec<Card> = Vec::new();
    let mut missing = 0usize;
    let mut alternatives: Vec<Vec<Card>> = Vec::new();
    for &(r, c) in &t.reqs {
        let mut pool: Vec<Card> = by_rank[r as usize].iter().copied().filter(|x| t.suit.map_or(true, |s| x.suit == s)).collect();
        // 潜力低的先出
        pool.sort_by(|a, b| kv(a).cmp(&kv(b)).then(a.id.cmp(&b.id)));
        let take = c.min(pool.len());
        if r >= SMALL_JOKER && take < c {
            return None; // 逢人配不能当王
        }
        missing += c - take;
        picked.extend_from_slice(&pool[..take]);
        alternatives.push(pool[take..].to_vec());
    }
    if missing > k || k > wilds.len() {
        return None;
    }
    // 多用的逢人配：换掉潜力最高的自然牌（王不能换）
    let extra = k - missing;
    if extra > 0 {
        let mut order: Vec<usize> = (0..picked.len()).filter(|&i| !is_joker(&picked[i])).collect();
        if order.len() < extra {
            return None;
        }
        order.sort_by(|&a, &b| kv(&picked[b]).cmp(&kv(&picked[a])).then(picked[a].id.cmp(&picked[b].id)));
        let mut drop: Vec<usize> = order[..extra].to_vec();
        drop.sort_unstable_by(|a, b| b.cmp(a));
        for i in drop {
            picked.remove(i);
        }
    }
    // 普通顺子：自然牌全是一个花色时换一张别的花色，避免变成同花顺
    if t.ty == PatternType::Straight && picked.len() >= 2 && picked.iter().all(|c| c.suit == picked[0].suit) {
        let suit = picked[0].suit;
        'swap: for (i, &(r, _)) in t.reqs.iter().enumerate() {
            if let Some(pos) = picked.iter().position(|c| c.rank == r) {
                if let Some(alt) = alternatives[i].iter().find(|c| c.suit != suit) {
                    picked[pos] = *alt;
                    break 'swap;
                }
            }
        }
    }
    picked.extend_from_slice(&wilds[..k]);
    Some(picked)
}

/// 当前该出牌时的所有动作：能压过桌面的出牌，有桌面时最后加一个过
pub fn play_actions(hand: &[Card], table: Option<&Pattern>, level: i32, rules: &RuleConfig) -> Vec<Action> {
    let mut v: Vec<Action> = all_plays(hand, level, rules)
        .into_iter()
        .filter(|a| can_beat(a.pattern.as_ref().unwrap(), table, rules))
        .collect();
    if table.is_some() {
        v.push(Action { kind: ActKind::Pass, pattern: None, cards: vec![], wilds: 0, suit: 255 });
    }
    v
}

pub fn tribute_actions(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Action> {
    tribute_candidates(hand, level, rules)
        .into_iter()
        .map(|c| Action { kind: ActKind::Tribute, pattern: None, cards: vec![c], wilds: 0, suit: 255 })
        .collect()
}

pub fn return_actions(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Action> {
    return_candidates(hand, level, rules)
        .into_iter()
        .map(|c| Action { kind: ActKind::Return, pattern: None, cards: vec![c], wilds: if is_wildcard(&c, level, rules) { 1 } else { 0 }, suit: 255 })
        .collect()
}
