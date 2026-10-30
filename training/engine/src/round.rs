//! 一局结束后的结算：升级、打 A、进贡关系。对应 src/round.ts。

use crate::cards::*;
use crate::rules::{AceWinCondition, RuleConfig};
use crate::tribute::{plan_tribute, TributeKind, TributePlan};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchState {
    pub levels: [i32; 2],
    /// 本局打的是哪一队的级；第一局为 None
    pub declarer: Option<Team>,
    pub ace_failures: [i32; 2],
    pub winner: Option<Team>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AceAttempt {
    pub team: Team,
    pub success: bool,
    pub failures: i32,
    pub reset: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoundSettlement {
    pub state: MatchState,
    pub winner_team: Team,
    pub level_up: i32,
    pub game_over: bool,
    pub ace_attempts: Vec<AceAttempt>,
    pub next_level: i32,
    pub tribute: TributePlan,
}

pub fn new_match(rules: &RuleConfig) -> MatchState {
    MatchState { levels: [rules.start_level; 2], declarer: None, ace_failures: [0, 0], winner: None }
}

/// 本局打几
pub fn current_level(state: &MatchState) -> i32 {
    state.levels[state.declarer.unwrap_or(0) as usize]
}

fn meets_ace_condition(partner_place: usize, rules: &RuleConfig) -> bool {
    match rules.ace.win_condition {
        AceWinCondition::TeammateNotLast => partner_place < 3,
        AceWinCondition::TeammateSecond => partner_place == 1,
        AceWinCondition::FirstOnly => true,
    }
}

/// 一局结束后结算。order 为名次，头游在前
pub fn settle_round(state: &MatchState, order: &[i32], rules: &RuleConfig) -> Result<RoundSettlement, String> {
    if state.winner.is_some() {
        return Err("比赛已经结束".into());
    }
    assert_finish_order(order)?;

    let first = order[0] as Seat;
    let winner_team = team_of(first);
    let partner_place = order.iter().position(|&s| s as Seat == partner_of(first)).unwrap();
    let up = &rules.upgrade;
    let level_up = [up.teammate_second, up.teammate_third, up.teammate_last][partner_place - 1];

    let mut levels = state.levels;
    let mut failures = state.ace_failures;
    let is_own_round = |t: Team| state.declarer.is_none() || state.declarer == Some(t);
    let mut attempts = Vec::new();
    let mut game_over = false;

    let ace = ACE as i32;
    if levels[winner_team as usize] == ace
        && (is_own_round(winner_team) || !rules.ace.must_be_own_round)
        && meets_ace_condition(partner_place, rules)
    {
        game_over = true;
        attempts.push(AceAttempt { team: winner_team, success: true, failures: failures[winner_team as usize], reset: false });
    } else {
        for t in 0..2u8 {
            let ti = t as usize;
            if levels[ti] != ace || !is_own_round(t) {
                continue;
            }
            failures[ti] += 1;
            let reset = rules.ace.max_failures > 0 && failures[ti] >= rules.ace.max_failures;
            attempts.push(AceAttempt { team: t, success: false, failures: failures[ti], reset });
            if reset {
                levels[ti] = rules.ace.reset_level;
                failures[ti] = 0;
            }
        }
        // 先退回再升级
        let w = winner_team as usize;
        levels[w] = ace.min(levels[w] + level_up);
    }

    let next = MatchState { levels, declarer: Some(winner_team), ace_failures: failures, winner: if game_over { Some(winner_team) } else { None } };
    let next_level = current_level(&next);
    let tribute = if game_over {
        TributePlan { kind: TributeKind::None, payers: vec![], receivers: vec![], leader: first }
    } else {
        plan_tribute(order, rules)?
    };
    Ok(RoundSettlement { state: next, winner_team, level_up, game_over, ace_attempts: attempts, next_level, tribute })
}
