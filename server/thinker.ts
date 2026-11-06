/**
 * 大师机器人的推演放在 worker 线程里算，不卡住游戏服务器的主线程（主线程卡住时所有房间都会停）。
 * 正式环境：cli.ts 用打包后的同一个文件（server.cjs）起 worker，worker 里调用 runThinkerWorker。
 */
import { Worker, parentPort } from 'node:worker_threads';
import { DEFAULT_LOOKAHEAD, decideMove, lookaheadDecision, type BotDecision, type BotView } from '../src/game';

interface Request {
  readonly id: number;
  readonly view: BotView;
  readonly deadline: number;
}
type Reply = { readonly id: number; readonly decision: BotDecision } | { readonly id: number; readonly error: string };

/** worker 线程里：收到局面就推演，到 deadline 为止；排队排过了时间就直接按困难出 */
export function runThinkerWorker(): void {
  parentPort!.on('message', ({ id, view, deadline }: Request) => {
    let reply: Reply;
    try {
      const decision = Date.now() >= deadline ? decideMove(view, 'hard') : lookaheadDecision(view, { ...DEFAULT_LOOKAHEAD, deadline });
      reply = { id, decision };
    } catch (e) {
      reply = { id, error: e instanceof Error ? e.message : String(e) };
    }
    parentPort!.postMessage(reply);
  });
}

/** 主线程里：把推演请求交给 worker（服务器只有 2 个核，默认 1 个 worker，请求排队） */
export class ThinkerPool {
  private readonly workers: Worker[] = [];
  private readonly waiting = new Map<number, { resolve: (d: BotDecision) => void; reject: (e: Error) => void }>();
  private nextId = 0;
  private turn = 0;

  constructor(
    private readonly file: string,
    size = 1,
    private readonly log: (line: string) => void = () => {},
  ) {
    for (let i = 0; i < size; i++) this.workers.push(this.spawn(i));
  }

  private spawn(index: number): Worker {
    const w = new Worker(this.file);
    w.unref();
    w.on('message', (r: Reply) => {
      const job = this.waiting.get(r.id);
      if (!job) return;
      this.waiting.delete(r.id);
      if ('error' in r) job.reject(new Error(r.error));
      else job.resolve(r.decision);
    });
    w.on('error', (e) => this.log(`推演线程出错：${e.message}`));
    w.on('exit', (code) => {
      // 线程意外退出：等它的请求都算失败（房间会改用困难的打法），再起一个新的
      this.log(`推演线程退出（${code}），重新启动`);
      for (const [id, job] of this.waiting) {
        this.waiting.delete(id);
        job.reject(new Error('推演线程退出'));
      }
      this.workers[index] = this.spawn(index);
    });
    return w;
  }

  readonly think = (view: BotView, deadline: number): Promise<BotDecision> =>
    new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      const w = this.workers[this.turn++ % this.workers.length];
      w.postMessage({ id, view, deadline } satisfies Request);
    });

  async close(): Promise<void> {
    const ws = this.workers.splice(0);
    for (const w of ws) w.removeAllListeners('exit');
    await Promise.all(ws.map((w) => w.terminate()));
  }
}
