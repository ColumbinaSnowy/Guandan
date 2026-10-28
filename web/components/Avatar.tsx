import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import type { AvatarId } from '../../src';

/**
 * 头像：写实风 5 个（r1-r5）、卡通风 5 个（c1-c5），都是内联 SVG，不需要图片文件。
 * 每个头像的渐变 id 带上 useId 前缀，同一个头像在页面上出现多次也不会互相干扰。
 */

export const AVATAR_NAMES: Record<AvatarId, string> = {
  r1: '老先生',
  r2: '姑娘',
  r3: '小伙子',
  r4: '阿姨',
  r5: '大叔',
  c1: '熊猫',
  c2: '橘猫',
  c3: '双马尾',
  c4: '棒球帽',
  c5: '蛋仔',
};

export const REALISTIC: readonly AvatarId[] = ['r1', 'r2', 'r3', 'r4', 'r5'];
export const CARTOON: readonly AvatarId[] = ['c1', 'c2', 'c3', 'c4', 'c5'];

type Draw = (g: (name: string) => string) => ComponentChildren;

/** 写实风共用：肤色渐变（中间亮、边缘暗） */
function skinDefs(g: (name: string) => string, light: string, mid: string, dark: string) {
  return (
    <>
      <radialGradient id={g('skin')} cx="45%" cy="40%" r="65%">
        <stop offset="0%" stop-color={light} />
        <stop offset="60%" stop-color={mid} />
        <stop offset="100%" stop-color={dark} />
      </radialGradient>
      <linearGradient id={g('neck')} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={dark} />
        <stop offset="100%" stop-color={mid} />
      </linearGradient>
    </>
  );
}

/** 写实风的一只眼睛：眼白、带渐变的虹膜、瞳孔、高光、上眼睑线 */
function Eye({ x, y, iris, g }: { x: number; y: number; iris: string; g: (name: string) => string }) {
  return (
    <g>
      <path d={`M${x - 6} ${y} Q${x} ${y - 4.5} ${x + 6} ${y} Q${x} ${y + 3.5} ${x - 6} ${y} Z`} fill="#f6f1ea" />
      <circle cx={x} cy={y} r="2.7" fill={`url(#${g('iris')})`} />
      <circle cx={x} cy={y} r="1.2" fill="#140d08" />
      <circle cx={x + 0.9} cy={y - 0.9} r="0.7" fill="#fff" />
      <path d={`M${x - 6.4} ${y + 0.2} Q${x} ${y - 5.2} ${x + 6.4} ${y + 0.2}`} fill="none" stroke="#3a2418" stroke-width="1.1" stroke-linecap="round" />
    </g>
  );
}

function irisDef(g: (name: string) => string, color: string) {
  return (
    <radialGradient id={g('iris')} cx="50%" cy="40%" r="60%">
      <stop offset="0%" stop-color={color} />
      <stop offset="100%" stop-color="#1f140c" />
    </radialGradient>
  );
}

/** 写实风的鼻子（只画阴影）和嘴唇 */
function Nose({ y = 54 }: { y?: number }) {
  return (
    <g fill="none" stroke="#a8684a" stroke-linecap="round" opacity="0.7">
      <path d={`M48 ${y - 10} Q46.5 ${y - 3} 46 ${y}`} stroke-width="0.9" opacity="0.5" />
      <path d={`M45.5 ${y} Q47 ${y + 2.2} 50 ${y + 1.6} Q53 ${y + 2.2} 54.5 ${y}`} stroke-width="1.2" />
    </g>
  );
}

function Lips({ y = 62, color = '#b4544a', smile = 0 }: { y?: number; color?: string; smile?: number }) {
  return (
    <g>
      <path d={`M43.5 ${y} Q47 ${y - 2.2} 50 ${y - 1} Q53 ${y - 2.2} 56.5 ${y} Q50 ${y + 0.6 + smile} 43.5 ${y} Z`} fill={color} />
      <path d={`M43.5 ${y} Q50 ${y + 4 + smile} 56.5 ${y} Q50 ${y + 1 + smile} 43.5 ${y} Z`} fill={color} opacity="0.85" />
      <path d={`M44 ${y} Q50 ${y + 1.2 + smile} 56 ${y}`} fill="none" stroke="#6e2a24" stroke-width="0.7" />
    </g>
  );
}

/** 写实风共用的脸、耳朵、脖子、肩膀 */
function Bust({ g, shirt, shirtDark, collar }: { g: (name: string) => string; shirt: string; shirtDark: string; collar?: ComponentChildren }) {
  return (
    <>
      <path d="M14 100 C 16 82, 30 76, 50 76 C 70 76, 84 82, 86 100 Z" fill={shirt} />
      <path d="M14 100 C 16 86, 24 80, 34 78 L 30 100 Z M86 100 C 84 86, 76 80, 66 78 L 70 100 Z" fill={shirtDark} opacity="0.6" />
      <path d="M42 64 L 42 78 Q 50 84 58 78 L 58 64 Z" fill={`url(#${g('neck')})`} />
      {collar}
      <ellipse cx="29.5" cy="50" rx="3.6" ry="6" fill={`url(#${g('skin')})`} />
      <ellipse cx="70.5" cy="50" rx="3.6" ry="6" fill={`url(#${g('skin')})`} />
      <path d="M30 44 C 30 28, 38 22, 50 22 C 62 22, 70 28, 70 44 C 70 60, 62 72, 50 72 C 38 72, 30 60, 30 44 Z" fill={`url(#${g('skin')})`} />
      {/* 下巴下面和脸颊的阴影，让脸有立体感 */}
      <path d="M36 62 C 40 70, 46 72, 50 72 C 54 72, 60 70, 64 62 C 60 68, 54 70, 50 70 C 46 70, 40 68, 36 62 Z" fill="#7a4a34" opacity="0.18" />
    </>
  );
}

const DRAW: Record<AvatarId, Draw> = {
  // 老先生：花白的头发、谢顶、圆框眼镜、白胡子、皱纹
  r1: (g) => (
    <>
      <defs>
        <radialGradient id={g('bg')} cx="50%" cy="35%" r="75%">
          <stop offset="0%" stop-color="#d9cdb6" />
          <stop offset="100%" stop-color="#8d7b5f" />
        </radialGradient>
        {skinDefs(g, '#f3d2b5', '#dba98a', '#a9725a')}
        {irisDef(g, '#6b4a2e')}
        <linearGradient id={g('hair')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f2f0ea" />
          <stop offset="100%" stop-color="#b9b5ab" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${g('bg')})`} />
      <Bust g={g} shirt="#7b5a3c" shirtDark="#4d3725" collar={<path d="M42 78 L 50 90 L 58 78 L 54 76 L 50 82 L 46 76 Z" fill="#e8e1d2" />} />
      {/* 两鬓的白发，头顶谢顶有反光 */}
      <path d="M29 48 C 27 34, 31 26, 37 24 C 34 30, 33 38, 33 46 Z M71 48 C 73 34, 69 26, 63 24 C 66 30, 67 38, 67 46 Z" fill={`url(#${g('hair')})`} />
      <ellipse cx="46" cy="28" rx="9" ry="3.5" fill="#fff" opacity="0.35" />
      <path d="M36 38 Q41 35.5 46 37.5 M54 37.5 Q59 35.5 64 38" fill="none" stroke="#e8e4dc" stroke-width="2.2" stroke-linecap="round" />
      <Eye x={41} y={45} iris="#6b4a2e" g={g} />
      <Eye x={59} y={45} iris="#6b4a2e" g={g} />
      {/* 皱纹 */}
      <path d="M38 33 Q50 30.5 62 33 M40 30 Q50 28 60 30 M33 47 L 31 49 M67 47 L 69 49 M38 52 Q40 55 39 58 M62 52 Q60 55 61 58" fill="none" stroke="#9a6650" stroke-width="0.8" opacity="0.55" />
      {/* 圆框眼镜 */}
      <g fill="rgba(220, 235, 240, 0.18)" stroke="#5b4a3a" stroke-width="1.4">
        <circle cx="41" cy="45.5" r="7.2" />
        <circle cx="59" cy="45.5" r="7.2" />
      </g>
      <path d="M48.2 45 Q50 43.8 51.8 45 M33.8 44.5 L 30 43 M66.2 44.5 L 70 43" fill="none" stroke="#5b4a3a" stroke-width="1.4" />
      <Nose y={56} />
      {/* 白胡子 */}
      <path d="M40 61 C 43 58, 47 58.5, 50 60 C 53 58.5, 57 58, 60 61 C 57 64, 53 63, 50 62 C 47 63, 43 64, 40 61 Z" fill="#ece9e2" />
      <path d="M45 65 Q50 66.5 55 65" fill="none" stroke="#8c4a3e" stroke-width="1.2" stroke-linecap="round" />
    </>
  ),

  // 姑娘：黑色长直发、齐刘海、红唇、珍珠耳环
  r2: (g) => (
    <>
      <defs>
        <radialGradient id={g('bg')} cx="50%" cy="35%" r="75%">
          <stop offset="0%" stop-color="#f1d9d2" />
          <stop offset="100%" stop-color="#b9877c" />
        </radialGradient>
        {skinDefs(g, '#fbe4d3', '#efc3a6', '#c88d72')}
        {irisDef(g, '#5a3a22')}
        <linearGradient id={g('hair')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#3a2a22" />
          <stop offset="100%" stop-color="#0f0b09" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${g('bg')})`} />
      {/* 披在肩后的长发 */}
      <path d="M24 46 C 22 26, 34 14, 50 14 C 66 14, 78 26, 76 46 L 80 92 L 20 92 Z" fill={`url(#${g('hair')})`} />
      <Bust g={g} shirt="#f4efe6" shirtDark="#cfc6b6" collar={<path d="M43 77 Q50 86 57 77" fill="none" stroke="#cfc6b6" stroke-width="1.5" />} />
      {/* 垂在脸两侧的头发 */}
      <path d="M30 34 C 27 50, 28 66, 32 80 L 37 80 C 34 66, 33 50, 35 36 Z M70 34 C 73 50, 72 66, 68 80 L 63 80 C 66 66, 67 50, 65 36 Z" fill={`url(#${g('hair')})`} />
      {/* 齐刘海和头顶的光泽 */}
      <path d="M30 40 C 29 24, 38 18, 50 18 C 62 18, 71 24, 70 40 C 66 35, 60 34, 50 35 C 40 34, 34 35, 30 40 Z" fill={`url(#${g('hair')})`} />
      <path d="M38 22 Q50 18 62 22" fill="none" stroke="#7a6052" stroke-width="1.5" opacity="0.6" />
      <path d="M36 40.5 Q41 38.5 46 40 M54 40 Q59 38.5 64 40.5" fill="none" stroke="#2a1c15" stroke-width="1.4" stroke-linecap="round" />
      <Eye x={41} y={46} iris="#5a3a22" g={g} />
      <Eye x={59} y={46} iris="#5a3a22" g={g} />
      <path d="M34.5 45.5 L 33.5 44 M65.5 45.5 L 66.5 44" stroke="#2a1c15" stroke-width="0.9" />
      <ellipse cx="38" cy="55" rx="4" ry="2" fill="#e88a7a" opacity="0.3" />
      <ellipse cx="62" cy="55" rx="4" ry="2" fill="#e88a7a" opacity="0.3" />
      <Nose y={56} />
      <Lips y={63} color="#c0353a" smile={0.6} />
      {/* 珍珠耳环 */}
      <circle cx="29.5" cy="57.5" r="1.9" fill="#fbf7ef" stroke="#c9bfae" stroke-width="0.5" />
      <circle cx="70.5" cy="57.5" r="1.9" fill="#fbf7ef" stroke="#c9bfae" stroke-width="0.5" />
    </>
  ),

  // 小伙子：利落的黑色短发、浅浅的胡茬、深蓝衬衫
  r3: (g) => (
    <>
      <defs>
        <radialGradient id={g('bg')} cx="50%" cy="35%" r="75%">
          <stop offset="0%" stop-color="#c9d6dc" />
          <stop offset="100%" stop-color="#6f8590" />
        </radialGradient>
        {skinDefs(g, '#f3d0b0', '#dfa984', '#ad7556')}
        {irisDef(g, '#4a3020')}
        <linearGradient id={g('hair')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2c2420" />
          <stop offset="100%" stop-color="#0d0a08" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${g('bg')})`} />
      <Bust
        g={g}
        shirt="#2e4a6b"
        shirtDark="#1b2e45"
        collar={<path d="M40 77 L 50 88 L 60 77 L 56 75 L 50 82 L 44 75 Z" fill="#3c5d84" />}
      />
      {/* 短发：顶上蓬一点，两侧推短 */}
      <path d="M29 44 C 27 26, 37 16, 51 16 C 64 16, 73 25, 71 44 C 69 36, 66 30, 60 28 C 54 31, 44 31, 38 29 C 33 32, 31 37, 29 44 Z" fill={`url(#${g('hair')})`} />
      <path d="M40 20 L 37 27 M47 18 L 45 26 M55 18 L 56 26 M62 21 L 64 27" stroke="#4a3d36" stroke-width="1" opacity="0.7" />
      <path d="M36 39 Q41 36.5 47 38.5 M53 38.5 Q59 36.5 64 39" fill="none" stroke="#1d1410" stroke-width="2" stroke-linecap="round" />
      <Eye x={41} y={45} iris="#4a3020" g={g} />
      <Eye x={59} y={45} iris="#4a3020" g={g} />
      <Nose y={56} />
      {/* 胡茬：下巴一圈淡淡的阴影 */}
      <path d="M37 60 C 40 69, 46 71.5, 50 71.5 C 54 71.5, 60 69, 63 60 C 60 64, 56 66, 50 66 C 44 66, 40 64, 37 60 Z" fill="#3d2a20" opacity="0.18" />
      <Lips y={62.5} color="#a85a4a" />
    </>
  ),

  // 阿姨：烫卷的短发、笑眯眯、红润的脸、翡翠耳坠、红色立领
  r4: (g) => (
    <>
      <defs>
        <radialGradient id={g('bg')} cx="50%" cy="35%" r="75%">
          <stop offset="0%" stop-color="#e8dcc0" />
          <stop offset="100%" stop-color="#a68a5c" />
        </radialGradient>
        {skinDefs(g, '#f8dcc4', '#e8b694', '#bb8164')}
        {irisDef(g, '#5a3a22')}
        <radialGradient id={g('hair')} cx="40%" cy="30%" r="70%">
          <stop offset="0%" stop-color="#6a4532" />
          <stop offset="100%" stop-color="#2b1a12" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${g('bg')})`} />
      <Bust
        g={g}
        shirt="#a8282c"
        shirtDark="#6e171a"
        collar={
          <>
            <path d="M41 74 L 41 80 Q 50 84 59 80 L 59 74 Q 50 78 41 74 Z" fill="#c23a3d" stroke="#e0b25a" stroke-width="0.8" />
            <circle cx="50" cy="83" r="1.3" fill="#e0b25a" />
          </>
        }
      />
      {/* 烫过的卷发：一圈圆圈叠起来 */}
      <g fill={`url(#${g('hair')})`}>
        {[
          [32, 36, 7], [36, 27, 7.5], [44, 21, 8], [53, 20, 8], [61, 23, 7.5], [67, 30, 7], [69, 39, 6], [31, 45, 5.5],
          [40, 26, 6], [50, 25, 6], [58, 27, 6],
        ].map(([cx, cy, r], i) => (
          <circle key={i} cx={cx} cy={cy} r={r} />
        ))}
      </g>
      <path d="M35 25 a3 3 0 0 1 5 0 M47 18 a3 3 0 0 1 5 0 M60 21 a3 3 0 0 1 5 0" fill="none" stroke="#8a634c" stroke-width="0.9" opacity="0.7" />
      <path d="M36.5 39.5 Q41 37.5 45.5 39 M54.5 39 Q59 37.5 63.5 39.5" fill="none" stroke="#3a2418" stroke-width="1.3" stroke-linecap="round" />
      {/* 笑眯眯的眼睛 */}
      <path d="M35.5 46 Q41 41.5 46.5 46 M53.5 46 Q59 41.5 64.5 46" fill="none" stroke="#3a2418" stroke-width="1.6" stroke-linecap="round" />
      <path d="M36 48.5 Q41 50 46 48.5 M54 48.5 Q59 50 64 48.5" fill="none" stroke="#a8684a" stroke-width="0.7" opacity="0.6" />
      <ellipse cx="37" cy="55" rx="5" ry="2.8" fill="#e46f5e" opacity="0.32" />
      <ellipse cx="63" cy="55" rx="5" ry="2.8" fill="#e46f5e" opacity="0.32" />
      <Nose y={55} />
      <Lips y={62} color="#b8433e" smile={1.8} />
      {/* 翡翠耳坠 */}
      <path d="M29.5 55 L 29.5 58" stroke="#e0b25a" stroke-width="0.6" />
      <ellipse cx="29.5" cy="60" rx="1.7" ry="2.3" fill="#3f9b6e" />
      <path d="M70.5 55 L 70.5 58" stroke="#e0b25a" stroke-width="0.6" />
      <ellipse cx="70.5" cy="60" rx="1.7" ry="2.3" fill="#3f9b6e" />
    </>
  ),

  // 大叔：平头、浓眉、络腮胡、灰色夹克
  r5: (g) => (
    <>
      <defs>
        <radialGradient id={g('bg')} cx="50%" cy="35%" r="75%">
          <stop offset="0%" stop-color="#cfd2c4" />
          <stop offset="100%" stop-color="#6e735f" />
        </radialGradient>
        {skinDefs(g, '#e9c19f', '#cf9672', '#9a6347')}
        {irisDef(g, '#3e2818')}
        <linearGradient id={g('beard')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3a2c24" />
          <stop offset="100%" stop-color="#1a120d" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${g('bg')})`} />
      <Bust
        g={g}
        shirt="#5b5f62"
        shirtDark="#34383b"
        collar={<path d="M38 76 L 46 86 L 50 80 L 54 86 L 62 76 L 57 74 L 50 79 L 43 74 Z" fill="#6d7276" />}
      />
      {/* 平头：贴着头皮的一层短发 */}
      <path d="M30 42 C 29 26, 38 19, 50 19 C 62 19, 71 26, 70 42 C 68 33, 62 27, 50 27 C 38 27, 32 33, 30 42 Z" fill="#2a2019" />
      <path d="M33 30 Q50 22 67 30" fill="none" stroke="#4a3b31" stroke-width="2" opacity="0.5" stroke-dasharray="1 2" />
      <path d="M35 39 Q41 35.5 47 38 M53 38 Q59 35.5 65 39" fill="none" stroke="#1d140f" stroke-width="2.8" stroke-linecap="round" />
      <Eye x={41} y={45} iris="#3e2818" g={g} />
      <Eye x={59} y={45} iris="#3e2818" g={g} />
      <Nose y={55} />
      {/* 络腮胡：从鬓角一直连到下巴，嘴巴露出来 */}
      <path
        d="M31 48 C 31 60, 36 72, 50 74 C 64 72, 69 60, 69 48 L 66 50 C 65 58, 61 64, 56 64 C 54 61, 46 61, 44 64 C 39 64, 35 58, 34 50 Z"
        fill={`url(#${g('beard')})`}
      />
      <path d="M44 63.5 Q50 61 56 63.5 Q50 66.5 44 63.5 Z" fill="#9a4a3e" />
      <path d="M42 59 C 45 57, 48 57.5, 50 58.5 C 52 57.5, 55 57, 58 59 C 55 60.5, 52 60, 50 59.5 C 48 60, 45 60.5, 42 59 Z" fill="#241913" />
    </>
  ),

  // 熊猫
  c1: () => (
    <>
      <rect width="100" height="100" fill="#bfe3c9" />
      <circle cx="26" cy="26" r="12" fill="#222" />
      <circle cx="74" cy="26" r="12" fill="#222" />
      <circle cx="50" cy="56" r="34" fill="#fff" stroke="#222" stroke-width="2.5" />
      <ellipse cx="36" cy="52" rx="9" ry="11" fill="#222" transform="rotate(-25 36 52)" />
      <ellipse cx="64" cy="52" rx="9" ry="11" fill="#222" transform="rotate(25 64 52)" />
      <circle cx="37.5" cy="51" r="4" fill="#fff" />
      <circle cx="62.5" cy="51" r="4" fill="#fff" />
      <circle cx="38.5" cy="51.5" r="2.2" fill="#222" />
      <circle cx="61.5" cy="51.5" r="2.2" fill="#222" />
      <ellipse cx="50" cy="65" rx="5" ry="3.5" fill="#222" />
      <path d="M44 71 Q50 76 56 71" fill="none" stroke="#222" stroke-width="2.2" stroke-linecap="round" />
      <ellipse cx="28" cy="68" rx="6" ry="3.5" fill="#ffb3c1" opacity="0.8" />
      <ellipse cx="72" cy="68" rx="6" ry="3.5" fill="#ffb3c1" opacity="0.8" />
    </>
  ),

  // 橘猫
  c2: () => (
    <>
      <rect width="100" height="100" fill="#fde7b0" />
      <path d="M20 46 L 22 12 L 44 30 Z M80 46 L 78 12 L 56 30 Z" fill="#f29b38" stroke="#7a4310" stroke-width="2.5" stroke-linejoin="round" />
      <path d="M25 36 L 26 20 L 37 29 Z M75 36 L 74 20 L 63 29 Z" fill="#ffc9b0" />
      <ellipse cx="50" cy="58" rx="34" ry="30" fill="#f29b38" stroke="#7a4310" stroke-width="2.5" />
      <path d="M44 30 L 46 40 M50 29 L 50 40 M56 30 L 54 40" stroke="#c96a12" stroke-width="3" stroke-linecap="round" />
      <ellipse cx="50" cy="70" rx="16" ry="12" fill="#fff4e3" />
      <ellipse cx="37" cy="54" rx="5" ry="6.5" fill="#2b1a0a" />
      <ellipse cx="63" cy="54" rx="5" ry="6.5" fill="#2b1a0a" />
      <circle cx="38.5" cy="51.5" r="2" fill="#fff" />
      <circle cx="64.5" cy="51.5" r="2" fill="#fff" />
      <path d="M47 64 L 53 64 L 50 67.5 Z" fill="#e8607a" />
      <path d="M50 67.5 Q46 72 42.5 69.5 M50 67.5 Q54 72 57.5 69.5" fill="none" stroke="#7a4310" stroke-width="1.8" stroke-linecap="round" />
      <path d="M20 62 L 34 64 M20 70 L 34 68 M80 62 L 66 64 M80 70 L 66 68" stroke="#7a4310" stroke-width="1.3" stroke-linecap="round" />
    </>
  ),

  // 双马尾女孩
  c3: () => (
    <>
      <rect width="100" height="100" fill="#ffd6e2" />
      <ellipse cx="17" cy="56" rx="10" ry="18" fill="#5a3426" stroke="#2c1810" stroke-width="2" />
      <ellipse cx="83" cy="56" rx="10" ry="18" fill="#5a3426" stroke="#2c1810" stroke-width="2" />
      <path d="M14 36 L 24 42 L 14 46 Z M86 36 L 76 42 L 86 46 Z" fill="#ff5c8a" stroke="#b02a55" stroke-width="1.5" stroke-linejoin="round" />
      <circle cx="21" cy="41" r="3" fill="#ff5c8a" stroke="#b02a55" stroke-width="1.5" />
      <circle cx="79" cy="41" r="3" fill="#ff5c8a" stroke="#b02a55" stroke-width="1.5" />
      <path d="M20 100 C 22 84, 34 80, 50 80 C 66 80, 78 84, 80 100 Z" fill="#7cc6f2" stroke="#2c6c94" stroke-width="2" />
      <circle cx="50" cy="52" r="29" fill="#ffe2cf" stroke="#2c1810" stroke-width="2" />
      <path d="M21 52 C 18 28, 34 20, 50 20 C 66 20, 82 28, 79 52 C 74 40, 66 34, 58 33 C 52 38, 42 40, 32 38 C 27 42, 24 46, 21 52 Z" fill="#5a3426" stroke="#2c1810" stroke-width="2" stroke-linejoin="round" />
      <ellipse cx="40" cy="55" rx="4.5" ry="6" fill="#2c1810" />
      <ellipse cx="60" cy="55" rx="4.5" ry="6" fill="#2c1810" />
      <circle cx="41.5" cy="52.5" r="1.8" fill="#fff" />
      <circle cx="61.5" cy="52.5" r="1.8" fill="#fff" />
      <ellipse cx="33" cy="64" rx="5" ry="3" fill="#ff8fab" opacity="0.7" />
      <ellipse cx="67" cy="64" rx="5" ry="3" fill="#ff8fab" opacity="0.7" />
      <path d="M45 66 Q50 71 55 66" fill="none" stroke="#2c1810" stroke-width="2" stroke-linecap="round" />
    </>
  ),

  // 戴棒球帽的男孩
  c4: () => (
    <>
      <rect width="100" height="100" fill="#cfe6ff" />
      <path d="M18 100 C 20 84, 32 79, 50 79 C 68 79, 80 84, 82 100 Z" fill="#f2c94c" stroke="#8a6a10" stroke-width="2" />
      <circle cx="50" cy="54" r="28" fill="#f7d1b0" stroke="#3b2414" stroke-width="2" />
      <path d="M24 44 C 25 24, 38 16, 52 16 C 66 16, 77 25, 76 42 Z" fill="#e2403a" stroke="#7a1712" stroke-width="2" stroke-linejoin="round" />
      <path d="M22 44 L 88 44 C 86 50, 76 50, 62 47 L 22 47 Z" fill="#c42f2a" stroke="#7a1712" stroke-width="2" stroke-linejoin="round" />
      <circle cx="51" cy="17" r="2.5" fill="#c42f2a" stroke="#7a1712" stroke-width="1.5" />
      <path d="M44 22 Q50 28 58 22" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" opacity="0.8" />
      <path d="M26 48 C 28 52, 30 52, 32 50 M70 48 C 72 52, 74 51, 75 49" fill="none" stroke="#3b2414" stroke-width="2" />
      <circle cx="40" cy="58" r="4" fill="#3b2414" />
      <circle cx="60" cy="58" r="4" fill="#3b2414" />
      <circle cx="41.3" cy="56.6" r="1.4" fill="#fff" />
      <circle cx="61.3" cy="56.6" r="1.4" fill="#fff" />
      <g fill="#c98a5e">
        <circle cx="34" cy="65" r="1" />
        <circle cx="37" cy="67" r="1" />
        <circle cx="33" cy="68" r="1" />
        <circle cx="66" cy="65" r="1" />
        <circle cx="63" cy="67" r="1" />
        <circle cx="67" cy="68" r="1" />
      </g>
      <path d="M43 68 Q50 75 57 68 Z" fill="#fff" stroke="#3b2414" stroke-width="2" stroke-linejoin="round" />
    </>
  ),

  // 蛋仔：掼蛋的吉祥物，一只戴王冠的鸡蛋
  c5: () => (
    <>
      <rect width="100" height="100" fill="#d7efe4" />
      <path d="M50 16 C 70 16, 82 46, 82 66 C 82 84, 68 94, 50 94 C 32 94, 18 84, 18 66 C 18 46, 30 16, 50 16 Z" fill="#fff8e8" stroke="#5c4a2e" stroke-width="2.5" />
      <path d="M30 40 C 34 28, 40 22, 46 20" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" />
      <path d="M36 18 L 39 6 L 45 13 L 50 4 L 55 13 L 61 6 L 64 18 Z" fill="#f2c14e" stroke="#8a5d10" stroke-width="2" stroke-linejoin="round" />
      <circle cx="50" cy="11" r="2" fill="#d23c3c" />
      <path d="M37 56 Q41 51 45 56 M55 56 Q59 51 63 56" fill="none" stroke="#3d2c16" stroke-width="2.8" stroke-linecap="round" />
      <ellipse cx="33" cy="66" rx="6" ry="3.5" fill="#ff9f9f" opacity="0.75" />
      <ellipse cx="67" cy="66" rx="6" ry="3.5" fill="#ff9f9f" opacity="0.75" />
      <path d="M43 66 Q50 76 57 66 Z" fill="#e5484d" stroke="#3d2c16" stroke-width="2" stroke-linejoin="round" />
      <path d="M46 71 Q50 74 54 71" fill="none" stroke="#ff9aa0" stroke-width="2" stroke-linecap="round" />
      {/* 蛋壳上的一道小裂纹 */}
      <path d="M70 40 L 66 45 L 70 48 L 67 53" fill="none" stroke="#5c4a2e" stroke-width="1.5" stroke-linejoin="round" />
    </>
  ),
};

/** 画一个头像（圆形裁切由外层的 CSS 负责） */
export function AvatarImage({ id }: { id: AvatarId }) {
  const uid = useId();
  const g = (name: string) => `av-${uid}-${name}`;
  // 写实风画了半身，放大一些让脸在小圆里也看得清（背景跟着放大，照样铺满）
  const zoom = id.startsWith('r') ? 'translate(50 46) scale(1.3) translate(-50 -46)' : undefined;
  return (
    <svg class="avatar-img" viewBox="0 0 100 100" role="img" aria-label={AVATAR_NAMES[id]}>
      <g transform={zoom}>{DRAW[id](g)}</g>
    </svg>
  );
}

/** 座位上的头像：选了头像就画头像，没选（或者是机器人）就显示名字的第一个字 */
export function AvatarBadge({ avatar, name, class: cls = 'avatar' }: { avatar: AvatarId | null; name: string; class?: string }) {
  return <div class={`${cls}${avatar ? ' has-img' : ''}`}>{avatar ? <AvatarImage id={avatar} /> : name.slice(0, 1) || '?'}</div>;
}

/** 选头像：写实风、卡通风各一行 */
export function AvatarPicker({ value, onPick }: { value: AvatarId | null; onPick(id: AvatarId): void }) {
  const row = (title: string, ids: readonly AvatarId[]) => (
    <div class="avatar-row">
      <span class="avatar-row-title">{title}</span>
      <div class="avatar-choices">
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            class={`avatar-choice${value === id ? ' on' : ''}`}
            onClick={() => onPick(id)}
            aria-pressed={value === id}
            title={AVATAR_NAMES[id]}
            data-avatar={id}
          >
            <AvatarImage id={id} />
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div class="avatar-picker">
      {row('写实', REALISTIC)}
      {row('卡通', CARTOON)}
    </div>
  );
}
