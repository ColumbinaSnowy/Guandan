import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOKAHEAD,
  HostRoom,
  createRng,
  decideBot,
  decideMove,
  lookaheadDecision,
  parseClientMessage,
  passTurn,
  playCards,
  type BotView,
  type Seat,
} from '../../src';
import { setupOf } from '../../training/evolve/match';
import { createRound, type RoundState } from '../../src/game/flow';
import { botViewOf } from '../../src/game/ai/view';

/** 测试用的小设置：推演量很小，跑得快 */
const QUICK = { samples: 3, maxCandidates: 4, startAt: 27, margin: 0 };

/** 第一局按困难打到有人剩 n 张以内（跳过进贡的局） */
function midGame(seed: number, n: number): RoundState {
  let round = createRound({ ...setupOf(seed), tribute: undefined });
  while (round.phase === 'playing' && Math.min(...round.hands.map((h) => h.length).filter((c) => c > 0)) > n) {
    const s = round.turn;
    const m = decideMove(botViewOf(round, s), 'hard').move;
    round = m.t === 'pass' ? passTurn(round, s) : playCards(round, s, m.cardIds, undefined, m.choice);
  }
  return round;
}

describe('大师：出牌前推演', () => {
  it('出的牌合规；同一个局面每次结果一样', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const round = midGame(seed, 10);
      if (round.phase !== 'playing') continue;
      const view = botViewOf(round, round.turn);
      const a = lookaheadDecision(view, QUICK);
      expect(lookaheadDecision(view, QUICK).move).toEqual(a.move);
      // 合规：真的能出（或能过）
      const next = a.move.t === 'pass' ? passTurn(round, round.turn) : playCards(round, round.turn, a.move.cardIds, undefined, a.move.choice);
      expect(next).not.toBe(round);
    }
  });

  it('没人剩到 startAt 张以内时不推演，和困难出得一样', () => {
    const round = midGame(3, 27);
    const view = botViewOf(round, round.turn);
    const opts = { ...QUICK, startAt: 5 };
    expect(lookaheadDecision(view, opts)).toEqual(decideMove(view, 'hard'));
  });

  it('只用公开信息：别人的手牌换成别的（张数不变），推演结果一样', () => {
    const round = midGame(5, 10);
    const s = round.turn;
    const view = botViewOf(round, s);
    // 把另外三家的牌互相打乱重发：机器人能看到的东西完全没变
    const others = ([0, 1, 2, 3] as Seat[]).filter((x) => x !== s);
    const pool = others.flatMap((x) => round.hands[x]).sort((a, b) => b.id - a.id);
    const hands = round.hands.map((h) => [...h]);
    let at = 0;
    for (const x of others) {
      hands[x] = pool.slice(at, at + round.hands[x].length);
      at += round.hands[x].length;
    }
    const shuffled: BotView = botViewOf({ ...round, hands }, s);
    expect(lookaheadDecision(shuffled, QUICK)).toEqual(lookaheadDecision(view, QUICK));
  });

  it('步数到上限就停，照样给出合规的一步', () => {
    const round = midGame(7, 12);
    const view = botViewOf(round, round.turn);
    const d = lookaheadDecision(view, { ...DEFAULT_LOOKAHEAD, maxSteps: 1 });
    expect(d.move).toBeDefined();
  });

  it('房间里的大师机器人能打完一局；协议认「大师」难度', () => {
    const msg = parseClientMessage({ t: 'setBot', seat: 1, bot: true, difficulty: 'master' });
    expect(msg).toEqual({ t: 'setBot', seat: 1, bot: true, difficulty: 'master' });
    const room = HostRoom.create('123456', 'host', '房主', { rng: createRng(11), turnSeconds: 0 });
    for (const seat of [0, 1, 2, 3] as Seat[]) room.handle('host', { t: 'setBot', seat, bot: true, difficulty: seat % 2 ? 'master' : 'hard' });
    room.handle('host', { t: 'start' });
    let steps = 0;
    while (room.view('host').phase === 'playing' && steps++ < 2000) {
      if (!room.botStep()) break;
    }
    expect(room.view('host').phase).toBe('roundOver');
  }, 60_000);

  it('网络层想好的一步：局面没变就用，局面变了就作废；不是大师时 botTurn 为空', () => {
    const room = HostRoom.create('123456', 'host', '房主', { rng: createRng(12), turnSeconds: 0 });
    for (const seat of [0, 1, 2, 3] as Seat[]) room.handle('host', { t: 'setBot', seat, bot: true, difficulty: 'master' });
    room.handle('host', { t: 'start' });
    // 第一局没有进贡，直接出牌
    const turn = room.botTurn()!;
    expect(turn.difficulty).toBe('master');
    const decision = decideBot(turn.view, 'hard');
    expect(room.botStep({ turn, decision })?.seat).toBe(turn.seat);
    // 局面已经变了：旧的那一步作废
    expect(room.botStep({ turn, decision })).toBeNull();

    const hard = HostRoom.create('123456', 'host', '房主', { rng: createRng(12), turnSeconds: 0 });
    for (const seat of [0, 1, 2, 3] as Seat[]) hard.handle('host', { t: 'setBot', seat, bot: true, difficulty: 'hard' });
    hard.handle('host', { t: 'start' });
    expect(hard.botTurn()).toBeNull();
  });
});
