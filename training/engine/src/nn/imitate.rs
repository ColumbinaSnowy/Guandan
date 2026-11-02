//! 模仿学习的数据：困难机器人（旧进化版）打牌，记下每一步的「可见状态、候选动作、它选了哪个」。
//! 边打边生成，不存盘：每批给一串种子，每个种子打一局（开局条件和复式对局一样，见 botgames::setup_of）。

use rayon::prelude::*;

use super::actions::*;
use super::features::*;
use crate::ai::strategy::*;
use crate::bot::BotMove;
use crate::botgames::{setup_of, Policy};
use crate::cards::*;
use crate::flow::*;
use crate::round::MatchState;
use crate::rules::RuleConfig;

/// 一批决策：第 i 个决策的候选动作是 actions 里 offsets[i]..offsets[i+1] 这几行，labels[i] 是机器人选的那个（相对下标）
#[derive(Default)]
pub struct Batch {
    pub states: Vec<f32>,
    pub actions: Vec<f32>,
    pub offsets: Vec<u32>,
    pub labels: Vec<u32>,
    /// 机器人的选择不在候选里（应为 0 或极少）
    pub misses: u64,
    /// 只有一个候选、不用学的决策
    pub forced: u64,
}

impl Batch {
    fn push(&mut self, round: &RoundState, seat: Seat, m: &MatchState, rules: &RuleConfig, cands: &[Action], label: usize) {
        if self.offsets.is_empty() {
            self.offsets.push(0);
        }
        state_features(round, seat, m, rules, &mut self.states);
        let hand = &round.hands[seat as usize];
        let ctx = context(hand, round.level, rules);
        for a in cands {
            action_features(a, hand, &ctx, round.level, rules, &mut self.actions);
        }
        let last = *self.offsets.last().unwrap();
        self.offsets.push(last + cands.len() as u32);
        self.labels.push(label as u32);
    }

    fn append(&mut self, mut b: Batch) {
        if b.labels.is_empty() {
            self.misses += b.misses;
            self.forced += b.forced;
            return;
        }
        if self.offsets.is_empty() {
            self.offsets.push(0);
        }
        let base = *self.offsets.last().unwrap();
        self.states.append(&mut b.states);
        self.actions.append(&mut b.actions);
        self.offsets.extend(b.offsets[1..].iter().map(|x| x + base));
        self.labels.append(&mut b.labels);
        self.misses += b.misses;
        self.forced += b.forced;
    }
}

/// 开局时双方打到几：本局打的是 0 队的级，对方的级由种子决定（只影响特征）
pub fn match_of(seed: u32, level: i32) -> MatchState {
    let other = 2 + (seed.wrapping_mul(0x9e37_79b1) >> 28) as i32 % 13;
    MatchState { levels: [level, other], declarer: Some(0), ace_failures: [0, 0], winner: None }
}

/// 每个种子的阵容：一半四人都是困难；另一半一队困难一队普通（让局面更多样），只记困难座位的决策
fn lineup_of(seed: u32) -> [Policy; 4] {
    let hard = Policy { difficulty: Difficulty::Hard, params: HARD_BOT_PARAMS };
    let normal = Policy { difficulty: Difficulty::Normal, params: DEFAULT_BOT_PARAMS };
    match seed % 4 {
        0 => [hard, normal, hard, normal],
        1 => [normal, hard, normal, hard],
        _ => [hard; 4],
    }
}

fn label_of(cands: &[Action], d: &BotMove, hand: &[Card], level: i32, rules: &RuleConfig) -> Option<usize> {
    match d {
        BotMove::Pass => cands.iter().position(|a| a.kind == ActKind::Pass),
        BotMove::Play { card_ids, ty, rank } => {
            let k = key_of_move(card_ids, *ty, *rank, hand, level, rules);
            cands.iter().position(|a| a.key() == Some(k))
        }
    }
}

fn play_one(seed: u32) -> Batch {
    let rules = RuleConfig::default();
    let setup = setup_of(seed);
    let m = match_of(seed, setup.level);
    let pol = lineup_of(seed);
    let mut round = create_round(setup.level, setup.hands, setup.leader, setup.tribute.as_ref(), &rules);
    let mut b = Batch::default();
    let mut steps = 0;
    while round.phase != Phase::Over && steps < 10_000 {
        steps += 1;
        let seat = match round.phase {
            Phase::Tributing => round.pending_tributes[0],
            Phase::Returning => round.pending_returns[0].from,
            _ => round.turn,
        };
        let p = pol[seat as usize];
        let record = p.difficulty == Difficulty::Hard;
        let hand = round.hands[seat as usize].clone();
        match round.phase {
            Phase::Tributing => {
                let card = decide_tribute(&hand, round.level, &rules, p.difficulty);
                if record {
                    let cands = tribute_actions(&hand, round.level, &rules);
                    record_choice(&mut b, &round, seat, &m, &rules, &cands, cands.iter().position(|a| a.cards[0].id == card.id));
                }
                round.pay_tribute(seat, card.id, &rules).expect("进贡");
            }
            Phase::Returning => {
                let card = decide_return(&hand, round.level, &rules, p.difficulty);
                if record {
                    let cands = return_actions(&hand, round.level, &rules);
                    record_choice(&mut b, &round, seat, &m, &rules, &cands, cands.iter().position(|a| a.cards[0].id == card.id));
                }
                round.return_tribute(seat, card.id, &rules).expect("还贡");
            }
            _ => {
                let d = decide_move(&round, seat, &rules, p.difficulty, &p.params);
                if record {
                    let cands = play_actions(&hand, round.table.as_ref().map(|t| &t.pattern), round.level, &rules);
                    let label = label_of(&cands, &d.mv, &hand, round.level, &rules);
                    record_choice(&mut b, &round, seat, &m, &rules, &cands, label);
                }
                let res = match &d.mv {
                    BotMove::Pass => round.pass_turn(seat),
                    BotMove::Play { card_ids, ty, rank } => round.play_cards(seat, card_ids, &rules, Some((*ty, *rank))),
                };
                res.expect("机器人的出牌应当合规");
            }
        }
    }
    b
}

fn record_choice(b: &mut Batch, round: &RoundState, seat: Seat, m: &MatchState, rules: &RuleConfig, cands: &[Action], label: Option<usize>) {
    match label {
        None => b.misses += 1,
        Some(_) if cands.len() < 2 => b.forced += 1,
        Some(i) => b.push(round, seat, m, rules, cands, i),
    }
}

/// 一批种子，每个种子打一局；多线程，结果按种子顺序拼起来（同样的种子总是同样的数据）
pub fn generate(seeds: &[u32], pool: &rayon::ThreadPool) -> Batch {
    let parts: Vec<Batch> = pool.install(|| seeds.par_iter().map(|&s| play_one(s)).collect());
    let mut out = Batch::default();
    for p in parts {
        out.append(p);
    }
    out
}
