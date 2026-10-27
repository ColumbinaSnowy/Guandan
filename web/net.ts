import type { ClientMessage, HostMessage } from '../src/game';

/** 服务器每 5 秒发一次 ping；超过这么久什么都没收到就当作断线，重新连接 */
const TIMEOUT_MS = 12_000;
const CHECK_MS = 2000;
/** 重连间隔：第一次很快，之后逐渐变慢，最多 5 秒 */
const RETRY_MS = [300, 1000, 2000, 3000, 5000];

export type ConnectionStatus = 'connecting' | 'connected' | 'waiting';

export interface TransportEvents {
  onStatus(status: ConnectionStatus, detail?: string): void;
  onMessage(msg: HostMessage): void;
}

/**
 * 和游戏服务器之间的 WebSocket 连接：断了就自动重连，每次连上先发 hello()（建房或进房）。
 */
export class Transport {
  private ws: WebSocket | null = null;
  private lastSeen = 0;
  private attempts = 0;
  private retryTimer: number | undefined;
  private readonly checkTimer: number;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly hello: () => ClientMessage,
    private readonly events: TransportEvents,
  ) {
    this.checkTimer = window.setInterval(() => this.check(), CHECK_MS);
    // 手机切回前台时立刻检查一次，不用等心跳超时
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
    this.open();
  }

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  destroy(): void {
    this.closed = true;
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.checkTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    this.ws?.close();
    this.ws = null;
  }

  private readonly onVisible = (): void => {
    if (document.visibilityState === 'visible') this.check();
  };

  private open(): void {
    if (this.closed) return;
    this.events.onStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      this.lost(e instanceof Error ? e.message : '地址不对');
      return;
    }
    this.ws = ws;
    this.lastSeen = Date.now();
    ws.onopen = () => {
      this.lastSeen = Date.now();
      ws.send(JSON.stringify(this.hello()));
    };
    ws.onmessage = (e) => {
      this.lastSeen = Date.now();
      let msg: HostMessage;
      try {
        msg = JSON.parse(String(e.data)) as HostMessage;
      } catch {
        return;
      }
      if (msg.t === 'ping') {
        ws.send(JSON.stringify({ t: 'ping' } satisfies ClientMessage));
        return;
      }
      if (msg.t === 'welcome') {
        this.attempts = 0;
        this.events.onStatus('connected');
      }
      this.events.onMessage(msg);
    };
    ws.onclose = () => this.ws === ws && this.lost('连接断开');
  }

  private lost(detail: string): void {
    if (this.closed) return;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.events.onStatus('waiting', detail);
    window.clearTimeout(this.retryTimer);
    const delay = RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)];
    this.retryTimer = window.setTimeout(() => this.open(), delay);
  }

  private check(): void {
    if (this.ws && Date.now() - this.lastSeen > TIMEOUT_MS) this.lost('服务器没有响应');
  }
}
