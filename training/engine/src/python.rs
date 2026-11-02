//! Python 接口（模块名 guandan_rs）。用 maturin 构建：见 training/engine/README.md。
//!
//! 这一阶段只交出原始的可见信息（自己的手牌、出牌记录、每人张数、名次、桌面），
//! 观测特征等阶段 1、2 再定。observation(seat) 里不会有别人的手牌。

use pyo3::exceptions::{PyIndexError, PyRuntimeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList};

use crate::cards::*;
use crate::flow::*;
use crate::games::GameMode;
use crate::patterns::{Pattern, PatternType};
use crate::round::{current_level, new_match, settle_round, MatchState, RoundSettlement};
use crate::rules::RuleConfig;
use crate::search::find_beating_plays;
use crate::tribute::{return_candidates, tribute_candidates};

/// 一个动作：("play", 牌 id, 牌型, 大小) / ("pass", [], None, None) / ("tribute", [id], None, None) / ("return", [id], None, None)
type Action = (&'static str, Vec<i32>, Option<&'static str>, Option<i32>);

#[derive(Clone)]
enum Act {
    Play(Vec<u8>, PatternType, i32),
    Pass,
    Tribute(Seat, u8),
    Return(Seat, u8),
}

fn ids_of(cards: &[Card]) -> Vec<i32> {
    cards.iter().map(|c| c.id as i32).collect()
}

fn pattern_tuple(p: &Pattern) -> (Vec<i32>, &'static str, i32) {
    (ids_of(&p.cards), p.ty.name(), p.rank)
}

fn rules_from(json: Option<&str>) -> PyResult<RuleConfig> {
    match json {
        None => Ok(RuleConfig::default()),
        Some(text) => serde_json::from_str(text).map_err(|e| PyValueError::new_err(format!("规则 JSON 不对：{}", e))),
    }
}

/// 一整场比赛的环境：reset(seed) 发牌开局，legal_actions() 列出当前该行动的人能做的事，step(i) 执行第 i 个。
/// 一局打完自动结算、发下一局；整场结束（过 A）后 match_over 为 True。
#[pyclass(name = "Env", module = "guandan_rs")]
struct PyEnv {
    rules: RuleConfig,
    rng: Rng,
    state: MatchState,
    prev: Option<RoundSettlement>,
    round: RoundState,
    legal: Vec<Act>,
    match_over: bool,
    rounds: u32,
}

impl PyEnv {
    fn start_round(&mut self) {
        let level = current_level(&self.state);
        let leader = match &self.prev {
            Some(p) => p.tribute.leader,
            None => self.rng.below(4) as Seat,
        };
        let hands = deal(&mut self.rng);
        self.round = create_round(level, hands, leader, self.prev.as_ref().map(|p| &p.tribute), &self.rules);
        self.refresh();
    }

    fn actor_seat(&self) -> Option<Seat> {
        match self.round.phase {
            Phase::Tributing => self.round.pending_tributes.first().copied(),
            Phase::Returning => self.round.pending_returns.first().map(|p| p.from),
            Phase::Playing => Some(self.round.turn),
            Phase::Over => None,
        }
    }

    /// 重新列出合法动作（顺序和 TypeScript 的 findBeatingPlays 一致，过牌放最后）
    fn refresh(&mut self) {
        let r = &self.round;
        let rules = &self.rules;
        self.legal = match (r.phase, self.actor_seat()) {
            (Phase::Tributing, Some(s)) => {
                tribute_candidates(&r.hands[s as usize], r.level, rules).iter().map(|c| Act::Tribute(s, c.id)).collect()
            }
            (Phase::Returning, Some(s)) => {
                return_candidates(&r.hands[s as usize], r.level, rules).iter().map(|c| Act::Return(s, c.id)).collect()
            }
            (Phase::Playing, Some(s)) => {
                let mut v: Vec<Act> = find_beating_plays(&r.hands[s as usize], r.table.as_ref().map(|t| &t.pattern), r.level, rules)
                    .into_iter()
                    .map(|p| Act::Play(p.cards.iter().map(|c| c.id).collect(), p.ty, p.rank))
                    .collect();
                if r.table.is_some() {
                    v.push(Act::Pass);
                }
                v
            }
            _ => Vec::new(),
        };
    }
}

#[pymethods]
impl PyEnv {
    #[new]
    #[pyo3(signature = (seed = 0, rules_json = None))]
    fn new(seed: u32, rules_json: Option<&str>) -> PyResult<Self> {
        let rules = rules_from(rules_json)?;
        let state = new_match(&rules);
        let round = create_round(rules.start_level, Default::default(), 0, None, &rules);
        let mut env = PyEnv { rules, rng: Rng::new(seed), state, prev: None, round, legal: Vec::new(), match_over: false, rounds: 0 };
        env.reset(seed);
        Ok(env)
    }

    /// 重新开一场比赛
    fn reset(&mut self, seed: u32) {
        self.rng = Rng::new(seed);
        self.state = new_match(&self.rules);
        self.prev = None;
        self.match_over = false;
        self.rounds = 0;
        self.start_round();
    }

    /// 现在该谁行动（进贡、还贡、出牌）；整场结束时为 None
    #[getter]
    fn actor(&self) -> Option<u8> {
        if self.match_over {
            None
        } else {
            self.actor_seat()
        }
    }

    /// tributing / returning / playing / over
    #[getter]
    fn phase(&self) -> &'static str {
        self.round.phase.name()
    }

    #[getter]
    fn match_over(&self) -> bool {
        self.match_over
    }

    /// 这场比赛已经打完几局
    #[getter]
    fn rounds(&self) -> u32 {
        self.rounds
    }

    fn legal_actions(&self) -> Vec<Action> {
        self.legal
            .iter()
            .map(|a| match a {
                Act::Play(ids, ty, rank) => ("play", ids.iter().map(|&x| x as i32).collect(), Some(ty.name()), Some(*rank)),
                Act::Pass => ("pass", vec![], None, None),
                Act::Tribute(_, id) => ("tribute", vec![*id as i32], None, None),
                Act::Return(_, id) => ("return", vec![*id as i32], None, None),
            })
            .collect()
    }

    /// 执行 legal_actions() 里的第 index 个动作。返回 {"round_over", "match_over"}，一局结束时还有名次和结算
    fn step<'py>(&mut self, py: Python<'py>, index: usize) -> PyResult<Bound<'py, PyDict>> {
        if self.match_over {
            return Err(PyRuntimeError::new_err("比赛已经结束，请 reset"));
        }
        let act = self.legal.get(index).cloned().ok_or_else(|| PyIndexError::new_err("没有这个动作"))?;
        let rules = &self.rules;
        let res = match act {
            Act::Play(ids, ty, rank) => self.round.play_cards(self.round.turn, &ids, rules, Some((ty, rank))),
            Act::Pass => self.round.pass_turn(self.round.turn),
            Act::Tribute(s, id) => self.round.pay_tribute(s, id, rules),
            Act::Return(s, id) => self.round.return_tribute(s, id, rules),
        };
        res.map_err(|e| PyRuntimeError::new_err(crate::canon::game_error(&e)))?;

        let out = PyDict::new(py);
        let round_over = self.round.phase == Phase::Over;
        out.set_item("round_over", round_over)?;
        if round_over {
            self.rounds += 1;
            let order: Vec<i32> = self.round.finish_order.iter().map(|&s| s as i32).collect();
            let settled = settle_round(&self.state, &order, rules).map_err(PyRuntimeError::new_err)?;
            out.set_item("finish_order", order.clone())?;
            out.set_item("winner_team", settled.winner_team)?;
            out.set_item("level_up", settled.level_up)?;
            out.set_item("levels", settled.state.levels.to_vec())?;
            self.match_over = settled.game_over;
            self.state = settled.state.clone();
            self.prev = Some(settled);
            if !self.match_over {
                self.start_round();
            } else {
                self.legal.clear();
            }
        } else {
            self.refresh();
        }
        out.set_item("match_over", self.match_over)?;
        Ok(out)
    }

    /// 某个座位能看到的全部信息（不含别人的手牌）
    fn observation<'py>(&self, py: Python<'py>, seat: u8) -> PyResult<Bound<'py, PyDict>> {
        if seat > 3 {
            return Err(PyValueError::new_err("座位是 0-3"));
        }
        let r = &self.round;
        let d = PyDict::new(py);
        d.set_item("seat", seat)?;
        d.set_item("level", r.level)?;
        d.set_item("levels", self.state.levels.to_vec())?;
        d.set_item("declarer", self.state.declarer)?;
        d.set_item("phase", r.phase.name())?;
        d.set_item("turn", r.turn)?;
        d.set_item("hand", ids_of(&r.hands[seat as usize]))?;
        d.set_item("counts", r.hands.iter().map(|h| h.len()).collect::<Vec<_>>())?;
        d.set_item("finish_order", r.finish_order.clone())?;
        d.set_item("table", r.table.as_ref().map(|t| (t.seat, pattern_tuple(&t.pattern))))?;
        let history = PyList::empty(py);
        for e in &r.history {
            history.append((e.seat, e.pattern.as_ref().map(pattern_tuple)))?;
        }
        d.set_item("history", history)?;
        // 进贡、还贡的牌公开
        let tributes: Vec<(u8, u8, i32)> = r
            .tribute
            .as_ref()
            .map(|t| t.tributes.iter().map(|x| (x.from, x.to, x.card.id as i32)).collect())
            .unwrap_or_default();
        d.set_item("tributes", tributes)?;
        d.set_item("anti_tribute", r.tribute.as_ref().is_some_and(|t| t.anti_tribute))?;
        let returned: Vec<(u8, u8, i32)> = r.returned.iter().map(|x| (x.from, x.to, x.card.id as i32)).collect();
        d.set_item("returned", returned)?;
        Ok(d)
    }
}

fn policy_from(item: &Bound<'_, PyAny>) -> PyResult<crate::botgames::Policy> {
    use crate::ai::strategy::{params_of, BotParams, Difficulty};
    let (name, params): (String, Option<Vec<f64>>) = item.extract()?;
    let difficulty = Difficulty::from_name(&name).ok_or_else(|| PyValueError::new_err("难度只能是 easy、normal、hard"))?;
    let params = match params {
        None => params_of(difficulty),
        Some(v) => {
            let a: [f64; 15] = v.try_into().map_err(|_| PyValueError::new_err("参数必须是 15 个数（顺序见 PARAM_NAMES）"))?;
            BotParams::from_array(&a)
        }
    };
    Ok(crate::botgames::Policy { difficulty, params })
}

/// 一批复式对局（同一副牌两队交换座位各打一次）。
/// jobs：[(us, them, seeds)]，us、them 各是两个 (难度, 参数或 None)；us[0] 坐 0 号座位，统计压队友时只算它。
/// 返回每项的合计：score（我方升级数合计）、sq、pairs、rounds、wins（头游）、doubles、doubled、errors、overtakes、partner_chances、needless
#[pyfunction]
#[pyo3(signature = (jobs, threads = 24))]
fn duplicate<'py>(py: Python<'py>, jobs: &Bound<'py, PyList>, threads: usize) -> PyResult<Bound<'py, PyList>> {
    let mut parsed: Vec<(crate::botgames::Lineup, Vec<u32>)> = Vec::with_capacity(jobs.len());
    for job in jobs.iter() {
        let (us, them, seeds): (Bound<'py, PyList>, Bound<'py, PyList>, Vec<u32>) = job.extract()?;
        if us.len() != 2 || them.len() != 2 {
            return Err(PyValueError::new_err("us、them 各要两个座位"));
        }
        let lineup = crate::botgames::Lineup {
            us: [policy_from(&us.get_item(0)?)?, policy_from(&us.get_item(1)?)?],
            them: [policy_from(&them.get_item(0)?)?, policy_from(&them.get_item(1)?)?],
        };
        parsed.push((lineup, seeds));
    }
    let results = py.allow_threads(|| crate::botgames::duplicate_many(&parsed, threads)).map_err(PyRuntimeError::new_err)?;
    let out = PyList::empty(py);
    for r in results {
        let d = PyDict::new(py);
        d.set_item("score", r.score)?;
        d.set_item("sq", r.sq)?;
        d.set_item("pairs", r.pairs)?;
        d.set_item("rounds", r.rounds)?;
        d.set_item("wins", r.wins)?;
        d.set_item("doubles", r.doubles)?;
        d.set_item("doubled", r.doubled)?;
        d.set_item("errors", r.errors)?;
        d.set_item("overtakes", r.overtakes)?;
        d.set_item("partner_chances", r.partner_chances)?;
        d.set_item("needless", r.needless)?;
        out.append(d)?;
    }
    Ok(out)
}

fn f32_bytes<'py>(py: Python<'py>, v: &[f32]) -> Bound<'py, pyo3::types::PyBytes> {
    let mut bytes = Vec::with_capacity(v.len() * 4);
    for x in v {
        bytes.extend_from_slice(&x.to_le_bytes());
    }
    pyo3::types::PyBytes::new(py, &bytes)
}

fn u32_bytes<'py>(py: Python<'py>, v: &[u32]) -> Bound<'py, pyo3::types::PyBytes> {
    let mut bytes = Vec::with_capacity(v.len() * 4);
    for x in v {
        bytes.extend_from_slice(&x.to_le_bytes());
    }
    pyo3::types::PyBytes::new(py, &bytes)
}

/// 模仿学习的数据生成器：generate(seeds) 每个种子打一局，返回困难机器人的决策。
/// 返回的 states、actions 是 float32 字节，offsets、labels 是 uint32 字节（用 numpy.frombuffer 读）
#[pyclass(name = "ImitationData", module = "guandan_rs")]
struct PyImitation {
    pool: rayon::ThreadPool,
}

#[pymethods]
impl PyImitation {
    #[new]
    #[pyo3(signature = (threads = 24))]
    fn new(threads: usize) -> PyResult<Self> {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads.max(1)).build().map_err(|e| PyRuntimeError::new_err(e.to_string()))?;
        Ok(PyImitation { pool })
    }

    fn generate<'py>(&self, py: Python<'py>, seeds: Vec<u32>) -> PyResult<Bound<'py, PyDict>> {
        let b = py.allow_threads(|| crate::nn::imitate::generate(&seeds, &self.pool));
        let d = PyDict::new(py);
        d.set_item("states", f32_bytes(py, &b.states))?;
        d.set_item("actions", f32_bytes(py, &b.actions))?;
        d.set_item("offsets", u32_bytes(py, &b.offsets))?;
        d.set_item("labels", u32_bytes(py, &b.labels))?;
        d.set_item("misses", b.misses)?;
        d.set_item("forced", b.forced)?;
        Ok(d)
    }
}

/// 网络和规则机器人对打：specs 是 [(种子, 统计压队友的座位, [座位 0-3 各是 "net" 或 (难度, 参数或 None)])]。
/// 循环：pending() 拿到在等网络的局的特征 → 网络打分 → apply(局下标, 选择)，直到 done
#[pyclass(name = "Arena", module = "guandan_rs", unsendable)]
struct PyArena {
    arena: crate::nn::arena::Arena,
}

#[pymethods]
impl PyArena {
    #[new]
    #[pyo3(signature = (specs, threads = 24))]
    fn new(py: Python<'_>, specs: &Bound<'_, PyList>, threads: usize) -> PyResult<Self> {
        use crate::nn::arena::{Game, SeatKind};
        let mut games = Vec::with_capacity(specs.len());
        for item in specs.iter() {
            let (seed, watch, seats): (u32, u8, Bound<'_, PyList>) = item.extract()?;
            if seats.len() != 4 {
                return Err(PyValueError::new_err("要 4 个座位"));
            }
            let mut kinds = [SeatKind::Net; 4];
            for (i, s) in seats.iter().enumerate() {
                kinds[i] = if s.extract::<String>().is_ok_and(|x| x == "net") { SeatKind::Net } else { SeatKind::Bot(policy_from(&s)?) };
            }
            games.push(Game::new(seed, watch, kinds));
        }
        let arena = py.allow_threads(|| crate::nn::arena::Arena::new(games, threads)).map_err(PyRuntimeError::new_err)?;
        Ok(PyArena { arena })
    }

    #[getter]
    fn done(&self) -> bool {
        self.arena.done()
    }

    fn pending<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let arena = &self.arena;
        let (idx, seats, states, actions, offsets) = py.allow_threads(|| arena.pending());
        let d = PyDict::new(py);
        d.set_item("games", u32_bytes(py, &idx))?;
        d.set_item("seats", u32_bytes(py, &seats))?;
        d.set_item("states", f32_bytes(py, &states))?;
        d.set_item("actions", f32_bytes(py, &actions))?;
        d.set_item("offsets", u32_bytes(py, &offsets))?;
        Ok(d)
    }

    fn apply(&mut self, py: Python<'_>, games: Vec<u32>, choices: Vec<u32>) {
        let arena = &mut self.arena;
        py.allow_threads(|| arena.apply(&games, &choices));
    }

    /// 每局：名次、统计座位的压队友次数、网络决策次数
    fn results<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyList>> {
        let out = PyList::empty(py);
        for g in &self.arena.games {
            let d = PyDict::new(py);
            d.set_item("seed", g.seed)?;
            d.set_item("finish_order", g.round.finish_order.clone())?;
            d.set_item("over", g.over())?;
            d.set_item("partner_chances", g.partner_chances)?;
            d.set_item("overtakes", g.overtakes)?;
            d.set_item("needless", g.needless)?;
            d.set_item("net_decisions", g.net_decisions)?;
            d.set_item("let_out", g.let_out)?;
            out.append(d)?;
        }
        Ok(out)
    }
}

/// 牌 id → (花色, 点数)：花色是 "S" "H" "C" "D" "J"（王），点数 2-14，小王 16，大王 17
#[pyfunction]
fn card_info(id: u8) -> PyResult<(String, u8)> {
    if id > 107 {
        return Err(PyValueError::new_err("牌 id 是 0-107"));
    }
    let c = card_by_id(id);
    Ok((suit_letter(c.suit).to_string(), c.rank))
}

/// 批量模拟测速：policy 为 "random"（随机合法动作）或 "easy"（简单机器人）
#[pyfunction]
#[pyo3(signature = (rounds, threads = 24, policy = "easy", seed = 1, rules_json = None))]
fn simulate<'py>(
    py: Python<'py>,
    rounds: u64,
    threads: usize,
    policy: &str,
    seed: u32,
    rules_json: Option<&str>,
) -> PyResult<Bound<'py, PyDict>> {
    let mode = match policy {
        "random" => GameMode::RandomLegal,
        "easy" => GameMode::Easy,
        _ => return Err(PyValueError::new_err("policy 只能是 random 或 easy")),
    };
    let rules = rules_from(rules_json)?;
    let r = py
        .allow_threads(|| crate::sim::simulate(rounds, threads.max(1), mode, seed, &rules))
        .map_err(PyRuntimeError::new_err)?;
    let d = PyDict::new(py);
    d.set_item("rounds", r.rounds)?;
    d.set_item("matches", r.matches)?;
    d.set_item("steps", r.steps)?;
    d.set_item("seconds", r.seconds)?;
    d.set_item("rounds_per_second", r.rounds as f64 / r.seconds)?;
    Ok(d)
}

#[pymodule]
fn guandan_rs(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<PyEnv>()?;
    m.add_function(wrap_pyfunction!(card_info, m)?)?;
    m.add_function(wrap_pyfunction!(simulate, m)?)?;
    m.add_function(wrap_pyfunction!(duplicate, m)?)?;
    m.add_class::<PyImitation>()?;
    m.add_class::<PyArena>()?;
    m.add("STATE_DIM", crate::nn::features::STATE_DIM)?;
    m.add("ACTION_DIM", crate::nn::features::ACTION_DIM)?;
    use crate::ai::strategy::{DEFAULT_BOT_PARAMS, HARD_BOT_PARAMS, PARAM_NAMES};
    m.add("PARAM_NAMES", PARAM_NAMES.to_vec())?;
    m.add("DEFAULT_PARAMS", DEFAULT_BOT_PARAMS.to_array().to_vec())?;
    m.add("HARD_PARAMS", HARD_BOT_PARAMS.to_array().to_vec())?;
    Ok(())
}
