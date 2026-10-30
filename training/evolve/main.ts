/**
 * 规则机器人参数进化（CMA-ES）。用法见 training/evolve/README.md。
 *
 *   npm run evolve -- run --name r1            开始（或加 --resume 从检查点继续）
 *   npm run evolve -- eval --params 文件.json   和默认机器人打复式对局，看强多少
 *
 * 同一个文件既是主进程也是工作线程（worker_threads）。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { DEFAULT_BOT_PARAMS, type BotParams, type Difficulty } from '../../src/game/ai/strategy';
import { CMAES, type CmaState } from './cmaes';
import { addResult, emptyResult, playDuplicate, type DuplicateResult, type Lineup, type Policy } from './match';
import { DEFAULT_ENCODED, KEYS, decode, encode, formatParams, withDefaults } from './space';
import { DEFAULT_LIMITS, ThermalGuard, fmt, readCpu, readGpu } from './thermal';

// ---------------- 工作线程 ----------------

interface Task {
  id: number;
  lineup: Lineup;
  seeds: number[];
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => {
    let res = emptyResult();
    for (const seed of task.seeds) res = addResult(res, playDuplicate(seed, task.lineup));
    parentPort!.postMessage({ id: task.id, res });
  });
}

// ---------------- 主进程 ----------------

class Pool {
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private waiting: (() => void)[] = [];

  constructor(size: number, private readonly guard: ThermalGuard | null) {
    const file = fileURLToPath(import.meta.url);
    for (let i = 0; i < size; i++) {
      const w = new Worker(file);
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  private async acquire(): Promise<Worker> {
    for (;;) {
      if (this.guard?.paused) await this.guard.waitCool();
      const w = this.idle.pop();
      if (w) return w;
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }

  private release(w: Worker): void {
    this.idle.push(w);
    this.waiting.shift()?.();
  }

  async run(tasks: Task[]): Promise<DuplicateResult[]> {
    const results: DuplicateResult[] = new Array(tasks.length);
    await Promise.all(
      tasks.map(async (task, i) => {
        const w = await this.acquire();
        results[i] = await new Promise<DuplicateResult>((resolveTask, reject) => {
          const onMsg = (m: { id: number; res: DuplicateResult }) => {
            w.off('error', reject);
            resolveTask(m.res);
          };
          w.once('message', onMsg);
          w.once('error', reject);
          w.postMessage(task);
        });
        this.release(w);
      }),
    );
    return results;
  }

  close(): Promise<number[]> {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

/** 32 位整数混合（splitmix 风格），用来从 (运行种子, 代数, 序号) 得到一副牌的种子 */
function hash32(...parts: number[]): number {
  let h = 0x9e3779b9;
  for (const p of parts) {
    h = Math.imul(h ^ (p >>> 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

const CHUNK = 20;

/** 一组牌（seeds）上，lineup 分成若干个任务 */
function tasksFor(lineup: Lineup, seeds: readonly number[], idBase: number): Task[] {
  const out: Task[] = [];
  for (let i = 0; i < seeds.length; i += CHUNK) out.push({ id: idBase + out.length, lineup, seeds: seeds.slice(i, i + CHUNK) });
  return out;
}

const bot = (difficulty: Difficulty, params?: BotParams): Policy => ({ difficulty, params });
const sameTeam = (p: Policy): readonly [Policy, Policy] => [p, p];
const perRound = (r: DuplicateResult) => r.score / Math.max(1, r.rounds);

// ---------------- 命令行参数 ----------------

function parseArgs(argv: string[]): { cmd: string; opts: Map<string, string> } {
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
  const opts = new Map<string, string>();
  const rest = cmd === argv[0] ? argv.slice(1) : argv;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`看不懂的参数：${a}`);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts.set(a.slice(2), 'true');
    else {
      opts.set(a.slice(2), next);
      i++;
    }
  }
  return { cmd, opts };
}

interface Common {
  threads: number;
  guard: ThermalGuard;
  log: (msg: string) => void;
}

async function common(opts: Map<string, string>, logFile: string | null): Promise<Common> {
  const max = availableParallelism();
  const threads = Math.min(Number(opts.get('threads') ?? 24), max);
  if (!(threads >= 1)) throw new Error('--threads 必须是正整数');
  const log = (msg: string) => {
    const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`;
    console.log(line);
    if (logFile) appendFileSync(logFile, line + '\n');
  };
  const requireCpu = opts.get('no-cpu-temp') !== 'true';
  const lhmUrl = opts.get('lhm-url') ?? 'http://127.0.0.1:8085/data.json';
  const guard = new ThermalGuard({
    limits: {
      cpuPause: Number(opts.get('cpu-max') ?? DEFAULT_LIMITS.cpuPause),
      gpuPause: Number(opts.get('gpu-max') ?? DEFAULT_LIMITS.gpuPause),
      cpuResume: Number(opts.get('cpu-resume') ?? DEFAULT_LIMITS.cpuResume),
      gpuResume: Number(opts.get('gpu-resume') ?? DEFAULT_LIMITS.gpuResume),
    },
    lhmUrl,
    requireCpu,
    intervalMs: 10_000,
    log,
  });
  // 先读一次：读不到 CPU 温度就不开始
  const [cpu, gpu] = await Promise.all([readCpu(lhmUrl), readGpu()]);
  const first = { cpu, gpu };
  if (first.cpu === null && requireCpu) {
    throw new Error(
      '读不到 CPU 温度，不开始。请以管理员身份运行 LibreHardwareMonitor，并打开 Options → Remote Web Server（端口 8085）；' +
        '确实要不监控 CPU 温度就加 --no-cpu-temp。',
    );
  }
  guard.last = first;
  log(`线程 ${threads}（本机 ${max}），温度 CPU ${fmt(first.cpu)}${requireCpu ? '' : '（未监控）'}，GPU ${fmt(first.gpu)}`);
  guard.start();
  return { threads, guard, log };
}

/** 同一个运行只能有一个进程在跑（两个进程会抢着写同一个检查点，速度也减半） */
function lockRun(file: string): void {
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      // 进程已经不在了：上次异常退出留下的锁，可以接管
    }
    if (alive && pid !== process.pid) throw new Error(`这个运行已经有进程（PID ${pid}）在跑，不要重复启动`);
  }
  writeFileSync(file, String(process.pid));
  process.on('exit', () => rmSync(file, { force: true }));
}

function atomicWrite(file: string, text: string): void {
  writeFileSync(file + '.tmp', text);
  renameSync(file + '.tmp', file);
}

// ---------------- run：进化 ----------------

interface RunState {
  version: 1;
  config: {
    seed: number;
    pairs: number;
    base: Difficulty;
    opponents: Difficulty[];
    valPairs: number;
    valEvery: number;
  };
  cma: CmaState;
  /** 验证集上最好的一组 */
  best: { generation: number; fitness: number; params: BotParams } | null;
  /** 默认参数在验证集上的成绩（对照） */
  baseline: number | null;
  totalRounds: number;
  seconds: number;
}

async function run(opts: Map<string, string>): Promise<void> {
  const name = opts.get('name') ?? 'default';
  const dir = resolve('training/runs', name);
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'state.json');
  const metricsPath = join(dir, 'metrics.jsonl');
  lockRun(join(dir, 'run.lock'));
  const { threads, guard, log } = await common(opts, join(dir, 'log.txt'));

  let state: RunState;
  let es: CMAES;
  if (opts.get('resume') === 'true') {
    if (!existsSync(statePath)) throw new Error(`没有检查点：${statePath}`);
    state = JSON.parse(readFileSync(statePath, 'utf8')) as RunState;
    es = CMAES.fromJSON(state.cma);
    log(`从检查点继续：第 ${es.generation} 代之后，已打 ${state.totalRounds} 局`);
  } else {
    if (existsSync(statePath) && opts.get('overwrite') !== 'true') {
      throw new Error(`${statePath} 已存在：继续请加 --resume，重新开始请换个 --name 或加 --overwrite`);
    }
    const n = KEYS.length;
    const lambda = Number(opts.get('popsize') ?? 4 + Math.floor(3 * Math.log(n)) + 4);
    const seed = Number(opts.get('seed') ?? 20261030);
    // --init：从一组已有的参数（例如上一轮的 best-params.json）出发，缺的参数用默认值
    const initFile = opts.get('init');
    const start = initFile ? encode(withDefaults(JSON.parse(readFileSync(initFile, 'utf8')) as Partial<BotParams>)) : DEFAULT_ENCODED;
    if (initFile) log(`从 ${initFile} 出发`);
    es = new CMAES(start, Number(opts.get('sigma') ?? 0.15), { lambda, seed });
    state = {
      version: 1,
      config: {
        seed,
        pairs: Number(opts.get('pairs') ?? 400),
        base: (opts.get('base') ?? 'hard') as Difficulty,
        opponents: (opts.get('opponents') ?? 'normal,hard').split(',') as Difficulty[],
        valPairs: Number(opts.get('val-pairs') ?? 2000),
        valEvery: Number(opts.get('val-every') ?? 5),
      },
      cma: es.toJSON(),
      best: null,
      baseline: null,
      totalRounds: 0,
      seconds: 0,
    };
    writeFileSync(metricsPath, '');
  }
  const cfg = state.config;
  const gens = Number(opts.get('gens') ?? 60);
  const pool = new Pool(threads, guard);
  log(
    `运行 ${name}：${KEYS.length} 个参数，每代 ${es.lambda} 个候选，每个候选打 ${cfg.pairs} 副复式（${cfg.pairs * 2} 局），` +
      `对手 ${cfg.opponents.join('、')}，目标第 ${gens} 代`,
  );

  /** 在一组牌上评估若干组参数，对每个对手打同样多的牌（同一代所有候选用同一批牌，减少噪声） */
  const evaluate = async (paramsList: BotParams[], seedsOf: (i: number) => number, pairs: number) => {
    const perOpp = Math.max(1, Math.round(pairs / cfg.opponents.length));
    const tasks: Task[] = [];
    const owner: number[] = [];
    paramsList.forEach((params, c) => {
      cfg.opponents.forEach((opp, o) => {
        const seeds = Array.from({ length: perOpp }, (_, i) => seedsOf(o * perOpp + i));
        const lineup: Lineup = { us: sameTeam(bot(cfg.base, params)), them: sameTeam(bot(opp)) };
        for (const t of tasksFor(lineup, seeds, tasks.length)) {
          tasks.push(t);
          owner.push(c);
        }
      });
    });
    const results = await pool.run(tasks);
    const sums = paramsList.map(() => emptyResult());
    results.forEach((r, i) => (sums[owner[i]] = addResult(sums[owner[i]], r)));
    return sums;
  };
  const valSeed = (i: number) => hash32(cfg.seed, 0x7a11da7e, i);

  if (state.baseline === null) {
    const t0 = Date.now();
    const [r] = await evaluate([DEFAULT_BOT_PARAMS], valSeed, cfg.valPairs);
    state.baseline = perRound(r);
    log(`默认参数在验证集上：每局 ${signed(state.baseline)} 级（${r.rounds} 局，${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  }

  while (es.generation < gens) {
    const t0 = Date.now();
    const g = es.generation;
    const xs = es.ask();
    const decoded = xs.map(decode);
    const sums = await evaluate(
      decoded.map((d) => d.params),
      (i) => hash32(cfg.seed, g + 1, i),
      cfg.pairs,
    );
    const fitness = sums.map((r, i) => perRound(r) - decoded[i].penalty);
    es.tell(xs, fitness.map((f) => -f));
    const rounds = sums.reduce((n, r) => n + r.rounds, 0);
    const errors = sums.reduce((n, r) => n + r.errors, 0);
    const seconds = (Date.now() - t0) / 1000;
    state.totalRounds += rounds;
    state.seconds += seconds;

    const metric: Record<string, unknown> = {
      generation: es.generation,
      time: new Date().toISOString(),
      bestFitness: Math.max(...fitness),
      meanFitness: fitness.reduce((s, f) => s + f, 0) / fitness.length,
      sigma: es.sigma,
      roundsPerSecond: rounds / seconds,
      totalRounds: state.totalRounds,
      errors,
      cpu: guard.last.cpu,
      gpu: guard.last.gpu,
      pauses: guard.pauses,
      mean: decode(es.mean).params,
    };

    let valText = '';
    if (es.generation % cfg.valEvery === 0 || es.generation === gens) {
      const params = decode(es.mean).params;
      const [r] = await evaluate([params], valSeed, cfg.valPairs);
      const v = perRound(r);
      metric.validation = v;
      metric.doubleRate = r.doubles / r.rounds;
      metric.overtakeRate = r.overtakes / Math.max(1, r.partnerChances);
      valText = `，验证 ${signed(v)}（默认 ${signed(state.baseline)}）`;
      if (!state.best || v > state.best.fitness) {
        state.best = { generation: es.generation, fitness: v, params };
        atomicWrite(join(dir, 'best-params.json'), JSON.stringify(params, null, 2) + '\n');
        valText += ' ★新纪录';
      }
    }
    appendFileSync(metricsPath, JSON.stringify(metric) + '\n');
    state.cma = es.toJSON();
    atomicWrite(statePath, JSON.stringify(state));
    log(
      `第 ${es.generation} 代：最好 ${signed(Math.max(...fitness))}，平均 ${signed(metric.meanFitness as number)}，` +
        `σ ${es.sigma.toFixed(3)}，${(rounds / seconds).toFixed(0)} 局/秒，CPU ${fmt(guard.last.cpu)} GPU ${fmt(guard.last.gpu)}` +
        (errors ? `，⚠ 决策出错 ${errors} 次` : '') +
        valText,
    );
  }

  guard.stop();
  await pool.close();
  log(`完成。共 ${state.totalRounds} 局，${(state.seconds / 60).toFixed(1)} 分钟，过热暂停 ${guard.pauses} 次`);
  if (state.best) log(`验证集上最好的是第 ${state.best.generation} 代（${signed(state.best.fitness)}）：\n${formatParams(state.best.params)}`);
}

// ---------------- eval：复式评估 ----------------

async function evalCmd(opts: Map<string, string>): Promise<void> {
  const { threads, guard, log } = await common(opts, null);
  const file = opts.get('params');
  const params = file ? withDefaults(JSON.parse(readFileSync(file, 'utf8')) as Partial<BotParams>) : DEFAULT_BOT_PARAMS;
  const base = (opts.get('base') ?? 'hard') as Difficulty;
  const pairs = Number(opts.get('pairs') ?? 10000);
  const seed = Number(opts.get('seed') ?? 99991);
  const pool = new Pool(threads, guard);
  const me = bot(base, params);
  const seeds = Array.from({ length: pairs }, (_, i) => hash32(seed, 0xe7a1, i));

  log(`评估 ${file ?? '默认参数'}（${base}），每项 ${pairs} 副复式（${pairs * 2} 局，同一批牌）`);
  if (file) log('\n' + formatParams(params));
  const cases: { label: string; lineup: Lineup }[] = [
    { label: '两人都用它  对  普通×2', lineup: { us: sameTeam(me), them: sameTeam(bot('normal')) } },
    { label: '两人都用它  对  困难×2', lineup: { us: sameTeam(me), them: sameTeam(bot('hard')) } },
    { label: '它+普通     对  普通×2', lineup: { us: [me, bot('normal')], them: sameTeam(bot('normal')) } },
    { label: '它+困难     对  困难×2', lineup: { us: [me, bot('hard')], them: sameTeam(bot('hard')) } },
  ];
  console.log('\n阵容                         每局升级差   头游率   双上率   被双上率   压队友率');
  for (const c of cases) {
    const t0 = Date.now();
    const r = (await pool.run(tasksFor(c.lineup, seeds, 0))).reduce(addResult, emptyResult());
    const se = stderr(r);
    console.log(
      `${c.label.padEnd(26, ' ')}  ${signed(perRound(r))}±${se.toFixed(3)}   ${pct(r.wins / r.rounds)}   ${pct(r.doubles / r.rounds)}   ` +
        `${pct(r.doubled / r.rounds)}     ${pct(r.overtakes / Math.max(1, r.partnerChances))}` +
        `   (${(r.rounds / ((Date.now() - t0) / 1000)).toFixed(0)} 局/秒${r.errors ? `，⚠ 出错 ${r.errors}` : ''})`,
    );
  }
  guard.stop();
  await pool.close();
}

/** 「每局升级差」的标准误：按每副复式的分数算方差（一副复式 = 2 局） */
function stderr(r: DuplicateResult): number {
  if (r.pairs < 2) return NaN;
  const mean = r.score / r.pairs;
  const variance = (r.sq - r.pairs * mean * mean) / (r.pairs - 1);
  return Math.sqrt(variance / r.pairs) / 2;
}

const signed = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(3);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`.padStart(6);

if (isMainThread) {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const main = cmd === 'run' ? run : cmd === 'eval' ? evalCmd : null;
  if (!main) {
    console.error(`不认识的命令 ${cmd}，可用：run、eval`);
    process.exit(2);
  }
  main(opts).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
