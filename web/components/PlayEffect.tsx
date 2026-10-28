import type { Pattern } from '../../src';

/** 出牌特效的种类 */
export type EffectKind = 'cannon' | 'c4' | 'missile' | 'nuke' | 'lightning' | 'wave' | 'star' | 'plate';

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 一次特效：坐标都是相对牌桌（.felt）左上角的像素 */
export interface PlayEffectData {
  readonly id: number;
  readonly kind: EffectKind;
  /** 出牌的人那一边 */
  readonly from: Point;
  /** 打到哪里：炸弹打在被压的那手牌上，其他特效在自己出的牌上 */
  readonly to: Point;
  /** 牌桌大小 */
  readonly width: number;
  readonly height: number;
  /** 基准尺寸（桌上小牌的高度），特效按它缩放 */
  readonly unit: number;
  /** 炸弹张数（导弹按张数放大） */
  readonly size: number;
}

/** 特效持续多久（毫秒），播完就移除 */
export const EFFECT_MS: Record<EffectKind, number> = {
  cannon: 1400,
  c4: 2000,
  missile: 2200,
  nuke: 2400,
  lightning: 1100,
  wave: 1200,
  star: 1100,
  plate: 1100,
};

/** 哪些牌型有特效：单张、对子、三张、三带二没有 */
export function effectFor(p: Pattern): EffectKind | null {
  switch (p.type) {
    case 'bomb':
      return p.cards.length >= 6 ? 'missile' : p.cards.length === 5 ? 'c4' : 'cannon';
    case 'jokerBomb':
      return 'nuke';
    case 'straightFlush':
      return 'lightning';
    case 'straight':
      return 'wave';
    case 'tube':
      return 'star';
    case 'plate':
      return 'plate';
    default:
      return null;
  }
}

/** 炸弹类的特效会震动牌桌 */
export const SHAKES: Partial<Record<EffectKind, string>> = { cannon: 's', c4: 'm', missile: 'l', nuke: 'l' };

type Style = Record<string, string | number>;
const px = (n: number) => `${Math.round(n)}px`;

/** 爆炸：火球、冲击波、碎片，delay 毫秒后开始 */
function Boom({ at, r, delay, word }: { at: Point; r: number; delay: number; word?: string }) {
  const style: Style = { left: px(at.x), top: px(at.y), '--r': px(r), '--d': `${delay}ms` };
  return (
    <div class="fx-boom" style={style}>
      <div class="fx-fireball" />
      <div class="fx-ring" />
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} class="fx-spark" style={{ '--a': `${i * 36 + 12}deg` }} />
      ))}
      {word && <div class="fx-word seal">{word}</div>}
    </div>
  );
}

function Cannon({ e }: { e: PlayEffectData }) {
  const dx = e.to.x - e.from.x;
  const dy = e.to.y - e.from.y;
  // 抛物线：横向匀速，纵向先上后下，最高点比起点和终点都高
  const peak = Math.min(0, dy) - Math.max(e.unit * 1.2, Math.abs(dx) * 0.35);
  const style: Style = { left: px(e.from.x), top: px(e.from.y), '--dx': px(dx), '--dy': px(dy), '--peak': px(peak), '--u': px(e.unit) };
  return (
    <>
      <div class="fx-arc-x" style={style}>
        <div class="fx-arc-y">
          <div class="fx-cannonball">
            <i class="fx-fuse" />
          </div>
        </div>
      </div>
      <Boom at={e.to} r={e.unit * 0.9} delay={650} word="轰" />
    </>
  );
}

function C4({ e }: { e: PlayEffectData }) {
  const style: Style = { left: px(e.to.x), top: px(e.to.y), '--u': px(e.unit) };
  return (
    <>
      <div class="fx-c4" style={style}>
        <svg viewBox="0 0 120 70" aria-hidden="true">
          <rect x="4" y="14" width="112" height="44" rx="4" fill="#c8b98a" stroke="#6b5d3a" stroke-width="3" />
          <rect x="4" y="24" width="112" height="6" fill="#6b5d3a" opacity="0.5" />
          <rect x="4" y="42" width="112" height="6" fill="#6b5d3a" opacity="0.5" />
          <rect x="38" y="4" width="44" height="26" rx="3" fill="#1d1d1d" stroke="#555" stroke-width="2" />
          <path d="M20 14 C 20 2, 34 2, 38 10 M100 14 C 100 2, 86 2, 82 10" fill="none" stroke="#c0392b" stroke-width="3" />
          <path d="M26 14 C 26 6, 34 6, 38 16" fill="none" stroke="#2f6fb5" stroke-width="3" />
          <circle class="fx-led" cx="100" cy="36" r="5" fill="#ff2a2a" />
        </svg>
        <div class="fx-c4-count">
          <span>3</span>
          <span>2</span>
          <span>1</span>
        </div>
      </div>
      <Boom at={e.to} r={e.unit * 1.3} delay={1050} word="砰" />
    </>
  );
}

function Missile({ e }: { e: PlayEffectData }) {
  // 张数越多导弹越大：6 张 1 倍，之后每多一张大 15%
  const scale = 1 + Math.max(0, e.size - 6) * 0.15;
  const launch: Style = { left: px(e.from.x), top: px(e.from.y), '--rise': px(-(e.from.y + e.unit * 3)), '--u': px(e.unit * scale) };
  const strike: Style = { left: px(e.to.x), top: px(e.to.y), '--fall': px(-(e.to.y + e.unit * 3)), '--u': px(e.unit * scale) };
  // 每次都新建元素：同一个元素不能在页面上出现两次
  const body = () => (
    <svg viewBox="0 0 40 140" aria-hidden="true">
      <path d="M20 0 C 30 14, 30 26, 30 36 L 30 104 L 10 104 L 10 36 C 10 26, 10 14, 20 0 Z" fill="#e9e6df" stroke="#5a5550" stroke-width="2" />
      <path d="M20 0 C 27 10, 29 18, 29.5 26 L 10.5 26 C 11 18, 13 10, 20 0 Z" fill="#b8322a" />
      <rect x="10" y="60" width="20" height="6" fill="#2a2a2a" />
      <path d="M10 88 L 0 112 L 10 104 Z M30 88 L 40 112 L 30 104 Z" fill="#b8322a" />
      <path class="fx-flame" d="M12 104 C 14 124, 18 132, 20 140 C 22 132, 26 124, 28 104 Z" fill="#ffb02e" />
    </svg>
  );
  return (
    <>
      <div class="fx-missile up" style={launch}>
        {body()}
      </div>
      <div class="fx-missile down" style={strike}>
        {body()}
      </div>
      <div class="fx-flash" style={{ '--d': '1050ms' }} />
      <Boom at={e.to} r={e.unit * 1.7 * scale} delay={1100} word="轰隆" />
    </>
  );
}

/** 四王：最大的牌，不打某一手牌，直接在牌桌正中炸开（蘑菇云往上长，放在中间偏下才放得下） */
function Nuke({ e }: { e: PlayEffectData }) {
  const at = { x: e.width / 2, y: e.height * 0.7 };
  const style: Style = { left: px(at.x), top: px(at.y), '--u': px(e.unit) };
  return (
    <>
      <div class="fx-flash gold" style={{ '--d': '0ms' }} />
      <div class="fx-mushroom" style={style}>
        <div class="fx-stem" />
        <div class="fx-cap" />
        <div class="fx-cap-glow" />
      </div>
      <Boom at={at} r={e.unit * 2} delay={150} />
      <div class="fx-crown seal" style={{ left: px(e.width / 2), top: px(e.height * 0.3) }}>
        天王炸
      </div>
    </>
  );
}

/** 闪电：从牌桌顶上劈到目标，折线每次随机 */
function Lightning({ e }: { e: PlayEffectData }) {
  const steps = 7;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const jitter = i === 0 || i === steps ? 0 : (Math.random() - 0.5) * e.unit * 0.9;
    pts.push(`${Math.round(e.to.x + jitter)},${Math.round(e.to.y * t)}`);
  }
  const d = pts.join(' ');
  return (
    <>
      <svg class="fx-bolt" width={e.width} height={e.height} aria-hidden="true">
        <polyline points={d} fill="none" stroke="#fff6c4" stroke-width={Math.max(3, e.unit * 0.06)} stroke-linejoin="bevel" />
        <polyline points={d} fill="none" stroke="#ffd43b" stroke-width={Math.max(8, e.unit * 0.16)} stroke-linejoin="bevel" opacity="0.35" />
      </svg>
      <div class="fx-flash bolt" style={{ '--d': '0ms' }} />
      <div class="fx-impact" style={{ left: px(e.to.x), top: px(e.to.y), '--u': px(e.unit) }} />
    </>
  );
}

/** 波浪：从出牌的人那一侧横扫过他出的牌 */
function Wave({ e }: { e: PlayEffectData }) {
  const ltr = e.from.x <= e.to.x + 1;
  const style: Style = { top: px(e.to.y), '--u': px(e.unit), '--w': px(e.width) };
  return (
    <div class={`fx-wave${ltr ? '' : ' rtl'}`} style={style}>
      <svg viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 60 C 40 20, 80 20, 120 60 S 200 100, 240 60 S 320 20, 360 60 S 400 80, 400 80 L 400 100 L 0 100 Z" fill="rgba(80, 170, 220, 0.55)" />
        <path d="M0 70 C 40 35, 80 35, 120 70 S 200 100, 240 70 S 320 35, 360 70" fill="none" stroke="rgba(235, 250, 255, 0.85)" stroke-width="5" stroke-linecap="round" />
      </svg>
    </div>
  );
}

/** 流星：从左上方斜着划过目标，拖着长尾巴和星屑 */
function Star({ e }: { e: PlayEffectData }) {
  const start = { x: e.to.x - e.width * 0.45, y: e.to.y - e.height * 0.45 };
  const end = { x: e.to.x + e.width * 0.45, y: e.to.y + e.height * 0.25 };
  const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
  const style: Style = {
    left: px(start.x),
    top: px(start.y),
    '--ex': px(end.x - start.x),
    '--ey': px(end.y - start.y),
    '--angle': `${angle}deg`,
    '--u': px(e.unit),
  };
  return (
    <div class="fx-star" style={style}>
      <div class="fx-star-tail" />
      <svg class="fx-star-head" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 0 L14.5 9.5 L24 12 L14.5 14.5 L12 24 L9.5 14.5 L0 12 L9.5 9.5 Z" fill="#fff8d6" />
      </svg>
    </div>
  );
}

/** 钢板：从上面砸下来，「哐」一声扬起灰尘 */
function Plate({ e }: { e: PlayEffectData }) {
  const style: Style = { left: px(e.to.x), top: px(e.to.y), '--u': px(e.unit) };
  return (
    <div class="fx-plate" style={style}>
      <div class="fx-plate-body">
        <i />
        <i />
        <i />
        <i />
      </div>
      <div class="fx-dust left" />
      <div class="fx-dust right" />
      <div class="fx-word small seal">哐</div>
    </div>
  );
}

const RENDER: Record<EffectKind, (props: { e: PlayEffectData }) => preact.JSX.Element> = {
  cannon: Cannon,
  c4: C4,
  missile: Missile,
  nuke: Nuke,
  lightning: Lightning,
  wave: Wave,
  star: Star,
  plate: Plate,
};

/** 出牌特效层：盖在牌桌上，不挡点击 */
export function PlayEffect({ effect }: { effect: PlayEffectData }) {
  const Render = RENDER[effect.kind];
  return (
    <div class={`fx-layer fx-${effect.kind}-layer`} key={effect.id} aria-hidden="true">
      <Render e={effect} />
    </div>
  );
}
