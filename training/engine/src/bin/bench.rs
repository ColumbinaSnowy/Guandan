//! 测速：cargo run --release --bin bench -- [局数] [线程数...]
//! 随机合法动作、简单机器人各测一遍；默认规则。一局 = 发一次牌打到结束（含进贡、还贡）。

use guandan_rs::games::GameMode;
use guandan_rs::rules::RuleConfig;
use guandan_rs::sim::simulate;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rounds: u64 = args.first().map_or(20_000, |s| s.parse().expect("局数"));
    let threads: Vec<usize> = if args.len() > 1 { args[1..].iter().map(|s| s.parse().expect("线程数")).collect() } else { vec![1, 24] };
    let rules = RuleConfig::default();
    println!("策略        线程   局数      用时(秒)   局/秒       步/秒");
    for (name, mode) in [("随机合法", GameMode::RandomLegal), ("简单机器人", GameMode::Easy)] {
        for &t in &threads {
            // 单线程少打一些
            let n = if t == 1 { rounds / 8 } else { rounds };
            let r = simulate(n, t, mode, 20261030, &rules).expect("模拟出错");
            println!(
                "{:<10} {:>4} {:>8} {:>10.2} {:>10.0} {:>12.0}",
                name,
                t,
                r.rounds,
                r.seconds,
                r.rounds as f64 / r.seconds,
                r.steps as f64 / r.seconds
            );
        }
    }
}
