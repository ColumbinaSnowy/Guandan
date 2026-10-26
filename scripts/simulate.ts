/**
 * 机器人自动对战：npm run simulate -- [局数] [难度A] [难度B]
 * 例如：npm run simulate -- 1000 normal easy
 */
import { DIFFICULTY_NAMES, simulate, type Difficulty } from '../src';

const [roundsArg, aArg, bArg, seedArg] = process.argv.slice(2);
const rounds = Number(roundsArg ?? 1000);
const a = (aArg ?? 'normal') as Difficulty;
const b = (bArg ?? 'easy') as Difficulty;

const started = Date.now();
const result = simulate({ rounds, a, b, seed: Number(seedArg ?? 20261027) });
const seconds = ((Date.now() - started) / 1000).toFixed(1);

const pct = (n: number) => `${((n / result.rounds) * 100).toFixed(1)}%`;
console.log(`\n${DIFFICULTY_NAMES[a]} ×2  对  ${DIFFICULTY_NAMES[b]} ×2，共 ${result.rounds} 局（前一半和后一半交换座位），用时 ${seconds} 秒\n`);
console.log('难度      本局胜率（头游）   平均每局升级数   赢下整场比赛');
for (const s of [result.a, result.b]) {
  console.log(
    `${DIFFICULTY_NAMES[s.difficulty].padEnd(6, '　')}  ${pct(s.roundsWon).padStart(12)}   ${(s.levelsGained / result.rounds).toFixed(2).padStart(12)}   ${String(s.matchesWon).padStart(10)}`,
  );
}
if (result.errors > 0) console.log(`\n⚠ 机器人决策出错 ${result.errors} 次（已退回简单策略）`);
