import { useState } from 'preact/hooks';
import type { AvatarId } from '../../src';
import { enterGameMode } from '../orientation';
import { AvatarImage, AvatarPicker } from './Avatar';
import { SkinToggle } from './SkinToggle';

interface HomeProps {
  initialName: string;
  initialAvatar: AvatarId;
  onAvatar(id: AvatarId): void;
  error: string;
  /** 上次所在的房间（没点「离开」就关掉了页面） */
  lastRoom: string | null;
  /** 游戏服务器地址，开发时显示 */
  server: string;
  onCreate(name: string): void;
  onJoin(code: string, name: string): void;
  onForget(): void;
}

export function Home(props: HomeProps) {
  const [name, setName] = useState(props.initialName);
  const [avatar, setAvatar] = useState<AvatarId>(props.initialAvatar);
  const pickAvatar = (id: AvatarId) => {
    setAvatar(id);
    props.onAvatar(id);
  };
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
            <div class="pick-title">选一个头像</div>
            <AvatarPicker value={avatar} onPick={pickAvatar} />
            <button class="btn primary big" onClick={enter}>
              进入游戏
            </button>
          </>
        ) : (
          <>
            <div class="hello">
              <span class="hello-avatar">
                <AvatarImage id={avatar} />
              </span>
              你好，{name.trim()}
            </div>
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
            {props.lastRoom && (
              <div class="saved">
                <div class="saved-row">
                  <span>上次的房间 {props.lastRoom}</span>
                  <button class="btn small" onClick={() => props.onJoin(props.lastRoom!, name.trim())}>
                    回去
                  </button>
                  <button class="btn small ghost" onClick={props.onForget}>
                    不用了
                  </button>
                </div>
              </div>
            )}
            <button class="btn ghost small" onClick={() => setEntered(false)}>
              修改昵称
            </button>
          </>
        )}
        {shownError && <div class="error">{shownError}</div>}
        <SkinToggle class="btn small ghost" />
      </div>
      {/* 服务器地址只在开发时显示，方便调试；玩家用不到 */}
      {import.meta.env.DEV && <div class="net-info">服务器 {props.server}</div>}
    </div>
  );
}
