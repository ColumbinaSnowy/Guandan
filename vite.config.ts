import { defineConfig, type Plugin } from 'vite';
import { attachGameServer } from './server/main';

/**
 * 开发时把游戏服务器挂在 vite 自己的服务器上，路径 /ws/，和正式环境一样（房间只放在内存里，重启就没了）。
 * 允许页面用 ?botDelay= 调快机器人，方便测试。
 */
function gameServer(): Plugin {
  return {
    name: 'guandan-game-server',
    apply: 'serve',
    configureServer(server) {
      const http = server.httpServer;
      if (!http) return;
      const game = attachGameServer(http as import('node:http').Server, { path: '/ws/', allowBotDelay: true });
      http.on('close', () => game.close());
    },
  };
}

export default defineConfig({
  root: 'web',
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  // 正式版本输出到项目根目录的 dist/，部署时上传这个文件夹
  build: { outDir: '../dist', emptyOutDir: true },
  // 构建配置（.env.production.local）放在项目根目录
  envDir: '..',
  // host: true 让局域网里的其他设备也能打开页面
  server: { host: true, port: 5173 },
  plugins: [gameServer()],
});
