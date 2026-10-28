import { describe, expect, it } from 'vitest';
import {
  GameError,
  HOST_GRACE_MS,
  HostRoom,
  cardLabel,
  cardValue,
  chooseBotMove,
  chooseBotReturn,
  createRng,
  parseClientMessage,
  tributeCandidates,
  type PlayerView,
  type RoomOptions,
  type Seat,
} from '../../src';

const HOST = 'host';
const SEATS_ALL: Seat[] = [0, 1, 2, 3];

/** 房主坐 0 号位，其余三个座位是机器人 */
function botRoom(seed: number, options: RoomOptions = {}): HostRoom {
  const room = HostRoom.create('123456', HOST, '房主', { rng: createRng(seed), ...options });
  room.handle(HOST, { t: 'sit', seat: 0 });
  for (const seat of [1, 2, 3] as Seat[]) room.handle(HOST, { t: 'setBot', seat, bot: true });
  return room;
}

/** 四个真人：房主 + 甲乙丙 */
function humanRoom(seed: number, options: RoomOptions = {}): HostRoom {
  const room = HostRoom.create('654321', HOST, '房主', { rng: createRng(seed), ...options });
  ['甲', '乙', '丙'].forEach((name, i) => room.connect(`p${i + 1}`, name));
  ['host', 'p1', 'p2', 'p3'].forEach((id, seat) => room.handle(id, { t: 'sit', seat: seat as Seat }));
  return room;
}

const readyAll = (room: HostRoom) => {
  for (const o of room.state.seats) if (o?.kind === 'human') room.handle(o.playerId, { t: 'ready', ready: true });
};

/** 大厅里：真人都准备后房主点开始；结算页：所有真人点「下一局」 */
function nextRound(room: HostRoom): void {
  readyAll(room);
  if (room.state.phase === 'lobby') room.handle(HOST, { t: 'start' });
}

/** 真人也按机器人策略行动（通过 handle 发消息），把当前这局打完 */
function finishRound(room: HostRoom): void {
  for (let step = 0; step < 5000; step++) {
    if (room.state.phase !== 'playing') return;
    if (room.botStep()) continue;
    const round = room.state.round!;
    const actor =
      round.phase === 'tributing' ? round.pendingTributes[0] : round.phase === 'returning' ? round.pendingReturns[0].from : round.turn;
    const occupant = room.state.seats[actor];
    if (occupant?.kind !== 'human') throw new Error('轮到的座位既不是机器人也不是真人');
    if (round.phase === 'tributing') {
      const card = tributeCandidates(round.hands[actor], round.level)[0];
      room.handle(occupant.playerId, { t: 'tribute', cardId: card.id });
    } else if (round.phase === 'returning') {
      const card = chooseBotReturn(round.hands[actor], round.level);
      room.handle(occupant.playerId, { t: 'return', cardId: card.id });
    } else {
      room.handle(occupant.playerId, chooseBotMove(round, actor));
    }
  }
  throw new Error('一局打了 5000 步还没结束');
}

/** 视图里出现的所有牌的 id */
function cardIdsIn(value: unknown, out = new Set<number>()): Set<number> {
  if (Array.isArray(value)) value.forEach((v) => cardIdsIn(v, out));
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.id === 'number' && typeof o.rank === 'number' && typeof o.suit === 'string') out.add(o.id);
    else Object.values(o).forEach((v) => cardIdsIn(v, out));
  }
  return out;
}

describe('入座与开局', () => {
  it('四个座位都有人、其他真人都准备好后，房主点开始才开局', () => {
    const room = HostRoom.create('111111', HOST, '房主', { rng: createRng(1) });
    room.connect('p1', '甲');
    room.handle(HOST, { t: 'sit', seat: 0 });
    room.handle('p1', { t: 'sit', seat: 1 });
    expect(() => room.handle(HOST, { t: 'start' })).toThrow('空座位');
    room.handle(HOST, { t: 'setBot', seat: 2, bot: true });
    room.handle(HOST, { t: 'setBot', seat: 3, bot: true });
    expect(() => room.handle(HOST, { t: 'start' })).toThrow('没有准备');
    room.handle('p1', { t: 'ready', ready: true });
    // 准备齐了也不会自动开局
    expect(room.state.phase).toBe('lobby');
    expect(() => room.handle('p1', { t: 'start' })).toThrow('房主');
    room.handle(HOST, { t: 'start' });
    expect(room.state.phase).toBe('playing');
    expect(room.state.roundNo).toBe(1);
  });

  it('发牌：每人 27 张，自己只看到自己的手牌，其他人只有张数', () => {
    const room = humanRoom(2);
    nextRound(room);
    for (const id of ['host', 'p1', 'p2', 'p3']) {
      const view = room.view(id);
      expect(view.hand).toHaveLength(27);
      expect(view.seats.map((s) => s.cardCount)).toEqual([27, 27, 27, 27]);
      expect(cardIdsIn(view)).toEqual(new Set(view.hand.map((c) => c.id)));
    }
    const all = new Set(room.state.round!.hands.flat().map((c) => c.id));
    expect(all.size).toBe(108);
  });

  it('座位校验：有人的座位不能坐，开局后不能换座', () => {
    const room = humanRoom(3);
    expect(() => room.handle('p1', { t: 'sit', seat: 0 })).toThrow('有人');
    nextRound(room);
    expect(() => room.handle('p1', { t: 'stand' })).toThrow(GameError);
  });

  it('只有房主能设置机器人和出牌时限', () => {
    const room = HostRoom.create('222222', HOST, '房主');
    room.connect('p1', '甲');
    expect(() => room.handle('p1', { t: 'setBot', seat: 1, bot: true })).toThrow('房主');
    expect(() => room.handle('p1', { t: 'settings', turnSeconds: 10 })).toThrow('房主');
    room.handle(HOST, { t: 'setBot', seat: 1, bot: true });
    expect(() => room.handle('p1', { t: 'sit', seat: 1 })).toThrow('有人');
    room.handle(HOST, { t: 'setBot', seat: 1, bot: false });
    room.handle('p1', { t: 'sit', seat: 1 });
    room.handle(HOST, { t: 'settings', turnSeconds: 45 });
    expect(room.view('p1').settings.turnSeconds).toBe(45);
  });

  it('没入座、不在房间、没轮到的人不能出牌', () => {
    const room = humanRoom(4);
    room.connect('watcher', '路人');
    nextRound(room);
    const turn = room.state.round!.turn;
    const other = room.state.seats[((turn + 1) % 4) as Seat];
    expect(() => room.handle('watcher', { t: 'pass' })).toThrow('没有入座');
    expect(() => room.handle('stranger', { t: 'pass' })).toThrow('不在');
    if (other?.kind === 'human') expect(() => room.handle(other.playerId, { t: 'pass' })).toThrow('没轮到');
  });
});

describe('头像', () => {
  it('进房时带头像，大家在座位上看到；随时可以换；机器人没有头像', () => {
    const room = HostRoom.create('121212', HOST, '房主');
    room.handle(HOST, { t: 'avatar', avatar: 'r2' });
    room.connect('p1', '甲', 'c3');
    room.handle(HOST, { t: 'sit', seat: 0 });
    room.handle('p1', { t: 'sit', seat: 1 });
    room.handle(HOST, { t: 'setBot', seat: 2, bot: true });
    const seats = room.view('p1').seats;
    expect(seats.map((s) => s.avatar)).toEqual(['r2', 'c3', null, null]);
    expect(room.view('p1').you.avatar).toBe('c3');
    room.handle('p1', { t: 'avatar', avatar: 'c5' });
    expect(room.view(HOST).seats[1].avatar).toBe('c5');
  });

  it('重连时带来的新头像生效，没带头像就保留原来的；观战位也显示头像', () => {
    const room = HostRoom.create('131313', HOST, '房主');
    room.connect('p1', '甲', 'r1');
    room.disconnect('p1');
    room.connect('p1', '甲');
    expect(room.view('p1').you.avatar).toBe('r1');
    room.disconnect('p1');
    room.connect('p1-new-tab', '甲', 'r4');
    expect(room.view('p1-new-tab').you.avatar).toBe('r4');
    room.handle('p1-new-tab', { t: 'watch', slot: 0 });
    expect(room.view(HOST).watchers[0]?.avatar).toBe('r4');
  });

  it('不认识的头像：换头像消息无效；进房消息里的忽略掉，照样能进', () => {
    expect(parseClientMessage({ t: 'avatar', avatar: 'x9' })).toBeNull();
    expect(parseClientMessage({ t: 'avatar', avatar: 'c2' })).toEqual({ t: 'avatar', avatar: 'c2' });
    expect(parseClientMessage({ t: 'hello', playerId: 'abcdefgh12', name: '甲', code: '123456', avatar: '<img>' })).toEqual({
      t: 'hello',
      playerId: 'abcdefgh12',
      name: '甲',
      code: '123456',
    });
    expect(parseClientMessage({ t: 'create', playerId: 'abcdefgh12', name: '甲', avatar: 'r3' })).toMatchObject({ avatar: 'r3' });
  });
});

describe('观战位', () => {
  it('两个观战位：没入座的人可以坐，满了不能再坐；入座的人不能观战', () => {
    const room = humanRoom(61);
    room.connect('w1', '甲观');
    room.connect('w2', '乙观');
    room.connect('w3', '丙观');
    expect(() => room.handle('p1', { t: 'watch', slot: 0 })).toThrow('入座');
    room.handle('w1', { t: 'watch', slot: 0 });
    room.handle('w2', { t: 'watch', slot: 1 });
    expect(() => room.handle('w3', { t: 'watch', slot: 0 })).toThrow('有人');
    expect(room.view('w3').watchers.map((w) => w?.name)).toEqual(['甲观', '乙观']);
    // 换位、离开
    room.handle('w2', { t: 'unwatch' });
    room.handle('w1', { t: 'watch', slot: 1 });
    expect(room.view('w1').you.watchSlot).toBe(1);
    expect(room.view('w1').watchers[0]).toBeNull();
  });

  it('观战位上的人看得到全场手牌和全部出牌记录，玩家和普通旁观者看不到', () => {
    const room = humanRoom(62);
    room.connect('w1', '甲观');
    room.connect('w2', '路人');
    nextRound(room);
    // 开局后也能进观战位
    room.handle('w1', { t: 'watch', slot: 0 });
    for (let i = 0; i < 10; i++) {
      const r = room.state.round!;
      const o = room.state.seats[r.turn] as { playerId: string };
      room.handle(o.playerId, chooseBotMove(r, r.turn));
    }
    const round = room.state.round!;
    const spectate = room.view('w1').spectate!;
    expect(spectate.hands.map((h) => h.map((c) => c.id).sort())).toEqual(round.hands.map((h) => h.map((c) => c.id).sort()));
    expect(spectate.history).toHaveLength(10);
    for (const id of ['host', 'p1', 'p2', 'p3', 'w2']) expect(room.view(id).spectate).toBeNull();
  });

  it('房主关闭观战：坐着的观战者被请出去，之后谁都不能观战；只有房主能改、只能在房间页改', () => {
    const room = HostRoom.create('444444', HOST, '房主');
    room.connect('w1', '甲观');
    room.handle('w1', { t: 'watch', slot: 0 });
    room.handle(HOST, { t: 'watch', slot: 1 });
    expect(() => room.handle('w1', { t: 'settings', allowWatch: false })).toThrow('房主');
    room.handle(HOST, { t: 'settings', allowWatch: false });
    expect(room.view(HOST).settings.allowWatch).toBe(false);
    expect(room.view(HOST).watchers).toEqual([null, null]);
    expect(() => room.handle('w1', { t: 'watch', slot: 0 })).toThrow('关闭了观战');
    expect(() => room.handle(HOST, { t: 'watch', slot: 0 })).toThrow('关闭了观战');
    room.handle(HOST, { t: 'settings', allowWatch: true });
    room.handle('w1', { t: 'watch', slot: 0 });
    expect(room.view(HOST).watchers[0]?.name).toBe('甲观');
  });

  it('旧存档没有 allowWatch 时默认允许观战', () => {
    const room = HostRoom.create('555555', HOST, '房主');
    const data = JSON.parse(room.serialize());
    delete data.settings.allowWatch;
    expect(HostRoom.restore(JSON.stringify(data)).view(HOST).settings.allowWatch).toBe(true);
  });

  it('掉线后观战位空出来；入座会离开观战位', () => {
    const room = HostRoom.create('333333', HOST, '房主');
    room.connect('w1', '甲观');
    room.handle('w1', { t: 'watch', slot: 0 });
    room.disconnect('w1');
    expect(room.view(HOST).watchers[0]).toBeNull();
    room.connect('w1', '甲观');
    room.handle('w1', { t: 'watch', slot: 0 });
    room.handle('w1', { t: 'sit', seat: 1 });
    expect(room.view(HOST).watchers[0]).toBeNull();
    expect(room.seatOf('w1')).toBe(1);
  });
});

describe('出完牌后看队友的手牌', () => {
  it('出完之前看不到；出完后只有自己能看到队友的牌，对手和旁观者都看不到；本局结束后不再显示', () => {
    const room = humanRoom(51);
    room.connect('w', '路人');
    nextRound(room);
    const idOf = (seat: Seat) => (room.state.seats[seat] as { playerId: string }).playerId;
    let checkedBefore = false;
    let checkedAfter = false;
    for (let step = 0; step < 5000 && room.state.phase === 'playing'; step++) {
      const r = room.state.round!;
      for (const seat of SEATS_ALL) {
        const view = room.view(idOf(seat));
        const done = r.finishOrder.includes(seat);
        const partner = ((seat + 2) % 4) as Seat;
        if (!done) {
          expect(view.partnerHand).toBeNull();
          checkedBefore = true;
        } else if (r.hands[partner].length > 0) {
          // 正好是队友的手牌，不多不少
          expect(view.partnerHand!.map((c) => c.id).sort()).toEqual(r.hands[partner].map((c) => c.id).sort());
          checkedAfter = true;
        }
      }
      expect(room.view('w').partnerHand).toBeNull();
      const seat = r.turn;
      room.handle(idOf(seat), chooseBotMove(r, seat));
    }
    expect(room.state.phase).toBe('roundOver');
    expect(checkedBefore).toBe(true);
    expect(checkedAfter).toBe(true);
    for (const seat of SEATS_ALL) expect(room.view(idOf(seat)).partnerHand).toBeNull();
  });
});

describe('记牌器', () => {
  it('默认关闭：视图里没有记牌器', () => {
    const room = humanRoom(41);
    nextRound(room);
    expect(room.view(HOST).settings.cardCounter).toBe(false);
    expect(room.view(HOST).counter).toBeNull();
  });

  it('房主开启后，每人看到的是按自己手牌和已出的牌算出的「外面还剩」', () => {
    const room = humanRoom(42);
    expect(() => room.handle('p1', { t: 'settings', cardCounter: true })).toThrow('房主');
    room.handle(HOST, { t: 'settings', cardCounter: true });
    expect(room.view(HOST).settings.turnSeconds).toBe(30);
    nextRound(room);
    // 打几手，让一些牌公开
    for (let i = 0; i < 12; i++) {
      const r = room.state.round!;
      const o = room.state.seats[r.turn] as { playerId: string };
      room.handle(o.playerId, chooseBotMove(r, r.turn));
    }
    const round = room.state.round!;
    const played = round.history.flatMap((h) => h.pattern?.cards ?? []);
    for (const [id, seat] of [['host', 0], ['p1', 1], ['p2', 2], ['p3', 3]] as const) {
      const counter = room.view(id).counter!;
      const seen = [...round.hands[seat], ...played];
      expect(counter.bigJoker).toBe(2 - seen.filter((c) => c.rank === 17).length);
      expect(counter.smallJoker).toBe(2 - seen.filter((c) => c.rank === 16).length);
      expect(counter.level + counter.wild).toBe(8 - seen.filter((c) => c.rank === round.level).length);
    }
    // 没入座的旁观者没有记牌器
    room.connect('w', '路人');
    expect(room.view('w').counter).toBeNull();
  });
});

describe('出牌时限', () => {
  function clock() {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  }

  it('首家超时自动出最小的单张，跟牌超时自动不出', () => {
    const c = clock();
    const room = humanRoom(11, { now: c.now, turnSeconds: 30 });
    nextRound(room);
    const leader = room.state.round!.turn;
    expect(room.view(HOST).round!.deadlineIn).toBe(30_000);
    expect(room.tick()).toBe(false);

    c.advance(30_000);
    const before = room.state.round!.hands[leader].length;
    expect(room.tick()).toBe(true);
    const r1 = room.state.round!;
    expect(r1.hands[leader]).toHaveLength(before - 1);
    expect(r1.table).toMatchObject({ seat: leader, pattern: { type: 'single' } });
    // 出的是最小的那张（不算逢人配）
    const played = r1.table!.pattern.cards[0];
    expect(r1.hands[leader].every((card) => cardValue(card, r1.level) >= cardValue(played, r1.level))).toBe(true);

    // 下一家：重新计时，超时自动不出
    expect(room.view(HOST).round!.deadlineIn).toBe(30_000);
    c.advance(30_001);
    room.tick();
    expect(room.state.round!.actions[r1.turn]).toEqual({ kind: 'pass' });
  });

  it('机器人不受时限影响，0 表示不限时', () => {
    const c = clock();
    const room = botRoom(12, { now: c.now, turnSeconds: 0 });
    nextRound(room);
    expect(room.view(HOST).round!.deadlineIn).toBeNull();
    c.advance(10 * 60_000);
    expect(room.tick()).toBe(false);
  });
});

describe('一局结束后的升级和进贡', () => {
  it('1 个真人 + 3 个机器人打完一局，按名次升级', () => {
    const room = botRoom(5);
    nextRound(room);
    finishRound(room);
    const { phase, lastResult, match } = room.state;
    expect(phase).toBe('roundOver');
    expect(lastResult!.state).toEqual(match);
    expect(match.levels[lastResult!.winnerTeam]).toBe(2 + lastResult!.levelUp);
    expect(match.declarer).toBe(lastResult!.winnerTeam);
    expect(room.state.turnDeadline).toBeNull();
  });

  it('下一局按上局名次进贡、还贡，并打赢家的级', () => {
    const room = botRoom(6);
    nextRound(room);
    finishRound(room);
    const result = room.state.lastResult!;
    nextRound(room);
    expect(room.state.roundNo).toBe(2);
    expect(room.state.round!.level).toBe(result.nextLevel);

    // 进贡阶段：房主自己选贡牌，机器人自动选
    for (let i = 0; i < 4 && room.state.round!.phase === 'tributing'; i++) {
      if (room.botStep()) continue;
      const r = room.state.round!;
      if (r.pendingTributes.includes(0)) {
        expect(room.view(HOST).round!.mustTribute).toBe(true);
        room.handle(HOST, { t: 'tribute', cardId: tributeCandidates(r.hands[0], r.level)[0].id });
      }
    }
    const round = room.state.round!;
    expect(round.phase).not.toBe('tributing');
    if (round.tribute?.antiTribute) {
      expect(round.turn).toBe(result.tribute.leader);
    } else {
      expect(round.tribute?.tributes.map((t) => t.from).sort()).toEqual([...result.tribute.payers].sort());
      expect(round.turn).toBe(round.tribute?.firstPlayer);
    }
    // 房主收贡时在视图里能看到要还给谁
    const mine = round.pendingReturns.find((p) => p.from === 0);
    expect(room.view(HOST).round!.mustReturnTo).toBe(mine ? mine.to : null);

    finishRound(room);
    expect(room.state.phase).toBe('roundOver');
  });

  it('还贡的牌和进贡一样公开：每个人的视图里都能看到', () => {
    // 换几个种子，找到一局没有抗贡的
    for (let seed = 30; seed < 40; seed++) {
      const room = humanRoom(seed);
      nextRound(room);
      finishRound(room);
      nextRound(room);
      // 进贡、还贡都按机器人策略完成
      for (let i = 0; i < 10 && ['tributing', 'returning'].includes(room.state.round!.phase); i++) {
        const r = room.state.round!;
        const seat = r.phase === 'tributing' ? r.pendingTributes[0] : r.pendingReturns[0].from;
        const id = (room.state.seats[seat] as { playerId: string }).playerId;
        room.handle(
          id,
          r.phase === 'tributing'
            ? { t: 'tribute', cardId: tributeCandidates(r.hands[seat], r.level)[0].id }
            : { t: 'return', cardId: chooseBotReturn(r.hands[seat], r.level).id },
        );
      }
      const round = room.state.round!;
      if (round.tribute?.antiTribute) continue;

      expect(round.returned).toHaveLength(round.tribute!.tributes.length);
      for (const id of ['host', 'p1', 'p2', 'p3']) {
        const seen = room.view(id).round!.returned.map((x) => x.card.id);
        expect(seen).toEqual(round.returned.map((x) => x.card.id));
      }
      const last = round.returned[round.returned.length - 1];
      expect(room.state.log.some((l) => l.includes('还贡') && l.includes(cardLabel(last.card)))).toBe(true);
      return;
    }
    throw new Error('10 个种子都是抗贡，换个种子范围');
  });

  it('结算后所有真人点「下一局」才开始', () => {
    const room = humanRoom(13);
    nextRound(room);
    finishRound(room);
    room.handle('p1', { t: 'ready', ready: true });
    room.handle(HOST, { t: 'ready', ready: true });
    expect(room.state.phase).toBe('roundOver');
    room.handle('p2', { t: 'ready', ready: true });
    room.handle('p3', { t: 'ready', ready: true });
    expect(room.state.phase).toBe('playing');
    expect(room.state.roundNo).toBe(2);
  });

  it('4 个真人通过消息手动打完一局', () => {
    const room = humanRoom(7);
    nextRound(room);
    finishRound(room);
    expect(room.state.phase).toBe('roundOver');
    expect(room.state.round!.finishOrder).toHaveLength(4);
  });

  it('机器人能一直打到某一队过 A', { timeout: 60_000 }, () => {
    const room = botRoom(8);
    for (let n = 0; n < 200 && room.state.phase !== 'matchOver'; n++) {
      nextRound(room);
      finishRound(room);
    }
    expect(room.state.phase).toBe('matchOver');
    const { match } = room.state;
    expect(match.winner).not.toBeNull();
    expect(match.levels[match.winner!]).toBe(14);
    // 比赛结束后全员准备开始新的一场
    nextRound(room);
    expect(room.state.match.levels).toEqual([2, 2]);
    expect(room.state.phase).toBe('playing');
  });
});

describe('随机对局中的接风', () => {
  it('出完牌的人的那手牌没人压时，总是由他的对家接着出', () => {
    let jiefeng = 0;
    for (let seed = 100; seed < 130; seed++) {
      const room = botRoom(seed);
      nextRound(room);
      for (let step = 0; step < 5000 && room.state.phase === 'playing'; step++) {
        const before = room.state.round!;
        if (!room.botStep()) {
          const move =
            before.phase === 'tributing'
              ? { t: 'tribute' as const, cardId: tributeCandidates(before.hands[0], before.level)[0].id }
              : before.phase === 'returning'
                ? { t: 'return' as const, cardId: chooseBotReturn(before.hands[0], before.level).id }
                : chooseBotMove(before, 0);
          room.handle(HOST, move);
        }
        const after = room.state.round!;
        // 一轮结束（桌面被清空）且出那手牌的人已经出完
        if (before.table && !after.table && after.phase === 'playing' && before.hands[before.table.seat].length === 0) {
          expect(after.turn).toBe((before.table.seat + 2) % 4);
          jiefeng++;
        }
        // 正常的一轮结束：出牌者还有牌，由他自己继续出
        if (before.table && !after.table && after.phase === 'playing' && before.hands[before.table.seat].length > 0) {
          expect(after.turn).toBe(before.table.seat);
        }
      }
      expect(room.state.phase).toBe('roundOver');
    }
    // 30 局里应该出现过接风
    expect(jiefeng).toBeGreaterThan(0);
  });
});

describe('断线重连', () => {
  const midGame = () => {
    const room = humanRoom(9);
    nextRound(room);
    return room;
  };
  const handIds = (v: PlayerView) => v.hand.map((c) => c.id);

  it('同一个 playerId 重连：恢复座位和手牌', () => {
    const room = midGame();
    const before = handIds(room.view('p1'));
    room.disconnect('p1');
    expect(room.view(HOST).seats[1].connected).toBe(false);
    room.connect('p1', '甲');
    const view = room.view('p1');
    expect(view.you.seat).toBe(1);
    expect(handIds(view)).toEqual(before);
    expect(view.seats[1].connected).toBe(true);
  });

  it('换了 playerId（关掉标签页重新打开）但同名：接管掉线玩家的座位', () => {
    const room = midGame();
    const before = handIds(room.view('p1'));
    room.disconnect('p1');
    room.connect('p1-new', '甲');
    expect(room.seatOf('p1-new')).toBe(1);
    expect(room.seatOf('p1')).toBeNull();
    expect(handIds(room.view('p1-new'))).toEqual(before);
  });

  it('名字被在线的人占用时拒绝加入，不能顶替房主', () => {
    const room = midGame();
    expect(() => room.connect('x', '甲')).toThrow('名字');
    expect(() => room.connect('y', '房主')).toThrow('名字');
  });

  it('服务器重启后从保存的数据恢复，所有人先标为掉线，重连后牌局继续', () => {
    const room = midGame();
    const restored = HostRoom.restore(room.serialize(), { rng: createRng(10) });
    expect(handIds(restored.view(HOST))).toEqual(handIds(room.view(HOST)));
    expect(restored.view(HOST).seats.map((s) => s.connected)).toEqual([false, false, false, false]);
    for (const [id, name] of [[HOST, '房主'], ['p1', '甲'], ['p2', '乙'], ['p3', '丙']]) restored.connect(id, name);
    expect(restored.view(HOST).seats.map((s) => s.connected)).toEqual([true, true, true, true]);
    expect(restored.hostId).toBe(HOST);
    finishRound(restored);
    expect(restored.state.phase).toBe('roundOver');
  });
});

describe('房主掉线', () => {
  /** 可以拨动的时钟 */
  function clockRoom() {
    let t = 1_000_000;
    const room = humanRoom(71, { now: () => t });
    return { room, advance: (ms: number) => (t += ms) };
  }

  it('掉线 30 秒内不换房主（刷新页面很快回来）', () => {
    const { room, advance } = clockRoom();
    room.disconnect(HOST);
    advance(HOST_GRACE_MS - 1);
    room.tick();
    expect(room.hostId).toBe(HOST);
    room.connect(HOST, '房主');
    advance(HOST_GRACE_MS * 2);
    room.tick();
    expect(room.hostId).toBe(HOST);
  });

  it('掉线超过 30 秒，房主交给在线的入座玩家，优先于观战的人；新房主能开始游戏', () => {
    const { room, advance } = clockRoom();
    room.connect('w1', '观众');
    room.handle(HOST, { t: 'stand' });
    room.handle(HOST, { t: 'setBot', seat: 0, bot: true });
    room.disconnect(HOST);
    advance(HOST_GRACE_MS);
    expect(room.tick()).toBe(true);
    expect(room.hostId).toBe('p1');
    expect(room.view('p1').you.isHost).toBe(true);
    expect(room.view(HOST).you.isHost).toBe(false);
    for (const id of ['p2', 'p3']) room.handle(id, { t: 'ready', ready: true });
    room.handle('p1', { t: 'start' });
    expect(room.state.phase).toBe('playing');
  });

  it('房主关掉标签页再打开（换了 playerId），用同一个名字回来仍是房主', () => {
    const { room } = clockRoom();
    room.disconnect(HOST);
    room.connect('host-new-tab', '房主');
    expect(room.hostId).toBe('host-new-tab');
    expect(room.seatOf('host-new-tab')).toBe(0);
    expect(room.view('host-new-tab').you.isHost).toBe(true);
  });

  it('没有人在线时房主不变', () => {
    const { room, advance } = clockRoom();
    for (const id of [HOST, 'p1', 'p2', 'p3']) room.disconnect(id);
    advance(HOST_GRACE_MS * 10);
    expect(room.tick()).toBe(false);
    expect(room.hostId).toBe(HOST);
  });

  it('牌局中房主掉线，轮到他时照常超时自动出牌，其他人继续打', () => {
    const { room, advance } = clockRoom();
    nextRound(room);
    room.disconnect(HOST);
    let guard = 0;
    while (room.state.phase === 'playing' && guard++ < 2000) {
      const r = room.state.round!;
      const o = room.state.seats[r.turn] as { playerId: string };
      if (o.playerId === HOST || r.phase !== 'playing') {
        advance(31_000);
        room.tick();
      } else {
        room.handle(o.playerId, chooseBotMove(r, r.turn));
      }
    }
    expect(room.state.phase).toBe('roundOver');
  });
});

describe('兼容旧版本保存的房间', () => {
  it('牌局缺少后来新增的字段（出牌记录、进贡阶段）也能恢复并继续打', () => {
    const room = botRoom(21);
    nextRound(room);
    // 模拟旧版本存下的数据：round 里没有 history、tributePlan、pendingTributes、tributeChoices
    const old = JSON.parse(room.serialize());
    for (const key of ['history', 'tributePlan', 'pendingTributes', 'tributeChoices']) delete old.round[key];
    delete old.seats[1].difficulty;

    const restored = HostRoom.restore(JSON.stringify(old), { rng: createRng(22) });
    expect(restored.state.round!.history).toEqual([]);
    expect(restored.view(HOST).seats[1].difficulty).toBe('normal');
    finishRound(restored);
    expect(restored.state.phase).toBe('roundOver');
  });
});

describe('消息校验', () => {
  it('不合法的网络消息返回 null', () => {
    expect(parseClientMessage(null)).toBeNull();
    expect(parseClientMessage('play')).toBeNull();
    expect(parseClientMessage({ t: 'sit', seat: 4 })).toBeNull();
    expect(parseClientMessage({ t: 'play', cardIds: ['1'] })).toBeNull();
    expect(parseClientMessage({ t: 'play', cardIds: [1], choice: { type: 'cheat', rank: 1 } })).toBeNull();
    expect(parseClientMessage({ t: 'settings', turnSeconds: -1 })).toBeNull();
    expect(parseClientMessage({ t: 'hack' })).toBeNull();
    // 握手：房间号必须是 6 位数字，playerId 只能是字母数字
    expect(parseClientMessage({ t: 'hello', playerId: 'abcdefgh12', name: '甲', code: '12345' })).toBeNull();
    expect(parseClientMessage({ t: 'hello', playerId: 'a b<script>', name: '甲', code: '123456' })).toBeNull();
    expect(parseClientMessage({ t: 'create', playerId: 'abcdefgh12', name: '甲', botDelayMs: -5 })).toBeNull();
    expect(parseClientMessage({ t: 'create', playerId: 'abcdefgh12', name: '甲', turnSeconds: 1000 })).toBeNull();
  });

  it('握手消息', () => {
    expect(parseClientMessage({ t: 'hello', playerId: 'abcdefgh12', name: '甲', code: '123456' })).toEqual({
      t: 'hello',
      playerId: 'abcdefgh12',
      name: '甲',
      code: '123456',
    });
    expect(parseClientMessage({ t: 'create', playerId: 'abcdefgh12', name: '甲', turnSeconds: 0, botDelayMs: 40, extra: 1 })).toEqual({
      t: 'create',
      playerId: 'abcdefgh12',
      name: '甲',
      turnSeconds: 0,
      botDelayMs: 40,
    });
  });

  it('合法消息原样解析', () => {
    expect(parseClientMessage({ t: 'play', cardIds: [1, 2], choice: { type: 'pair', rank: 5 } })).toEqual({
      t: 'play',
      cardIds: [1, 2],
      choice: { type: 'pair', rank: 5 },
    });
    expect(parseClientMessage({ t: 'ready', ready: true })).toEqual({ t: 'ready', ready: true });
    expect(parseClientMessage({ t: 'start' })).toEqual({ t: 'start' });
  });
});
