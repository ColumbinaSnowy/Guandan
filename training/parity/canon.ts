/**
 * 一致性测试的「标准输出」：把引擎的输出写成一行文字，TypeScript 和 Rust 按同样的格式写，
 * 再按块算哈希比较。格式改了两边都要改（Rust 在 training/engine/src/canon.rs）。
 */
import type { Card } from '../../src/cards';
import type { Pattern } from '../../src/patterns';
import type { MatchState, RoundSettlement } from '../../src/round';
import type { CardTransfer, PendingReturn, TributePlan, TributeResolution } from '../../src/tribute';
import type { HistoryEntry, RoundState, SeatAction, TablePlay } from '../../src/game/flow';

export const ids = (cards: readonly Card[]) => cards.map((c) => c.id).join('.');

export function pat(p: Pattern): string {
  const subs = p.substitutions.map((s) => `${s.cardId}=${s.rank}${s.suit}`).join('.');
  return `${p.type},${p.rank},${p.length},${ids(p.cards)},${subs}`;
}

export const pats = (ps: readonly Pattern[]) => ps.map(pat).join(';');

const tablePlay = (t: TablePlay | null) => (t ? `${t.seat}:${pat(t.pattern)}` : '-');
const transfers = (ts: readonly CardTransfer[]) => ts.map((t) => `${t.from}>${t.to}:${t.card.id}`).join('.');
const returnsOf = (rs: readonly PendingReturn[]) => rs.map((r) => `${r.from}>${r.to}`).join('.');

export const plan = (p: TributePlan | null) =>
  p ? `${p.kind}:${p.payers.join('')}:${p.receivers.join('')}:${p.leader}` : '-';

export const resolution = (r: TributeResolution | null) =>
  r ? `${r.antiTribute ? 1 : 0}:${transfers(r.tributes)}:${returnsOf(r.returns)}:${r.firstPlayer}` : '-';

const action = (a: SeatAction) => (a === null ? 'n' : a.kind === 'pass' ? 'p' : `P${pat(a.pattern)}`);

const entry = (e: HistoryEntry | undefined) =>
  e ? `${e.seat}:${e.pattern ? pat(e.pattern) : '-'}:${tablePlay(e.against)}` : '-';

export const hands = (hs: readonly (readonly Card[])[]) => hs.map(ids).join('/');

/** 一步之后的局面。出牌记录只追加，所以只写长度和最后一条（前面的在之前的步骤里比过了） */
export function roundState(s: RoundState): string {
  return [
    s.phase,
    s.turn,
    hands(s.hands),
    tablePlay(s.table),
    s.passes.join(''),
    s.actions.map(action).join(';'),
    s.finishOrder.join(''),
    plan(s.tributePlan),
    s.pendingTributes.join(''),
    s.tributeChoices.map((c) => `${c.seat}:${c.cardId}`).join('.'),
    resolution(s.tribute),
    returnsOf(s.pendingReturns),
    transfers(s.returned),
    s.history.length,
    entry(s.history[s.history.length - 1]),
  ].join('|');
}

export const nullable = (v: number | null) => (v === null ? '-' : String(v));

export const matchState = (m: MatchState) =>
  `${m.levels.join(',')}:${nullable(m.declarer)}:${m.aceFailures.join(',')}:${nullable(m.winner)}`;

export function settlement(r: RoundSettlement): string {
  const attempts = r.aceAttempts.map((a) => `${a.team},${a.success ? 1 : 0},${a.failures},${a.reset ? 1 : 0}`).join('.');
  return [matchState(r.state), r.winnerTeam, r.levelUp, r.gameOver ? 1 : 0, attempts, r.nextLevel, plan(r.tribute)].join('|');
}

/** 报错写成「类名:消息」：GameError 是玩家操作不合规，Error 是调用方的错 */
export function errorOf(e: unknown): string {
  if (e instanceof Error) return `!${e.name}:${e.message}`;
  return `!?:${String(e)}`;
}

export function attempt(fn: () => string): string {
  try {
    return fn();
  } catch (e) {
    return errorOf(e);
  }
}

/**
 * 流式哈希（cyrb53 的思路，两条 32 位通道），按 UTF-16 码元喂入。
 * 只用来比较两边输出是否相同，不用于安全。
 */
export class Hasher {
  private h1 = 0xdeadbeef;
  private h2 = 0x41c6ce57;

  line(text: string): void {
    for (let i = 0; i < text.length; i++) this.unit(text.charCodeAt(i));
    this.unit(10);
  }

  private unit(ch: number): void {
    this.h1 = Math.imul(this.h1 ^ ch, 2654435761);
    this.h2 = Math.imul(this.h2 ^ ch, 1597334677);
  }

  /** 16 位十六进制 */
  digest(): string {
    let h1 = Math.imul(this.h1 ^ (this.h1 >>> 16), 2246822507);
    h1 ^= Math.imul(this.h2 ^ (this.h2 >>> 13), 3266489909);
    let h2 = Math.imul(this.h2 ^ (this.h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
}
