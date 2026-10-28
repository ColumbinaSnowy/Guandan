import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Home } from './components/Home';
import { Lobby } from './components/Lobby';
import { Table } from './components/Table';
import { serverUrl } from './config';
import { useForceUpdate } from './hooks';
import { ViewportContext, useViewportState, type Viewport } from './orientation';
import { createSession, type GameSession, type SessionListener, type SessionTarget } from './session';
import { lastRoom, saveAvatar, saveLastRoom, saveName, savedAvatar, savedName } from './storage';
import { Toasts, toast } from './toast';

const SERVER = serverUrl();
const params = new URLSearchParams(location.search);
/** 机器人每步的间隔：默认随机 0.8 ~ 2 秒，可用 ?botDelay=100 固定并调快（测试用，只有开发服务器认） */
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
    saveLastRoom(null);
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

  const start = (target: SessionTarget) => {
    saveName(target.name);
    sessionRef.current?.leave();
    sessionRef.current = createSession(SERVER, target, listener);
    setHomeError('');
    force();
  };

  const join = (code: string, name: string) => start({ kind: 'join', code, name, avatar: savedAvatar() });

  // 刷新页面后自动回到房间（以前的地址是 #host= 或 #join=，也认）
  useEffect(() => {
    const hash = new URLSearchParams(location.hash.slice(1));
    const code = hash.get('room') ?? hash.get('join') ?? hash.get('host');
    if (code && /^\d{6}$/.test(code) && savedName()) join(code, savedName());
  }, []);

  const s = sessionRef.current;
  const snap = s?.snapshot();

  // 地址栏和本地存储记住当前房间，刷新或重新打开后能回来
  useEffect(() => {
    if (!s?.code) return;
    saveLastRoom(s.code);
    const want = `#room=${s.code}`;
    if (location.hash !== want) history.replaceState(null, '', location.pathname + location.search + want);
  });

  let content;
  if (!s || !snap) {
    content = (
      <Home
        initialName={savedName()}
        error={homeError}
        lastRoom={lastRoom()}
        server={SERVER}
        initialAvatar={savedAvatar()}
        onAvatar={saveAvatar}
        onCreate={(name) => start({ kind: 'create', name, avatar: savedAvatar(), turnSeconds: TURN_SECONDS, botDelayMs: BOT_DELAY_MS ?? undefined })}
        onJoin={join}
        onForget={() => {
          saveLastRoom(null);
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
