import { PeerServer } from 'peer';
import { defineConfig, type Plugin } from 'vite';

const PEER_PORT = 9000;

/**
 * 开发时顺便在本机启动 PeerJS 信令服务器（只负责帮浏览器互相找到对方，不经手游戏数据）。
 * 本机和局域网测试都不依赖外网；朋友从外网连接时也可以直接用这台电脑做信令服务器。
 */
function localSignaling(): Plugin {
  return {
    name: 'guandan-local-signaling',
    apply: 'serve',
    configureServer() {
      // vite 重启配置时不重复监听端口
      const g = globalThis as { __guandanPeerServer?: boolean };
      if (g.__guandanPeerServer) return;
      g.__guandanPeerServer = true;
      PeerServer({ port: PEER_PORT, path: '/' });
      console.log(`  ➜  信令服务器: http://localhost:${PEER_PORT}/`);
    },
  };
}

export default defineConfig({
  root: 'web',
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  // host: true 让局域网里的其他设备也能打开页面
  server: { host: true, port: 5173 },
  plugins: [localSignaling()],
});
