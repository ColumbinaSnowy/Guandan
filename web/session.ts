import { HostRoom, parseClientMessage, type ClientMessage, type PlayerView } from '../src';
import type { NetConfig } from './config';
import { ClientTransport, HostTransport } from './net';
import { HOST_KEY_PREFIX, local, newRoomCode, storageSet, tabPlayerId } from './storage';

export interface SessionSnapshot {
  readonly view: PlayerView | null;
  /** 连接状态提示；正常时为空 */
  readonly banner: string;
  /** 收到 view 时的本地时间，用来换算倒计时 */
  readonly receivedAt: number;
}

export interface SessionListener {
  onChange(): void;
  onError(message: string): void;
  /** 加入时被房主拒绝（例如名字重复），应回到首页 */
  onRejected(message: string): void;
}

export interface GameSession {
  readonly code: string;
  readonly isHost: boolean;
  snapshot(): SessionSnapshot;
  send(msg: ClientMessage): void;
  leave(): void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface HostSessionOptions {
  /** 机器人每步的间隔；null 表示每次随机等待 0.8 ~ 2 秒，看起来像在思考 */
  botDelayMs: number | null;
}

const thinkingTime = () => 800 + Math.random() * 1200;

/** 房主：本地运行权威房间，同时用 PeerJS 等其他人连进来 */
class HostSession implements GameSession {
  readonly isHost = true;
  private banner = '正在连接信令服务器…';
  private transport!: HostTransport;
  private botTimer: number | undefined;
  private readonly tickTimer: number;

  constructor(
    private room: HostRoom,
    private fresh: boolean,
    private readonly net: NetConfig,
    private readonly listener: SessionListener,
    private readonly options: HostSessionOptions,
  ) {
    this.connect();
    // 出牌倒计时由主机执行
    this.tickTimer = window.setInterval(() => {
      if (this.room.tick()) this.changed();
    }, 500);
    this.changed();
  }

  get code(): string {
    return this.room.code;
  }

  snapshot(): SessionSnapshot {
    return { view: this.room.view(this.room.hostId), banner: this.banner, receivedAt: Date.now() };
  }

  // 箭头函数：界面会把 send 单独传下去
  send = (msg: ClientMessage): void => {
    try {
      this.room.handle(this.room.hostId, msg);
      this.changed();
    } catch (e) {
      this.listener.onError(errorText(e));
    }
  };

  leave(): void {
    window.clearTimeout(this.botTimer);
    window.clearInterval(this.tickTimer);
    this.transport.destroy();
  }

  private connect(): void {
    const room = () => this.room;
    this.transport = new HostTransport(this.room.code, this.net, {
      onReady: () => {
        this.banner = '';
        this.listener.onChange();
      },
      onIdTaken: () => {
        if (this.fresh && this.room.state.players.length === 1) {
          // 新建的房间号碰巧被占用：换一个号重新建
          storageSet(local, HOST_KEY_PREFIX + this.room.code, null);
          this.transport.destroy();
          const host = this.room.state.players[0];
          this.room = HostRoom.create(newRoomCode(), host.id, host.name, { turnSeconds: this.room.state.settings.turnSeconds });
          this.connect();
          this.changed();
          return;
        }
        this.banner = '房间号还被旧连接占用，正在重试…';
        this.listener.onChange();
        setTimeout(() => this.transport.start(), 3000);
      },
      onError: (message) => {
        this.banner = `网络问题：${message}（已经连上的玩家不受影响）`;
        this.listener.onChange();
      },
      onHello: (playerId, name) => {
        const id = room().connect(playerId, name);
        // 等网络层登记好这个连接后再广播
        setTimeout(() => this.changed());
        return id;
      },
      onMessage: (playerId, raw) => {
        const msg = parseClientMessage(raw);
        if (!msg) return;
        try {
          room().handle(playerId, msg);
          this.changed();
        } catch (e) {
          this.transport.send(playerId, { t: 'error', message: errorText(e) });
        }
      },
      onLeave: (playerId) => {
        room().disconnect(playerId);
        this.changed();
      },
    });
    this.transport.start();
  }

  private changed(): void {
    const room = this.room;
    storageSet(local, HOST_KEY_PREFIX + room.code, room.serialize());
    for (const id of room.connectedPlayerIds()) {
      if (id !== room.hostId) this.transport.send(id, { t: 'state', view: room.view(id) });
    }
    this.listener.onChange();
    this.scheduleBots();
  }

  // 机器人由主机运行：每次状态变化后，如果轮到机器人就延迟一会儿走一步
  private scheduleBots(): void {
    if (this.botTimer !== undefined) return;
    this.botTimer = window.setTimeout(() => {
      this.botTimer = undefined;
      try {
        const step = this.room.botStep();
        if (!step) return;
        // 开发模式下打印机器人每一步的决策理由，方便调试
        if (import.meta.env.DEV) console.debug(`[机器人] ${step.name}：${step.reason}`);
        this.changed();
      } catch (e) {
        console.error('机器人出错', e);
      }
    }, this.options.botDelayMs ?? thinkingTime());
  }
}

export function createHostSession(
  room: HostRoom,
  fresh: boolean,
  net: NetConfig,
  listener: SessionListener,
  options: HostSessionOptions,
): GameSession {
  return new HostSession(room, fresh, net, listener, options);
}

/** 普通玩家：只收发消息，所有判定由房主完成 */
export function createClientSession(code: string, name: string, net: NetConfig, listener: SessionListener): GameSession {
  const playerId = tabPlayerId();
  let view: PlayerView | null = null;
  let receivedAt = Date.now();
  let banner = '正在连接房间…';

  const transport = new ClientTransport(code, net, () => ({ t: 'hello', playerId, name }), {
    onStatus: (status, detail) => {
      if (status === 'connected') banner = '';
      else if (status === 'connecting') banner = '正在连接房间…';
      else if (view) banner = `等待房主重连…（${detail ?? '连接断开'}）`;
      else banner = `正在等待房主…（${detail ?? '连接失败'}；请确认房间号 ${code} 正确且房主在线）`;
      listener.onChange();
    },
    onMessage: (msg) => {
      if (msg.t === 'state') {
        view = msg.view;
        receivedAt = Date.now();
        listener.onChange();
      } else if (msg.t === 'error') {
        // 还没进房间就被拒绝（例如名字重复）
        if (!view) listener.onRejected(msg.message);
        else listener.onError(msg.message);
      }
    },
  });
  transport.start();

  return {
    code,
    isHost: false,
    snapshot: () => ({ view, banner, receivedAt }),
    send: (msg) => {
      if (!transport.send(msg)) listener.onError('还没连上房主，稍后再试');
    },
    leave: () => transport.destroy(),
  };
}
