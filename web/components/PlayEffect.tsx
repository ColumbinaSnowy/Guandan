import type { Pattern } from '../../src';

/** 出牌特效的种类 */
export type EffectKind = 'cannon' | 'c4' | 'missile' | 'nuke' | 'lightning' | 'wave' | 'star' | 'plate';

/** 一块区域：坐标相对牌桌（.felt）左上角，单位像素 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * 一次特效。所有动作都只在刚出的这手牌（zone）上和它旁边一点点的范围里，
 * 不从座位飞过牌桌，也不扫过、闪过整张牌桌。
 */
export interface PlayEffectData {
  readonly id: number;
  readonly kind: EffectKind;
  /** 刚出的这手牌在牌桌上的位置 */
  readonly zone: Rect;
  /** 基准尺寸（桌上小牌的高度），特效按它缩放 */
  readonly unit: number;
  /** 炸弹张数（导弹按张数放大） */
  readonly size: number;
}

/** 特效持续多久（毫秒），播完就移除 */
export const EFFECT_MS: Record<EffectKind, number> = {
  cannon: 1200,
  c4: 2000,
  missile: 1600,
  nuke: 2000,
  lightning: 1000,
  wave: 1000,
  star: 900,
  plate: 1000,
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

/** 炸弹类的特效会让刚出的这几张牌震一下（只震牌，不震牌桌） */
export const SHAKES: ReadonlySet<EffectKind> = new Set(['cannon', 'c4', 'missile', 'nuke']);

type Style = Record<string, string | number>;
const px = (n: number) => `${Math.round(n)}px`;
const centerOf = (z: Rect) => ({ x: z.x + z.w / 2, y: z.y + z.h / 2 });

/** 爆炸：火球、冲击波、碎片，delay 毫秒后开始 */
function Boom({ x, y, r, delay, word }: { x: number; y: number; r: number; delay: number; word?: string }) {
  const style: Style = { left: px(x), top: px(y), '--r': px(r), '--d': `${delay}ms` };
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

/** 只亮在牌周围的一团光（代替以前整张牌桌的闪光） */
function Glow({ x, y, r, delay, tone }: { x: number; y: number; r: number; delay: number; tone: 'white' | 'gold' }) {
  return <div class={`fx-glow ${tone}`} style={{ left: px(x), top: px(y), '--r': px(r), '--d': `${delay}ms` }} />;
}

/** 4 张炸弹：炮弹从牌的左上方划一小段弧线落到牌上 */
function Cannon({ e }: { e: PlayEffectData }) {
  const c = centerOf(e.zone);
  const start = { x: e.zone.x - e.unit * 0.2, y: e.zone.y - e.unit * 0.7 };
  const style: Style = {
    left: px(start.x),
    top: px(start.y),
    '--dx': px(c.x - start.x),
    '--dy': px(c.y - start.y),
    '--peak': px(-e.unit * 0.35),
    '--u': px(e.unit),
  };
  return (
    <>
      <div class="fx-arc-x" style={style}>
        <div class="fx-arc-y">
          <div class="fx-cannonball">
            <i class="fx-fuse" />
          </div>
        </div>
      </div>
      <Boom x={c.x} y={c.y} r={e.unit * 0.85} delay={500} word="轰" />
    </>
  );
}

/** 5 张炸弹：C4 落在牌上，倒数 3 2 1 后爆炸 */
function C4({ e }: { e: PlayEffectData }) {
  const c = centerOf(e.zone);
  return (
    <>
      <div class="fx-c4" style={{ left: px(c.x), top: px(c.y), '--u': px(e.unit) }}>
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
      <Boom x={c.x} y={c.y} r={e.unit * 1.0} delay={1050} word="砰" />
    </>
  );
}

/** 6 张以上炸弹：导弹从牌的正上方不远处扎下来，张数越多越大 */
function Missile({ e }: { e: PlayEffectData }) {
  const scale = 1 + Math.max(0, e.size - 6) * 0.15;
  const c = centerOf(e.zone);
  const style: Style = { left: px(c.x), top: px(c.y), '--fall': px(-e.unit * 0.9), '--u': px(e.unit * scale) };
  return (
    <>
      <div class="fx-missile" style={style}>
        <svg viewBox="0 0 40 140" aria-hidden="true">
          <path d="M20 0 C 30 14, 30 26, 30 36 L 30 104 L 10 104 L 10 36 C 10 26, 10 14, 20 0 Z" fill="#e9e6df" stroke="#5a5550" stroke-width="2" />
          <path d="M20 0 C 27 10, 29 18, 29.5 26 L 10.5 26 C 11 18, 13 10, 20 0 Z" fill="#b8322a" />
          <rect x="10" y="60" width="20" height="6" fill="#2a2a2a" />
          <path d="M10 88 L 0 112 L 10 104 Z M30 88 L 40 112 L 30 104 Z" fill="#b8322a" />
          <path class="fx-flame" d="M12 104 C 14 124, 18 132, 20 140 C 22 132, 26 124, 28 104 Z" fill="#ffb02e" />
        </svg>
      </div>
      <Glow x={c.x} y={c.y} r={e.unit * 1.3 * scale} delay={550} tone="white" />
      <Boom x={c.x} y={c.y} r={e.unit * 1.1 * scale} delay={600} word="轰隆" />
    </>
  );
}

/** 四王：牌上方升起一朵小蘑菇云，盖「天王炸」大印；蘑菇云按牌上方剩下的空间缩放，不出牌桌 */
function Nuke({ e }: { e: PlayEffectData }) {
  const c = centerOf(e.zone);
  const room = Math.max(0.4, Math.min(0.75, c.y / (e.unit * 2.4)));
  return (
    <>
      <Glow x={c.x} y={c.y} r={e.unit * 1.5} delay={0} tone="gold" />
      <div class="fx-mushroom" style={{ left: px(c.x), top: px(c.y), '--u': px(e.unit * room) }}>
        <div class="fx-stem" />
        <div class="fx-cap" />
        <div class="fx-cap-glow" />
      </div>
      <Boom x={c.x} y={c.y} r={e.unit * 1.1} delay={150} />
      <div class="fx-crown seal" style={{ left: px(c.x), top: px(c.y) }}>
        天王炸
      </div>
    </>
  );
}

/** 同花顺：一道闪电从牌的正上方劈到牌上，折线每次随机 */
function Lightning({ e }: { e: PlayEffectData }) {
  const c = centerOf(e.zone);
  const top = Math.max(0, e.zone.y - e.unit * 1.2);
  const height = c.y - top;
  const half = e.unit * 0.6;
  const steps = 6;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const jitter = i === 0 || i === steps ? 0 : (Math.random() - 0.5) * e.unit * 0.6;
    pts.push(`${Math.round(half + jitter)},${Math.round((height * i) / steps)}`);
  }
  const d = pts.join(' ');
  return (
    <>
      <svg class="fx-bolt" style={{ left: px(c.x - half), top: px(top) }} width={half * 2} height={height} aria-hidden="true">
        <polyline points={d} fill="none" stroke="#fff6c4" stroke-width={Math.max(3, e.unit * 0.06)} stroke-linejoin="bevel" />
        <polyline points={d} fill="none" stroke="#ffd43b" stroke-width={Math.max(8, e.unit * 0.16)} stroke-linejoin="bevel" opacity="0.35" />
      </svg>
      <Glow x={c.x} y={c.y} r={e.unit * 1.2} delay={0} tone="white" />
      <div class="fx-impact" style={{ left: px(c.x), top: px(c.y), '--u': px(e.unit) }} />
    </>
  );
}

/** 顺子：一道浪只在这手牌的宽度里扫过（外面套一个框，浪出了框就看不见） */
function Wave({ e }: { e: PlayEffectData }) {
  const pad = e.unit * 0.25;
  const box: Style = {
    left: px(e.zone.x - pad),
    top: px(e.zone.y + e.zone.h * 0.35),
    width: px(e.zone.w + pad * 2),
    height: px(e.unit * 0.8),
  };
  return (
    <div class="fx-wave-box" style={box}>
      <div class="fx-wave">
        <svg viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 60 C 25 20, 50 20, 75 60 S 125 100, 150 60 S 190 25, 200 50 L 200 100 L 0 100 Z" fill="rgba(80, 170, 220, 0.6)" />
          <path d="M0 70 C 25 35, 50 35, 75 70 S 125 100, 150 70 S 190 40, 200 60" fill="none" stroke="rgba(235, 250, 255, 0.9)" stroke-width="5" stroke-linecap="round" />
        </svg>
      </div>
    </div>
  );
}

/** 三连对：流星从牌的左上角斜着划过这几张牌，到右下角消失 */
function Star({ e }: { e: PlayEffectData }) {
  const start = { x: e.zone.x - e.unit * 0.2, y: e.zone.y - e.unit * 0.3 };
  const end = { x: e.zone.x + e.zone.w + e.unit * 0.2, y: e.zone.y + e.zone.h * 0.75 };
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

/** 钢板：贴着牌上方一点砸下来，「哐」一声扬起灰尘 */
function Plate({ e }: { e: PlayEffectData }) {
  const c = centerOf(e.zone);
  const width = Math.max(e.zone.w + e.unit * 0.2, e.unit * 1.6);
  return (
    <div class="fx-plate" style={{ left: px(c.x), top: px(c.y), '--u': px(e.unit), '--pw': px(width) }}>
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
