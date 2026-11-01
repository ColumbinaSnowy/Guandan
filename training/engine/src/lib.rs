//! 掼蛋规则引擎（Rust 版）。和 src/ 里的 TypeScript 引擎逐步一致（见 training/parity/），
//! 用来高速模拟、训练 AI。规则以 TypeScript 为准：那边改了，这边跟着改，再跑一致性测试。

pub mod ai;
pub mod bot;
pub mod botgames;
pub mod canon;
pub mod cards;
pub mod cases;
pub mod compare;
pub mod flow;
pub mod games;
pub mod nn;
pub mod patterns;
pub mod round;
pub mod rules;
pub mod search;
pub mod sim;
pub mod tribute;

#[cfg(feature = "python")]
mod python;
