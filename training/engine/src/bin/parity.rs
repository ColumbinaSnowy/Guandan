//! 一致性测试的 Rust 这一半，由 npm run parity 调用（training/parity/main.ts）。
//!
//!   parity check <数据目录> <用例>             按块算哈希，和 TypeScript 的比较，结果写到标准输出（JSON）
//!   parity dump <数据目录> <用例> <块号> <文件>  把某一块的标准输出逐行写到文件，用来找第一处不同
//!   用例：identify enumerate compare tribute games

use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Instant;

use rayon::prelude::*;
use serde::Deserialize;

use guandan_rs::ai::strategy::{BotParams, Difficulty};
use guandan_rs::botgames::{play_duplicate, run_bot_match, Lineup, Policy};
use guandan_rs::canon::Hasher;
use guandan_rs::cards::Rng;
use guandan_rs::cases::output_of;
use guandan_rs::games::{game_case, run_match, GameStats};
use guandan_rs::rules::RuleConfig;

#[derive(Deserialize)]
struct Expected {
    cases: usize,
    chunk: usize,
    hashes: Vec<String>,
    /// 只有 games 有
    #[serde(default)]
    base: u32,
}

fn load_rules(dir: &Path) -> Vec<RuleConfig> {
    let text = fs::read_to_string(dir.join("rules.json")).expect("读不到 rules.json");
    serde_json::from_str(&text).expect("rules.json 格式不对")
}

fn load_params(dir: &Path) -> Vec<BotParams> {
    let text = fs::read_to_string(dir.join("params.json")).expect("读不到 params.json");
    serde_json::from_str(&text).expect("params.json 格式不对")
}

/// bots.ts 的 botCase：种子和四个座位的机器人（难度、参数编号）
fn bot_case(base: u32, i: u32, params: &[BotParams]) -> (u32, [Policy; 4], [usize; 4]) {
    let seed = (i + 1).wrapping_mul(2654435761) ^ base;
    let mut rng = Rng::new(seed ^ 0x5bd1e995);
    let mut pol = [Policy { difficulty: Difficulty::Normal, params: params[0] }; 4];
    let mut idx = [0usize; 4];
    for s in 0..4 {
        let difficulty = if rng.next() < 0.5 { Difficulty::Normal } else { Difficulty::Hard };
        let index = rng.below(params.len());
        pol[s] = Policy { difficulty, params: params[index] };
        idx[s] = index;
    }
    (seed, pol, idx)
}

fn load_expected(dir: &Path, suite: &str) -> Expected {
    let text = fs::read_to_string(dir.join(format!("{}.expected.json", suite))).expect("读不到期望结果");
    serde_json::from_str(&text).expect("期望结果格式不对")
}

/// 第 chunk 块的所有输出行，逐行交给 sink
fn chunk_lines(
    suite: &str,
    chunk: usize,
    exp: &Expected,
    inputs: &[&str],
    rules: &[RuleConfig],
    params: &[BotParams],
    sink: &mut dyn FnMut(String),
) {
    let start = chunk * exp.chunk;
    let end = (start + exp.chunk).min(exp.cases);
    if suite == "bots" {
        for i in start..end {
            let (seed, pol, idx) = bot_case(exp.base, i as u32, params);
            let mut stats = GameStats::default();
            let mut emit = |line: String| sink(line);
            if let Err(e) = run_bot_match(seed, &pol, &idx, Some(&mut emit), &mut stats) {
                sink(e);
            }
        }
    } else if suite == "dup" {
        for i in start..end {
            let (seed, pol, idx) = bot_case(exp.base, i as u32, params);
            let names = ["easy", "normal", "hard"];
            let text: Vec<String> = (0..4)
                .map(|s| format!("{}:{}", names[pol[s].difficulty as usize], idx[s]))
                .collect();
            let lineup = Lineup { us: [pol[0], pol[1]], them: [pol[2], pol[3]] };
            sink(match play_duplicate(seed, &lineup) {
                Ok(r) => format!(
                    "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                    seed,
                    text.join(","),
                    r.score,
                    r.rounds,
                    r.wins,
                    r.doubles,
                    r.doubled,
                    r.errors,
                    r.overtakes,
                    r.partner_chances,
                    r.needless
                ),
                Err(e) => format!("{}|{}|{}", seed, text.join(","), e),
            });
        }
    } else if suite == "games" {
        for i in start..end {
            let (seed, ri, mode) = game_case(exp.base, i as u32, rules.len());
            let mut stats = GameStats::default();
            let mut emit = |line: String| sink(line);
            if let Err(e) = run_match(seed, &rules[ri], mode, Some(&mut emit), &mut stats) {
                sink(e);
            }
        }
    } else {
        for input in &inputs[start..end] {
            sink(output_of(suite, input, rules));
        }
    }
}

/// 神经网络动作空间的合法性：随机局面下列出所有动作，写成「级牌|手牌|桌面|动作的牌,牌型,大小」交给 TypeScript 核对
fn dump_actions(path: &str, count: u32) {
    use guandan_rs::cards::{deal, Rng};
    use guandan_rs::nn::actions::play_actions;
    use guandan_rs::search::enumerate_plays;
    let rules = RuleConfig::default();
    let mut file = std::io::BufWriter::new(fs::File::create(path).expect("建不了文件"));
    let ids = |cs: &[guandan_rs::cards::Card]| cs.iter().map(|c| c.id.to_string()).collect::<Vec<_>>().join(".");
    let mut total = 0u64;
    for i in 0..count {
        let mut rng = Rng::new(i.wrapping_mul(2654435761) ^ 0x51ed_270b);
        let level = 2 + rng.below(13) as i32;
        let hands = deal(&mut rng);
        let n = 1 + rng.below(27);
        let hand = &hands[0][..n];
        // 一半首出，一半随机拿另一手牌里的一个出法当桌面
        let table = if rng.next() < 0.5 {
            None
        } else {
            let plays = enumerate_plays(&hands[1], level, &rules);
            Some(plays[rng.below(plays.len())].clone())
        };
        for a in play_actions(hand, table.as_ref(), level, &rules) {
            let Some(p) = &a.pattern else { continue };
            writeln!(file, "{}|{}|{}|{},{},{}", level, ids(hand), table.as_ref().map_or("-".into(), |t| format!("{},{},{}", ids(&t.cards), t.ty.name(), t.rank)), ids(&a.cards), p.ty.name(), p.rank).unwrap();
            total += 1;
        }
    }
    println!("{}", serde_json::json!({ "actions": total, "positions": count }));
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 4 && args[1] == "actions" {
        dump_actions(&args[2], args[3].parse().expect("局面数"));
        return;
    }
    if args.len() < 4 {
        eprintln!("用法：parity check|dump <数据目录> <用例> [块号 文件]");
        std::process::exit(2);
    }
    let dir = Path::new(&args[2]);
    let suite = args[3].as_str();
    let rules = load_rules(dir);
    let params = if suite == "bots" || suite == "dup" { load_params(dir) } else { Vec::new() };
    let is_match = suite == "games" || suite == "bots" || suite == "dup";
    let exp = load_expected(dir, suite);
    let input_text = if is_match {
        String::new()
    } else {
        fs::read_to_string(dir.join(format!("{}.txt", suite))).expect("读不到输入")
    };
    let inputs: Vec<&str> = input_text.lines().collect();
    if !is_match && inputs.len() != exp.cases {
        eprintln!("输入 {} 行，期望结果说有 {} 条", inputs.len(), exp.cases);
        std::process::exit(2);
    }

    match args[1].as_str() {
        "check" => {
            let started = Instant::now();
            let chunks = exp.hashes.len();
            let hashes: Vec<String> = (0..chunks)
                .into_par_iter()
                .map(|c| {
                    let mut h = Hasher::default();
                    chunk_lines(suite, c, &exp, &inputs, &rules, &params, &mut |line| h.line(&line));
                    h.digest()
                })
                .collect();
            let mismatches: Vec<usize> = (0..chunks).filter(|&c| hashes[c] != exp.hashes[c]).collect();
            println!(
                "{}",
                serde_json::json!({
                    "suite": suite,
                    "cases": exp.cases,
                    "chunks": chunks,
                    "mismatches": mismatches,
                    "seconds": started.elapsed().as_secs_f64(),
                })
            );
        }
        "dump" => {
            let chunk: usize = args[4].parse().expect("块号");
            let mut file = std::io::BufWriter::new(fs::File::create(&args[5]).expect("建不了文件"));
            chunk_lines(suite, chunk, &exp, &inputs, &rules, &params, &mut |line| {
                writeln!(file, "{}", line).unwrap();
            });
        }
        other => {
            eprintln!("不认识的命令：{}", other);
            std::process::exit(2);
        }
    }
}
