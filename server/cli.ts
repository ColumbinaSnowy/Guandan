// 正式环境的入口：node server.cjs（打包成 CommonJS，ws 库里 require 的 Node 内置模块才能用）
//   PORT      监听端口，默认 9000
//   HOST      监听地址，默认 127.0.0.1（由 nginx 转发 /ws/）
//   DATA_DIR  房间存在哪里，默认 ./rooms
import { startServer } from './main';
import { FileStore } from './store';

const env = process.env;
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

startServer({
  port: Number(env.PORT ?? 9000),
  host: env.HOST ?? '127.0.0.1',
  store: new FileStore(env.DATA_DIR ?? 'rooms'),
  log,
}).then(
  (server) => {
    log(`掼蛋服务器已启动：${env.HOST ?? '127.0.0.1'}:${env.PORT ?? 9000}`);
    // systemd 重启或停止服务时，先把房间保存好再退出
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.on(signal, () => {
        log(`收到 ${signal}，保存房间后退出`);
        void server.close().then(() => process.exit(0));
      });
    }
  },
  (e: unknown) => {
    log(`启动失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
