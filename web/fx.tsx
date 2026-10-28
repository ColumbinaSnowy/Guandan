import { render } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { CardRow } from './components/Card';
import { EFFECT_MS, PlayEffect, SHAKES, type EffectKind, type PlayEffectData, type Point } from './components/PlayEffect';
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
  const [from, setFrom] = useState<'bottom' | 'left' | 'right'>('left');

  const play = (i: number) => {
    const k = KINDS[i];
    setPlayed(k.cards);
    const el = felt.current!;
    const box = el.getBoundingClientRect();
    const center = (sel: string): Point => {
      const r = el.querySelector(sel)!.getBoundingClientRect();
      return { x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top };
    };
    const origin = from === 'bottom' ? { x: box.width / 2, y: box.height } : center(`.seat-panel.${from}`);
    const isBomb = SHAKES[k.kind] !== undefined;
    const id = Date.now();
    setEffect({
      id,
      kind: k.kind,
      from: origin,
      // 炸弹打在上方那手被压的牌上，其他特效在出牌人自己的牌上
      to: isBomb ? center('.play-zone.top .played') : center(`.play-zone.${from} .played`),
      width: box.width,
      height: box.height,
      unit: UNIT,
      size: k.size,
    });
    window.setTimeout(() => setEffect((e) => (e?.id === id ? null : e)), EFFECT_MS[k.kind]);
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
          </select>
        </label>
        {KINDS.map((k, i) => (
          <button key={i} class="btn small" data-fx={i} onClick={() => play(i)}>
            {k.label}
          </button>
        ))}
      </div>
      <div class={`felt${effect && SHAKES[effect.kind] ? ` fx-shake-${SHAKES[effect.kind]}` : ''}`} ref={felt}>
        {(['left', 'right'] as const).map((pos) => (
          <div key={pos} class={`seat-panel ${pos}`}>
            <div class="avatar">{pos === 'left' ? '左' : '右'}</div>
          </div>
        ))}
        <div class="play-zone top">
          <div class="played">
            <CardRow cards={parseCards('♠3 ♣3')} level={2} size={UNIT} />
          </div>
        </div>
        {(['left', 'bottom', 'right'] as const).map((pos) => (
          <div key={pos} class={`play-zone ${pos}`}>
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
