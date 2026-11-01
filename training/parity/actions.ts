/**
 * 核对 Rust 神经网络动作空间（training/engine/src/nn/actions.rs）的合法性：
 * Rust 在随机局面下列出所有出牌动作写成文件，这里逐个用 TypeScript 引擎检查——
 * 这几张牌确实能当作它声称的牌型和大小出，并且压得过桌面。
 *
 *   node training/.build/actions.mjs <文件>
 */
import { readFileSync } from 'node:fs';
import { createDeck, type Card } from '../../src/cards';
import { identify } from '../../src/patterns';
import { playableInterpretations } from '../../src/compare';
import { DEFAULT_RULES } from '../../src/rules';

const DECK = createDeck();
const byId = (s: string): Card[] => (s === '' ? [] : s.split('.').map((x) => DECK[Number(x)]));

const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean);
let bad = 0;
for (const line of lines) {
  const [level, hand, table, act] = line.split('|');
  const [ids, type, rank] = act.split(',');
  const own = new Set(byId(hand).map((c) => c.id));
  const cards = byId(ids);
  let tablePattern = null;
  if (table !== '-') {
    const [tIds, tType, tRank] = table.split(',');
    tablePattern = identify(byId(tIds), Number(level), DEFAULT_RULES).find((p) => p.type === tType && p.rank === Number(tRank)) ?? null;
    if (!tablePattern) throw new Error(`桌面的牌不成立：${table}`);
  }
  const ok =
    cards.every((c) => own.has(c.id)) &&
    new Set(cards.map((c) => c.id)).size === cards.length &&
    playableInterpretations(cards, tablePattern, Number(level), DEFAULT_RULES).some((p) => p.type === type && p.rank === Number(rank));
  if (!ok && bad++ < 5) console.log(`错误：不合法的动作 ${line}`);
}
console.log(`核对 ${lines.length} 个动作，不合法 ${bad} 个`);
if (bad > 0) process.exitCode = 1;
