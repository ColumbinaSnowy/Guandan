//! 牌、座位、队伍、牌值。对应 src/cards.ts。

use crate::rules::RuleConfig;

/// 花色：顺序和 TypeScript 的 SUITS 一致（理牌时用这个顺序）
pub const S: u8 = 0;
pub const H: u8 = 1;
pub const C: u8 = 2;
pub const D: u8 = 3;
pub const JOKER: u8 = 4;
pub const SUITS: [u8; 4] = [S, H, C, D];

pub const ACE: u8 = 14;
/// 级牌被提到 A 之上后的牌值
pub const LEVEL_VALUE: i32 = 15;
pub const SMALL_JOKER: u8 = 16;
pub const BIG_JOKER: u8 = 17;
pub const NATURAL_RANKS: [u8; 13] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Card {
    pub id: u8,
    pub suit: u8,
    /// 自然点数：2-10，J=11，Q=12，K=13，A=14，小王=16，大王=17
    pub rank: u8,
}

/// 座位 0-3，0 和 2、1 和 3 是对家
pub type Seat = u8;
pub type Team = u8;

#[inline]
pub fn team_of(seat: Seat) -> Team {
    seat % 2
}
#[inline]
pub fn partner_of(seat: Seat) -> Seat {
    (seat + 2) % 4
}
#[inline]
pub fn next_seat(seat: Seat) -> Seat {
    (seat + 1) % 4
}
#[inline]
pub fn is_joker(c: &Card) -> bool {
    c.suit == JOKER
}

/// 比较用的牌值：级牌 15，小王 16，大王 17，其余为自然点数
#[inline]
pub fn rank_value(rank: u8, level: i32) -> i32 {
    if rank >= SMALL_JOKER {
        rank as i32
    } else if rank as i32 == level {
        LEVEL_VALUE
    } else {
        rank as i32
    }
}

#[inline]
pub fn card_value(c: &Card, level: i32) -> i32 {
    rank_value(c.rank, level)
}

/// 逢人配：红桃级牌
#[inline]
pub fn is_wildcard(c: &Card, level: i32, rules: &RuleConfig) -> bool {
    rules.wildcards && c.suit == H && c.rank as i32 == level
}

/// 两副牌共 108 张，id 为 0-107
pub fn create_deck() -> Vec<Card> {
    let mut deck = Vec::with_capacity(108);
    let mut id = 0u8;
    for _ in 0..2 {
        for &suit in &SUITS {
            for &rank in &NATURAL_RANKS {
                deck.push(Card { id, suit, rank });
                id += 1;
            }
        }
        deck.push(Card { id, suit: JOKER, rank: SMALL_JOKER });
        id += 1;
        deck.push(Card { id, suit: JOKER, rank: BIG_JOKER });
        id += 1;
    }
    deck
}

/// 按 id 取牌（id 就是在整副牌里的位置）
pub fn card_by_id(id: u8) -> Card {
    let half = id % 54;
    if half == 52 {
        Card { id, suit: JOKER, rank: SMALL_JOKER }
    } else if half == 53 {
        Card { id, suit: JOKER, rank: BIG_JOKER }
    } else {
        Card { id, suit: SUITS[(half / 13) as usize], rank: NATURAL_RANKS[(half % 13) as usize] }
    }
}

/// 可复现的伪随机数（mulberry32），和 TypeScript 的 createRng 逐位一致
#[derive(Clone, Debug)]
pub struct Rng {
    a: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng { a: seed }
    }

    /// [0, 1) 的随机数
    #[inline]
    pub fn next(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b_79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }

    /// Math.floor(rng() * n)
    #[inline]
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() * n as f64).floor() as usize
    }
}

/// Fisher-Yates 洗牌
pub fn shuffle<T: Clone>(items: &[T], rng: &mut Rng) -> Vec<T> {
    let mut out = items.to_vec();
    let mut i = out.len();
    while i > 1 {
        i -= 1;
        let j = rng.below(i + 1);
        out.swap(i, j);
    }
    out
}

/// 洗牌后轮流发给 4 个座位，每人 27 张
pub fn deal(rng: &mut Rng) -> [Vec<Card>; 4] {
    let mut hands: [Vec<Card>; 4] = Default::default();
    for h in hands.iter_mut() {
        h.reserve(27);
    }
    for (i, c) in shuffle(&create_deck(), rng).into_iter().enumerate() {
        hands[i % 4].push(c);
    }
    hands
}

/// 名次必须是 0-3 四个座位各出现一次
pub fn assert_finish_order(order: &[i32]) -> Result<(), String> {
    let mut seen = [false; 4];
    let mut ok = order.len() == 4;
    for &s in order {
        if !(0..4).contains(&s) || seen[s as usize] {
            ok = false;
        } else {
            seen[s as usize] = true;
        }
    }
    if ok {
        Ok(())
    } else {
        let list: Vec<String> = order.iter().map(|s| s.to_string()).collect();
        Err(format!("名次必须是 0-3 四个座位各出现一次，收到：[{}]", list.join(", ")))
    }
}

pub fn rank_name(rank: u8) -> String {
    match rank {
        11 => "J".into(),
        12 => "Q".into(),
        13 => "K".into(),
        14 => "A".into(),
        r => r.to_string(),
    }
}

pub fn card_label(c: &Card) -> String {
    if c.rank == SMALL_JOKER {
        return "小王".into();
    }
    if c.rank == BIG_JOKER {
        return "大王".into();
    }
    let sym = ["♠", "♥", "♣", "♦"][c.suit as usize];
    format!("{}{}", sym, rank_name(c.rank))
}

pub fn suit_letter(suit: u8) -> char {
    ['S', 'H', 'C', 'D', 'J'][suit as usize]
}
