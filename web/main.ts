import {
  HostRoom,
  PLACE_NAMES,
  bombTier,
  cardLabel,
  describePattern,
  findBeatingPlays,
  isBomb,
  isWildcard,
  parseClientMessage,
  playableInterpretations,
  rankName,
  type Card,
  type ClientMessage,
  type Pattern,
  type PlayerView,
  type Seat,
  type SeatView,
} from '../src';
import { loadNetConfig } from './config';
import { ClientTransport, HostTransport } from './net';

/** 机器人每步的间隔，可用 ?botDelay=100 调快 */
const BOT_DELAY_MS = Number(new URLSearchParams(location.search).get('botDelay')) || 700;
const HOST_KEY_PREFIX = 'guandan:host:';

const app = document.getElementById('app') as HTMLElement;
const net = loadNetConfig();

// ---------- 本地存储（隐私模式下可能不可用，全部容错） ----------

function storageGet(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function storageSet(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    /* 忽略 */
  }
}

const local = () => localStorage;
const session = () => sessionStorage;

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** 每个标签页一个 playerId（sessionStorage：刷新保留，不同标签页不同，方便一台电脑开 4 个标签测试） */
function tabPlayerId(): string {
  let id = storageGet(session, 'guandan:pid');
  if (!id) {
    id = randomId();
    storageSet(session, 'guandan:pid', id);
  }
  return id;
}

const savedName = () => storageGet(session, 'guandan:name') ?? storageGet(local, 'guandan:name') ?? '';

function saveName(name: string): void {
  storageSet(session, 'guandan:name', name);
  storageSet(local, 'guandan:name', name);
}

function savedHostedRooms(): string[] {
  const codes: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(HOST_KEY_PREFIX)) codes.push(key.slice(HOST_KEY_PREFIX.length));
    }
  } catch {
    /* 忽略 */
  }
  return codes;
}

const newRoomCode = () => String(Math.floor(100000 + Math.random() * 900000));
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

// ---------- 会话：房主或普通玩家 ----------

interface Session {
  code: string;
  isHost: boolean;
  view(): PlayerView | null;
  banner(): string;
  send(msg: ClientMessage): void;
  leave(): void;
}

let current: Session | null = null;
const ui = {
  selected: new Set<number>(),
  choices: null as Pattern[] | null,
  hintIndex: 0,
  error: '',
  homeError: '',
};

function startHost(room: HostRoom, fresh: boolean): void {
  const hostId = room.hostId;
  let banner = '正在连接信令服务器…';
  let botTimer: number | undefined;

  const persist = () => storageSet(local, HOST_KEY_PREFIX + room.code, room.serialize());
  const broadcast = () => {
    for (const id of room.connectedPlayerIds()) {
      if (id !== hostId) transport.send(id, { t: 'state', view: room.view(id) });
    }
  };
  // 机器人由主机运行：每次状态变化后，如果轮到机器人就延迟一会儿走一步
  const scheduleBots = () => {
    if (botTimer !== undefined) return;
    botTimer = window.setTimeout(() => {
      botTimer = undefined;
      try {
        if (room.botStep()) changed();
      } catch (e) {
        console.error('机器人出错', e);
      }
    }, BOT_DELAY_MS);
  };
  const changed = () => {
    persist();
    broadcast();
    render();
    scheduleBots();
  };

  const transport = new HostTransport(room.code, net, {
    onReady: () => {
      banner = '';
      render();
    },
    onIdTaken: () => {
      if (fresh && room.state.players.length === 1) {
        // 新建的房间号碰巧被占用：换一个号重新建
        storageSet(local, HOST_KEY_PREFIX + room.code, null);
        transport.destroy();
        const name = room.state.players[0].name;
        startHost(HostRoom.create(newRoomCode(), hostId, name), true);
        return;
      }
      banner = '房间号还被旧连接占用，正在重试…';
      render();
      setTimeout(() => transport.start(), 3000);
    },
    onError: (message) => {
      banner = `网络问题：${message}（已经连上的玩家不受影响）`;
      render();
    },
    onHello: (playerId, name) => {
      const id = room.connect(playerId, name);
      // 等网络层登记好这个连接后再广播
      setTimeout(changed);
      return id;
    },
    onMessage: (playerId, raw) => {
      const msg = parseClientMessage(raw);
      if (!msg) return;
      try {
        room.handle(playerId, msg);
        changed();
      } catch (e) {
        transport.send(playerId, { t: 'error', message: errorText(e) });
      }
    },
    onLeave: (playerId) => {
      room.disconnect(playerId);
      changed();
    },
  });

  current = {
    code: room.code,
    isHost: true,
    view: () => room.view(hostId),
    banner: () => banner,
    send: (msg) => {
      try {
        room.handle(hostId, msg);
        ui.error = '';
        changed();
      } catch (e) {
        ui.error = errorText(e);
        render();
      }
    },
    leave: () => {
      window.clearTimeout(botTimer);
      transport.destroy();
    },
  };
  location.hash = `host=${room.code}`;
  transport.start();
  changed();
}

function startClient(code: string, name: string): void {
  const playerId = tabPlayerId();
  let view: PlayerView | null = null;
  let banner = '正在连接房间…';

  const transport = new ClientTransport(code, net, () => ({ t: 'hello', playerId, name }), {
    onStatus: (status, detail) => {
      if (status === 'connected') banner = '';
      else if (status === 'connecting') banner = '正在连接房间…';
      else if (view) banner = `等待房主重连…（${detail ?? '连接断开'}）`;
      else banner = `正在等待房主…（${detail ?? '连接失败'}；请确认房间号 ${code} 正确且房主在线）`;
      render();
    },
    onMessage: (msg) => {
      if (msg.t === 'state') {
        view = msg.view;
      } else if (msg.t === 'error') {
        if (!view) {
          // 还没进房间就被拒绝（例如名字重复）：回到首页
          leaveRoom();
          ui.homeError = msg.message;
        } else {
          ui.error = msg.message;
        }
      }
      render();
    },
  });

  current = {
    code,
    isHost: false,
    view: () => view,
    banner: () => banner,
    send: (msg) => {
      ui.error = transport.send(msg) ? '' : '还没连上房主，稍后再试';
      render();
    },
    leave: () => transport.destroy(),
  };
  location.hash = `join=${code}`;
  transport.start();
  render();
}

function leaveRoom(): void {
  current?.leave();
  current = null;
  ui.selected.clear();
  ui.choices = null;
  ui.error = '';
  history.replaceState(null, '', location.pathname + location.search);
  render();
}

// ---------- 渲染 ----------

const teamName = (team: number) => (team === 0 ? '队伍A（座位1、3）' : '队伍B（座位2、4）');

function cardHtml(card: Card, level: number, opts: { act?: string; selected?: boolean } = {}): string {
  const red = card.suit === 'H' || card.suit === 'D' || card.rank === 17;
  const cls = ['card', red ? 'red' : '', isWildcard(card, level) ? 'wild' : '', opts.selected ? 'sel' : ''].join(' ');
  const act = opts.act ? ` data-act="${opts.act}" data-id="${card.id}"` : '';
  return `<button class="${cls}"${act}>${cardLabel(card)}</button>`;
}

function patternHtml(p: Pattern, level: number): string {
  return `<span class="small-cards"><span class="cards">${p.cards.map((c) => cardHtml(c, level)).join('')}</span></span>`;
}

function seatHtml(s: SeatView, v: PlayerView): string {
  const me = v.you.seat === s.seat;
  const r = v.round;
  const isTurn = v.phase === 'playing' && r?.phase === 'playing' && r.turn === s.seat;
  const tags: string[] = [];
  if (s.kind === 'bot') tags.push('<span class="tag">机器人</span>');
  if (s.kind === 'human' && !s.connected) tags.push('<span class="tag off">掉线</span>');
  if (v.phase !== 'playing' && s.kind !== 'empty' && s.ready) tags.push('<span class="tag ok">已准备</span>');
  if (isTurn) tags.push('<span class="tag turn">出牌中</span>');
  if (s.place) tags.push(`<span class="tag ok">${PLACE_NAMES[s.place - 1]}</span>`);

  const lines: string[] = [];
  if (r) lines.push(`剩余 <b>${s.cardCount}</b> 张`);
  if (s.action?.kind === 'pass') lines.push('<span class="muted">过</span>');
  if (s.action?.kind === 'play') lines.push(patternHtml(s.action.pattern, r?.level ?? 2));

  const buttons: string[] = [];
  if (v.phase === 'lobby') {
    if (s.kind === 'empty' && !me) buttons.push(`<button data-act="sit" data-seat="${s.seat}">坐这里</button>`);
    if (s.kind === 'empty' && v.you.isHost) buttons.push(`<button data-act="bot-on" data-seat="${s.seat}">设为机器人</button>`);
    if (s.kind === 'bot' && v.you.isHost) buttons.push(`<button data-act="bot-off" data-seat="${s.seat}">移除机器人</button>`);
  }

  return `<div class="seat team${s.seat % 2}${isTurn ? ' turn' : ''}${me ? ' me' : ''}">
    <div class="muted">座位${s.seat + 1}${me ? '（你）' : ''}</div>
    <div class="name">${s.kind === 'empty' ? '<span class="muted">空位</span>' : escapeHtml(s.name)}${tags.join('')}</div>
    ${lines.map((l) => `<div>${l}</div>`).join('')}
    ${buttons.length ? `<div class="row" style="margin-top:6px">${buttons.join('')}</div>` : ''}
  </div>`;
}

function renderHome(): void {
  const saved = savedHostedRooms();
  app.innerHTML = `
    <h1>掼蛋联机测试</h1>
    <div class="panel">
      <div class="row">
        <label>你的名字 <input id="name" maxlength="12" value="${escapeHtml(savedName())}" placeholder="例如：小明" /></label>
      </div>
      ${ui.homeError ? `<p class="error">${escapeHtml(ui.homeError)}</p>` : ''}
    </div>
    <div class="panel">
      <h2>创建房间（你的浏览器就是主机）</h2>
      <button class="primary" data-act="create">创建房间</button>
    </div>
    <div class="panel">
      <h2>加入房间</h2>
      <div class="row">
        <input id="code" inputmode="numeric" maxlength="6" placeholder="6 位房间号" />
        <button class="primary" data-act="join">加入</button>
      </div>
    </div>
    ${saved.length ? `<div class="panel"><h2>恢复我创建的房间</h2>${saved
      .map((code) => `<div class="row">房间 ${code} <button data-act="resume" data-code="${code}">恢复</button><button data-act="forget" data-code="${code}">删除</button></div>`)
      .join('')}</div>` : ''}
    <p class="muted">信令服务器：${escapeHtml(`${net.signaling.secure ? 'https' : 'http'}://${net.signaling.host}:${net.signaling.port}${net.signaling.path}`)}
      · STUN：${net.iceServers.length ? escapeHtml(net.iceServers.map((s) => String(s.urls)).join('，')) : '无'}</p>`;
}

function renderRoom(s: Session): void {
  const v = s.view();
  const banner = s.banner();
  const head = `<div class="row" style="justify-content:space-between">
      <h1>房间 ${s.code}${s.isHost ? '（你是房主）' : ''}</h1>
      <button data-act="leave">离开</button>
    </div>
    ${banner ? `<div class="banner">${escapeHtml(banner)}</div>` : ''}`;
  if (!v) {
    app.innerHTML = `${head}<div class="panel muted">正在等待房间数据…</div>`;
    return;
  }

  const r = v.round;
  const level = r?.level ?? 2;
  const mySeat = v.you.seat;
  const m = v.match;
  const nameOf = (seat: Seat) => escapeHtml(v.seats[seat].name);

  // 状态概览
  const status: string[] = [];
  status.push(`队伍A：打 <b>${rankName(m.levels[0])}</b> · 队伍B：打 <b>${rankName(m.levels[1])}</b>`);
  if (r) status.push(`第 ${v.roundNo} 局，本局级牌 <b>${rankName(r.level)}</b>（♥${rankName(r.level)} 是逢人配）`);
  if (v.phase === 'playing' && r?.phase === 'playing') status.push(`轮到 <b>${nameOf(r.turn)}</b>${r.turn === mySeat ? '（你）' : ''}`);
  if (v.phase === 'playing' && r?.phase === 'returning') {
    status.push(`等待还贡：${r.waitingReturns.map(nameOf).join('、')}`);
  }

  const table = r?.table
    ? `<div><b>${nameOf(r.table.seat)}</b> 出的 ${escapeHtml(describePattern(r.table.pattern).split(' ')[0])}：</div>
       <div class="cards" style="margin-top:4px">${r.table.pattern.cards.map((c) => cardHtml(c, level)).join('')}</div>`
    : `<div class="muted">${r ? (v.phase === 'playing' ? `新一轮，由 ${nameOf(r.turn)} 先出` : '—') : '还没开局'}</div>`;

  const tributes = r && (r.antiTribute || r.tributes.length)
    ? `<div class="muted">${r.antiTribute ? '本局抗贡' : r.tributes.map((t) => `${nameOf(t.from)} → ${nameOf(t.to)}：${cardLabel(t.card)}`).join('；')}</div>`
    : '';

  // 我的操作
  const controls: string[] = [];
  if (mySeat !== null && v.phase !== 'playing') {
    const me = v.seats[mySeat];
    const label = v.phase === 'lobby' ? '准备' : v.phase === 'roundOver' ? '准备下一局' : '再来一场';
    controls.push(me.ready
      ? `<button data-act="unready">取消准备</button>`
      : `<button class="primary" data-act="ready">${label}</button>`);
    if (v.phase === 'lobby') controls.push(`<button data-act="stand">离座</button>`);
  }
  if (v.phase === 'playing' && r?.phase === 'playing' && r.turn === mySeat) {
    controls.push(`<button class="primary" data-act="play">出牌</button>`);
    controls.push(`<button data-act="pass" ${r.table ? '' : 'disabled'}>过</button>`);
    controls.push(`<button data-act="hint">提示</button>`);
    controls.push(`<button data-act="clear">清空选择</button>`);
  }
  if (v.phase === 'playing' && r?.mustReturnTo != null) {
    controls.push(`<span>请选一张 10 及以下的牌还贡给 <b>${nameOf(r.mustReturnTo)}</b></span>`);
    controls.push(`<button class="primary" data-act="return">还贡</button>`);
  }
  const choices = ui.choices
    ? `<div class="row" style="margin-top:8px">这手牌有多种出法：${ui.choices
        .map((p, i) => `<button data-act="choose" data-index="${i}">${escapeHtml(describePattern(p).split(' ')[0])}（${p.rank}）</button>`)
        .join('')}<button data-act="cancel-choice">取消</button></div>`
    : '';

  const hand = mySeat === null
    ? '<p class="muted">你还没有入座。</p>'
    : v.hand.length
      ? `<div class="cards">${v.hand.map((c) => cardHtml(c, level, { act: 'card', selected: ui.selected.has(c.id) })).join('')}</div>`
      : `<p class="muted">${r ? '你的牌已经出完了' : '开局后这里显示你的手牌'}</p>`;

  const res = v.lastResult && v.phase !== 'playing'
    ? `<div class="panel"><h2>${v.phase === 'matchOver' ? '比赛结束' : '本局结果'}</h2>
        <div>${r ? r.finishOrder.map((seat, i) => `${PLACE_NAMES[i]}：${nameOf(seat)}`).join(' · ') : ''}</div>
        <div>${v.lastResult.gameOver
          ? `<b>${teamName(v.lastResult.winnerTeam)} 过 A，赢得比赛！</b>`
          : `${teamName(v.lastResult.winnerTeam)} 升 <b>${v.lastResult.levelUp}</b> 级，下一局打 <b>${rankName(v.lastResult.nextLevel)}</b>`}</div>
        ${v.lastResult.aceAttempts.filter((a) => !a.success).map((a) => `<div class="muted">${teamName(a.team)} 打 A 失败（累计 ${a.failures} 次${a.reset ? '，退回' : ''}）</div>`).join('')}
        <div class="muted">所有真人点「准备」后开始下一局。</div></div>`
    : '';

  app.innerHTML = `${head}
    <div class="panel">${status.map((x) => `<div>${x}</div>`).join('')}</div>
    <div class="seats">${v.seats.map((seat) => seatHtml(seat, v)).join('')}</div>
    <div class="panel" style="margin-top:12px"><h2>桌面</h2>${table}${tributes}</div>
    ${res}
    <div class="panel"><h2>我的手牌${v.hand.length ? `（${v.hand.length} 张）` : ''}</h2>${hand}
      ${controls.length ? `<div class="row" style="margin-top:10px">${controls.join('')}</div>` : ''}
      ${choices}
      ${ui.error ? `<p class="error">${escapeHtml(ui.error)}</p>` : ''}
    </div>
    <div class="panel"><h2>记录</h2><ol class="log">${v.log.slice(-20).map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ol></div>`;
  const log = app.querySelector('.log');
  if (log) log.scrollTop = log.scrollHeight;
}

function render(): void {
  if (!current) {
    renderHome();
    return;
  }
  // 手牌变了就丢掉已经不在手里的选择
  const hand = new Set(current.view()?.hand.map((c) => c.id) ?? []);
  for (const id of ui.selected) if (!hand.has(id)) ui.selected.delete(id);
  renderRoom(current);
}

// ---------- 操作 ----------

function inputValue(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
}

function requireName(): string | null {
  const name = inputValue('name');
  if (!name) {
    ui.homeError = '先填一个名字';
    render();
    return null;
  }
  saveName(name);
  ui.homeError = '';
  return name;
}

function sendPlay(p: Pattern): void {
  current?.send({ t: 'play', cardIds: p.cards.map((c) => c.id), choice: { type: p.type, rank: p.rank } });
  ui.selected.clear();
  ui.choices = null;
  ui.hintIndex = 0;
}

function onAction(act: string, el: HTMLElement): void {
  const s = current;
  const v = s?.view() ?? null;
  const seat = Number(el.dataset.seat) as Seat;
  switch (act) {
    case 'create': {
      const name = requireName();
      if (name) startHost(HostRoom.create(newRoomCode(), tabPlayerId(), name), true);
      return;
    }
    case 'join': {
      const name = requireName();
      const code = inputValue('code');
      if (!name) return;
      if (!/^\d{6}$/.test(code)) {
        ui.homeError = '房间号是 6 位数字';
        render();
        return;
      }
      startClient(code, name);
      return;
    }
    case 'resume': {
      const json = storageGet(local, HOST_KEY_PREFIX + el.dataset.code);
      if (json) startHost(HostRoom.restore(json), false);
      return;
    }
    case 'forget':
      storageSet(local, HOST_KEY_PREFIX + el.dataset.code, null);
      render();
      return;
    case 'leave':
      leaveRoom();
      return;
  }
  if (!s || !v) return;
  const r = v.round;
  switch (act) {
    case 'sit':
      s.send({ t: 'sit', seat });
      return;
    case 'stand':
      s.send({ t: 'stand' });
      return;
    case 'bot-on':
    case 'bot-off':
      s.send({ t: 'setBot', seat, bot: act === 'bot-on' });
      return;
    case 'ready':
    case 'unready':
      s.send({ t: 'ready', ready: act === 'ready' });
      return;
    case 'card': {
      const id = Number(el.dataset.id);
      if (ui.selected.has(id)) ui.selected.delete(id);
      else ui.selected.add(id);
      ui.choices = null;
      break;
    }
    case 'clear':
      ui.selected.clear();
      ui.choices = null;
      break;
    case 'hint': {
      if (!r) return;
      // 从小到大轮流提示：先非炸弹，再按大小、张数
      const cost = (p: Pattern) => [isBomb(p) ? 1 : 0, bombTier(p), p.rank, p.length];
      const plays = findBeatingPlays(v.hand, r.table?.pattern ?? null, r.level).sort((a, b) => {
        const ca = cost(a);
        const cb = cost(b);
        return ca.map((x, i) => x - cb[i]).find((d) => d !== 0) ?? 0;
      });
      if (!plays.length) {
        ui.error = '没有能压过的牌，只能过';
        break;
      }
      const p = plays[ui.hintIndex++ % plays.length];
      ui.selected = new Set(p.cards.map((c) => c.id));
      ui.choices = null;
      ui.error = '';
      break;
    }
    case 'play': {
      if (!r) return;
      const cards = v.hand.filter((c) => ui.selected.has(c.id));
      if (!cards.length) {
        ui.error = '先点选要出的牌';
        break;
      }
      // 本地先算一遍只是为了提示和选择牌型，最终由房主验证
      const options = playableInterpretations(cards, r.table?.pattern ?? null, r.level);
      if (!options.length) {
        ui.error = r.table ? '这手牌压不过桌上的牌（或不成牌型）' : '不成牌型';
        break;
      }
      if (options.length > 1) {
        ui.choices = options;
        break;
      }
      sendPlay(options[0]);
      return;
    }
    case 'choose':
      if (ui.choices) sendPlay(ui.choices[Number(el.dataset.index)]);
      return;
    case 'cancel-choice':
      ui.choices = null;
      break;
    case 'pass':
      ui.selected.clear();
      s.send({ t: 'pass' });
      return;
    case 'return': {
      const ids = [...ui.selected];
      if (ids.length !== 1) {
        ui.error = '还贡请只选一张牌';
        break;
      }
      ui.selected.clear();
      s.send({ t: 'return', cardId: ids[0] });
      return;
    }
  }
  render();
}

app.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (el) onAction(el.dataset.act!, el);
});

app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.target as HTMLElement).id === 'code') onAction('join', e.target as HTMLElement);
});

// ---------- 启动：刷新页面后自动回到房间 ----------

function boot(): void {
  const hash = new URLSearchParams(location.hash.slice(1));
  const hostCode = hash.get('host');
  const joinCode = hash.get('join');
  if (hostCode) {
    const json = storageGet(local, HOST_KEY_PREFIX + hostCode);
    if (json) {
      startHost(HostRoom.restore(json), false);
      return;
    }
  }
  if (joinCode && savedName()) {
    startClient(joinCode, savedName());
    return;
  }
  render();
}

boot();
