//! 一局内的流程：进贡、还贡、出牌、过、接风、名次、出牌记录。对应 src/game/flow.ts。
//!
//! TypeScript 每一步返回新的局面；这里原地修改，但所有检查都在修改之前做完，
//! 所以出错时局面不变，和 TypeScript「抛错、旧局面不变」等价。

use crate::cards::*;
use crate::compare::playable_interpretations;
use crate::patterns::{Pattern, PatternType};
use crate::rules::RuleConfig;
use crate::tribute::*;

/// 出错：Game 是玩家操作不合规（TypeScript 的 GameError），Other 是调用方的错（Error）
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FlowError {
    Game(String),
    Other(String),
}

impl FlowError {
    fn game(msg: &str) -> Self {
        FlowError::Game(msg.to_string())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Tributing,
    Returning,
    Playing,
    Over,
}

impl Phase {
    pub fn name(self) -> &'static str {
        match self {
            Phase::Tributing => "tributing",
            Phase::Returning => "returning",
            Phase::Playing => "playing",
            Phase::Over => "over",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SeatAction {
    None,
    Play(Pattern),
    Pass,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TablePlay {
    pub seat: Seat,
    pub pattern: Pattern,
}

/// 出牌记录：出牌时 pattern 为出的牌；过牌时为 None，against 为当时桌上的牌
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryEntry {
    pub seat: Seat,
    pub pattern: Option<Pattern>,
    pub against: Option<TablePlay>,
}

#[derive(Clone, Debug)]
pub struct RoundState {
    pub level: i32,
    pub hands: Hands,
    pub phase: Phase,
    pub turn: Seat,
    pub table: Option<TablePlay>,
    pub passes: Vec<Seat>,
    pub actions: [SeatAction; 4],
    pub finish_order: Vec<Seat>,
    pub tribute_plan: Option<TributePlan>,
    pub pending_tributes: Vec<Seat>,
    /// (座位, 牌 id)
    pub tribute_choices: Vec<(Seat, u8)>,
    pub tribute: Option<TributeResolution>,
    pub pending_returns: Vec<PendingReturn>,
    pub returned: Vec<CardTransfer>,
    pub history: Vec<HistoryEntry>,
}

const NO_ACTIONS: [SeatAction; 4] = [SeatAction::None, SeatAction::None, SeatAction::None, SeatAction::None];

/// 新一局：有进贡就先进入进贡阶段（抗贡则直接开始）
pub fn create_round(level: i32, hands: Hands, leader: Seat, tribute: Option<&TributePlan>, rules: &RuleConfig) -> RoundState {
    let mut s = RoundState {
        level,
        hands,
        phase: Phase::Playing,
        turn: leader,
        table: None,
        passes: Vec::new(),
        actions: NO_ACTIONS,
        finish_order: Vec::new(),
        tribute_plan: None,
        pending_tributes: Vec::new(),
        tribute_choices: Vec::new(),
        tribute: None,
        pending_returns: Vec::new(),
        returned: Vec::new(),
        history: Vec::with_capacity(160),
    };
    let Some(plan) = tribute else { return s };
    if plan.kind == TributeKind::None {
        return s;
    }
    if is_anti_tribute(plan, &s.hands, rules) {
        s.turn = plan.leader;
        s.tribute = Some(TributeResolution { anti_tribute: true, tributes: vec![], returns: vec![], first_player: plan.leader });
        return s;
    }
    s.phase = Phase::Tributing;
    s.turn = plan.leader;
    s.tribute_plan = Some(plan.clone());
    s.pending_tributes = plan.payers.clone();
    s
}

impl RoundState {
    /// 进贡：必须是除红桃级牌以外最大的牌；所有进贡方选好后一起交换
    pub fn pay_tribute(&mut self, seat: Seat, card_id: u8, rules: &RuleConfig) -> Result<(), FlowError> {
        if self.phase != Phase::Tributing || self.tribute_plan.is_none() {
            return Err(FlowError::game("现在不需要进贡"));
        }
        if !self.pending_tributes.contains(&seat) {
            return Err(FlowError::game("你不需要进贡"));
        }
        let hand = &self.hands[seat as usize];
        if !hand.iter().any(|c| c.id == card_id) {
            return Err(FlowError::game("手里没有这张牌"));
        }
        if !tribute_candidates(hand, self.level, rules).iter().any(|c| c.id == card_id) {
            return Err(FlowError::game("不合规定：必须进贡除红桃级牌以外最大的牌"));
        }
        let mut choices = self.tribute_choices.clone();
        choices.push((seat, card_id));
        let pending: Vec<Seat> = self.pending_tributes.iter().copied().filter(|&s| s != seat).collect();
        if !pending.is_empty() {
            self.tribute_choices = choices;
            self.pending_tributes = pending;
            return Ok(());
        }

        let mut chosen: [Option<Card>; 4] = [None; 4];
        for &(s, id) in &choices {
            chosen[s as usize] = self.hands[s as usize].iter().copied().find(|c| c.id == id);
        }
        let plan = self.tribute_plan.as_ref().unwrap();
        let resolution = resolve_tribute(plan, &self.hands, self.level, rules, &chosen).map_err(FlowError::Other)?;
        let mut hands = self.hands.clone();
        transfer_cards(&mut hands, &resolution.tributes).map_err(FlowError::Other)?;
        self.hands = hands;
        self.tribute_choices = Vec::new();
        self.pending_tributes = Vec::new();
        self.pending_returns = resolution.returns.clone();
        self.phase = if resolution.returns.is_empty() { Phase::Playing } else { Phase::Returning };
        self.turn = resolution.first_player;
        self.tribute = Some(resolution);
        Ok(())
    }

    pub fn return_tribute(&mut self, seat: Seat, card_id: u8, rules: &RuleConfig) -> Result<(), FlowError> {
        if self.phase != Phase::Returning {
            return Err(FlowError::game("现在不需要还贡"));
        }
        let Some(pi) = self.pending_returns.iter().position(|p| p.from == seat) else {
            return Err(FlowError::game("你不需要还贡"));
        };
        let pending = self.pending_returns[pi];
        let Some(card) = self.hands[seat as usize].iter().copied().find(|c| c.id == card_id) else {
            return Err(FlowError::game("手里没有这张牌"));
        };
        let mut hands = self.hands.clone();
        apply_return(&mut hands, pending, card, self.level, rules).map_err(FlowError::Game)?;
        self.hands = hands;
        self.pending_returns.remove(pi);
        self.returned.push(CardTransfer { from: seat, to: pending.to, card });
        self.phase = if self.pending_returns.is_empty() { Phase::Playing } else { Phase::Returning };
        Ok(())
    }

    fn assert_turn(&self, seat: Seat) -> Result<(), FlowError> {
        match self.phase {
            Phase::Tributing => Err(FlowError::game("还在等待进贡")),
            Phase::Returning => Err(FlowError::game("还在等待还贡")),
            Phase::Over => Err(FlowError::game("本局已经结束")),
            Phase::Playing if self.turn != seat => Err(FlowError::game("还没轮到你")),
            Phase::Playing => Ok(()),
        }
    }

    /// 按出牌顺序找下一个还有牌的座位
    fn next_active(&self, from: Seat) -> Seat {
        for i in 1..=3 {
            let s = (from + i) % 4;
            if !self.hands[s as usize].is_empty() {
                return s;
            }
        }
        from
    }

    /// 有人出完牌：记名次；某一队两人都出完时本局结束，剩下的人按座位顺序补在后面
    fn finish(&mut self, seat: Seat) {
        self.finish_order.push(seat);
        let order = &self.finish_order;
        let team_done = order.iter().any(|&s| order.contains(&partner_of(s)));
        if !team_done {
            return;
        }
        for s in 0..4 {
            if !self.finish_order.contains(&s) {
                self.finish_order.push(s);
            }
        }
        self.phase = Phase::Over;
    }

    /// 出牌。choice 指定逢人配有多种解释时按哪种出；不指定则取能压过桌面的最强解释
    pub fn play_cards(
        &mut self,
        seat: Seat,
        card_ids: &[u8],
        rules: &RuleConfig,
        choice: Option<(PatternType, i32)>,
    ) -> Result<(), FlowError> {
        self.assert_turn(seat)?;
        if card_ids.is_empty() {
            return Err(FlowError::game("请选择要出的牌"));
        }
        for (i, id) in card_ids.iter().enumerate() {
            if card_ids[..i].contains(id) {
                return Err(FlowError::game("同一张牌选了两次"));
            }
        }
        let hand = &self.hands[seat as usize];
        let mut cards = Vec::with_capacity(card_ids.len());
        for &id in card_ids {
            match hand.iter().find(|c| c.id == id) {
                Some(c) => cards.push(*c),
                None => return Err(FlowError::game("手里没有这张牌")),
            }
        }

        let options = playable_interpretations(&cards, self.table.as_ref().map(|t| &t.pattern), self.level, rules);
        if options.is_empty() {
            return Err(FlowError::game(if self.table.is_some() { "这手牌压不过桌上的牌" } else { "不成牌型" }));
        }
        let pattern = match choice {
            Some((ty, rank)) => options.into_iter().find(|p| p.ty == ty && p.rank == rank),
            None => options.into_iter().next(),
        };
        let Some(pattern) = pattern else {
            return Err(FlowError::game("选择的牌型不成立或压不过桌上的牌"));
        };

        self.hands[seat as usize].retain(|c| !card_ids.contains(&c.id));
        self.actions[seat as usize] = SeatAction::Play(pattern.clone());
        self.history.push(HistoryEntry { seat, pattern: Some(pattern.clone()), against: None });
        self.table = Some(TablePlay { seat, pattern });
        self.passes.clear();
        if self.hands[seat as usize].is_empty() {
            self.finish(seat);
        }
        if self.phase != Phase::Over {
            self.turn = self.next_active(seat);
        }
        Ok(())
    }

    /// 过。其余还有牌的人都过了，就由出那手牌的人重新出；他已经出完时由他的对家接风
    pub fn pass_turn(&mut self, seat: Seat) -> Result<(), FlowError> {
        self.assert_turn(seat)?;
        let Some(table) = self.table.as_ref() else {
            return Err(FlowError::game("你是首家，必须出牌"));
        };
        let owner = table.seat;
        self.passes.push(seat);
        self.history.push(HistoryEntry { seat, pattern: None, against: Some(table.clone()) });

        let waiting = (0..4u8).any(|s| s != owner && !self.hands[s as usize].is_empty() && !self.passes.contains(&s));
        if !waiting {
            // 新一轮开始：清空桌面
            let leader = if !self.hands[owner as usize].is_empty() { owner } else { partner_of(owner) };
            self.table = None;
            self.passes.clear();
            self.actions = NO_ACTIONS;
            self.turn = leader;
            return Ok(());
        }
        self.actions[seat as usize] = SeatAction::Pass;
        self.turn = self.next_active(seat);
        Ok(())
    }
}
