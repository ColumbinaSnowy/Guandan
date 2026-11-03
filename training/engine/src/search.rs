//! 在手牌里找能出的牌。对应 src/search.ts。
//! 顺序很重要：候选的生成顺序、结果的插入顺序都和 TypeScript 一样，最后按同样的规则稳定排序。

use crate::cards::*;
use crate::compare::can_beat;
use crate::patterns::{identify, sort_patterns, Pattern, PatternType};
use crate::rules::RuleConfig;

/// 所有长度为 len 的连续点数组合（A 当 1 时用 14 表示）
fn sequences(len: u8, rules: &RuleConfig) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut start: u8 = if rules.ace_low_in_sequences { 1 } else { 2 };
    while start + len - 1 <= ACE {
        out.push((0..len).map(|i| if start + i == 1 { ACE } else { start + i }).collect());
        start += 1;
    }
    out
}

struct Hand<'a> {
    wilds: Vec<Card>,
    /// 按点数分组，保持手牌里的顺序
    by_rank: [Vec<Card>; 18],
    /// 各点数第一次出现的顺序（对应 JS Map 的插入顺序）
    order: Vec<u8>,
    _hand: &'a [Card],
}

impl<'a> Hand<'a> {
    fn new(hand: &'a [Card], level: i32, rules: &RuleConfig) -> Self {
        let mut h = Hand { wilds: Vec::new(), by_rank: Default::default(), order: Vec::new(), _hand: hand };
        for c in hand {
            if is_wildcard(c, level, rules) {
                h.wilds.push(*c);
                continue;
            }
            if h.by_rank[c.rank as usize].is_empty() {
                h.order.push(c.rank);
            }
            h.by_rank[c.rank as usize].push(*c);
        }
        h
    }

    fn own_len(&self, rank: u8) -> usize {
        self.by_rank[rank as usize].len()
    }

    /// 每项 (点数, 张数)：先用自然牌，不够的用逢人配补
    fn fill(&self, reqs: &[(u8, usize)], suit: Option<u8>) -> Option<Vec<Card>> {
        let mut picked = Vec::new();
        let mut missing = 0usize;
        for &(rank, count) in reqs {
            let mut taken = 0;
            for c in &self.by_rank[rank as usize] {
                if taken == count {
                    break;
                }
                if suit.map_or(true, |s| c.suit == s) {
                    picked.push(*c);
                    taken += 1;
                }
            }
            missing += count - taken;
        }
        if missing <= self.wilds.len() {
            picked.extend_from_slice(&self.wilds[..missing]);
            Some(picked)
        } else {
            None
        }
    }

    /// 普通顺子尽量混用花色，避免凑成同花顺
    fn pick_straight(&self, ranks: &[u8]) -> Option<Vec<Card>> {
        let mut picked = Vec::new();
        let mut missing = 0usize;
        let mut first_suit: Option<u8> = None;
        for &rank in ranks {
            let pool = &self.by_rank[rank as usize];
            if pool.is_empty() {
                missing += 1;
                continue;
            }
            let card = pool
                .iter()
                .find(|c| first_suit.is_some_and(|s| c.suit != s))
                .copied()
                .unwrap_or(pool[0]);
            if first_suit.is_none() {
                first_suit = Some(card.suit);
            }
            picked.push(card);
        }
        if missing <= self.wilds.len() {
            picked.extend_from_slice(&self.wilds[..missing]);
            Some(picked)
        } else {
            None
        }
    }
}

fn wild_count(p: &Pattern, level: i32, rules: &RuleConfig) -> usize {
    p.cards.iter().filter(|c| is_wildcard(c, level, rules)).count()
}

/// 每种「牌型 + 大小 + 张数」只给一种出法（三带二不拆炸弹，尽量少用逢人配），强的在前
pub fn enumerate_plays(hand: &[Card], level: i32, rules: &RuleConfig) -> Vec<Pattern> {
    let h = Hand::new(hand, level, rules);
    let mut candidates: Vec<Vec<Card>> = Vec::with_capacity(512);
    let mut push = |set: Option<Vec<Card>>| {
        if let Some(s) = set {
            candidates.push(s);
        }
    };

    for &rank in &h.order {
        push(Some(vec![h.by_rank[rank as usize][0]]));
    }
    if !h.wilds.is_empty() {
        push(Some(vec![h.wilds[0]]));
    }

    // 对子、三张、炸弹
    for &rank in &NATURAL_RANKS {
        if h.own_len(rank) == 0 && rank as i32 != level {
            continue;
        }
        for size in 2..=h.own_len(rank) + h.wilds.len() {
            push(h.fill(&[(rank, size)], None));
        }
    }
    for joker in [SMALL_JOKER, BIG_JOKER] {
        if h.own_len(joker) >= 2 {
            push(Some(h.by_rank[joker as usize][..2].to_vec()));
        }
    }
    if h.own_len(SMALL_JOKER) == 2 && h.own_len(BIG_JOKER) == 2 {
        let mut set = h.by_rank[SMALL_JOKER as usize].clone();
        set.extend_from_slice(&h.by_rank[BIG_JOKER as usize]);
        push(Some(set));
    }

    // 三带二
    let mut pair_ranks: Vec<u8> = NATURAL_RANKS.to_vec();
    if rules.full_house_joker_pair {
        pair_ranks.push(SMALL_JOKER);
        pair_ranks.push(BIG_JOKER);
    }
    for &t in &NATURAL_RANKS {
        for &p in &pair_ranks {
            if p == t {
                continue;
            }
            if p >= SMALL_JOKER {
                if let Some(mut triple) = h.fill(&[(t, 3)], None) {
                    if h.own_len(p) >= 2 {
                        triple.extend_from_slice(&h.by_rank[p as usize][..2]);
                        push(Some(triple));
                    }
                }
            } else {
                push(h.fill(&[(t, 3), (p, 2)], None));
            }
        }
    }

    // 顺子、同花顺、三连对、钢板
    for ranks in sequences(5, rules) {
        push(h.pick_straight(&ranks));
        let reqs: Vec<(u8, usize)> = ranks.iter().map(|&r| (r, 1)).collect();
        for &suit in &SUITS {
            push(h.fill(&reqs, Some(suit)));
        }
    }
    for ranks in sequences(3, rules) {
        let reqs: Vec<(u8, usize)> = ranks.iter().map(|&r| (r, 2)).collect();
        push(h.fill(&reqs, None));
    }
    for ranks in sequences(2, rules) {
        let reqs: Vec<(u8, usize)> = ranks.iter().map(|&r| (r, 3)).collect();
        push(h.fill(&reqs, None));
    }

    // 三带二不拆炸弹（用户要求）：例如有 3333、999、AA 时出 999AA，不出 99933；
    // 只有 3333、999、K 时也不出 99933：反正要用掉这几张 3，直接炸更稳，剩下的牌也更好。
    // 拆炸弹指用了 4 张及以上同点数里的一部分，或四个王里的一部分
    let joker_bomb = h.own_len(SMALL_JOKER) == 2 && h.own_len(BIG_JOKER) == 2;
    let splits_bomb = |p: &Pattern| -> bool {
        p.ty == PatternType::FullHouse
            && p.cards.iter().any(|c| {
                !is_wildcard(c, level, rules) && if c.rank >= SMALL_JOKER { joker_bomb } else { h.own_len(c.rank) >= 4 }
            })
    };

    // 按 (牌型, 大小, 张数) 去重：保留第一次出现的位置，逢人配更少的替换进来
    let mut best: Vec<Pattern> = Vec::with_capacity(128);
    let mut index: std::collections::HashMap<(PatternType, i32, usize), usize> = std::collections::HashMap::with_capacity(128);
    for set in &candidates {
        for p in identify(set, level, rules) {
            if splits_bomb(&p) {
                continue;
            }
            let key = (p.ty, p.rank, p.length);
            match index.get(&key) {
                None => {
                    index.insert(key, best.len());
                    best.push(p);
                }
                Some(&i) => {
                    if wild_count(&p, level, rules) < wild_count(&best[i], level, rules) {
                        best[i] = p;
                    }
                }
            }
        }
    }
    sort_patterns(&mut best, rules);
    best
}

/// 手牌里所有能压过桌上牌的出法
pub fn find_beating_plays(hand: &[Card], table: Option<&Pattern>, level: i32, rules: &RuleConfig) -> Vec<Pattern> {
    let mut plays = enumerate_plays(hand, level, rules);
    plays.retain(|p| can_beat(p, table, rules));
    plays
}
