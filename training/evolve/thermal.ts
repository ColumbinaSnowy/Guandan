/**
 * 温度保护：定期读 CPU 和 GPU 温度，过热就暂停，降温后继续。
 * - GPU：nvidia-smi（不需要管理员权限）。
 * - CPU：Windows 不让普通程序读。需要运行 LibreHardwareMonitor（以管理员身份），
 *   并在它的菜单 Options → Remote Web Server 里打开网页服务（默认端口 8085），这里读它的 data.json。
 */
import { execFile } from 'node:child_process';

export interface ThermalLimits {
  /** 超过就暂停 */
  readonly cpuPause: number;
  readonly gpuPause: number;
  /** 两个都降到这以下才继续（两档，避免在临界点来回启停） */
  readonly cpuResume: number;
  readonly gpuResume: number;
}

export const DEFAULT_LIMITS: ThermalLimits = { cpuPause: 90, gpuPause: 80, cpuResume: 80, gpuResume: 70 };

export interface Reading {
  readonly cpu: number | null;
  readonly gpu: number | null;
}

/** 最近一次读不到 GPU 温度的原因（写进日志，方便排查） */
export let gpuError = '';

export function readGpu(): Promise<number | null> {
  return new Promise((resolve) => {
    // CPU 满载时 nvidia-smi 偶尔很慢，多等一会儿
    execFile('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 15_000 }, (err, out) => {
      if (err) {
        gpuError = err.message.split(/\r?\n/)[0];
        return resolve(null);
      }
      const temps = out.split(/\r?\n/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
      gpuError = temps.length > 0 ? '' : `输出看不懂：${out.trim().slice(0, 80)}`;
      resolve(temps.length > 0 ? Math.max(...temps) : null);
    });
  });
}

interface LhmNode {
  Text?: string;
  Value?: string;
  Children?: LhmNode[];
}

/** 在 LibreHardwareMonitor 的传感器树里找 CPU 温度：取「CPU Package」或「Core Max」里最高的 */
export function cpuTempFromLhm(root: LhmNode): number | null {
  const found: number[] = [];
  const walk = (node: LhmNode, inTemps: boolean) => {
    const text = node.Text ?? '';
    const temps = inTemps || text === 'Temperatures';
    if (temps && /^(CPU Package|Core Max|Core \(Tctl\/Tdie\))$/.test(text)) {
      const m = /(-?\d+(?:[.,]\d+)?)\s*°C/.exec(node.Value ?? '');
      if (m) found.push(Number(m[1].replace(',', '.')));
    }
    for (const child of node.Children ?? []) walk(child, temps);
  };
  walk(root, false);
  return found.length > 0 ? Math.max(...found) : null;
}

export async function readCpu(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return cpuTempFromLhm((await res.json()) as LhmNode);
  } catch {
    return null;
  }
}

/**
 * 每隔 intervalMs 读一次温度。paused 为 true 时调用方应停止派发新任务。
 * 读不到 CPU 温度时：requireCpu 为 true 就当作过热（宁可停下也不盲跑），并在日志里说明。
 */
export class ThermalGuard {
  paused = false;
  last: Reading = { cpu: null, gpu: null };
  /** 一共因为过热暂停过几次、累计暂停了多少秒 */
  pauses = 0;
  pausedSeconds = 0;
  private pausedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly opts: {
      limits: ThermalLimits;
      lhmUrl: string;
      requireCpu: boolean;
      intervalMs: number;
      log: (msg: string) => void;
    },
  ) {}

  async check(): Promise<Reading> {
    const [cpu, gpu] = await Promise.all([readCpu(this.opts.lhmUrl), readGpu()]);
    if (gpu === null && this.last.gpu !== null) this.opts.log(`读不到 GPU 温度：${gpuError || '原因不明'}`);
    this.last = { cpu, gpu };
    const { limits, requireCpu } = this.opts;
    const cpuMissing = cpu === null && requireCpu;
    const hot = cpuMissing || (cpu !== null && cpu > limits.cpuPause) || (gpu !== null && gpu > limits.gpuPause);
    const cool = !cpuMissing && (cpu === null || cpu < limits.cpuResume) && (gpu === null || gpu < limits.gpuResume);
    if (!this.paused && hot) {
      this.paused = true;
      this.pauses++;
      this.pausedAt = Date.now();
      this.opts.log(
        cpuMissing
          ? '读不到 CPU 温度（LibreHardwareMonitor 没开或网页服务没打开），暂停，等能读到再继续'
          : `过热暂停：CPU ${fmt(cpu)}，GPU ${fmt(gpu)}（上限 CPU ${limits.cpuPause}°C、GPU ${limits.gpuPause}°C）`,
      );
    } else if (this.paused && cool) {
      this.paused = false;
      this.pausedSeconds += (Date.now() - this.pausedAt) / 1000;
      this.opts.log(`已降温，继续：CPU ${fmt(cpu)}，GPU ${fmt(gpu)}`);
    }
    return this.last;
  }

  start(): void {
    this.timer = setInterval(() => void this.check(), this.opts.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 暂停期间等着，直到可以继续 */
  async waitCool(): Promise<void> {
    while (this.paused) await new Promise((r) => setTimeout(r, 1000));
  }
}

export const fmt = (t: number | null) => (t === null ? '—' : `${t.toFixed(0)}°C`);
