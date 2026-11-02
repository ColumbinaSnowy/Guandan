//! 网络和规则机器人对打：很多局同时进行，规则机器人的座位由 Rust 直接出牌，
//! 轮到网络的座位时停下来，把所有在等的局的特征一起交给 Python（GPU 一次算一批），再按选择继续。

use rayon::prelude::*;

use super::actions::*;
use super::features::*;
use super::imitate::match_of;
use crate::ai::strategy::*;
use crate::bot::BotMove;
use crate::botgames::{is_needless_overtake, setup_of, Policy};
use crate::cards::*;
use crate::flow::*;
use crate::round::MatchState;
use crate::rules::RuleConfig;

#[derive(Clone, Copy, Debug)]
pub enum SeatKind {
    Bot(Policy),
    Net,
}

pub struct Game {
    pub seed: u32,
    /// 统计压队友的座位（一般是我方 0 号，也就是被测的网络本人）
    pub watch: Seat,
    pub seats: [SeatKind; 4],
    pub round: RoundState,
    m: MatchState,
    pending: Option<(Seat, Vec<Action>)>,
    pub partner_chances: u32,
    pub overtakes: u32,
    pub needless: u32,
    pub net_decisions: u32,
    pub steps: u32,
    /// 「放跑」：统计座位刚出完牌或刚过，本队还没再出牌，对手就出完了
    pub let_out: u32,
    armed: bool,
}

impl Game {
    pub fn new(seed: u32, watch: Seat, seats: [SeatKind; 4]) -> Game {
        let rules = RuleConfig::default();
        let setup = setup_of(seed);
        let m = match_of(seed, setup.level);
        let round = create_round(setup.level, setup.hands, setup.leader, setup.tribute.as_ref(), &rules);
        Game { seed, watch, seats, round, m, pending: None, partner_chances: 0, overtakes: 0, needless: 0, net_decisions: 0, steps: 0, let_out: 0, armed: false }
    }

    pub fn over(&self) -> bool {
        self.round.phase == Phase::Over
    }

    fn actor(&self) -> Seat {
        match self.round.phase {
            Phase::Tributing => self.round.pending_tributes[0],
            Phase::Returning => self.round.pending_returns[0].from,
            _ => self.round.turn,
        }
    }

    fn note_overtake(&mut self, seat: Seat, played: Option<usize>) {
        if seat != self.watch || !self.round.table.as_ref().is_some_and(|t| t.seat == partner_of(seat)) {
            return;
        }
        self.partner_chances += 1;
        if let Some(n) = played {
            self.overtakes += 1;
            if is_needless_overtake(&self.round, seat, n) {
                self.needless += 1;
            }
        }
    }

    /// 出牌阶段每一步之后调用
    fn note_let_out(&mut self, seat: Seat, played: bool) {
        if team_of(seat) == team_of(self.watch) {
            if seat == self.watch {
                self.armed = true;
            } else if played {
                self.armed = false;
            }
        } else if played && self.round.hands[seat as usize].is_empty() {
            if self.armed {
                self.let_out += 1;
            }
            self.armed = false;
        }
    }

    fn apply_action(&mut self, seat: Seat, a: &Action, rules: &RuleConfig) {
        let r = &mut self.round;
        let res = match a.kind {
            ActKind::Tribute => r.pay_tribute(seat, a.cards[0].id, rules),
            ActKind::Return => r.return_tribute(seat, a.cards[0].id, rules),
            ActKind::Pass => r.pass_turn(seat),
            ActKind::Play => {
                let p = a.pattern.as_ref().unwrap();
                let ids: Vec<u8> = a.cards.iter().map(|c| c.id).collect();
                r.play_cards(seat, &ids, rules, Some((p.ty, p.rank)))
            }
        };
        res.expect("动作空间里的动作应当合规");
    }

    /// 规则机器人一直出，直到轮到网络（而且网络有两个以上的选择）或者本局结束
    pub fn advance(&mut self) {
        let rules = RuleConfig::default();
        while !self.over() && self.pending.is_none() && self.steps < 10_000 {
            self.steps += 1;
            let seat = self.actor();
            match self.seats[seat as usize] {
                SeatKind::Bot(p) => {
                    let hand = &self.round.hands[seat as usize];
                    match self.round.phase {
                        Phase::Tributing => {
                            let c = decide_tribute(hand, self.round.level, &rules, p.difficulty);
                            self.round.pay_tribute(seat, c.id, &rules).expect("进贡");
                        }
                        Phase::Returning => {
                            let c = decide_return(hand, self.round.level, &rules, p.difficulty);
                            self.round.return_tribute(seat, c.id, &rules).expect("还贡");
                        }
                        _ => {
                            let d = decide_move(&self.round, seat, &rules, p.difficulty, &p.params);
                            let played = match &d.mv {
                                BotMove::Play { card_ids, .. } => Some(card_ids.len()),
                                BotMove::Pass => None,
                            };
                            self.note_overtake(seat, played);
                            let res = match &d.mv {
                                BotMove::Pass => self.round.pass_turn(seat),
                                BotMove::Play { card_ids, ty, rank } => self.round.play_cards(seat, card_ids, &rules, Some((*ty, *rank))),
                            };
                            res.expect("机器人的出牌应当合规");
                            self.note_let_out(seat, played.is_some());
                        }
                    }
                }
                SeatKind::Net => {
                    let hand = &self.round.hands[seat as usize];
                    let level = self.round.level;
                    let cands = match self.round.phase {
                        Phase::Tributing => tribute_actions(hand, level, &rules),
                        Phase::Returning => return_actions(hand, level, &rules),
                        _ => play_actions(hand, self.round.table.as_ref().map(|t| &t.pattern), level, &rules),
                    };
                    if cands.len() == 1 {
                        self.choose_inner(seat, &cands[0], &rules);
                    } else {
                        self.pending = Some((seat, cands));
                    }
                }
            }
        }
    }

    fn choose_inner(&mut self, seat: Seat, a: &Action, rules: &RuleConfig) {
        let playing = self.round.phase == Phase::Playing;
        if playing {
            self.note_overtake(seat, if a.kind == ActKind::Play { Some(a.cards.len()) } else { None });
        }
        self.apply_action(seat, a, rules);
        if playing {
            self.note_let_out(seat, a.kind == ActKind::Play);
        }
    }

    /// 网络选了第 index 个候选
    pub fn choose(&mut self, index: usize) {
        let rules = RuleConfig::default();
        let (seat, cands) = self.pending.take().expect("没有在等网络");
        self.net_decisions += 1;
        let a = &cands[index.min(cands.len() - 1)];
        self.choose_inner(seat, a, &rules);
    }

    pub fn write_pending(&self, states: &mut Vec<f32>, actions: &mut Vec<f32>) -> usize {
        let (seat, cands) = self.pending.as_ref().unwrap();
        let rules = RuleConfig::default();
        state_features(&self.round, *seat, &self.m, &rules, states);
        let hand = &self.round.hands[*seat as usize];
        let ctx = context(hand, self.round.level, &rules);
        for a in cands {
            action_features(a, hand, &ctx, self.round.level, &rules, actions);
        }
        cands.len()
    }

    pub fn waiting(&self) -> bool {
        self.pending.is_some()
    }

    /// 在等网络的是哪个座位
    pub fn pending_seat(&self) -> Seat {
        self.pending.as_ref().unwrap().0
    }
}

pub struct Arena {
    pub games: Vec<Game>,
    pool: rayon::ThreadPool,
}

impl Arena {
    pub fn new(games: Vec<Game>, threads: usize) -> Result<Arena, String> {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads.max(1)).build().map_err(|e| e.to_string())?;
        let mut a = Arena { games, pool };
        a.advance();
        Ok(a)
    }

    fn advance(&mut self) {
        let games = &mut self.games;
        self.pool.install(|| games.par_iter_mut().for_each(|g| g.advance()));
    }

    /// 在等网络的局：(局的下标, 轮到的座位, 状态特征, 候选动作特征, 每局候选的偏移)。
    /// 每个候选都要算一遍剩下的牌怎么拆，很费时，所以多线程算
    pub fn pending(&self) -> (Vec<u32>, Vec<u32>, Vec<f32>, Vec<f32>, Vec<u32>) {
        let games = &self.games;
        let parts: Vec<(u32, u32, Vec<f32>, Vec<f32>, usize)> = self.pool.install(|| {
            games
                .par_iter()
                .enumerate()
                .filter(|(_, g)| g.waiting())
                .map(|(i, g)| {
                    let mut s = Vec::with_capacity(STATE_DIM);
                    let mut a = Vec::new();
                    let n = g.write_pending(&mut s, &mut a);
                    (i as u32, g.pending_seat() as u32, s, a, n)
                })
                .collect()
        });
        let mut idx = Vec::with_capacity(parts.len());
        let mut seats = Vec::with_capacity(parts.len());
        let mut states = Vec::with_capacity(parts.len() * STATE_DIM);
        let mut actions = Vec::new();
        let mut offsets = vec![0u32];
        for (i, seat, s, a, n) in parts {
            idx.push(i);
            seats.push(seat);
            states.extend_from_slice(&s);
            actions.extend_from_slice(&a);
            offsets.push(offsets.last().unwrap() + n as u32);
        }
        (idx, seats, states, actions, offsets)
    }

    /// choices[i] 是 pending() 里第 i 局选的候选下标
    pub fn apply(&mut self, games: &[u32], choices: &[u32]) {
        for (&g, &c) in games.iter().zip(choices) {
            self.games[g as usize].choose(c as usize);
        }
        self.advance();
    }

    pub fn done(&self) -> bool {
        self.games.iter().all(|g| g.over() || g.steps >= 10_000)
    }
}
