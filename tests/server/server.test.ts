import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { decideMove, type ClientMessage, type HostMessage, type PlayerView } from '../../src';
import { startServer, type GameServer, type ServerOptions } from '../../server/main';
import { FileStore } from '../../server/store';

/** 测试用的玩家：真的连 WebSocket，记下收到的最新视图和错误 */
class TestClient {
  view: PlayerView | null = null;
  errors: string[] = [];
  welcome: { playerId: string; code: string } | null = null;
  closed = false;
  private readonly ws: WebSocket;
  private readonly opened: Promise<void>;

  constructor(port: number, readonly playerId: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws/`);
    this.opened = new Promise((resolve) => this.ws.once('open', () => resolve()));
    this.ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as HostMessage;
      if (msg.t === 'state') this.view = msg.view;
      else if (msg.t === 'error') this.errors.push(msg.message);
      else if (msg.t === 'welcome') this.welcome = msg;
    });
    this.ws.on('close', () => (this.closed = true));
  }

  async send(msg: ClientMessage): Promise<void> {
    await this.opened;
    this.ws.send(JSON.stringify(msg));
  }

  /** 原样发一段文字（测试不合法的消息） */
  async sendRaw(text: string): Promise<void> {
    await this.opened;
    this.ws.send(text);
  }

  close(): void {
    this.ws.close();
  }
}

/** 等到条件成立（服务器是异步的） */
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const servers: GameServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(options: Partial<ServerOptions> = {}): Promise<{ server: GameServer; port: number }> {
  const server = await startServer({ port: 0, host: '127.0.0.1', allowBotDelay: true, ...options });
  servers.push(server);
  return { server, port: (server.http.address() as AddressInfo).port };
}

/** 房主建房，甲乙丙加入并入座准备 */
async function fourPlayers(port: number) {
  const host = new TestClient(port, 'host-000001');
  await host.send({ t: 'create', playerId: host.playerId, name: '房主', botDelayMs: 0 });
  await until(() => host.view !== null);
  const code = host.welcome!.code;
  await host.send({ t: 'sit', seat: 0 });
  const others = ['甲', '乙', '丙'].map((name, i) => new TestClient(port, `player-00000${i + 1}`));
  for (const [i, c] of others.entries()) {
    await c.send({ t: 'hello', playerId: c.playerId, name: ['甲', '乙', '丙'][i], code });
    await until(() => c.view !== null);
    await c.send({ t: 'sit', seat: (i + 1) as 1 | 2 | 3 });
    await c.send({ t: 'ready', ready: true });
  }
  await until(() => host.view!.seats.every((s) => s.kind === 'human' && (s.isHost || s.ready)));
  return { host, others, code, all: [host, ...others] };
}

describe('游戏服务器', () => {
  it('建房、加入、开局：每人只收到自己的手牌', async () => {
    const { port } = await boot();
    const { host, all } = await fourPlayers(port);
    expect(host.view!.you.isHost).toBe(true);
    await host.send({ t: 'start' });
    await until(() => all.every((c) => c.view?.phase === 'playing' && c.view.hand.length === 27));
    const ids = all.map((c) => new Set(c.view!.hand.map((card) => card.id)));
    // 四人的手牌互不重叠，正好是两副牌
    expect(new Set(ids.flatMap((s) => [...s])).size).toBe(108);
    for (const c of all) expect(c.view!.spectate).toBeNull();
    all.forEach((c) => c.close());
  });

  it('房间不存在、名字重复时返回错误并断开', async () => {
    const { port } = await boot();
    const a = new TestClient(port, 'nobody-0001');
    await a.send({ t: 'hello', playerId: a.playerId, name: '甲', code: '999999' });
    await until(() => a.closed);
    expect(a.errors[0]).toContain('不存在');

    const host = new TestClient(port, 'host-000001');
    await host.send({ t: 'create', playerId: host.playerId, name: '房主' });
    await until(() => host.welcome !== null);
    const dup = new TestClient(port, 'dup-0000001');
    await dup.send({ t: 'hello', playerId: dup.playerId, name: '房主', code: host.welcome!.code });
    await until(() => dup.closed);
    expect(dup.errors[0]).toContain('名字');
    host.close();
  });

  it('不合法的消息被忽略；没进房间前发游戏消息没有效果', async () => {
    const { port, server } = await boot();
    const c = new TestClient(port, 'bad-0000001');
    await c.sendRaw('not json');
    await c.sendRaw(JSON.stringify({ t: 'start' }));
    await c.sendRaw(JSON.stringify({ t: 'create', playerId: '<bad id>', name: 'x' }));
    await new Promise((r) => setTimeout(r, 100));
    expect(server.manager.roomCount).toBe(0);
    expect(c.closed).toBe(false);
    c.close();
  });

  it('房主掉线后其他人照常打完一局（机器人在服务器上跑）', async () => {
    const { port } = await boot();
    const host = new TestClient(port, 'host-000001');
    await host.send({ t: 'create', playerId: host.playerId, name: '房主', botDelayMs: 0, turnSeconds: 0 });
    await until(() => host.view !== null);
    const watcher = new TestClient(port, 'watch-00001');
    await watcher.send({ t: 'hello', playerId: watcher.playerId, name: '观众', code: host.welcome!.code });
    await until(() => watcher.view !== null);
    for (const seat of [0, 1, 2, 3] as const) await host.send({ t: 'setBot', seat, bot: true });
    await host.send({ t: 'start' });
    await until(() => host.view?.phase === 'playing');
    host.close();
    await until(() => watcher.view!.seats.length === 4 && watcher.view!.phase !== 'playing', 20_000);
    expect(watcher.view!.phase).toBe('roundOver');
    watcher.close();
  });

  it('断线重连：同一个 playerId 回来还是原来的座位和手牌，旧连接被顶掉', async () => {
    const { port } = await boot();
    const { host, others, code } = await fourPlayers(port);
    await host.send({ t: 'start' });
    await until(() => others[0].view?.phase === 'playing');
    const hand = others[0].view!.hand.map((c) => c.id);
    const again = new TestClient(port, others[0].playerId);
    await again.send({ t: 'hello', playerId: others[0].playerId, name: '甲', code });
    await until(() => again.view !== null && others[0].closed);
    expect(again.view!.you.seat).toBe(1);
    expect(again.view!.hand.map((c) => c.id)).toEqual(hand);
    // 被顶掉的旧连接不算掉线
    expect(host.view!.seats[1].connected).toBe(true);
    [host, again, ...others.slice(1)].forEach((c) => c.close());
  });

  it('服务器重启后房间从文件恢复，大家重连后接着打', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'guandan-'));
    dirs.push(dir);
    const first = await boot({ store: new FileStore(dir) });
    const { host, others, code, all } = await fourPlayers(first.port);
    await host.send({ t: 'start' });
    await until(() => all.every((c) => c.view?.phase === 'playing'));
    const hand = host.view!.hand.map((c) => c.id);
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);

    const second = await boot({ store: new FileStore(dir) });
    expect(second.server.manager.roomCount).toBe(1);
    const back = new TestClient(second.port, host.playerId);
    await back.send({ t: 'hello', playerId: host.playerId, name: '房主', code });
    await until(() => back.view !== null);
    expect(back.view!.phase).toBe('playing');
    expect(back.view!.you.isHost).toBe(true);
    expect(back.view!.hand.map((c) => c.id)).toEqual(hand);
    // 其他人还没回来，显示掉线
    expect(back.view!.seats.filter((s) => s.connected).length).toBe(1);
    back.close();
    void others;
  });

  it('没人的房间过一段时间自动解散', async () => {
    const { port, server } = await boot({ idleMs: 50 });
    const host = new TestClient(port, 'host-000001');
    await host.send({ t: 'create', playerId: host.playerId, name: '房主' });
    await until(() => server.manager.roomCount === 1);
    host.close();
    await until(() => server.manager.roomCount === 0, 3000);
  });
});

describe('大师机器人在别的线程推演', () => {
  async function masterGame(think: ServerOptions['think']) {
    const { port } = await boot({ think });
    const host = new TestClient(port, 'host-000001');
    await host.send({ t: 'create', playerId: host.playerId, name: '房主', botDelayMs: 0, turnSeconds: 0 });
    await until(() => host.view !== null);
    const watcher = new TestClient(port, 'watch-00001');
    await watcher.send({ t: 'hello', playerId: watcher.playerId, name: '观众', code: host.welcome!.code });
    await until(() => watcher.view !== null);
    for (const seat of [0, 1, 2, 3] as const) await host.send({ t: 'setBot', seat, bot: true, difficulty: 'master' });
    await host.send({ t: 'start' });
    await until(() => watcher.view?.phase === 'playing');
    await until(() => watcher.view!.phase !== 'playing', 20_000);
    expect(watcher.view!.phase).toBe('roundOver');
    host.close();
    watcher.close();
  }

  it('出牌交给 think（拿到的只有机器人能看到的信息），打完一局', async () => {
    let calls = 0;
    await masterGame(async (view, deadline) => {
      calls++;
      expect(deadline).toBeGreaterThan(Date.now() - 1000);
      expect(Object.keys(view).sort()).toEqual(['counts', 'finishOrder', 'hand', 'history', 'level', 'rules', 'seat', 'table']);
      await new Promise((r) => setTimeout(r, 1));
      return decideMove(view, 'hard');
    });
    expect(calls).toBeGreaterThan(20);
  }, 30_000);

  it('推演出错时改按困难出，牌局不卡住', async () => {
    await masterGame(async () => {
      throw new Error('测试：推演失败');
    });
  }, 30_000);
});
