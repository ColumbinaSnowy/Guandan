//! 整场比赛驱动：随机合法动作（夹杂非法操作）或简单机器人。
//! 逐行照抄 training/parity/games.ts，包括每次用几个随机数；一致性测试和测速都用它。

use crate::bot::{bot_view_of, choose_bot_return, easy_decision, BotMove};
use crate::canon::*;
use crate::cards::*;
use crate::flow::*;
use crate::patterns::{PatternType, PATTERN_TYPES};
use crate::round::{current_level, new_match, settle_round, RoundSettlement};
use crate::rules::RuleConfig;
use crate::search::find_beating_plays;
use crate::tribute::{return_candidates, tribute_candidates};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GameMode {
    /// 随机合法动作，夹杂非法操作（一致性测试用）
    Random,
    /// 只走随机合法动作（测速用）
    RandomLegal,
    Easy,
}

/// 第 i 场比赛的种子、规则编号和打法（和 games.ts 的 gameCase 同一个公式）
pub fn game_case(base: u32, i: u32, rules_count: usize) -> (u32, usize, GameMode) {
    let seed = (i + 1).wrapping_mul(2654435761) ^ base;
    let rules_index = if i % 2 == 0 { 0 } else { 1 + ((i >> 1) as usize % (rules_count - 1)) };
    (seed, rules_index, if i % 4 == 3 { GameMode::Easy } else { GameMode::Random })
}

pub const MAX_ROUNDS: usize = 12;
const ILLEGAL_RATE: f64 = 0.05;
const MAX_STEPS: usize = 5000;

#[derive(Default, Clone, Copy, Debug)]
pub struct GameStats {
    pub rounds: u64,
    pub steps: u64,
}

/// 摘要输出；测速时为 None，什么都不生成
pub type Emit<'a> = Option<&'a mut dyn FnMut(String)>;

macro_rules! emit {
    ($e:expr, $($arg:tt)*) => {
        if let Some(f) = $e.as_mut() { f(format!($($arg)*)); }
    };
}

fn random_subset(state: &RoundState, seat: Seat, rng: &mut Rng) -> Vec<u8> {
    let mut hand: Vec<u8> = state.hands[seat as usize].iter().map(|c| c.id).collect();
    let k = 1 + rng.below(5.min(hand.len().max(1)));
    let n = k.min(hand.len());
    for i in 0..n {
        let j = i + rng.below(hand.len() - i);
        hand.swap(i, j);
    }
    hand.truncate(n);
    hand
}

fn random_card_id(state: &RoundState, seat: Seat, rng: &mut Rng) -> u8 {
    let hand = &state.hands[seat as usize];
    if hand.is_empty() {
        202
    } else {
        hand[rng.below(hand.len())].id
    }
}

/// 一次（多半）不合规的操作；碰巧合规就照常执行。返回 (摘要, 是否成功)
fn illegal(state: &mut RoundState, rng: &mut Rng, rules: &RuleConfig) -> (String, bool) {
    let kind = rng.below(8);
    let seat = rng.below(4) as Seat;
    let mut trial = state.clone();
    let result = match kind {
        0 => {
            let cards = random_subset(state, seat, rng);
            trial.play_cards(seat, &cards, rules, None)
        }
        1 => trial.pass_turn(seat),
        2 => {
            let other = ((seat as usize + 1 + rng.below(3)) % 4) as usize;
            let id = state.hands[other].first().map_or(200, |c| c.id);
            trial.play_cards(seat, &[id], rules, None)
        }
        3 => {
            let id = state.hands[seat as usize].first().map_or(201, |c| c.id);
            trial.play_cards(seat, &[id, id], rules, None)
        }
        4 => trial.play_cards(seat, &[], rules, None),
        5 => {
            let id = random_card_id(state, seat, rng);
            trial.pay_tribute(seat, id, rules)
        }
        6 => {
            let id = random_card_id(state, seat, rng);
            trial.return_tribute(seat, id, rules)
        }
        _ => {
            let cards = random_subset(state, seat, rng);
            let ty = PATTERN_TYPES[rng.below(PATTERN_TYPES.len())];
            let rank = 2 + rng.below(16) as i32;
            trial.play_cards(seat, &cards, rules, Some((ty, rank)))
        }
    };
    match result {
        Ok(()) => {
            *state = trial;
            (format!("{}|{}|ok", kind, seat), true)
        }
        Err(e) => (format!("{}|{}|{}", kind, seat, game_error(&e)), false),
    }
}

/// 打一场比赛（最多 MAX_ROUNDS 局）。出错时返回的文字已经是标准格式（「!类名:消息」）
pub fn run_match(seed: u32, rules: &RuleConfig, mode: GameMode, mut emit: Emit, stats: &mut GameStats) -> Result<(), String> {
    let mut rng = Rng::new(seed);
    let mut m = new_match(rules);
    let mut prev: Option<RoundSettlement> = None;

    for r in 0..MAX_ROUNDS {
        let level = current_level(&m);
        let leader = match &prev {
            Some(p) => p.tribute.leader,
            None => rng.below(4) as Seat,
        };
        let hands = deal(&mut rng);
        let mut state = create_round(level, hands, leader, prev.as_ref().map(|p| &p.tribute), rules);
        emit!(emit, "R|{}|{}|{}|{}", r, level, leader, round_state(&state));

        let mut step = 0;
        while state.phase != Phase::Over {
            if step >= MAX_STEPS {
                return Err(plain_error(&format!("一局走了 {} 步还没结束", MAX_STEPS)));
            }
            step += 1;
            stats.steps += 1;
            if mode == GameMode::Random && rng.next() < ILLEGAL_RATE {
                let (text, ok) = illegal(&mut state, &mut rng, rules);
                emit!(emit, "X|{}", text);
                if ok {
                    emit!(emit, "S|{}", round_state(&state));
                }
                continue;
            }
            let applied = match state.phase {
                Phase::Tributing => {
                    let seat = if mode == GameMode::Easy {
                        state.pending_tributes[0]
                    } else {
                        state.pending_tributes[rng.below(state.pending_tributes.len())]
                    };
                    let cands = tribute_candidates(&state.hands[seat as usize], state.level, rules);
                    let card = if mode == GameMode::Easy { cands[0] } else { cands[rng.below(cands.len())] };
                    emit!(emit, "T|{}|{}", seat, ids(&cands));
                    state.pay_tribute(seat, card.id, rules)
                }
                Phase::Returning => {
                    let p = if mode == GameMode::Easy {
                        state.pending_returns[0]
                    } else {
                        state.pending_returns[rng.below(state.pending_returns.len())]
                    };
                    let hand = &state.hands[p.from as usize];
                    let card = if mode == GameMode::Easy {
                        let c = choose_bot_return(hand, state.level, rules);
                        emit!(emit, "B|{}|{}", p.from, c.id);
                        c
                    } else {
                        let cands = return_candidates(hand, state.level, rules);
                        let c = cands[rng.below(cands.len())];
                        emit!(emit, "B|{}|{}", p.from, ids(&cands));
                        c
                    };
                    state.return_tribute(p.from, card.id, rules)
                }
                _ => {
                    let seat = state.turn;
                    if mode == GameMode::Easy {
                        let d = easy_decision(&bot_view_of(&state, seat, rules));
                        match d.mv {
                            BotMove::Pass => {
                                emit!(emit, "E|{}|pass|{}", seat, d.reason);
                                state.pass_turn(seat)
                            }
                            BotMove::Play { card_ids, ty, rank } => {
                                let list: Vec<String> = card_ids.iter().map(|x| x.to_string()).collect();
                                emit!(emit, "E|{}|{},{},{}|{}", seat, list.join("."), ty.name(), rank, d.reason);
                                state.play_cards(seat, &card_ids, rules, Some((ty, rank)))
                            }
                        }
                    } else {
                        let plays = find_beating_plays(
                            &state.hands[seat as usize],
                            state.table.as_ref().map(|t| &t.pattern),
                            state.level,
                            rules,
                        );
                        let i = rng.below(plays.len() + if state.table.is_some() { 1 } else { 0 });
                        emit!(emit, "L|{}|{}|{}", seat, i, pats(&plays));
                        if i == plays.len() {
                            state.pass_turn(seat)
                        } else {
                            let p = &plays[i];
                            let choice: Option<(PatternType, i32)> = if rng.next() < 0.8 { Some((p.ty, p.rank)) } else { None };
                            let card_ids: Vec<u8> = p.cards.iter().map(|c| c.id).collect();
                            let res = state.play_cards(seat, &card_ids, rules, choice);
                            if choice.is_none() {
                                emit!(emit, "N|{}", pat(p));
                            }
                            res
                        }
                    }
                }
            };
            applied.map_err(|e| game_error(&e))?;
            emit!(emit, "S|{}", round_state(&state));
        }

        stats.rounds += 1;
        let order: Vec<i32> = state.finish_order.iter().map(|&s| s as i32).collect();
        let settled = settle_round(&m, &order, rules).map_err(|e| plain_error(&e))?;
        emit!(emit, "M|{}", settlement(&settled));
        if settled.game_over {
            return Ok(());
        }
        m = settled.state.clone();
        prev = Some(settled);
    }
    Ok(())
}
