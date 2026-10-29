import { render } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { CardRow } from './components/Card';
import { EFFECT_MS, PlayEffect, SHAKES, type EffectKind, type PlayEffectData } from './components/PlayEffect';
import { parseCards } from '../src';
import './styles.css';

/** 开发用：在一张假牌桌上逐个预览出牌特效（只在 npm run dev 时能打开） */
const KINDS: { kind: EffectKind; label: string; cards: string; size: number }[] = [
  { kind: 'cannon', label: '4 张炸弹：炮弹', cards: '♠9 ♣9 ♦9 ♥9', size: 4 },
  { kind: 'c4', label: '5 张炸弹：C4', cards: '♠9 ♣9 ♦9 ♥9 ♠9', size: 5 },
  { kind: 'missile', label: '6 张炸弹：洲际导弹', cards: '♠9 ♣9 ♦9 ♥9 ♠9 ♣9', size: 6 },
  { kind: 'missile', label: '8 张炸弹：更大的导弹', cards: '♠9 ♣9 ♦9 ♥9 ♠9 ♣9 ♦9 ♥9', size: 8 },
  { kind: 'nuke', label: '四王：天王炸', cards: '小王 小王 大王 大王', size: 4 },
  { kind: 'lightning', label: '同花顺：闪电', cards: '♠5 ♠6 ♠7 ♠8 ♠9', size: 5 },
  { kind: 'wave', label: '顺子：波浪', cards: '♠5 ♣6 ♦7 ♠8 ♥9', size: 5 },
  { kind: 'star', label: '三连对：流星', cards: '♠5 ♣5 ♠6 ♦6 ♠7 ♥7', size: 6 },
  { kind: 'plate', label: '钢板：砸下来', cards: '♠5 ♣5 ♦5 ♠6 ♦6 ♥6', size: 6 },
];

const UNIT = 80;

function Preview() {
  const felt = useRef<HTMLDivElement>(null);
  const [effect, setEffect] = useState<PlayEffectData | null>(null);
  const [played, setPlayed] = useState<string>('♠3 ♣3');
  const [from, setFrom] = useState<'bottom' | 'left' | 'right' | 'top'>('left');

  const play = (i: number) => {
    const k = KINDS[i];
    setPlayed(k.cards);
    // 等新出的牌画出来再量它的位置（和牌桌上一样，特效只在这手牌上播）
    window.setTimeout(() => {
      const el = felt.current!;
      const box = el.getBoundingClientRect();
      const r = el.querySelector(`.play-zone.${from} .played .card-row`)!.getBoundingClientRect();
      const id = Date.now();
      setEffect({ id, kind: k.kind, zone: { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }, unit: UNIT, size: k.size });
      window.setTimeout(() => setEffect((e) => (e?.id === id ? null : e)), EFFECT_MS[k.kind]);
    }, 30);
  };

  return (
    <div class="fx-preview">
      <div class="fx-buttons">
        <label>
          出牌的人：
          <select value={from} onChange={(e) => setFrom((e.target as HTMLSelectElement).value as typeof from)}>
            <option value="left">左边</option>
            <option value="bottom">自己</option>
            <option value="right">右边</option>
            <option value="top">对家（最靠近牌桌上边）</option>
          </select>
        </label>
        {KINDS.map((k, i) => (
          <button key={i} class="btn small" data-fx={i} onClick={() => play(i)}>
            {k.label}
          </button>
        ))}
      </div>
      <div class="felt" ref={felt}>
        {(['left', 'right'] as const).map((pos) => (
          <div key={pos} class={`seat-panel ${pos}`}>
            <div class="avatar">{pos === 'left' ? '左' : '右'}</div>
          </div>
        ))}
        {(['left', 'bottom', 'right', 'top'] as const).map((pos) => (
          <div key={pos} class={`play-zone ${pos}${pos === from && effect && SHAKES.has(effect.kind) ? ` fx-shake-${effect.kind}` : ''}`}>
            {pos === from && (
              <div class="played" key={played}>
                <CardRow cards={parseCards(played)} level={2} size={UNIT} />
              </div>
            )}
          </div>
        ))}
        {effect && <PlayEffect effect={effect} />}
      </div>
    </div>
  );
}

render(<Preview />, document.getElementById('app')!);
