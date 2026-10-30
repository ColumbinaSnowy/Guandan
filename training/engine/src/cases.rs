//! 单函数对照：读 TypeScript 生成的输入行，算出和 training/parity/cases.ts 的 outputOf 一样的标准输出。

use crate::canon::*;
use crate::cards::*;
use crate::compare::{can_beat, compare_patterns, playable_interpretations};
use crate::patterns::identify;
use crate::round::{settle_round, MatchState};
use crate::rules::RuleConfig;
use crate::search::enumerate_plays;
use crate::tribute::*;

fn by_id(text: &str) -> Vec<Card> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('.').map(|s| card_by_id(s.parse().expect("牌 id"))).collect()
}

fn nums(s: &str) -> Vec<i64> {
    s.split(',').map(|x| x.parse().expect("数字")).collect()
}

fn opt_team(s: &str) -> Option<Team> {
    if s == "-" {
        None
    } else {
        Some(s.parse().expect("队伍"))
    }
}

pub fn output_of(suite: &str, input: &str, rules_table: &[RuleConfig]) -> String {
    let f: Vec<&str> = input.split(' ').collect();
    let level: i32 = f[0].parse().expect("级");
    let rules = &rules_table[f[1].parse::<usize>().expect("规则编号")];
    let out = match suite {
        "identify" => pats(&identify(&by_id(f[2]), level, rules)),
        "enumerate" => pats(&enumerate_plays(&by_id(f[2]), level, rules)),
        "compare" => compare_out(&by_id(f[2]), &by_id(f[3]), level, rules),
        "tribute" => tribute_out(&f, level, rules),
        _ => panic!("不认识的用例：{}", suite),
    };
    format!("{}|{}", input, out)
}

fn compare_out(a: &[Card], b: &[Card], level: i32, rules: &RuleConfig) -> String {
    let ia = identify(a, level, rules);
    let ib = identify(b, level, rules);
    let mut pairs = Vec::with_capacity(ia.len() * ib.len());
    for x in &ia {
        for y in &ib {
            let c = match compare_patterns(x, y, rules) {
                None => "-".to_string(),
                Some(v) => v.to_string(),
            };
            pairs.push(format!("{}{}", c, can_beat(x, Some(y), rules) as u8));
        }
    }
    let lead: String = ia.iter().map(|x| if can_beat(x, None, rules) { '1' } else { '0' }).collect();
    let table = ib.first();
    format!(
        "{},{}|{}|{}|{}",
        ia.len(),
        ib.len(),
        pairs.join("."),
        lead,
        pats(&playable_interpretations(a, table, level, rules))
    )
}

fn tribute_out(f: &[&str], level: i32, rules: &RuleConfig) -> String {
    let cut = nums(f[3]);
    let dealt = deal(&mut Rng::new(f[2].parse::<u64>().expect("种子") as u32));
    let mut hands: Hands = Default::default();
    for s in 0..4 {
        hands[s] = dealt[s][..cut[s] as usize].to_vec();
    }
    let lv = nums(f[4]);
    let fl = nums(f[6]);
    let state = MatchState {
        levels: [lv[0] as i32, lv[1] as i32],
        declarer: opt_team(f[5]),
        ace_failures: [fl[0] as i32, fl[1] as i32],
        winner: opt_team(f[7]),
    };
    let order: Vec<i32> = nums(f[8]).iter().map(|&x| x as i32).collect();
    let chosen_idx = nums(f[9]);
    let rc: usize = f[10].parse().expect("还贡下标");
    let mv = nums(f[11]);

    let mut out: Vec<String> = vec![crate::canon::hands(&hands)];
    out.push(match settle_round(&state, &order, rules) {
        Ok(s) => settlement(&s),
        Err(e) => plain_error(&e),
    });
    out.push(hands.iter().map(|h| ids(&tribute_candidates(h, level, rules))).collect::<Vec<_>>().join("/"));
    out.push(hands.iter().map(|h| ids(&return_candidates(h, level, rules))).collect::<Vec<_>>().join("/"));
    {
        let mut copy = hands.clone();
        let m = CardTransfer { from: mv[0] as Seat, to: mv[1] as Seat, card: card_by_id(mv[2] as u8) };
        out.push(match transfer_cards(&mut copy, &[m]) {
            Ok(()) => crate::canon::hands(&copy),
            Err(e) => plain_error(&e),
        });
    }
    let p = match plan_tribute(&order, rules) {
        Ok(p) => p,
        Err(e) => {
            out.push(plain_error(&e));
            return out.join("|");
        }
    };
    out.push(plan(Some(&p)));
    out.push(if is_anti_tribute(&p, &hands, rules) { "1".into() } else { "0".into() });
    let mut chosen: [Option<Card>; 4] = [None; 4];
    for s in 0..4 {
        let i = chosen_idx[s];
        if i >= 0 && !hands[s].is_empty() {
            chosen[s] = Some(hands[s][i as usize % hands[s].len()]);
        }
    }
    out.push(match resolve_tribute(&p, &hands, level, rules, &[None; 4]) {
        Ok(r) => resolution(Some(&r)),
        Err(e) => plain_error(&e),
    });
    out.push(match resolve_tribute(&p, &hands, level, rules, &chosen) {
        Err(e) => plain_error(&e),
        Ok(res) => {
            let mut after = hands.clone();
            match transfer_cards(&mut after, &res.tributes) {
                Err(e) => plain_error(&e),
                Ok(()) => {
                    let mut text = format!("{}#{}", resolution(Some(&res)), crate::canon::hands(&after));
                    if let Some(&ret) = res.returns.first() {
                        let own = &after[ret.from as usize];
                        let card = own[rc % own.len()];
                        let mut back = after.clone();
                        text.push('#');
                        text.push_str(&match apply_return(&mut back, ret, card, level, rules) {
                            Ok(()) => crate::canon::hands(&back),
                            Err(e) => plain_error(&e),
                        });
                    }
                    text
                }
            }
        }
    });
    out.join("|")
}
