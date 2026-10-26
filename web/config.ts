/**
 * 联机配置：信令服务器（PeerJS server）和 STUN/TURN 服务器。
 *
 * 可以直接改下面的默认值，也可以用页面地址参数临时切换，例如：
 *   http://localhost:5173/?signal=cloud&ice=global
 *   http://localhost:5173/?signal=https://peer.example.com:443/
 *
 * signal：
 *   local（默认）  npm run dev 在本机 9000 端口启动的信令服务器，页面从哪台机器打开就连哪台。
 *                  国内最稳：不依赖任何境外服务。外网朋友要访问时，把 5173 和 9000 端口都映射出去。
 *   cloud          PeerJS 官方免费服务器 0.peerjs.com，国内访问时好时坏，只建议临时测试。
 *   <URL>          自己部署的 PeerJS 服务器（npx peerjs --port 9000），例如放在国内云服务器上。
 *
 * ice：
 *   china（默认）  国内的公共 STUN（小米、B 站、芒果 TV）+ Cloudflare 兜底。都是公司自用、非正式开放的服务，不保证长期可用。
 *   global         Google / Cloudflare 的 STUN，国内基本不可用。
 *   none           不用 STUN，只适合同一台电脑或同一局域网。
 *
 * 只有 STUN 时，双方都在对称 NAT 后面（部分手机流量、公司网络）可能连不上，
 * 这种情况需要自己的 TURN 服务器（例如在云服务器上部署 coturn），见下面的 VITE_TURN_*。
 *
 * 部署时用构建环境变量设置默认值（写在 .env.production 里，或者构建命令前设置）：
 *   VITE_SIGNAL=/signal/                    和网页同一个域名，路径 /signal/（服务器上用 nginx 转发给 PeerJS）
 *   VITE_SIGNAL=https://peer.example.com/   单独的信令服务器
 *   VITE_ICE=china
 *   VITE_TURN_URL=turn:example.com:3478,turn:example.com:3478?transport=tcp  VITE_TURN_USER=用户名  VITE_TURN_PASS=密码
 */

export interface SignalingConfig {
  host: string;
  port: number;
  path: string;
  secure: boolean;
  key?: string;
}

export interface NetConfig {
  signaling: SignalingConfig;
  iceServers: RTCIceServer[];
}

const env = import.meta.env;
const DEFAULT_SIGNAL: string = env.VITE_SIGNAL || 'local';
const DEFAULT_ICE: string = env.VITE_ICE || 'china';

/** 构建时配置的 TURN 服务器（可选）；VITE_TURN_URL 可以用逗号分隔多个地址（例如 UDP 和 TCP 各一个） */
const TURN: RTCIceServer[] = env.VITE_TURN_URL
  ? [{ urls: env.VITE_TURN_URL.split(',').map((u) => u.trim()), username: env.VITE_TURN_USER, credential: env.VITE_TURN_PASS }]
  : [];

export const ICE_PRESETS: Record<string, RTCIceServer[]> = {
  // stun.qq.com 实测没有响应，已去掉；最后加一个 Cloudflare 兜底（国内不一定能连上，连不上时浏览器会跳过）
  china: [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' },
    { urls: 'stun:stun.hitv.com:3478' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  global: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  none: [],
};

function resolveSignal(value: string): SignalingConfig {
  if (value === 'local') return { host: location.hostname, port: 9000, path: '/', secure: false };
  if (value === 'cloud') return { host: '0.peerjs.com', port: 443, path: '/', secure: true };
  // 以 / 开头：和网页同一个域名和端口，只指定路径
  const url = new URL(value, location.href);
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  return { host: url.hostname, port: Number(url.port) || (secure ? 443 : 80), path: url.pathname || '/', secure };
}

export function loadNetConfig(search: string = location.search): NetConfig {
  const q = new URLSearchParams(search);
  let signaling: SignalingConfig;
  try {
    signaling = resolveSignal(q.get('signal') ?? DEFAULT_SIGNAL);
  } catch {
    console.warn('signal 参数无效，改用默认信令服务器');
    signaling = resolveSignal(DEFAULT_SIGNAL);
  }
  const stun = ICE_PRESETS[q.get('ice') ?? DEFAULT_ICE] ?? ICE_PRESETS[DEFAULT_ICE];
  return { signaling, iceServers: [...stun, ...TURN] };
}
