import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { parseClientMessage, type HostMessage } from '../src/game';
import { RoomManager, type Conn, type ManagerOptions } from './rooms';

export interface ServerOptions extends AttachOptions {
  port: number;
  /** 监听哪个地址；正式环境只监听 127.0.0.1，由 nginx 转发 */
  host?: string;
}

/** 心跳：服务器每隔一会儿发 ping，客户端据此判断连接还活着；收不到 pong 就断开 */
const HEARTBEAT_MS = 5000;
/** 每个连接每 10 秒最多发多少条消息（正常玩家远远用不到） */
const RATE_LIMIT = 200;
const RATE_WINDOW_MS = 10_000;

export interface GameServer {
  readonly http: Server;
  readonly manager: RoomManager;
  close(): Promise<void>;
}

export interface AttachOptions extends ManagerOptions {
  /** 只接受这个路径的 WebSocket（开发时和 vite 共用一个 HTTP 服务器）；不填表示任何路径 */
  path?: string;
}

/**
 * 把游戏服务器挂到一个 HTTP 服务器上。
 * 只处理指定路径的 WebSocket 升级请求，其他的（例如 vite 的热更新）留给别人。
 */
export function attachGameServer(http: Server, options: AttachOptions): { manager: RoomManager; close(): void } {
  const manager = new RoomManager(options);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (options.path && path !== options.path) return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  };
  http.on('upgrade', onUpgrade);

  wss.on('connection', (ws) => {
    let attached: { code: string; playerId: string } | null = null;
    let alive = true;
    let count = 0;
    let windowStart = Date.now();
    const conn: Conn = {
      send: (msg: HostMessage) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      },
      close: () => ws.close(),
    };

    ws.on('pong', () => (alive = true));
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
      conn.send({ t: 'ping' });
    }, HEARTBEAT_MS);

    ws.on('message', (data) => {
      alive = true;
      const now = Date.now();
      if (now - windowStart > RATE_WINDOW_MS) {
        windowStart = now;
        count = 0;
      }
      if (++count > RATE_LIMIT) return ws.close(1008, 'too many messages');
      let raw: unknown;
      try {
        raw = JSON.parse(String(data));
      } catch {
        return;
      }
      const msg = parseClientMessage(raw);
      if (!msg) return;
      if (attached) return manager.message(attached.code, attached.playerId, conn, msg);
      if (msg.t !== 'hello' && msg.t !== 'create') return;
      try {
        attached = manager.attach(conn, msg);
      } catch (e) {
        conn.send({ t: 'error', message: e instanceof Error ? e.message : String(e) });
        // 留一点时间让错误消息送到
        setTimeout(() => ws.close(), 300);
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeat);
      if (attached) manager.detach(attached.code, attached.playerId, conn);
    });
    ws.on('error', () => ws.terminate());
  });

  const ticker = setInterval(() => manager.tick(), 500);

  return {
    manager,
    close: () => {
      clearInterval(ticker);
      http.off('upgrade', onUpgrade);
      manager.shutdown();
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}

/** 正式环境：单独启动一个 HTTP 服务器（nginx 把 /ws/ 转发过来，任何路径都接受） */
export function startServer(options: ServerOptions): Promise<GameServer> {
  let game: ReturnType<typeof attachGameServer> | null = null;
  const http = createServer((req, res) => {
    // 给 nginx 和监控用的健康检查
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`guandan ok, ${game?.manager.roomCount ?? 0} rooms\n`);
  });
  game = attachGameServer(http, options);
  const { manager } = game;

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, options.host, () => {
      resolve({
        http,
        manager,
        close: () =>
          new Promise<void>((done) => {
            game!.close();
            http.close(() => done());
          }),
      });
    });
  });
}
