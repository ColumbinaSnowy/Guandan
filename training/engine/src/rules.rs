//! 可配置的规则。对应 src/rules.ts；JSON 字段名和 TypeScript 一样，可以直接读 TypeScript 写出的规则。

use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AceWinCondition {
    /// 头游且队友不是末游（默认）
    TeammateNotLast,
    /// 必须双上
    TeammateSecond,
    /// 拿到头游即可
    FirstOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FirstLastTeammatesTribute {
    LastPays,
    ThirdPays,
    None,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upgrade {
    pub teammate_second: i32,
    pub teammate_third: i32,
    pub teammate_last: i32,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AceRules {
    pub win_condition: AceWinCondition,
    pub must_be_own_round: bool,
    pub max_failures: i32,
    pub reset_level: i32,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TributeRules {
    pub enabled: bool,
    pub anti_tribute_big_jokers: usize,
    pub return_max_rank: i32,
    pub first_and_last_teammates: FirstLastTeammatesTribute,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleConfig {
    pub wildcards: bool,
    pub straight_flush_above_bomb_size: i32,
    pub ace_low_in_sequences: bool,
    pub full_house_joker_pair: bool,
    pub start_level: i32,
    pub upgrade: Upgrade,
    pub ace: AceRules,
    pub tribute: TributeRules,
}

impl Default for RuleConfig {
    fn default() -> Self {
        RuleConfig {
            wildcards: true,
            straight_flush_above_bomb_size: 5,
            ace_low_in_sequences: true,
            full_house_joker_pair: true,
            start_level: 2,
            upgrade: Upgrade { teammate_second: 3, teammate_third: 2, teammate_last: 1 },
            ace: AceRules { win_condition: AceWinCondition::TeammateNotLast, must_be_own_round: true, max_failures: 3, reset_level: 2 },
            tribute: TributeRules {
                enabled: true,
                anti_tribute_big_jokers: 2,
                return_max_rank: 10,
                first_and_last_teammates: FirstLastTeammatesTribute::LastPays,
            },
        }
    }
}
