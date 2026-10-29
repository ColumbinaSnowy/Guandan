/**
 * CMA-ES（协方差矩阵自适应进化策略），按 Hansen 的 purecma 写的最小实现，求最小值。
 * 参数个数只有十几个，每一代都重新做一次特征分解（Jacobi），不做懒更新。
 * 整个状态可以 toJSON / fromJSON，用来存检查点、中断后继续。
 */

/** 可以存进检查点的随机数（mulberry32，状态是一个整数） */
export class SeededRandom {
  constructor(public state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** 标准正态分布（Box-Muller） */
  gaussian(): number {
    let u = 0;
    while (u === 0) u = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next());
  }
}

export interface CmaState {
  n: number;
  lambda: number;
  mean: number[];
  sigma: number;
  C: number[][];
  pc: number[];
  ps: number[];
  counteval: number;
  generation: number;
  rng: number;
}

const zeros = (n: number) => new Array<number>(n).fill(0);
const identity = (n: number): number[][] => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
const norm = (v: readonly number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

/** 对称矩阵特征分解（Jacobi 旋转）：返回特征值和按列排的特征向量 */
export function eigenSymmetric(matrix: readonly (readonly number[])[]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const a = matrix.map((row) => [...row]);
  const v = identity(n);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]), vectors: v };
}

export class CMAES {
  readonly n: number;
  readonly lambda: number;
  private readonly mu: number;
  private readonly weights: number[];
  private readonly mueff: number;
  private readonly cc: number;
  private readonly cs: number;
  private readonly c1: number;
  private readonly cmu: number;
  private readonly damps: number;
  private readonly chiN: number;

  mean: number[];
  sigma: number;
  private C: number[][];
  private pc: number[];
  private ps: number[];
  private B: number[][] = [];
  private D: number[] = [];
  counteval = 0;
  generation = 0;
  readonly rng: SeededRandom;

  constructor(mean: readonly number[], sigma: number, opts: { lambda?: number; seed?: number } = {}) {
    const n = mean.length;
    this.n = n;
    this.lambda = opts.lambda ?? 4 + Math.floor(3 * Math.log(n));
    this.mu = Math.floor(this.lambda / 2);
    const raw = Array.from({ length: this.mu }, (_, i) => Math.log(this.mu + 0.5) - Math.log(i + 1));
    const sum = raw.reduce((s, w) => s + w, 0);
    this.weights = raw.map((w) => w / sum);
    this.mueff = 1 / this.weights.reduce((s, w) => s + w * w, 0);
    this.cc = (4 + this.mueff / n) / (n + 4 + (2 * this.mueff) / n);
    this.cs = (this.mueff + 2) / (n + this.mueff + 5);
    this.c1 = 2 / ((n + 1.3) ** 2 + this.mueff);
    this.cmu = Math.min(1 - this.c1, (2 * (this.mueff - 2 + 1 / this.mueff)) / ((n + 2) ** 2 + this.mueff));
    this.damps = 1 + 2 * Math.max(0, Math.sqrt((this.mueff - 1) / (n + 1)) - 1) + this.cs;
    this.chiN = Math.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n));
    this.mean = [...mean];
    this.sigma = sigma;
    this.C = identity(n);
    this.pc = zeros(n);
    this.ps = zeros(n);
    this.rng = new SeededRandom(opts.seed ?? 1);
    this.decompose();
  }

  private decompose(): void {
    // 保持对称，防止数值误差累积
    for (let i = 0; i < this.n; i++) for (let j = 0; j < i; j++) this.C[i][j] = this.C[j][i] = (this.C[i][j] + this.C[j][i]) / 2;
    const { values, vectors } = eigenSymmetric(this.C);
    this.B = vectors;
    this.D = values.map((v) => Math.sqrt(Math.max(v, 1e-20)));
  }

  /** 生成这一代的 lambda 个候选 */
  ask(): number[][] {
    const out: number[][] = [];
    for (let k = 0; k < this.lambda; k++) {
      const z = Array.from({ length: this.n }, () => this.rng.gaussian());
      const x = this.mean.map((m, i) => {
        let y = 0;
        for (let j = 0; j < this.n; j++) y += this.B[i][j] * this.D[j] * z[j];
        return m + this.sigma * y;
      });
      out.push(x);
    }
    return out;
  }

  /** 告诉它这一代每个候选的代价（越小越好），更新分布 */
  tell(xs: readonly (readonly number[])[], costs: readonly number[]): void {
    const n = this.n;
    this.counteval += xs.length;
    this.generation++;
    const order = costs.map((c, i) => [c, i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const old = this.mean;
    const ys = order.slice(0, this.mu).map((i) => xs[i].map((x, d) => (x - old[d]) / this.sigma));
    const yw = zeros(n);
    ys.forEach((y, k) => y.forEach((v, d) => (yw[d] += this.weights[k] * v)));
    this.mean = old.map((m, d) => m + this.sigma * yw[d]);

    // C^(-1/2) * yw = B * D^-1 * B^T * yw
    const bt = zeros(n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) bt[j] += this.B[i][j] * yw[i];
    const invsqrt = zeros(n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) invsqrt[i] += (this.B[i][j] * bt[j]) / this.D[j];

    const csn = Math.sqrt(this.cs * (2 - this.cs) * this.mueff);
    this.ps = this.ps.map((p, d) => (1 - this.cs) * p + csn * invsqrt[d]);
    const psNorm = norm(this.ps);
    const hsig =
      psNorm / Math.sqrt(1 - (1 - this.cs) ** ((2 * this.counteval) / this.lambda)) / this.chiN < 1.4 + 2 / (n + 1) ? 1 : 0;
    const ccn = Math.sqrt(this.cc * (2 - this.cc) * this.mueff);
    this.pc = this.pc.map((p, d) => (1 - this.cc) * p + hsig * ccn * yw[d]);

    const c1a = this.c1 * (1 - (1 - hsig) * this.cc * (2 - this.cc));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let rankMu = 0;
        ys.forEach((y, k) => (rankMu += this.weights[k] * y[i] * y[j]));
        const v = (1 - c1a - this.cmu) * this.C[i][j] + this.c1 * this.pc[i] * this.pc[j] + this.cmu * rankMu;
        this.C[i][j] = this.C[j][i] = v;
      }
    }
    this.sigma *= Math.exp(Math.min(1, (this.cs / this.damps) * (psNorm / this.chiN - 1)));
    this.decompose();
  }

  /** 每个参数方向上的标准差（sigma * sqrt(C_ii)），用来看收敛到什么程度 */
  stds(): number[] {
    return this.C.map((row, i) => this.sigma * Math.sqrt(row[i]));
  }

  toJSON(): CmaState {
    return {
      n: this.n,
      lambda: this.lambda,
      mean: this.mean,
      sigma: this.sigma,
      C: this.C,
      pc: this.pc,
      ps: this.ps,
      counteval: this.counteval,
      generation: this.generation,
      rng: this.rng.state,
    };
  }

  static fromJSON(s: CmaState): CMAES {
    const es = new CMAES(s.mean, s.sigma, { lambda: s.lambda, seed: s.rng });
    es.C = s.C.map((r) => [...r]);
    es.pc = [...s.pc];
    es.ps = [...s.ps];
    es.counteval = s.counteval;
    es.generation = s.generation;
    es.decompose();
    return es;
  }
}
