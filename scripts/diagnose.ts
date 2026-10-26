/**
 * 调试用：统计普通难度机器人每种决策理由出现的次数，以及做出这个决策的那一局最终是否获胜。
 * npm run diagnose -- [局数]
 */
import {
  botViewOf,
  createRng,
  createRound,
  deal,
  decideMove,
  decideReturn,
  decideTribute,
  newMatch,
  passTurn,
  payTribute,
  playCards,
  returnTribute,
  settleRound,
  teamOf,
  type Difficulty,
  type RoundSettlement,
  type Seat,
} from '../src';

const rounds = Number(process.argv[2] ?? 300);
const rng = createRng(7);
const tally = new Map<string, { n: number; won: number }>();
let match = newMatch();
let prev: RoundSettlement | null = null;

for (let n = 0; n < rounds; n++) {
  const normalTeam = n % 2;
  const diff = (seat: Seat): Difficulty => (teamOf(seat) === normalTeam ? 'normal' : 'easy');
  let round = createRound({
    level: match.levels[match.declarer ?? 0],
    hands: deal(rng),
    leader: prev ? prev.tribute.leader : (Math.floor(rng() * 4) as Seat),
    tribute: prev?.tribute,
  });
  const reasons: string[] = [];
  while (round.phase !== 'over') {
    if (round.phase === 'tributing') {
      const s = round.pendingTributes[0];
      round = payTribute(round, s, decideTribute(round.hands[s], { level: round.level, rules: botViewOf(round, s).rules }, diff(s)).id);
    } else if (round.phase === 'returning') {
      const s = round.pendingReturns[0].from;
      round = returnTribute(round, s, decideReturn(round.hands[s], { level: round.level, rules: botViewOf(round, s).rules }, diff(s)).id);
    } else {
      const s = round.turn;
      const d = decideMove(botViewOf(round, s), diff(s));
      if (diff(s) === 'normal') reasons.push(d.reason.replace(/\d+/g, 'N'));
      round = d.move.t === 'pass' ? passTurn(round, s) : playCards(round, s, d.move.cardIds, undefined, d.move.choice);
    }
  }
  const result = settleRound(match, round.finishOrder);
  const won = result.winnerTeam === normalTeam;
  for (const r of reasons) {
    const t = tally.get(r) ?? { n: 0, won: 0 };
    t.n++;
    if (won) t.won++;
    tally.set(r, t);
  }
  match = result.gameOver ? newMatch() : result.state;
  prev = result.gameOver ? null : result;
}

console.log(`普通难度决策理由统计（${rounds} 局）：次数  该局胜率`);
for (const [r, t] of [...tally].sort((a, b) => b[1].n - a[1].n)) {
  console.log(`${String(t.n).padStart(6)}  ${((t.won / t.n) * 100).toFixed(0).padStart(4)}%  ${r}`);
}
