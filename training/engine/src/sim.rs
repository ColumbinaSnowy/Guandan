//! 多线程批量模拟（测速、以后生成训练数据）。

use std::time::Instant;

use rayon::prelude::*;

use crate::games::{run_match, GameMode, GameStats};
use crate::rules::RuleConfig;

#[derive(Clone, Copy, Debug)]
pub struct SimResult {
    pub rounds: u64,
    pub steps: u64,
    pub matches: u64,
    pub seconds: f64,
}

/// 一共打至少 rounds 局（一局 = 发一次牌打到结束），分给 threads 个线程，每个线程打连续的整场比赛
pub fn simulate(rounds: u64, threads: usize, mode: GameMode, seed: u32, rules: &RuleConfig) -> Result<SimResult, String> {
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().map_err(|e| e.to_string())?;
    let started = Instant::now();
    let per = rounds.div_ceil(threads as u64);
    let parts: Vec<Result<(GameStats, u64), String>> = pool.install(|| {
        (0..threads as u32)
            .into_par_iter()
            .map(|t| {
                let mut stats = GameStats::default();
                let mut matches = 0u64;
                let mut i = 0u32;
                while stats.rounds < per {
                    let match_seed = seed ^ t.wrapping_mul(0x9e37_79b1) ^ i.wrapping_mul(0x85eb_ca6b);
                    run_match(match_seed, rules, mode, None, &mut stats)?;
                    matches += 1;
                    i += 1;
                }
                Ok((stats, matches))
            })
            .collect()
    });
    let mut out = SimResult { rounds: 0, steps: 0, matches: 0, seconds: started.elapsed().as_secs_f64() };
    for p in parts {
        let (s, m) = p?;
        out.rounds += s.rounds;
        out.steps += s.steps;
        out.matches += m;
    }
    Ok(out)
}
