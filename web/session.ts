import type { AvatarId, ClientMessage, PlayerView } from '../src';
import { Transport } from './net';
import { tabPlayerId } from './storage';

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
  /** 进不了房间（例如房间不存在、名字重复），应回到首页 */
  onRejected(message: string): void;
}

export interface GameSession {
  /** 房间号；建房时等服务器分配后才有 */
  readonly code: string | null;
  snapshot(): SessionSnapshot;
  send(msg: ClientMessage): void;
  leave(): void;
}

/** 建房还是进房 */
export type SessionTarget =
  | { kind: 'create'; name: string; avatar: AvatarId; turnSeconds?: number; botDelayMs?: number }
  | { kind: 'join'; code: string; name: string; avatar: AvatarId };

/**
 * 连到游戏服务器上的一个房间。所有判定都在服务器上，这里只收发消息。
 * 断线后自动重连；建房成功后再重连时改为按房间号进房，不会重复建房。
 */
export function createSession(url: string, target: SessionTarget, listener: SessionListener): GameSession {
  const playerId = tabPlayerId();
  let code = target.kind === 'join' ? target.code : null;
  let view: PlayerView | null = null;
  let receivedAt = Date.now();
  let banner = '正在连接服务器…';
  let rejected = false;
  /** 这一次连接是否已经进了房间（每次重连都要重新握手） */
  let welcomed = false;

  const hello = (): ClientMessage => {
    // 头像可能在房间里换过：重连时带上最新的
    const avatar = view?.you.avatar ?? target.avatar;
    if (code) return { t: 'hello', playerId, name: target.name, code, avatar };
    const msg: ClientMessage = { t: 'create', playerId, name: target.name, avatar };
    if (target.kind === 'create') {
      if (target.turnSeconds !== undefined) msg.turnSeconds = target.turnSeconds;
      if (target.botDelayMs !== undefined) msg.botDelayMs = target.botDelayMs;
    }
    return msg;
  };

  const transport = new Transport(url, hello, {
    onStatus: (status, detail) => {
      if (rejected) return;
      if (status !== 'connected') welcomed = false;
      if (status === 'connected') banner = '';
      else if (status === 'connecting') banner = view ? '正在重新连接…' : '正在连接服务器…';
      else banner = view ? `连接断开，正在重新连接…（${detail ?? ''}）` : `连不上服务器，正在重试…（${detail ?? ''}）`;
      listener.onChange();
    },
    onMessage: (msg) => {
      if (msg.t === 'welcome') {
        code = msg.code;
        welcomed = true;
      } else if (msg.t === 'state') {
        view = msg.view;
        receivedAt = Date.now();
        listener.onChange();
      } else if (msg.t === 'error') {
        // 握手被拒绝（房间不存在、名字重复等）：不再重连，回首页
        if (!welcomed) {
          rejected = true;
          transport.destroy();
          listener.onRejected(msg.message);
        } else {
          listener.onError(msg.message);
        }
      }
    },
  });

  return {
    get code() {
      return code;
    },
    snapshot: () => ({ view, banner, receivedAt }),
    send: (msg) => {
      if (!transport.send(msg)) listener.onError('还没连上服务器，稍后再试');
    },
    leave: () => transport.destroy(),
  };
}
