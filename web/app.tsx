import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { HostRoom } from '../src';
import { Home } from './components/Home';
import { Lobby } from './components/Lobby';
import { Table } from './components/Table';
import { loadNetConfig } from './config';
import { useForceUpdate } from './hooks';
import { ViewportContext, useViewportState, type Viewport } from './orientation';
import { createClientSession, createHostSession, type GameSession, type SessionListener } from './session';
import {
  HOST_KEY_PREFIX,
  local,
  newRoomCode,
  saveName,
  savedHostedRooms,
  savedName,
  storageGet,
  storageSet,
  tabPlayerId,
} from './storage';
import { Toasts, toast } from './toast';

const net = loadNetConfig();
const params = new URLSearchParams(location.search);
/** 机器人每步的间隔：默认随机 0.8 ~ 2 秒，可用 ?botDelay=100 固定并调快（测试用） */
const BOT_DELAY_MS = Number(params.get('botDelay')) || null;
/** 新建房间时的出牌时限，可用 ?turn=60 修改（房间里房主也可以改） */
const TURN_SECONDS = params.has('turn') ? Number(params.get('turn')) : undefined;

/** 游戏容器：手机竖屏时整体旋转 90°，始终横向显示 */
function Stage({ vp, children }: { vp: Viewport; children: ComponentChildren }) {
  const style = vp.rotated
    ? { width: `${vp.width}px`, height: `${vp.height}px`, left: `${vp.screenWidth}px`, transform: 'rotate(90deg)' }
    : { width: `${vp.width}px`, height: `${vp.height}px` };
  return (
    <div class={`stage${vp.rotated ? ' rotated' : ''}${vp.height <= 500 ? ' compact' : ''}`} style={style}>
      {children}
    </div>
  );
}

export function App() {
  const vp = useViewportState();
  const force = useForceUpdate();
  const sessionRef = useRef<GameSession | null>(null);
  const [homeError, setHomeError] = useState('');
  const [tipClosed, setTipClosed] = useState(false);

  const leave = () => {
    sessionRef.current?.leave();
    sessionRef.current = null;
    history.replaceState(null, '', location.pathname + location.search);
    force();
  };

  const listener = useMemo<SessionListener>(
    () => ({
      onChange: force,
      onError: (message) => toast(message, 'error'),
      onRejected: (message) => {
        leave();
        setHomeError(message);
      },
    }),
    [],
  );

  const start = (s: GameSession) => {
    sessionRef.current?.leave();
    sessionRef.current = s;
    setHomeError('');
    force();
  };

  const host = (room: HostRoom, fresh: boolean) =>
    start(createHostSession(room, fresh, net, listener, { botDelayMs: BOT_DELAY_MS }));

  const join = (code: string, name: string) => {
    saveName(name);
    start(createClientSession(code, name, net, listener));
  };

  const resume = (code: string) => {
    const json = storageGet(local, HOST_KEY_PREFIX + code);
    if (json) host(HostRoom.restore(json), false);
  };

  // 刷新页面后自动回到房间
  useEffect(() => {
    const hash = new URLSearchParams(location.hash.slice(1));
    const hostCode = hash.get('host');
    const joinCode = hash.get('join');
    if (hostCode && storageGet(local, HOST_KEY_PREFIX + hostCode)) resume(hostCode);
    else if (joinCode && savedName()) join(joinCode, savedName());
  }, []);

  const s = sessionRef.current;
  const snap = s?.snapshot();

  // 地址栏记住当前房间，刷新后能回来
  useEffect(() => {
    if (!s) return;
    const want = `#${s.isHost ? 'host' : 'join'}=${s.code}`;
    if (location.hash !== want) history.replaceState(null, '', location.pathname + location.search + want);
  });

  let content;
  if (!s || !snap) {
    content = (
      <Home
        initialName={savedName()}
        error={homeError}
        savedRooms={savedHostedRooms()}
        net={net}
        onCreate={(name) => {
          saveName(name);
          host(HostRoom.create(newRoomCode(), tabPlayerId(), name, { turnSeconds: TURN_SECONDS }), true);
        }}
        onJoin={join}
        onResume={resume}
        onForget={(code) => {
          storageSet(local, HOST_KEY_PREFIX + code, null);
          force();
        }}
      />
    );
  } else if (!snap.view) {
    content = (
      <div class="waiting">
        <div class="banner">{snap.banner || '正在等待房间数据…'}</div>
        <button class="btn" onClick={leave}>
          返回首页
        </button>
      </div>
    );
  } else if (snap.view.phase === 'lobby') {
    content = <Lobby view={snap.view} banner={snap.banner} send={s.send} onLeave={leave} />;
  } else {
    content = <Table view={snap.view} receivedAt={snap.receivedAt} banner={snap.banner} send={s.send} onLeave={leave} />;
  }

  return (
    <ViewportContext.Provider value={vp}>
      <Stage vp={vp}>
        {content}
        <Toasts />
      </Stage>
      {vp.rotated && !tipClosed && (
        <div class="rotate-tip">
          旋转手机横屏体验更好
          <button onClick={() => setTipClosed(true)} aria-label="关闭">
            ×
          </button>
        </div>
      )}
    </ViewportContext.Provider>
  );
}
