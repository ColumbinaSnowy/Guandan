import { Peer, type DataConnection } from 'peerjs';
import { parseClientMessage, type ClientMessage, type HostMessage } from '../src/game';
import type { NetConfig } from './config';

/** 心跳间隔和超时：WebRTC 自己发现断线可能要几十秒，靠心跳更快地显示掉线 */
const HEARTBEAT_MS = 2000;
const TIMEOUT_MS = 7000;
const RETRY_MS = 3000;

export const hostPeerId = (code: string) => `guandan-room-${code}`;

function peerOptions(cfg: NetConfig) {
  return { ...cfg.signaling, config: { iceServers: cfg.iceServers }, debug: 1 as const };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface HostEvents {
  /** 已在信令服务器上注册好房间号 */
  onReady(): void;
  /** 房间号已被占用（新建时换一个号；恢复时可能是旧连接还没释放，稍后重试） */
  onIdTaken(): void;
  onError(message: string): void;
  /** 有玩家发来 hello；返回接受的 playerId，抛错表示拒绝 */
  onHello(playerId: string, name: string): string;
  onMessage(playerId: string, raw: unknown): void;
  onLeave(playerId: string): void;
}

interface Link {
  playerId: string | null;
  lastSeen: number;
}

/** 房主：用房间号作为 PeerJS id 等待其他人连接 */
export class HostTransport {
  private peer: Peer | null = null;
  private readonly links = new Map<DataConnection, Link>();
  private timer: number | undefined;

  constructor(
    private readonly code: string,
    private readonly cfg: NetConfig,
    private readonly events: HostEvents,
  ) {}

  start(): void {
    this.peer?.destroy();
    const peer = new Peer(hostPeerId(this.code), peerOptions(this.cfg));
    this.peer = peer;
    peer.on('open', () => this.events.onReady());
    peer.on('connection', (conn) => this.accept(conn));
    // 和信令服务器断开不影响已经建立的连接，只是新玩家暂时连不进来
    peer.on('disconnected', () => {
      if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), RETRY_MS);
    });
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        peer.destroy();
        this.events.onIdTaken();
      } else {
        this.events.onError(`${err.type}: ${err.message}`);
      }
    });
    if (this.timer === undefined) this.timer = window.setInterval(() => this.heartbeat(), HEARTBEAT_MS);
  }

  send(playerId: string, msg: HostMessage): void {
    for (const [conn, link] of this.links) if (link.playerId === playerId && conn.open) conn.send(msg);
  }

  destroy(): void {
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.links.clear();
    this.peer?.destroy();
    this.peer = null;
  }

  private accept(conn: DataConnection): void {
    const link: Link = { playerId: null, lastSeen: Date.now() };
    this.links.set(conn, link);
    conn.on('data', (raw) => {
      link.lastSeen = Date.now();
      if (link.playerId !== null) {
        if ((raw as { t?: unknown } | null)?.t !== 'ping') this.events.onMessage(link.playerId, raw);
        return;
      }
      const hello = parseClientMessage(raw);
      if (hello?.t !== 'hello') return;
      try {
        const id = this.events.onHello(hello.playerId, hello.name);
        // 同一个玩家的旧连接（例如他刷新了页面）直接作废
        for (const [other, l] of this.links) {
          if (other !== conn && l.playerId === id) {
            this.links.delete(other);
            other.close();
          }
        }
        link.playerId = id;
        conn.send({ t: 'welcome', playerId: id } satisfies HostMessage);
      } catch (e) {
        conn.send({ t: 'error', message: errorText(e) } satisfies HostMessage);
        setTimeout(() => conn.close(), 500);
      }
    });
    conn.on('close', () => this.drop(conn));
    conn.on('error', () => this.drop(conn));
  }

  private drop(conn: DataConnection): void {
    const link = this.links.get(conn);
    if (!link) return;
    this.links.delete(conn);
    if (link.playerId) this.events.onLeave(link.playerId);
  }

  private heartbeat(): void {
    const now = Date.now();
    for (const [conn, link] of this.links) {
      if (now - link.lastSeen > TIMEOUT_MS) {
        this.drop(conn);
        conn.close();
      } else if (conn.open) {
        conn.send({ t: 'ping' } satisfies HostMessage);
      }
    }
  }
}

export type ClientStatus = 'connecting' | 'connected' | 'waiting';

export interface ClientEvents {
  onStatus(status: ClientStatus, detail?: string): void;
  onMessage(msg: HostMessage): void;
}

/** 普通玩家：连接房主，断了就每隔几秒重连 */
export class ClientTransport {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private dialedAt = 0;
  private lastSeen = 0;
  private retryTimer: number | undefined;
  private heartbeatTimer: number | undefined;
  private closed = false;

  constructor(
    private readonly code: string,
    private readonly cfg: NetConfig,
    private readonly hello: () => ClientMessage,
    private readonly events: ClientEvents,
  ) {}

  start(): void {
    this.events.onStatus('connecting');
    this.heartbeatTimer = window.setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.ensurePeer();
  }

  send(msg: ClientMessage): boolean {
    if (!this.conn?.open) return false;
    this.conn.send(msg);
    return true;
  }

  destroy(): void {
    this.closed = true;
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.heartbeatTimer);
    this.conn?.close();
    this.peer?.destroy();
  }

  private ensurePeer(): void {
    if (this.closed) return;
    const existing = this.peer;
    if (existing && !existing.destroyed) {
      if (existing.open) this.dial();
      else if (existing.disconnected) existing.reconnect();
      return;
    }
    const peer = new Peer(peerOptions(this.cfg));
    this.peer = peer;
    peer.on('open', () => this.dial());
    // 信令断开不影响和房主之间已经建立的连接，后台重连即可
    peer.on('disconnected', () => {
      setTimeout(() => !peer.destroyed && peer.disconnected && peer.reconnect(), RETRY_MS);
    });
    peer.on('error', (err) => {
      if (err.type === 'peer-unavailable') this.lost('房主不在线');
      else if (!this.conn?.open) this.lost(`${err.type}: ${err.message}`);
    });
  }

  private dial(): void {
    if (this.closed || !this.peer || this.conn) return;
    const conn = this.peer.connect(hostPeerId(this.code), { reliable: true, serialization: 'json' });
    this.conn = conn;
    this.dialedAt = Date.now();
    conn.on('open', () => {
      this.lastSeen = Date.now();
      conn.send(this.hello());
      this.events.onStatus('connected');
    });
    conn.on('data', (raw) => {
      this.lastSeen = Date.now();
      const msg = raw as HostMessage;
      if (msg?.t !== 'ping') this.events.onMessage(msg);
    });
    conn.on('close', () => this.conn === conn && this.lost('连接已断开'));
    conn.on('error', () => this.conn === conn && this.lost('连接出错'));
  }

  private lost(detail: string): void {
    if (this.closed) return;
    const conn = this.conn;
    this.conn = null;
    conn?.close();
    this.events.onStatus('waiting', detail);
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.ensurePeer(), RETRY_MS);
  }

  private heartbeat(): void {
    const conn = this.conn;
    if (!conn) return;
    const now = Date.now();
    if (conn.open) {
      if (now - this.lastSeen > TIMEOUT_MS) this.lost('房主没有响应');
      else conn.send({ t: 'ping' } satisfies ClientMessage);
    } else if (now - this.dialedAt > TIMEOUT_MS) {
      this.lost('连接超时');
    }
  }
}
