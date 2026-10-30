/**
 * TypeScript 引擎和 Rust 引擎（training/engine）的一致性测试，以及两边的测速。
 *
 *   npm run parity                     全部用例（约 200 万 identify、50 万 enumerate、200 万比大小、50 万结算进贡、10 万场比赛）
 *   npm run parity -- --quick          每样只跑 1%，几十秒
 *   npm run parity -- --suites games   只跑某几样（identify,enumerate,compare,tribute,games）
 *   npm run parity -- bench            测速：TypeScript 单线程和 24 线程（Rust 的用 cargo run --release --bin bench）
 *
 * 做法：TypeScript 按块生成输入、算出标准输出的哈希；Rust 读同样的输入按块算哈希，逐块比较。
 * 有不一致的块时，两边把那一块逐行写出来，打印第一处不同。
 * 同一个文件既是主进程也是工作线程（worker_threads）。
 */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { DEFAULT_RULES } from '../../src/rules';
import { Hasher } from './canon';
import { FULL_SIZES, RULES, UNIT_CHUNK, chunkRng, makeCase, type UnitSuite } from './cases';
import { gameCase, runMatch, type GameMode, type GameStats } from './games';
import { BOT_PARAMS, botCase, dupLine, runBotMatch } from './bots';
import { DEFAULT_LIMITS, ThermalGuard, fmt, readCpu } from '../evolve/thermal';

type Suite = UnitSuite | 'games' | 'bots' | 'dup';
const ALL_SUITES: Suite[] = ['identify', 'enumerate', 'compare', 'tribute', 'games', 'bots', 'dup'];
const GAMES_FULL = 100_000;
const GAMES_CHUNK = 50;
const GAMES_BASE = 0x6a09e667;
/** 普通、困难机器人整场比赛 */
const BOTS_FULL = 10_000;
const BOTS_CHUNK = 20;
const BOTS_BASE = 0xbb67ae85;
/** 复式对局 */
const DUP_FULL = 20_000;
const DUP_CHUNK = 100;
const DUP_BASE = 0x3c6ef372;
const isMatchSuite = (s: Suite) => s === 'games' || s === 'bots' || s === 'dup';
const BASES: Partial<Record<Suite, number>> = { games: GAMES_BASE, bots: BOTS_BASE, dup: DUP_BASE };

// ---------------- 工作线程 ----------------

type Task =
  | { id: number; kind: 'gen' | 'dump'; suite: Suite; chunk: number; start: number; count: number }
  | { id: number; kind: 'bench'; mode: GameMode; rounds: number; seed: number };

/** 对联合类型逐个去掉 id */
type NewTask = DistOmit<Task>;
type DistOmit<T> = T extends unknown ? Omit<T, 'id'> : never;

interface TaskResult {
  id: number;
  inputs?: string;
  hash?: string;
  lines?: string[];
  stats?: GameStats;
}

function runTask(task: Task): TaskResult {
  if (task.kind === 'bench') {
    const stats: GameStats = { rounds: 0, steps: 0 };
    for (let i = 0; stats.rounds < task.rounds; i++) {
      runMatch({ seed: (task.seed ^ Math.imul(i, 0x85ebca6b)) >>> 0, rules: DEFAULT_RULES, mode: task.mode }, null, stats);
    }
    return { id: task.id, stats };
  }
  const lines: string[] = [];
  const hasher = new Hasher();
  const emit = task.kind === 'dump' ? (l: string) => lines.push(l) : (l: string) => hasher.line(l);
  if (task.suite === 'games' || task.suite === 'bots' || task.suite === 'dup') {
    const stats: GameStats = { rounds: 0, steps: 0 };
    for (let i = task.start; i < task.start + task.count; i++) {
      if (task.suite === 'games') runMatch(gameCase(GAMES_BASE, i), emit, stats);
      else if (task.suite === 'bots') runBotMatch(botCase(BOTS_BASE, i), emit, stats);
      else emit(dupLine(DUP_BASE, i));
    }
    return { id: task.id, hash: hasher.digest(), lines, stats };
  }
  const rng = chunkRng(task.suite, task.chunk);
  const inputs: string[] = [];
  for (let i = 0; i < task.count; i++) {
    const c = makeCase(task.suite, rng);
    inputs.push(c.input);
    emit(c.output);
  }
  return { id: task.id, inputs: inputs.join('\n') + '\n', hash: hasher.digest(), lines };
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => parentPort!.postMessage(runTask(task)));
}

// ---------------- 主进程 ----------------

class Pool {
  private readonly idle: Worker[] = [];
  private readonly all: Worker[] = [];
  private readonly waiting: ((w: Worker) => void)[] = [];
  private nextId = 0;
  /** 派发每个任务前先等它（过热时暂停） */
  gate: () => Promise<void> = async () => {};

  constructor(size: number) {
    const file = fileURLToPath(import.meta.url);
    for (let i = 0; i < size; i++) {
      const w = new Worker(file);
      this.all.push(w);
      this.idle.push(w);
    }
  }

  run(task: NewTask): Promise<TaskResult> {
    return new Promise((resolveTask, reject) => {
      const go = (w: Worker) => {
        const id = this.nextId++;
        const onMessage = (res: TaskResult) => {
          if (res.id !== id) return;
          w.off('message', onMessage);
          w.off('error', onError);
          this.release(w);
          resolveTask(res);
        };
        const onError = (e: Error) => reject(e);
        w.on('message', onMessage);
        w.on('error', onError);
        w.postMessage({ ...task, id });
      };
      const w = this.idle.pop();
      if (w) void this.gate().then(() => go(w));
      else this.waiting.push(go);
    });
  }

  private release(w: Worker): void {
    const next = this.waiting.shift();
    if (next) void this.gate().then(() => next(w));
    else this.idle.push(w);
  }

  close(): Promise<number[]> {
    return Promise.all(this.all.map((w) => w.terminate()));
  }
}

const ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const DATA = join(ROOT, 'training/parity/.data');
const ENGINE = join(ROOT, 'training/engine');
const PARITY_EXE = join(ENGINE, 'target/release', process.platform === 'win32' ? 'parity.exe' : 'parity');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const log = (msg: string) => console.log(msg);
const fmtNum = (n: number) => n.toLocaleString('en-US');

interface SuitePlan {
  suite: Suite;
  cases: number;
  chunk: number;
}

/** 生成输入和期望哈希，返回 TypeScript 用的秒数 */
async function generate(pool: Pool, plan: SuitePlan): Promise<{ seconds: number; rounds: number; steps: number }> {
  const { suite, cases, chunk } = plan;
  const chunks = Math.ceil(cases / chunk);
  const hashes: string[] = new Array(chunks);
  const pending: (string | undefined)[] = new Array(chunks);
  const fd = isMatchSuite(suite) ? -1 : openSync(join(DATA, `${suite}.txt`), 'w');
  let flushed = 0;
  let done = 0;
  let rounds = 0;
  let steps = 0;
  const started = Date.now();
  let lastReport = started;

  await Promise.all(
    Array.from({ length: chunks }, (_, c) =>
      pool.run({ kind: 'gen', suite, chunk: c, start: c * chunk, count: Math.min(chunk, cases - c * chunk) }).then((res) => {
        hashes[c] = res.hash!;
        rounds += res.stats?.rounds ?? 0;
        steps += res.stats?.steps ?? 0;
        if (fd >= 0) {
          pending[c] = res.inputs!;
          while (flushed < chunks && pending[flushed] !== undefined) {
            writeSync(fd, pending[flushed]!);
            pending[flushed] = undefined;
            flushed++;
          }
        }
        done++;
        if (Date.now() - lastReport > 15_000) {
          lastReport = Date.now();
          log(`  ${suite}：TypeScript 已完成 ${done}/${chunks} 块`);
        }
      }),
    ),
  );
  if (fd >= 0) closeSync(fd);
  const extra = isMatchSuite(suite) ? { base: BASES[suite] } : {};
  writeFileSync(join(DATA, `${suite}.expected.json`), JSON.stringify({ cases, chunk, hashes, ...extra }));
  return { seconds: (Date.now() - started) / 1000, rounds, steps };
}

interface RustCheck {
  suite: string;
  cases: number;
  chunks: number;
  mismatches: number[];
  seconds: number;
}

function rustCheck(suite: Suite): RustCheck {
  const out = execFileSync(PARITY_EXE, ['check', DATA, suite], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return JSON.parse(out) as RustCheck;
}

/** 找出某一块里第一处不同，打印两边的行 */
async function explain(pool: Pool, plan: SuitePlan, chunk: number): Promise<string> {
  const file = join(DATA, `${plan.suite}.rust-dump.txt`);
  execFileSync(PARITY_EXE, ['dump', DATA, plan.suite, String(chunk), file]);
  const rust = readFileSync(file, 'utf8').split('\n');
  if (rust[rust.length - 1] === '') rust.pop();
  const ts = (
    await pool.run({
      kind: 'dump',
      suite: plan.suite,
      chunk,
      start: chunk * plan.chunk,
      count: Math.min(plan.chunk, plan.cases - chunk * plan.chunk),
    })
  ).lines!;
  writeFileSync(join(DATA, `${plan.suite}.ts-dump.txt`), ts.join('\n') + '\n');
  for (let i = 0; i < Math.max(ts.length, rust.length); i++) {
    if (ts[i] !== rust[i]) {
      const cut = (s: string | undefined) => (s === undefined ? '（没有这一行）' : s.length > 1500 ? `${s.slice(0, 1500)}…` : s);
      const context = isMatchSuite(plan.suite) ? ts.slice(Math.max(0, i - 3), i).map((l) => `      ${cut(l)}`).join('\n') : '';
      return [
        `  第 ${chunk} 块第 ${i + 1} 行第一次不同（完整内容：${plan.suite}.ts-dump.txt / ${plan.suite}.rust-dump.txt）`,
        context ? `    之前几行：\n${context}` : '',
        `    TypeScript：${cut(ts[i])}`,
        `    Rust      ：${cut(rust[i])}`,
      ]
        .filter(Boolean)
        .join('\n');
    }
  }
  return `  第 ${chunk} 块逐行比较没有找到不同（哈希不同但内容相同？）`;
}

async function parity(): Promise<void> {
  const quick = process.argv.includes('--quick');
  const threads = Number(arg('--threads') ?? Math.min(24, availableParallelism()));
  const suites = (arg('--suites')?.split(',') ?? ALL_SUITES) as Suite[];
  const scale = quick ? 0.01 : 1;
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(DATA, 'rules.json'), JSON.stringify(RULES));
  writeFileSync(join(DATA, 'params.json'), JSON.stringify(BOT_PARAMS));

  log('编译 Rust（cargo build --release）…');
  execFileSync('cargo', ['build', '--release', '--quiet', '--bin', 'parity'], { cwd: ENGINE, stdio: 'inherit' });

  const pool = new Pool(threads);
  // 温度保护：CPU 超过 90°C 或 GPU 超过 80°C 暂停派发，降温后继续。读不到 CPU 温度时只提示，不拦（快速模式只跑几十秒）
  const lhmUrl = arg('--lhm-url') ?? 'http://127.0.0.1:8085/data.json';
  const cpu = await readCpu(lhmUrl);
  const guard = new ThermalGuard({ limits: DEFAULT_LIMITS, lhmUrl, requireCpu: cpu !== null, intervalMs: 10_000, log });
  if (cpu === null) log(quick ? '读不到 CPU 温度（LibreHardwareMonitor 没开），快速模式照常跑' : '⚠ 读不到 CPU 温度：请以管理员身份打开 LibreHardwareMonitor；现在只看 GPU 温度');
  else log(`CPU ${fmt(cpu)}，温度保护已开启`);
  guard.start();
  pool.gate = () => guard.waitCool();
  const report: string[] = [];
  let failed = false;
  try {
    for (const suite of suites) {
      const plan: SuitePlan =
        suite === 'games'
          ? { suite, cases: Math.round(GAMES_FULL * scale), chunk: GAMES_CHUNK }
          : suite === 'bots'
            ? { suite, cases: Math.round(BOTS_FULL * scale), chunk: BOTS_CHUNK }
            : suite === 'dup'
              ? { suite, cases: Math.round(DUP_FULL * scale), chunk: DUP_CHUNK }
              : { suite, cases: Math.round(FULL_SIZES[suite] * scale), chunk: UNIT_CHUNK };
      const unit = suite === 'dup' ? '副' : isMatchSuite(suite) ? '场' : '条';
      log(`${suite}：${fmtNum(plan.cases)} ${unit}，TypeScript 生成中（${threads} 线程）…`);
      const gen = await generate(pool, plan);
      log(`  TypeScript ${gen.seconds.toFixed(1)} 秒；Rust 对照中…`);
      const check = rustCheck(suite);
      const extra = suite === 'games' || suite === 'bots' ? `，${fmtNum(gen.rounds)} 局，${fmtNum(gen.steps)} 步` : '';
      const line =
        check.mismatches.length === 0
          ? `✔ ${suite.padEnd(9)} ${fmtNum(plan.cases).padStart(9)} ${unit}${extra}，${check.chunks} 块全部一致（TypeScript ${gen.seconds.toFixed(1)} 秒，Rust ${check.seconds.toFixed(1)} 秒）`
          : `✘ ${suite.padEnd(9)} ${check.mismatches.length}/${check.chunks} 块不一致：${check.mismatches.slice(0, 10).join(', ')}${check.mismatches.length > 10 ? ' …' : ''}`;
      log(line);
      report.push(line);
      if (check.mismatches.length > 0) {
        failed = true;
        const detail = await explain(pool, plan, check.mismatches[0]);
        log(detail);
        report.push(detail);
      }
    }
  } finally {
    guard.stop();
    await pool.close();
  }
  if (guard.pauses > 0) report.push(`过热暂停 ${guard.pauses} 次，共 ${guard.pausedSeconds.toFixed(0)} 秒`);
  const summary = `\n${new Date().toISOString()} ${quick ? '（--quick）' : ''}\n${report.join('\n')}\n`;
  writeFileSync(join(DATA, 'report.txt'), summary);
  log(failed ? '\n有不一致，见上面。' : '\n全部一致。');
  if (failed) process.exitCode = 1;
}

/** TypeScript 测速：和 Rust 的 bench 一样的打法、默认规则 */
async function bench(): Promise<void> {
  const rounds = Number(arg('--rounds') ?? 2000);
  const threadList = (arg('--threads') ?? '1,24').split(',').map(Number);
  log('策略        线程   局数     用时(秒)   局/秒      步/秒');
  for (const mode of ['randomLegal', 'easy'] as const) {
    for (const t of threadList) {
      const pool = new Pool(t);
      const n = t === 1 ? Math.ceil(rounds / 8) : rounds;
      const per = Math.ceil(n / t);
      const started = Date.now();
      const parts = await Promise.all(
        Array.from({ length: t }, (_, i) => pool.run({ kind: 'bench', mode, rounds: per, seed: (20261030 ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0 })),
      );
      const seconds = (Date.now() - started) / 1000;
      await pool.close();
      const total = parts.reduce((a, p) => ({ rounds: a.rounds + p.stats!.rounds, steps: a.steps + p.stats!.steps }), { rounds: 0, steps: 0 });
      const name = mode === 'easy' ? '简单机器人' : '随机合法  ';
      log(
        `${name} ${String(t).padStart(4)} ${String(total.rounds).padStart(8)} ${seconds.toFixed(2).padStart(10)} ${(total.rounds / seconds).toFixed(0).padStart(9)} ${(total.steps / seconds).toFixed(0).padStart(10)}`,
      );
    }
  }
}

if (isMainThread) {
  if (!existsSync(ENGINE)) throw new Error(`找不到 ${ENGINE}`);
  const run = process.argv[2] === 'bench' ? bench : parity;
  run().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
