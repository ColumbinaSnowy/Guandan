//! 一致性测试的标准输出，格式和 training/parity/canon.ts 逐字一致。

use std::fmt::Write;

use crate::cards::*;
use crate::flow::*;
use crate::patterns::Pattern;
use crate::round::{MatchState, RoundSettlement};
use crate::tribute::*;

pub fn ids(cards: &[Card]) -> String {
    let mut s = String::with_capacity(cards.len() * 3);
    for (i, c) in cards.iter().enumerate() {
        if i > 0 {
            s.push('.');
        }
        write!(s, "{}", c.id).unwrap();
    }
    s
}

pub fn pat(p: &Pattern) -> String {
    let mut s = String::with_capacity(48);
    write!(s, "{},{},{},{},", p.ty.name(), p.rank, p.length, ids(&p.cards)).unwrap();
    for (i, sub) in p.substitutions.iter().enumerate() {
        if i > 0 {
            s.push('.');
        }
        write!(s, "{}={}{}", sub.card_id, sub.rank, suit_letter(sub.suit)).unwrap();
    }
    s
}

pub fn pats(ps: &[Pattern]) -> String {
    ps.iter().map(pat).collect::<Vec<_>>().join(";")
}

fn table_play(t: Option<&TablePlay>) -> String {
    match t {
        Some(t) => format!("{}:{}", t.seat, pat(&t.pattern)),
        None => "-".into(),
    }
}

fn transfers(ts: &[CardTransfer]) -> String {
    ts.iter().map(|t| format!("{}>{}:{}", t.from, t.to, t.card.id)).collect::<Vec<_>>().join(".")
}

fn returns_of(rs: &[PendingReturn]) -> String {
    rs.iter().map(|r| format!("{}>{}", r.from, r.to)).collect::<Vec<_>>().join(".")
}

fn seats(s: &[Seat]) -> String {
    s.iter().map(|x| x.to_string()).collect()
}

pub fn plan(p: Option<&TributePlan>) -> String {
    match p {
        Some(p) => format!("{}:{}:{}:{}", p.kind.name(), seats(&p.payers), seats(&p.receivers), p.leader),
        None => "-".into(),
    }
}

pub fn resolution(r: Option<&TributeResolution>) -> String {
    match r {
        Some(r) => format!(
            "{}:{}:{}:{}",
            if r.anti_tribute { 1 } else { 0 },
            transfers(&r.tributes),
            returns_of(&r.returns),
            r.first_player
        ),
        None => "-".into(),
    }
}

fn action(a: &SeatAction) -> String {
    match a {
        SeatAction::None => "n".into(),
        SeatAction::Pass => "p".into(),
        SeatAction::Play(p) => format!("P{}", pat(p)),
    }
}

fn entry(e: Option<&HistoryEntry>) -> String {
    match e {
        Some(e) => format!(
            "{}:{}:{}",
            e.seat,
            e.pattern.as_ref().map_or("-".into(), pat),
            table_play(e.against.as_ref())
        ),
        None => "-".into(),
    }
}

pub fn hands(hs: &[Vec<Card>]) -> String {
    hs.iter().map(|h| ids(h)).collect::<Vec<_>>().join("/")
}

pub fn round_state(s: &RoundState) -> String {
    [
        s.phase.name().to_string(),
        s.turn.to_string(),
        hands(&s.hands),
        table_play(s.table.as_ref()),
        seats(&s.passes),
        s.actions.iter().map(action).collect::<Vec<_>>().join(";"),
        seats(&s.finish_order),
        plan(s.tribute_plan.as_ref()),
        seats(&s.pending_tributes),
        s.tribute_choices.iter().map(|(seat, id)| format!("{}:{}", seat, id)).collect::<Vec<_>>().join("."),
        resolution(s.tribute.as_ref()),
        returns_of(&s.pending_returns),
        transfers(&s.returned),
        s.history.len().to_string(),
        entry(s.history.last()),
    ]
    .join("|")
}

fn nullable(v: Option<u8>) -> String {
    v.map_or("-".into(), |x| x.to_string())
}

pub fn match_state(m: &MatchState) -> String {
    format!(
        "{},{}:{}:{},{}:{}",
        m.levels[0],
        m.levels[1],
        nullable(m.declarer),
        m.ace_failures[0],
        m.ace_failures[1],
        nullable(m.winner)
    )
}

pub fn settlement(r: &RoundSettlement) -> String {
    let attempts = r
        .ace_attempts
        .iter()
        .map(|a| format!("{},{},{},{}", a.team, a.success as u8, a.failures, a.reset as u8))
        .collect::<Vec<_>>()
        .join(".");
    [
        match_state(&r.state),
        r.winner_team.to_string(),
        r.level_up.to_string(),
        (r.game_over as u8).to_string(),
        attempts,
        r.next_level.to_string(),
        plan(Some(&r.tribute)),
    ]
    .join("|")
}

/// 「!类名:消息」
pub fn game_error(e: &FlowError) -> String {
    match e {
        FlowError::Game(m) => format!("!GameError:{}", m),
        FlowError::Other(m) => format!("!Error:{}", m),
    }
}

pub fn plain_error(m: &str) -> String {
    format!("!Error:{}", m)
}

/// 和 canon.ts 的 Hasher 一样：按 UTF-16 码元喂入
#[derive(Clone)]
pub struct Hasher {
    h1: u32,
    h2: u32,
}

impl Default for Hasher {
    fn default() -> Self {
        Hasher { h1: 0xdeadbeef, h2: 0x41c6ce57 }
    }
}

impl Hasher {
    pub fn line(&mut self, text: &str) {
        for u in text.encode_utf16() {
            self.unit(u as u32);
        }
        self.unit(10);
    }

    #[inline]
    fn unit(&mut self, ch: u32) {
        self.h1 = (self.h1 ^ ch).wrapping_mul(2654435761);
        self.h2 = (self.h2 ^ ch).wrapping_mul(1597334677);
    }

    pub fn digest(&self) -> String {
        let mut h1 = (self.h1 ^ (self.h1 >> 16)).wrapping_mul(2246822507);
        h1 ^= (self.h2 ^ (self.h2 >> 13)).wrapping_mul(3266489909);
        let mut h2 = (self.h2 ^ (self.h2 >> 16)).wrapping_mul(2246822507);
        h2 ^= (h1 ^ (h1 >> 13)).wrapping_mul(3266489909);
        format!("{:08x}{:08x}", h2, h1)
    }
}
