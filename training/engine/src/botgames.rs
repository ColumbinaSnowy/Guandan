//! 普通 / 困难机器人的整场比赛（对照用）和复式对局（参数进化用）。
//! 分别对应 training/parity/bots.ts 和 training/evolve/match.ts，逐行一致。

use crate::ai::strategy::*;
use crate::bot::{next_active_seat, BotMove, BLOCK_NEXT_AT};
use crate::canon::*;
use crate::cards::*;
use crate::flow::*;
use crate::games::{Emit, GameStats};
use crate::round::{current_level, new_match, settle_round, RoundSettlement};
use crate::rules::RuleConfig;
use crate::tribute::{plan_tribute, TributePlan};

#[derive(Clone, Copy, Debug)]
pub struct Policy {
    pub difficulty: Difficulty,
    pub params: BotParams,
}

macro_rules! emit {
    ($e:expr, $($arg:tt)*) => {
        if let Some(f) = $e.as_mut() { f(format!($($arg)*)); }
    };
}

fn apply(state: &mut RoundState, seat: Seat, m: &BotMove, rules: &RuleConfig) -> Result<(), FlowError> {
    match m {
        BotMove::Pass => state.pass_turn(seat),
        BotMove::Play { card_ids, ty, rank } => state.play_cards(seat, card_ids, rules, Some((*ty, *rank))),
    }
}

fn move_text(m: &BotMove) -> String {
    match m {
        BotMove::Pass => "pass".into(),
        BotMove::Play { card_ids, ty, rank } => {
            let ids: Vec<String> = card_ids.iter().map(|x| x.to_string()).collect();
            format!("{},{},{}", ids.join("."), ty.name(), rank)
        }
    }
}

fn diff_name(d: Difficulty) -> &'static str {
    match d {
        Difficulty::Easy => "easy",
        Difficulty::Normal => "normal",
        Difficulty::Hard => "hard",
    }
}

/// 对照用的整场比赛（bots.ts 的 runBotMatch）。policy_index 只用来写摘要
pub fn run_bot_match(seed: u32, policies: &[Policy; 4], indices: &[usize; 4], mut emit: Emit, stats: &mut GameStats) -> Result<(), String> {
    let rules = RuleConfig::default();
    let mut rng = Rng::new(seed);
    let mut m = new_match(&rules);
    let mut prev: Option<RoundSettlement> = None;
    let desc: Vec<String> = (0..4).map(|s| format!("{}:{}", diff_name(policies[s].difficulty), indices[s])).collect();
    emit!(emit, "P|{}", desc.join(","));
    for r in 0..12 {
        let level = current_level(&m);
        let leader = match &prev {
            Some(p) => p.tribute.leader,
            None => rng.below(4) as Seat,
        };
        let hands = deal(&mut rng);
        let mut state = create_round(level, hands, leader, prev.as_ref().map(|p| &p.tribute), &rules);
        emit!(emit, "R|{}|{}|{}|{}", r, level, leader, round_state(&state));
        let mut step = 0;
        while state.phase != Phase::Over {
            if step >= 5000 {
                return Err(plain_error("一局走了 5000 步还没结束"));
            }
            step += 1;
            stats.steps += 1;
            match state.phase {
                Phase::Tributing => {
                    let seat = state.pending_tributes[0];
                    let card = decide_tribute(&state.hands[seat as usize], state.level, &rules, policies[seat as usize].difficulty);
                    emit!(emit, "T|{}|{}", seat, card.id);
                    state.pay_tribute(seat, card.id, &rules).map_err(|e| game_error(&e))?;
                }
                Phase::Returning => {
                    let seat = state.pending_returns[0].from;
                    let card = decide_return(&state.hands[seat as usize], state.level, &rules, policies[seat as usize].difficulty);
                    emit!(emit, "B|{}|{}", seat, card.id);
                    state.return_tribute(seat, card.id, &rules).map_err(|e| game_error(&e))?;
                }
                _ => {
                    let seat = state.turn;
                    let p = &policies[seat as usize];
                    let d = decide_move(&state, seat, &rules, p.difficulty, &p.params);
                    emit!(emit, "D|{}|{}|{}", seat, move_text(&d.mv), d.reason);
                    let mut trial = state.clone();
                    match apply(&mut trial, seat, &d.mv, &rules) {
                        Ok(()) => state = trial,
                        Err(e) => {
                            emit!(emit, "F|{}", game_error(&e));
                            let easy = decide_move(&state, seat, &rules, Difficulty::Easy, &p.params);
                            apply(&mut state, seat, &easy.mv, &rules).map_err(|e| game_error(&e))?;
                        }
                    }
                }
            }
            emit!(emit, "S|{}", round_state(&state));
        }
        stats.rounds += 1;
        let order: Vec<i32> = state.finish_order.iter().map(|&s| s as i32).collect();
        let settled = settle_round(&m, &order, &rules).map_err(|e| plain_error(&e))?;
        emit!(emit, "M|{}", settlement(&settled));
        if settled.game_over {
            return Ok(());
        }
        m = settled.state.clone();
        prev = Some(settled);
    }
    Ok(())
}

// ---------------- 复式对局 ----------------

pub struct Setup {
    pub level: i32,
    pub hands: [Vec<Card>; 4],
    pub leader: Seat,
    pub tribute: Option<TributePlan>,
}

/// 级牌 2-A 随机；一半的局带进贡（随机一个上一局的名次）
pub fn setup_of(seed: u32) -> Setup {
    let mut rng = Rng::new(seed);
    let level = 2 + rng.below(13) as i32;
    let hands = deal(&mut rng);
    let leader = rng.below(4) as Seat;
    if rng.next() < 0.5 {
        return Setup { level, hands, leader, tribute: None };
    }
    let order = shuffle(&[0i32, 1, 2, 3], &mut rng);
    let plan = plan_tribute(&order, &RuleConfig::default()).expect("名次");
    Setup { level, hands, leader: order[0] as Seat, tribute: Some(plan) }
}

pub struct RoundStats {
    pub finish_order: Vec<Seat>,
    pub errors: u32,
    pub overtakes: [u32; 4],
    pub partner_chances: [u32; 4],
    pub needless: [u32; 4],
}

/// 压队友是不是不必要的：这手出不完，下家也不是快出完的对手
pub fn is_needless_overtake(round: &RoundState, seat: Seat, card_count: usize) -> bool {
    let counts = [0, 1, 2, 3].map(|s| round.hands[s].len());
    if card_count == counts[seat as usize] {
        return false;
    }
    let next = next_active_seat(&counts, seat);
    !(team_of(next) != team_of(seat) && counts[next as usize] <= BLOCK_NEXT_AT)
}

pub fn play_round(setup: &Setup, policy_of: &dyn Fn(Seat) -> Policy) -> Result<RoundStats, String> {
    let rules = RuleConfig::default();
    let mut round = create_round(setup.level, setup.hands.clone(), setup.leader, setup.tribute.as_ref(), &rules);
    let mut st = RoundStats { finish_order: vec![], errors: 0, overtakes: [0; 4], partner_chances: [0; 4], needless: [0; 4] };
    let mut step = 0;
    while step < 10_000 && round.phase != Phase::Over {
        step += 1;
        match round.phase {
            Phase::Tributing => {
                let seat = round.pending_tributes[0];
                let card = decide_tribute(&round.hands[seat as usize], round.level, &rules, policy_of(seat).difficulty);
                round.pay_tribute(seat, card.id, &rules).map_err(|e| game_error(&e))?;
            }
            Phase::Returning => {
                let seat = round.pending_returns[0].from;
                let card = decide_return(&round.hands[seat as usize], round.level, &rules, policy_of(seat).difficulty);
                round.return_tribute(seat, card.id, &rules).map_err(|e| game_error(&e))?;
            }
            _ => {
                let seat = round.turn;
                let policy = policy_of(seat);
                let d = decide_move(&round, seat, &rules, policy.difficulty, &policy.params);
                if round.table.as_ref().is_some_and(|t| t.seat == partner_of(seat)) {
                    st.partner_chances[seat as usize] += 1;
                    if let BotMove::Play { card_ids, .. } = &d.mv {
                        st.overtakes[seat as usize] += 1;
                        if is_needless_overtake(&round, seat, card_ids.len()) {
                            st.needless[seat as usize] += 1;
                        }
                    }
                }
                let mut trial = round.clone();
                match apply(&mut trial, seat, &d.mv, &rules) {
                    Ok(()) => round = trial,
                    Err(_) => {
                        st.errors += 1;
                        let easy = decide_move(&round, seat, &rules, Difficulty::Easy, &policy.params);
                        apply(&mut round, seat, &easy.mv, &rules).map_err(|e| game_error(&e))?;
                    }
                }
            }
        }
    }
    if round.phase != Phase::Over {
        return Err(plain_error("一局打了一万步还没结束"));
    }
    st.finish_order = round.finish_order.clone();
    Ok(st)
}

/// 这一局 team 升了几级（输了为负）
pub fn team_score(order: &[Seat], team: Team) -> i32 {
    let first = order[0];
    let place = order.iter().position(|&s| s == partner_of(first)).unwrap();
    let up = RuleConfig::default().upgrade;
    let v = [up.teammate_second, up.teammate_third, up.teammate_last][place - 1];
    if team_of(first) == team {
        v
    } else {
        -v
    }
}

/// 座位 0、2 是「我方」（us[0] 坐 0 号），1、3 是对方
#[derive(Clone, Copy, Debug)]
pub struct Lineup {
    pub us: [Policy; 2],
    pub them: [Policy; 2],
}

#[derive(Clone, Copy, Debug, Default)]
pub struct DupResult {
    pub score: i64,
    pub sq: i64,
    pub pairs: i64,
    pub rounds: i64,
    pub wins: i64,
    pub doubles: i64,
    pub doubled: i64,
    pub errors: i64,
    pub overtakes: i64,
    pub partner_chances: i64,
    pub needless: i64,
}

impl DupResult {
    pub fn add(&mut self, b: &DupResult) {
        self.score += b.score;
        self.sq += b.sq;
        self.pairs += b.pairs;
        self.rounds += b.rounds;
        self.wins += b.wins;
        self.doubles += b.doubles;
        self.doubled += b.doubled;
        self.errors += b.errors;
        self.overtakes += b.overtakes;
        self.partner_chances += b.partner_chances;
        self.needless += b.needless;
    }
}

/// 同一副牌打两遍：第一遍我方坐 0、2，第二遍我方坐 1、3
pub fn play_duplicate(seed: u32, lineup: &Lineup) -> Result<DupResult, String> {
    let setup = setup_of(seed);
    let mut res = DupResult::default();
    for our_team in 0..2u8 {
        let policy_of = |seat: Seat| -> Policy {
            let slot = if seat < 2 { 0 } else { 1 };
            if team_of(seat) == our_team {
                lineup.us[slot]
            } else {
                lineup.them[slot]
            }
        };
        let r = play_round(&setup, &policy_of)?;
        let s = team_score(&r.finish_order, our_team) as i64;
        res.score += s;
        res.rounds += 1;
        if s > 0 {
            res.wins += 1;
        }
        if s == 3 {
            res.doubles += 1;
        }
        if s == -3 {
            res.doubled += 1;
        }
        res.errors += r.errors as i64;
        let cand = our_team as usize;
        res.overtakes += r.overtakes[cand] as i64;
        res.partner_chances += r.partner_chances[cand] as i64;
        res.needless += r.needless[cand] as i64;
    }
    res.pairs = 1;
    res.sq = res.score * res.score;
    Ok(res)
}

/// 一批复式对局：每项是（阵容, 种子列表），所有（阵容, 种子）一起分给 threads 个线程，按项汇总
pub fn duplicate_many(jobs: &[(Lineup, Vec<u32>)], threads: usize) -> Result<Vec<DupResult>, String> {
    use rayon::prelude::*;
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads.max(1)).build().map_err(|e| e.to_string())?;
    let tasks: Vec<(usize, u32)> = jobs.iter().enumerate().flat_map(|(j, (_, seeds))| seeds.iter().map(move |&s| (j, s))).collect();
    let results: Vec<Result<(usize, DupResult), String>> =
        pool.install(|| tasks.par_iter().map(|&(j, seed)| play_duplicate(seed, &jobs[j].0).map(|r| (j, r))).collect());
    let mut out = vec![DupResult::default(); jobs.len()];
    for r in results {
        let (j, d) = r?;
        out[j].add(&d);
    }
    Ok(out)
}
