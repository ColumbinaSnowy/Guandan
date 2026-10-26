import type { JSX } from 'preact';
import { BIG_JOKER, isWildcard, rankName, type Card, type Suit } from '../../src';

export const SUIT_SYMBOLS: Record<Suit, string> = { S: '♠', H: '♥', C: '♣', D: '♦' };

interface CardProps {
  card: Card;
  level: number;
  class?: string;
  style?: JSX.CSSProperties;
}

/** 用 CSS 画的扑克牌：左上角点数 + 花色（重叠排列时露出的就是这一条），右下角大花色 */
export function CardView({ card, level, class: cls = '', style }: CardProps) {
  const joker = card.suit === 'JOKER';
  const red = card.suit === 'H' || card.suit === 'D' || card.rank === BIG_JOKER;
  const wild = isWildcard(card, level);
  const isLevel = !joker && card.rank === level;
  const classes = ['card', red ? 'red' : 'black', wild ? 'wild' : isLevel ? 'level' : '', joker ? 'joker' : '', cls];
  return (
    <div class={classes.join(' ')} style={style} data-card={card.id}>
      {joker ? (
        <>
          <div class="corner">
            <span class="joker-text">JOKER</span>
          </div>
          <div class="center joker-face">{card.rank === BIG_JOKER ? '大王' : '小王'}</div>
        </>
      ) : (
        <>
          <div class="corner">
            <span class="rank">{rankName(card.rank)}</span>
            <span class="suit">{SUIT_SYMBOLS[card.suit as Suit]}</span>
            {wild ? <span class="badge wild-badge">配</span> : isLevel ? <span class="badge">级</span> : null}
          </div>
          <div class="center">{SUIT_SYMBOLS[card.suit as Suit]}</div>
        </>
      )}
    </div>
  );
}

/** 一排较小的、部分重叠的牌（桌面上出的牌、进贡动画） */
export function CardRow({ cards, level, size }: { cards: readonly Card[]; level: number; size: number }) {
  const w = Math.round(size * 0.7);
  return (
    <div class="card-row" style={{ '--cw': `${w}px`, '--ch': `${size}px`, '--overlap': `${Math.round(w * 0.55)}px` }}>
      {cards.map((c) => (
        <CardView key={c.id} card={c} level={level} />
      ))}
    </div>
  );
}
