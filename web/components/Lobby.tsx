import { useState } from 'preact/hooks';
import { DIFFICULTY_NAMES, type ClientMessage, type Difficulty, type PlayerView, type Seat, type SeatView } from '../../src';
import { saveAvatar } from '../storage';
import { AvatarBadge, AvatarPicker } from './Avatar';
import { SkinToggle } from './SkinToggle';

const SEAT_POSITIONS = ['bottom', 'right', 'top', 'left'] as const;
const TURN_OPTIONS = [15, 30, 45, 60, 0];

interface LobbyProps {
  view: PlayerView;
  banner: string;
  send(msg: ClientMessage): void;
  onLeave(): void;
}

/** 房间页：选座、房主设置机器人和出牌时限、准备、开始 */
export function Lobby({ view, banner, send, onLeave }: LobbyProps) {
  const me = view.you;
  const mySeat = me.seat === null ? null : view.seats[me.seat];
  const full = view.seats.every((s) => s.kind !== 'empty');
  const notReady = view.seats.filter((s) => s.kind === 'human' && !s.isHost && !s.ready);
  const canStart = full && notReady.length === 0;
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [picking, setPicking] = useState(false);

  return (
    <div class="lobby">
      <div class="topbar">
        <div class="room-code">
          房间号 <b>{view.code}</b>
        </div>
        <div class="muted">把房间号告诉朋友，他们在首页输入即可加入</div>
        <div class="spacer" />
        <SkinToggle />
        <button class="btn small me-avatar" onClick={() => setPicking(true)} aria-label="换头像">
          <AvatarBadge avatar={me.avatar} name={me.name} class="avatar mini" />
          换头像
        </button>
        <button class="btn small ghost" onClick={onLeave}>
          离开
        </button>
      </div>
      {banner && <div class="banner">{banner}</div>}

      <div class="lobby-table">
        <div class="lobby-felt">
          <div class="team-legend">
            <span class="team0">队伍A：座位1、3</span>
            <span class="team1">队伍B：座位2、4</span>
            <span class="muted">
              出牌时限 {view.settings.turnSeconds === 0 ? '不限' : `${view.settings.turnSeconds} 秒`}，记牌器
              {view.settings.cardCounter ? '开启' : '关闭'}
            </span>
          </div>
          {!view.settings.allowWatch ? (
            <div class="watch-slots muted">房主关闭了观战</div>
          ) : (
          <div class="watch-slots">
            {view.watchers.map((w, i) => (
              <div key={i} class="watch-slot">
                <span class="muted">观战位{i + 1}</span>
                {w ? (
                  <>
                    <AvatarBadge avatar={w.avatar} name={w.name} class="avatar mini" />
                    <b>{w.name}</b>
                    {me.watchSlot === i && (
                      <button class="btn small ghost" onClick={() => send({ t: 'unwatch' })}>
                        离开
                      </button>
                    )}
                  </>
                ) : me.seat === null ? (
                  <button class="btn small" onClick={() => send({ t: 'watch', slot: i })}>
                    观战
                  </button>
                ) : (
                  <span class="muted">空</span>
                )}
              </div>
            ))}
          </div>
          )}
        </div>
        {view.seats.map((s) => (
          <LobbySeat key={s.seat} seat={s} view={view} send={send} difficulty={difficulty} />
        ))}
      </div>

      <div class="lobby-actions">
        {me.isHost ? (
          <>
            <label class="turn-select">
              机器人难度
              <select value={difficulty} onChange={(e) => setDifficulty((e.target as HTMLSelectElement).value as Difficulty)}>
                {(['easy', 'normal', 'hard'] as const).map((d) => (
                  <option key={d} value={d}>
                    {DIFFICULTY_NAMES[d]}
                  </option>
                ))}
              </select>
            </label>
            <label class="turn-select">
              出牌时限
              <select
                value={view.settings.turnSeconds}
                onChange={(e) => send({ t: 'settings', turnSeconds: Number((e.target as HTMLSelectElement).value) })}
              >
                {TURN_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? '不限时' : `${s} 秒`}
                  </option>
                ))}
              </select>
            </label>
            <button
              class={`btn toggle${view.settings.cardCounter ? ' on' : ''}`}
              aria-pressed={view.settings.cardCounter}
              onClick={() => send({ t: 'settings', cardCounter: !view.settings.cardCounter })}
              title="开启后每人都能看到外面还剩几张大小王和级牌"
            >
              记牌器：{view.settings.cardCounter ? '开' : '关'}
            </button>
            <button
              class={`btn toggle${view.settings.allowWatch ? ' on' : ''}`}
              aria-pressed={view.settings.allowWatch}
              onClick={() => send({ t: 'settings', allowWatch: !view.settings.allowWatch })}
              title="观战的人能看到所有人的手牌；关掉可以防止有人给玩家报牌"
            >
              观战：{view.settings.allowWatch ? '允许' : '关'}
            </button>
            <button class="btn primary big" disabled={!canStart} onClick={() => send({ t: 'start' })}>
              开始
            </button>
            {!full && <span class="muted">还有空座位，可以设为机器人</span>}
            {full && notReady.length > 0 && <span class="muted">等待 {notReady.map((s) => s.name).join('、')} 准备</span>}
          </>
        ) : mySeat ? (
          <>
            <button class={`btn big ${mySeat.ready ? '' : 'primary'}`} onClick={() => send({ t: 'ready', ready: !mySeat.ready })}>
              {mySeat.ready ? '取消准备' : '准备'}
            </button>
            <button class="btn" onClick={() => send({ t: 'stand' })}>
              离座
            </button>
            <span class="muted">{mySeat.ready ? '等待房主开始' : '准备好后等房主点开始'}</span>
          </>
        ) : (
          <span class="muted">点一个空座位坐下</span>
        )}
      </div>

      {picking && (
        <div class="modal-backdrop" onClick={() => setPicking(false)}>
          <div class="modal" onClick={(e) => e.stopPropagation()}>
            <div class="modal-title">换头像</div>
            <AvatarPicker
              value={me.avatar}
              onPick={(id) => {
                saveAvatar(id);
                send({ t: 'avatar', avatar: id });
                setPicking(false);
              }}
            />
            <button class="btn ghost" onClick={() => setPicking(false)}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface LobbySeatProps {
  seat: SeatView;
  view: PlayerView;
  send(msg: ClientMessage): void;
  /** 房主设机器人时用的难度 */
  difficulty: Difficulty;
}

function LobbySeat({ seat, view, send, difficulty }: LobbySeatProps) {
  const isMe = view.you.seat === seat.seat;
  const host = view.you.isHost;
  const sit = (s: Seat) => send({ t: 'sit', seat: s });
  return (
    <div class={`lobby-seat ${SEAT_POSITIONS[seat.seat]} team${seat.seat % 2}${isMe ? ' me' : ''}`}>
      <div class="seat-no">座位{seat.seat + 1}</div>
      {seat.kind === 'empty' ? (
        <>
          <div class="seat-name muted">空位</div>
          <div class="seat-buttons">
            <button class="btn small primary" onClick={() => sit(seat.seat)}>
              坐这里
            </button>
            {host && (
              <button class="btn small" onClick={() => send({ t: 'setBot', seat: seat.seat, bot: true, difficulty })}>
                设为{DIFFICULTY_NAMES[difficulty]}机器人
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div class="lobby-seat-who">
            <AvatarBadge avatar={seat.avatar} name={seat.kind === 'bot' ? '机' : seat.name} />
            <div class="seat-name">
              {seat.name}
              {isMe && '（你）'}
            </div>
          </div>
          <div class="seat-tags">
            {seat.isHost && <span class="tag">房主</span>}
            {seat.kind === 'bot' && <span class="tag">机器人·{DIFFICULTY_NAMES[seat.difficulty ?? 'normal']}</span>}
            {seat.kind === 'human' && !seat.connected && <span class="tag off">掉线</span>}
            {seat.kind === 'human' && !seat.isHost && <span class={`tag ${seat.ready ? 'ok' : ''}`}>{seat.ready ? '已准备' : '未准备'}</span>}
          </div>
          {seat.kind === 'bot' && host && (
            <div class="seat-buttons">
              <button class="btn small" onClick={() => send({ t: 'setBot', seat: seat.seat, bot: false })}>
                移除机器人
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
