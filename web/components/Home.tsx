import { useState } from 'preact/hooks';
import type { NetConfig } from '../config';
import { enterGameMode } from '../orientation';

interface HomeProps {
  initialName: string;
  error: string;
  savedRooms: string[];
  net: NetConfig;
  onCreate(name: string): void;
  onJoin(code: string, name: string): void;
  onResume(code: string): void;
  onForget(code: string): void;
}

export function Home(props: HomeProps) {
  const [name, setName] = useState(props.initialName);
  const [code, setCode] = useState('');
  const [entered, setEntered] = useState(false);
  const [error, setError] = useState('');
  const shownError = error || props.error;

  const enter = () => {
    if (!name.trim()) {
      setError('先填一个昵称');
      return;
    }
    setError('');
    // 手机上全屏并锁定横屏（失败时静默降级）
    void enterGameMode();
    setEntered(true);
  };

  const join = () => {
    if (!/^\d{6}$/.test(code)) {
      setError('房间号是 6 位数字');
      return;
    }
    props.onJoin(code, name.trim());
  };

  const sig = props.net.signaling;
  return (
    <div class="home">
      <div class="home-card">
        <div class="logo" aria-label="掼蛋">
          <span class="seal logo-seal">
            <span>掼</span>
            <span>蛋</span>
          </span>
          <span class="logo-sub">约上三位朋友，开一桌</span>
        </div>
        {!entered ? (
          <>
            <input
              class="input"
              maxLength={12}
              placeholder="输入昵称"
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => e.key === 'Enter' && enter()}
            />
            <button class="btn primary big" onClick={enter}>
              进入游戏
            </button>
          </>
        ) : (
          <>
            <div class="hello">你好，{name.trim()}</div>
            <button class="btn primary big" onClick={() => props.onCreate(name.trim())}>
              创建房间
            </button>
            <div class="join-row">
              <input
                class="input"
                inputMode="numeric"
                maxLength={6}
                placeholder="6 位房间号"
                value={code}
                onInput={(e) => setCode((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && join()}
              />
              <button class="btn big" onClick={join}>
                加入
              </button>
            </div>
            {props.savedRooms.length > 0 && (
              <div class="saved">
                {props.savedRooms.map((c) => (
                  <div key={c} class="saved-row">
                    <span>我创建的房间 {c}</span>
                    <button class="btn small" onClick={() => props.onResume(c)}>
                      恢复
                    </button>
                    <button class="btn small ghost" onClick={() => props.onForget(c)}>
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button class="btn ghost small" onClick={() => setEntered(false)}>
              修改昵称
            </button>
          </>
        )}
        {shownError && <div class="error">{shownError}</div>}
      </div>
      {/* 联机配置只在开发时显示，方便调试；玩家用不到 */}
      {import.meta.env.DEV && (
        <div class="net-info">
          信令 {sig.secure ? 'https' : 'http'}://{sig.host}:{sig.port}
          {sig.path}，STUN {props.net.iceServers.length ? props.net.iceServers.map((s) => String(s.urls)).join('，') : '无'}
        </div>
      )}
    </div>
  );
}
