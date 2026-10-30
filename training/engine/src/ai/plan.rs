//! 手牌规划：把手牌拆成手数最少的组合。对应 src/game/ai/plan.ts，逐步一致。

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use crate::cards::*;
use crate::patterns::{identify, Pattern, PatternType};
use crate::rules::RuleConfig;

#[derive(Clone, Debug)]
pub struct HandPlan {
    pub patterns: Vec<Pattern>,
    pub hands: usize,
}

/// 规划里的一组：用到的自然牌点数（可重复）+ 用了几张红桃级牌
#[derive(Clone, Debug)]
struct Spec {
    ty: PatternType,
    ranks: Vec<u8>,
    wilds: usize,
    suit: Option<u8>,
}

struct SearchResult {
    hands: usize,
    singles: usize,
    specs: Rc<Vec<Spec>>,
}

struct SeqSpec {
    ty: PatternType,
    ranks: Vec<u8>,
    need: u8,
}

pub fn is_structure(ty: PatternType) -> bool {
    matches!(ty, PatternType::Bomb | PatternType::StraightFlush | PatternType::JokerBomb | PatternType::Straight)
}

fn sequence_specs(ace_low: bool) -> Vec<SeqSpec> {
    let mut out = Vec::new();
    for (ty, len, need) in [(PatternType::Straight, 5u8, 1u8), (PatternType::Tube, 3, 2), (PatternType::Plate, 2, 3)] {
        let mut start: u8 = if ace_low { 1 } else { 2 };
        while start + len - 1 <= ACE {
            out.push(SeqSpec { ty, need, ranks: (0..len).map(|i| if start + i == 1 { ACE } else { start + i }).collect() });
            start += 1;
        }
    }
    out
}

fn hands_of(singles: usize, pairs: usize, triples: usize, carriers: usize) -> usize {
    triples + pairs + singles - triples.min(carriers)
}

type Counts = [u8; 18];

/// 不用连牌时的拆法：单张、对子、三张（带对子），红桃级牌补到最省手数的地方
fn baseline(c: &Counts, w: usize, level: i32) -> SearchResult {
    let by_value = |a: &u8, b: &u8| rank_value(*a, level).cmp(&rank_value(*b, level));
    let mut singles: Vec<u8> = Vec::new();
    let mut pairs: Vec<u8> = Vec::new();
    let mut triples: Vec<u8> = Vec::new();
    for r in 2..=BIG_JOKER {
        match c[r as usize] {
            1 => singles.push(r),
            2 => pairs.push(r),
            3 => triples.push(r),
            _ => {}
        }
    }
    singles.sort_by(by_value);
    pairs.sort_by(by_value);
    triples.sort_by(by_value);
    let mut wild_on = [0usize; 18];
    let mut wilds = w;
    let is_carrier = |r: u8| r < SMALL_JOKER;
    while wilds > 0 {
        let carriers = pairs.iter().filter(|&&r| is_carrier(r)).count();
        let now = hands_of(singles.len(), pairs.len(), triples.len(), carriers);
        // 和最小的单张配成对子
        if let Some(si) = singles.iter().position(|&r| r < SMALL_JOKER) {
            let r = singles.remove(si);
            pairs.push(r);
            pairs.sort_by(by_value);
            wild_on[r as usize] = 1;
            wilds -= 1;
            continue;
        }
        // 把对子补成三张，能少一手才补
        if let Some(pi) = pairs.iter().position(|&r| is_carrier(r) && wild_on[r as usize] == 0) {
            if carriers >= 1 && hands_of(singles.len(), pairs.len() - 1, triples.len() + 1, carriers - 1) < now {
                let r = pairs.remove(pi);
                triples.push(r);
                triples.sort_by(by_value);
                wild_on[r as usize] = 1;
                wilds -= 1;
                continue;
            }
        }
        break;
    }

    let mut specs: Vec<Spec> = Vec::new();
    let natural = |r: u8, total: usize| -> (Vec<u8>, usize) {
        let used = wild_on[r as usize];
        (vec![r; total - used], used)
    };
    // 三张带最小的对子（王对子不拿来带）
    let carriers: Vec<u8> = pairs.iter().copied().filter(|&r| is_carrier(r)).collect();
    let fh = triples.len().min(carriers.len());
    let used_pairs = &carriers[..fh];
    for (i, &t) in triples.iter().enumerate() {
        let (tri, tw) = natural(t, 3);
        if i < fh {
            let (p, pw) = natural(carriers[i], 2);
            let mut ranks = tri;
            ranks.extend(p);
            specs.push(Spec { ty: PatternType::FullHouse, ranks, wilds: tw + pw, suit: None });
        } else {
            specs.push(Spec { ty: PatternType::Triple, ranks: tri, wilds: tw, suit: None });
        }
    }
    for &p in &pairs {
        if !used_pairs.contains(&p) {
            let (ranks, pw) = natural(p, 2);
            specs.push(Spec { ty: PatternType::Pair, ranks, wilds: pw, suit: None });
        }
    }
    for &s in &singles {
        specs.push(Spec { ty: PatternType::Single, ranks: vec![s], wilds: 0, suit: None });
    }
    if wilds == 2 {
        specs.push(Spec { ty: PatternType::Pair, ranks: vec![], wilds: 2, suit: None });
    } else if wilds == 1 {
        specs.push(Spec { ty: PatternType::Single, ranks: vec![], wilds: 1, suit: None });
    }
    let singles = specs.iter().filter(|s| s.ty == PatternType::Single).count();
    SearchResult { hands: specs.len(), singles, specs: Rc::new(specs) }
}

type Memo = HashMap<(Counts, usize, usize), Rc<SearchResult>>;

fn search(c: &Counts, w: usize, from: usize, seqs: &[SeqSpec], level: i32, memo: &mut Memo) -> Rc<SearchResult> {
    let key = (*c, w, from);
    if let Some(hit) = memo.get(&key) {
        return hit.clone();
    }
    let mut best = Rc::new(baseline(c, w, level));
    for i in from..seqs.len() {
        let s = &seqs[i];
        let mut missing = 0usize;
        for &r in &s.ranks {
            missing += s.need.saturating_sub(c[r as usize]) as usize;
        }
        if missing > w || missing >= s.ranks.len() {
            continue;
        }
        let mut ranks = Vec::with_capacity(s.ranks.len() * s.need as usize);
        let mut next = *c;
        for &r in &s.ranks {
            let take = c[r as usize].min(s.need);
            next[r as usize] -= take;
            for _ in 0..take {
                ranks.push(r);
            }
        }
        let sub = search(&next, w - missing, i, seqs, level, memo);
        if sub.hands + 1 < best.hands || (sub.hands + 1 == best.hands && sub.singles < best.singles) {
            let mut specs = Vec::with_capacity(sub.specs.len() + 1);
            specs.push(Spec { ty: s.ty, ranks, wilds: missing, suit: None });
            specs.extend(sub.specs.iter().cloned());
            best = Rc::new(SearchResult { hands: sub.hands + 1, singles: sub.singles, specs: Rc::new(specs) });
        }
    }
    memo.insert(key, best.clone());
    best
}

/// 手里能组成的同花顺（可以用红桃级牌补一张缺的）
fn straight_flush_options(naturals: &[Card], wilds: usize, rules: &RuleConfig) -> Vec<Spec> {
    let mut out = Vec::new();
    for &suit in &SUITS {
        let mut has = [false; 15];
        for c in naturals.iter().filter(|c| c.suit == suit) {
            has[c.rank as usize] = true;
        }
        let size = has.iter().filter(|&&x| x).count();
        if size + wilds < 5 {
            continue;
        }
        let mut start: u8 = if rules.ace_low_in_sequences { 1 } else { 2 };
        while start + 4 <= ACE {
            let ranks: Vec<u8> = (0..5).map(|i| if start + i == 1 { ACE } else { start + i }).collect();
            let present: Vec<u8> = ranks.iter().copied().filter(|&r| has[r as usize]).collect();
            let missing = 5 - present.len();
            if missing <= wilds && missing <= 1 {
                out.push(Spec { ty: PatternType::StraightFlush, ranks: present, wilds: missing, suit: Some(suit) });
            }
            start += 1;
        }
    }
    out
}

/// 按规划把具体的牌分到每一手里
fn materialize(specs: &[Spec], naturals: &[Card], wild_cards: &[Card], level: i32, rules: &RuleConfig) -> Vec<Pattern> {
    let mut pool: [Vec<Card>; 18] = Default::default();
    for c in naturals {
        pool[c.rank as usize].push(*c);
    }
    let mut wilds: Vec<Card> = wild_cards.to_vec();
    let mut ordered: Vec<&Spec> = specs.iter().collect();
    // 同花顺先拿指定花色的牌（稳定排序）
    ordered.sort_by_key(|s| if s.suit.is_some() { 0 } else { 1 });
    let mut out = Vec::new();
    for spec in ordered {
        let mut cards: Vec<Card> = Vec::new();
        for &r in &spec.ranks {
            let list = &mut pool[r as usize];
            let i = match spec.suit {
                Some(s) => list.iter().position(|c| c.suit == s),
                None => Some(0),
            };
            if let Some(i) = i {
                if i < list.len() {
                    cards.push(list.remove(i));
                }
            }
        }
        let n = spec.wilds.min(wilds.len());
        cards.extend(wilds.drain(..n));
        let mut options = identify(&cards, level, rules);
        let pos = options.iter().position(|p| p.ty == spec.ty).or(if options.is_empty() { None } else { Some(0) });
        match pos {
            Some(i) => out.push(options.swap_remove(i)),
            None => {
                for c in &cards {
                    out.push(identify(std::slice::from_ref(c), level, rules).swap_remove(0));
                }
            }
        }
    }
    out
}

fn compute(hand: &[Card], level: i32, rules: &RuleConfig) -> HandPlan {
    let wild_cards: Vec<Card> = hand.iter().copied().filter(|c| is_wildcard(c, level, rules)).collect();
    let naturals: Vec<Card> = hand.iter().copied().filter(|c| !is_wildcard(c, level, rules)).collect();
    let mut counts: Counts = [0; 18];
    for c in &naturals {
        counts[c.rank as usize] += 1;
    }
    let mut fixed: Vec<Spec> = Vec::new();
    if counts[SMALL_JOKER as usize] == 2 && counts[BIG_JOKER as usize] == 2 {
        fixed.push(Spec {
            ty: PatternType::JokerBomb,
            ranks: vec![SMALL_JOKER, SMALL_JOKER, BIG_JOKER, BIG_JOKER],
            wilds: 0,
            suit: None,
        });
        counts[SMALL_JOKER as usize] = 0;
        counts[BIG_JOKER as usize] = 0;
    }

    let seqs = SEQS.with(|s| s.clone());
    let seqs = if rules.ace_low_in_sequences { &seqs.0 } else { &seqs.1 };
    let mut best: Option<(usize, usize, Vec<Spec>)> = None;
    let mut sfs: Vec<Option<Spec>> = vec![None];
    sfs.extend(straight_flush_options(&naturals, wild_cards.len(), rules).into_iter().map(Some));
    for sf in sfs {
        let mut c = counts;
        let mut w = wild_cards.len();
        let mut specs = fixed.clone();
        if let Some(sf) = sf {
            for &r in &sf.ranks {
                c[r as usize] -= 1;
            }
            w -= sf.wilds;
            specs.push(sf);
        }
        for r in 2..=ACE {
            if c[r as usize] >= 4 {
                specs.push(Spec { ty: PatternType::Bomb, ranks: vec![r; c[r as usize] as usize], wilds: 0, suit: None });
                c[r as usize] = 0;
            }
        }
        let mut memo = Memo::new();
        let res = search(&c, w, 0, seqs, level, &mut memo);
        let hands = specs.len() + res.hands;
        specs.extend(res.specs.iter().cloned());
        let replace = match &best {
            None => true,
            Some((bh, bs, _)) => hands < *bh || (hands == *bh && res.singles < *bs),
        };
        if replace {
            best = Some((hands, res.singles, specs));
        }
    }
    let patterns = materialize(&best.unwrap().2, &naturals, &wild_cards, level, rules);
    let hands = patterns.len();
    HandPlan { patterns, hands }
}

thread_local! {
    static SEQS: Rc<(Vec<SeqSpec>, Vec<SeqSpec>)> = Rc::new((sequence_specs(true), sequence_specs(false)));
    static CACHE: RefCell<HashMap<(i32, u32, Vec<u8>), Rc<HandPlan>>> = RefCell::new(HashMap::new());
}

const CACHE_LIMIT: usize = 4000;

/// 规划手牌（按手牌顺序缓存；结果只由手牌顺序、级牌和规则决定）
pub fn plan_hand(hand: &[Card], level: i32, rules: &RuleConfig) -> Rc<HandPlan> {
    let flags = (rules.wildcards as u32)
        | (rules.ace_low_in_sequences as u32) << 1
        | (rules.full_house_joker_pair as u32) << 2
        | (rules.straight_flush_above_bomb_size as u32) << 3;
    let key = (level, flags, hand.iter().map(|c| c.id).collect::<Vec<u8>>());
    if let Some(hit) = CACHE.with(|c| c.borrow().get(&key).cloned()) {
        return hit;
    }
    let plan = Rc::new(compute(hand, level, rules));
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() >= CACHE_LIMIT {
            c.clear();
        }
        c.insert(key, plan.clone());
    });
    plan
}

/// 规划里炸弹、同花顺、顺子的个数
pub fn structure_count(plan: &HandPlan) -> usize {
    plan.patterns.iter().filter(|p| is_structure(p.ty)).count()
}

/// 规划的「实力」：炸弹类算 2，顺子算 1
pub fn structure_score(plan: &HandPlan) -> usize {
    plan.patterns
        .iter()
        .map(|p| if p.ty == PatternType::Straight { 1 } else if is_structure(p.ty) { 2 } else { 0 })
        .sum()
}
