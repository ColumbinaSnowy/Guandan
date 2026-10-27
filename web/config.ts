/**
 * 游戏服务器的地址（WebSocket）：默认是网页同一个域名下的 /ws/。
 *   开发时（npm run dev）  vite 自己的服务器上挂着游戏服务器
 *   正式版本              nginx 把 /ws/ 转发给游戏服务器
 *
 * 也可以用构建环境变量 VITE_SERVER 或页面地址参数 ?server= 指定，例如：
 *   http://localhost:5173/?server=wss://game.520guandan.com/ws/
 */
export function serverUrl(search: string = location.search): string {
  const configured = new URLSearchParams(search).get('server') || import.meta.env.VITE_SERVER || '/ws/';
  return new URL(configured, location.href).href.replace(/^http/, 'ws');
}
