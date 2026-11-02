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

#[test]
fn action_space_covers_enumerate_plays_and_is_legal() {
    use guandan_rs::nn::actions::{all_plays, key_of_move};
    let rules = RuleConfig::default();
    for seed in 0..300u32 {
        let mut rng = Rng::new(seed);
        let level = 2 + rng.below(13) as i32;
        let hands = deal(&mut rng);
        let hand = &hands[0][..1 + rng.below(27)];
        let actions = all_plays(hand, level, &rules);
        // 规则引擎列出的每种出法，动作空间里都有同样的键
        for p in enumerate_plays(hand, level, &rules) {
            let ids: Vec<u8> = p.cards.iter().map(|c| c.id).collect();
            let k = key_of_move(&ids, p.ty, p.rank, hand, level, &rules);
            assert!(actions.iter().any(|a| a.key() == Some(k)), "缺少 {:?}", k);
        }
        // 每个动作都真能出：牌都在手里、不重复，并且就是声称的牌型和大小
        for a in &actions {
            let p = a.pattern.as_ref().unwrap();
            assert!(a.cards.iter().all(|c| hand.contains(c)));
            assert!(identify(&a.cards, level, &rules).iter().any(|q| q.ty == p.ty && q.rank == p.rank));
        }
    }
}

#[test]
fn plays_in_order_marks_leads_like_the_real_round() {
    use guandan_rs::ai::strategy::{decide_move, decide_return, decide_tribute, Difficulty, DEFAULT_BOT_PARAMS};
    use guandan_rs::bot::BotMove;
    use guandan_rs::botgames::setup_of;
    use guandan_rs::flow::{create_round, Phase};
    use guandan_rs::nn::features::plays_in_order;
    let rules = RuleConfig::default();
    for seed in 0..200u32 {
        let setup = setup_of(seed);
        let mut round = create_round(setup.level, setup.hands, setup.leader, setup.tribute.as_ref(), &rules);
        let mut leads = Vec::new();
        let mut steps = 0;
        while round.phase != Phase::Over && steps < 5000 {
            steps += 1;
            match round.phase {
                Phase::Tributing => {
                    let s = round.pending_tributes[0];
                    let c = decide_tribute(&round.hands[s as usize], round.level, &rules, Difficulty::Normal);
                    round.pay_tribute(s, c.id, &rules).unwrap();
                }
                Phase::Returning => {
                    let s = round.pending_returns[0].from;
                    let c = decide_return(&round.hands[s as usize], round.level, &rules, Difficulty::Normal);
                    round.return_tribute(s, c.id, &rules).unwrap();
                }
                _ => {
                    let s = round.turn;
                    let d = decide_move(&round, s, &rules, Difficulty::Normal, &DEFAULT_BOT_PARAMS);
                    match &d.mv {
                        BotMove::Pass => round.pass_turn(s).unwrap(),
                        BotMove::Play { card_ids, ty, rank } => {
                            leads.push(round.table.is_none());
                            round.play_cards(s, card_ids, &rules, Some((*ty, *rank))).unwrap()
                        }
                    }
                }
            }
        }
        let got: Vec<bool> = plays_in_order(&round.history).iter().map(|x| x.2).collect();
        assert_eq!(got, leads, "种子 {seed}");
    }
}
