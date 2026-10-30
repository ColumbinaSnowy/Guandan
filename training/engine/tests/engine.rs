//! cargo test：几条基本规则和随机数的对照。完整的一致性测试是 npm run parity（和 TypeScript 逐条比较）。

use guandan_rs::cards::*;
use guandan_rs::games::{run_match, GameMode, GameStats};
use guandan_rs::patterns::{identify, PatternType};
use guandan_rs::rules::RuleConfig;
use guandan_rs::search::enumerate_plays;

/// 按点数和花色从整副牌里取（第 copy 副）
fn card(suit: u8, rank: u8, copy: u8) -> Card {
    create_deck().into_iter().filter(|c| c.suit == suit && c.rank == rank).nth(copy as usize).unwrap()
}

#[test]
fn rng_matches_typescript() {
    // TypeScript：createRng(42) 的前三个数
    let mut r = Rng::new(42);
    assert_eq!(r.next(), 0.6011037519201636);
    assert_eq!(r.next(), 0.44829055899754167);
    assert_eq!(r.next(), 0.8524657934904099);
    // deal(createRng(1))[0] 的前 6 张
    let hands = deal(&mut Rng::new(1));
    let first: Vec<u8> = hands[0][..6].iter().map(|c| c.id).collect();
    assert_eq!(first, vec![11, 46, 75, 81, 60, 30]);
}

#[test]
fn deck_ids() {
    let deck = create_deck();
    assert_eq!(deck.len(), 108);
    for (i, c) in deck.iter().enumerate() {
        assert_eq!(c.id as usize, i);
        assert_eq!(card_by_id(c.id), *c);
    }
}

#[test]
fn triple_plus_pair_of_same_rank_is_bomb() {
    let rules = RuleConfig::default();
    let cards: Vec<Card> = (0..2).flat_map(|copy| [card(S, 9, copy), card(C, 9, copy)]).chain([card(D, 9, 0)]).collect();
    let ps = identify(&cards, 2, &rules);
    assert_eq!(ps.len(), 1);
    assert_eq!(ps[0].ty, PatternType::Bomb);
    assert_eq!(ps[0].length, 5);
}

#[test]
fn wildcard_makes_straight_flush() {
    let rules = RuleConfig::default();
    // 打 5：红桃 5 是逢人配，♠3 ♠4 ♠6 ♠7 + 红桃 5 → 同花顺（逢人配当 ♠5）
    let cards = vec![card(S, 3, 0), card(S, 4, 0), card(S, 6, 0), card(S, 7, 0), card(H, 5, 0)];
    let ps = identify(&cards, 5, &rules);
    assert_eq!(ps[0].ty, PatternType::StraightFlush);
    assert_eq!(ps[0].rank, 7);
    assert_eq!(ps[0].substitutions.len(), 1);
    assert_eq!(ps[0].substitutions[0].suit, S);
}

#[test]
fn enumerate_finds_joker_bomb() {
    let rules = RuleConfig::default();
    let hand: Vec<Card> = create_deck().into_iter().filter(|c| c.suit == JOKER).collect();
    let plays = enumerate_plays(&hand, 2, &rules);
    assert_eq!(plays[0].ty, PatternType::JokerBomb);
}

#[test]
fn matches_finish_and_are_deterministic() {
    let rules = RuleConfig::default();
    for mode in [GameMode::Random, GameMode::RandomLegal, GameMode::Easy] {
        for seed in 0..20 {
            let mut a = Vec::new();
            let mut b = Vec::new();
            let mut sa = GameStats::default();
            let mut sb = GameStats::default();
            run_match(seed, &rules, mode, Some(&mut |l: String| a.push(l)), &mut sa).unwrap();
            run_match(seed, &rules, mode, Some(&mut |l: String| b.push(l)), &mut sb).unwrap();
            assert_eq!(a, b);
            assert!(sa.rounds > 0);
        }
    }
}
