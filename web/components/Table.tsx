import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  EMPTY_ARRANGEMENT,
  PLACE_NAMES,
  autoArrange,
  cardLabel,
  lockCards,
  moveGroup,
  patternName,
  playableInterpretations,
  rankName,
  reconcile,
  returnCandidates,
  suggestPlays,
  tributeCandidates,
  DIFFICULTY_NAMES,
  unlockAll,
  unlockGroup,
  unlockSelected,
  SUITS,
  BIG_JOKER,
  lockedIds,
  straightFlushOptions,
  type Arrangement,
  type Card,
  type CardCounter,
  type CardTransfer,
  type ClientMessage,
  type HistoryEntry,
  type LockGroup,
  type Pattern,
  type PlayerView,
  type Seat,
  type SeatView,
  type Suit,
} from '../../src';
import { useNow } from '../hooks';
import { useViewport } from '../orientation';
import { session, storageGet, storageSet } from '../storage';
import { toast } from '../toast';
import { CardRow, CardView, SUIT_SYMBOLS } from './Card';
import { Hand, groupTitle } from './Hand';
import { AvatarBadge } from './Avatar';
import { SkinToggle } from './SkinToggle';
import { EFFECT_MS, PlayEffect, SHAKES, effectFor, type PlayEffectData } from './PlayEffect';
import { Settlement } from './Settlement';

/** 相对自己的位置：下家在右，对家在上，上家在左 */
const POSITIONS = ['bottom', 'right', 'top', 'left'] as const;
const TEAM_NAMES = ['队伍A', '队伍B'];
const REPORT_AT = 10;
const NO_SELECTION: ReadonlySet<number> = new Set();
const MENU_W = 170;
const MENU_H = 130;

/** 从记录里挑出值得弹提示的事件 */
const TOAST_EVENTS = /接风|出完了|掉线|重新连接|超时|抗贡/;

/** 系统设置了「减少动态效果」时不播出牌特效 */
const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

interface TableProps {
  view: PlayerView;
  receivedAt: number;
  banner: string;
  send(msg: ClientMessage): void;
  onLeave(): void;
}

type Choice = { kind: 'play' | 'lock'; options: readonly Pattern[] };

function describeChoice(p: Pattern, level: number): string {
  const subs = p.substitutions.map((s) => `♥${rankName(level)}当${rankName(s.rank)}`);
  return [patternName(p), ...subs].join(' · ');
}

export function Table({ view, receivedAt, banner, send, onLeave }: TableProps) {
  const vp = useViewport();
  const round = view.round!;
  const level = round.level;
  const mySeat = view.you.seat;
  // 观战位上的人：可以切换以哪位玩家为主视角
  const spectate = view.spectate;
  const [watchSeat, setWatchSeat] = useState<Seat>(0);
  const [panel, setPanel] = useState<'hands' | 'history' | null>(null);
  const base = mySeat ?? (spectate ? watchSeat : 0);
  const rel = (seat: Seat) => POSITIONS[(seat - base + 4) % 4];
  const seatAt = (pos: (typeof POSITIONS)[number]) => view.seats.find((s) => rel(s.seat) === pos)!;
  const hand = view.hand;
  const playing = view.phase === 'playing';
  const myTurn = playing && round.phase === 'playing' && round.turn === mySeat;
  const returning = playing && round.mustReturnTo !== null;
  const tributing = playing && round.mustTribute;

  // ---- 本地状态：选中、理牌、提示、弹出菜单 ----
  const arrKey = `guandan:arr:${view.code}:${view.roundNo}:${mySeat}`;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [arrangement, setArrangement] = useState<Arrangement>(() => loadArrangement(arrKey));
  const [hintIndex, setHintIndex] = useState(0);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [menu, setMenu] = useState<{ group: LockGroup; x: number; y: number } | null>(null);
  const [overlay, setOverlay] = useState<TransferOverlay | null>(null);
  const [effect, setEffect] = useState<(PlayEffectData & { seat: Seat }) | null>(null);
  const feltRef = useRef<HTMLDivElement>(null);

  const saveArrangement = (arr: Arrangement) => {
    setArrangement(arr);
    storageSet(session, arrKey, JSON.stringify(arr));
  };

  // 新的一局：清空理牌和选择，播放进贡动画
  const lastRound = useRef(view.roundNo);
  useEffect(() => {
    if (lastRound.current === view.roundNo) return;
    lastRound.current = view.roundNo;
    setArrangement(loadArrangement(arrKey));
    setSelected(new Set());
    setChoice(null);
    setMenu(null);
  }, [view.roundNo]);

  // 进贡、还贡的动画：每次只播一次（刷新页面、重连后不再重播）；抗贡的文字提示来自记录
  const overlayTimer = useRef<number | undefined>(undefined);
  const showOnce = (key: string, next: TransferOverlay) => {
    const shownKey = `guandan:shown:${view.code}:${view.roundNo}:${key}`;
    if (storageGet(session, shownKey)) return;
    storageSet(session, shownKey, '1');
    setOverlay(next);
    window.clearTimeout(overlayTimer.current);
    overlayTimer.current = window.setTimeout(() => setOverlay(null), 3200);
  };
  useEffect(() => () => window.clearTimeout(overlayTimer.current), []);

  // 所有进贡方都选好贡牌（或者抗贡）
  useEffect(() => {
    if (!playing || (!round.antiTribute && round.tributes.length === 0)) return;
    showOnce('tribute', { title: round.antiTribute ? '抗贡成功，本局不进贡' : '进贡', transfers: round.tributes });
  }, [`${view.roundNo}:${round.tributes.length}:${round.antiTribute}`]);

  // 每完成一次还贡（还贡的牌也公开）
  useEffect(() => {
    if (!playing || round.returned.length === 0) return;
    showOnce(`return${round.returned.length}`, { title: '还贡', transfers: round.returned.slice(-1) });
  }, [`${view.roundNo}:${round.returned.length}`]);

  // 手牌变化（出牌、进贡、还贡）：整理锁定组，去掉已经不在手里的选择
  const handKey = hand.map((c) => c.id).join(',');
  useEffect(() => {
    const r = reconcile(arrangement, hand);
    if (r.arrangement !== arrangement) saveArrangement(r.arrangement);
    const ids = new Set(hand.map((c) => c.id));
    if ([...selected].some((id) => !ids.has(id))) setSelected(new Set([...selected].filter((id) => ids.has(id))));
  }, [handKey]);

  // 桌面或轮次变化：提示从头开始
  const tableKey = `${view.roundNo}:${round.turn}:${round.table?.pattern.cards.map((c) => c.id).join(',') ?? ''}`;
  useEffect(() => {
    setHintIndex(0);
    setChoice(null);
  }, [tableKey]);

  // 出牌特效：桌上出现新的一手牌时播放（刚打开页面时桌上已有的牌不播）。
  // 特效只在出牌的人自己的出牌位置上播，不飞过、不扫过整张牌桌。
  const playKey = round.table ? `${view.roundNo}:${round.table.seat}:${round.table.pattern.cards.map((c) => c.id).join(',')}` : '';
  const lastPlay = useRef(playKey);
  useEffect(() => {
    const prev = lastPlay.current;
    lastPlay.current = playKey;
    if (!playKey || playKey === prev || !round.table) return;
    const kind = effectFor(round.table.pattern);
    const felt = feltRef.current;
    if (!kind || !felt || prefersReducedMotion()) return;
    const seat = round.table.seat;
    const row = felt.querySelector(`.play-zone.${rel(seat)} .played .card-row`);
    if (!row) return;
    const box = felt.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const id = Date.now();
    setEffect({
      id,
      kind,
      seat,
      zone: { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height },
      unit: smallH,
      size: round.table.pattern.cards.length,
    });
    // 播完移除；不在桌面变化时取消，新一轮清空桌面时特效也要播完
    window.setTimeout(() => setEffect((e) => (e?.id === id ? null : e)), EFFECT_MS[kind]);
  }, [playKey]);

  // 新的记录 → 轻提示
  const lastSeq = useRef(view.logSeq);
  useEffect(() => {
    const fresh = Math.min(view.logSeq - lastSeq.current, view.log.length);
    lastSeq.current = view.logSeq;
    if (fresh > 0) for (const line of view.log.slice(-fresh)) if (TOAST_EVENTS.test(line)) toast(line);
  }, [view.logSeq]);

  // ---- 倒计时 ----
  const now = useNow(250, playing && round.deadlineIn !== null);
  const remaining = round.deadlineIn === null ? null : Math.max(0, Math.ceil((receivedAt + round.deadlineIn - now) / 1000));

  // ---- 尺寸 ----
  const cardH = Math.round(Math.min(150, Math.max(70, vp.height * 0.22)));
  const cardW = Math.round(cardH * 0.7);
  const smallH = Math.round(cardH * 0.62);

  // ---- 出牌判断 ----
  const selectedCards = hand.filter((c) => selected.has(c.id));
  const tablePattern = round.table?.pattern ?? null;
  const playOptions = useMemo(
    () => (myTurn && selectedCards.length > 0 ? playableInterpretations(selectedCards, tablePattern, level) : []),
    [myTurn, selectedCards.map((c) => c.id).join(','), tableKey],
  );
  const returnable = useMemo(
    () => (returning ? new Set(returnCandidates(hand, level).map((c) => c.id)) : null),
    [returning, handKey],
  );
  const disabled = returnable ? new Set(hand.filter((c) => !returnable.has(c.id)).map((c) => c.id)) : undefined;
  const lockedCardIds = useMemo(() => lockedIds(arrangement), [arrangement]);

  const sendPlay = (p: Pattern) => {
    send({ t: 'play', cardIds: p.cards.map((c) => c.id), choice: { type: p.type, rank: p.rank } });
    setSelected(new Set());
    setChoice(null);
  };

  const onPlay = () => {
    if (playOptions.length > 1) setChoice({ kind: 'play', options: playOptions });
    else if (playOptions.length === 1) sendPlay(playOptions[0]);
  };

  const onPass = () => {
    setSelected(new Set());
    send({ t: 'pass' });
  };

  const onHint = () => {
    const plays = suggestPlays(hand, arrangement, tablePattern, level);
    if (plays.length === 0) {
      toast('没有能压过的牌，只能不出');
      return;
    }
    const p = plays[hintIndex % plays.length];
    setHintIndex(hintIndex + 1);
    setSelected(new Set(p.cards.map((c) => c.id)));
  };

  const applyLock = (result: ReturnType<typeof lockCards>) => {
    switch (result.kind) {
      case 'tooFew':
        toast('至少选择 2 张牌');
        return;
      case 'alreadyLocked':
        toast('已锁定的牌不能再选进新组');
        return;
      case 'invalid':
        toast('理牌不符合规则', 'error');
        return;
      case 'choose':
        setChoice({ kind: 'lock', options: result.options });
        return;
      case 'locked':
        saveArrangement(result.arrangement);
        setSelected(new Set());
        setChoice(null);
        toast(`锁定成功：${groupTitle(result.group, level)}`, 'success');
    }
  };

  const onLock = () => applyLock(lockCards(arrangement, hand, [...selected], level));

  // 解锁：选中了锁定组里的牌就只解锁那几组（点组里任意一张会选中整组），什么都没选中时全部解锁
  const selectedGroups = arrangement.groups.filter((g) => g.cardIds.some((id) => selected.has(id)));
  const onUnlock = () => {
    if (selectedGroups.length === 0) {
      saveArrangement(unlockAll(arrangement));
      toast('已全部解锁');
      return;
    }
    const r = unlockSelected(arrangement, [...selected]);
    saveArrangement(r.arrangement);
    setSelected(new Set());
    toast(`已解锁：${r.unlocked.map((g) => groupTitle(g, level)).join('、')}`);
  };

  const onAuto = () => {
    const r = autoArrange(arrangement, hand, level);
    if (r.added.length === 0) {
      toast('没有找到可以锁定的牌型（单张、对子不锁）');
      return;
    }
    saveArrangement(r.arrangement);
    setSelected(new Set());
    toast(`一键理牌：${r.added.map((g) => groupTitle(g, level)).join('、')}`, 'success');
  };

  const onChoose = (p: Pattern) => {
    if (!choice) return;
    if (choice.kind === 'play') sendPlay(p);
    else applyLock(lockCards(arrangement, hand, [...selected], level, undefined, { type: p.type, rank: p.rank }));
  };

  // 进贡：玩家自己选；本地先检查一遍，最终由房主判定
  const onTribute = () => {
    const [id] = [...selected];
    if (selected.size !== 1) {
      toast('请选一张牌进贡');
      return;
    }
    if (!tributeCandidates(hand, level).some((c) => c.id === id)) {
      toast('不合规定：必须进贡除红桃级牌以外最大的牌', 'error');
      return;
    }
    setSelected(new Set());
    send({ t: 'tribute', cardId: id });
  };

  const onReturn = () => {
    const [id] = [...selected];
    if (selected.size !== 1 || !returnable?.has(id)) {
      toast('请选一张可以还贡的牌');
      return;
    }
    setSelected(new Set());
    send({ t: 'return', cardId: id });
  };

  // ---- 中间的提示文字 ----
  const nameOf = (seat: Seat) => view.seats[seat].name;
  let center = '';
  if (playing && round.phase === 'tributing') {
    center = tributing
      ? `请选一张牌进贡${round.tributeTo !== null ? `给 ${nameOf(round.tributeTo)}` : ''}（除红桃级牌外最大的牌）`
      : `等待 ${round.waitingTributes.map(nameOf).join('、')} 进贡`;
  } else if (playing && round.phase === 'returning') {
    center = returning
      ? `请选一张 10 及以下的牌还贡给 ${nameOf(round.mustReturnTo!)}`
      : `等待 ${round.waitingReturns.map(nameOf).join('、')} 还贡`;
  } else if (playing && round.phase === 'playing') {
    if (myTurn) center = round.table ? '轮到你出牌' : '轮到你先出';
    else center = round.table ? `等待 ${nameOf(round.turn)} 出牌` : `新一轮，${nameOf(round.turn)} 先出`;
  }

  return (
    <div class="table-screen" onPointerDown={() => menu && setMenu(null)}>
      <TopBar view={view} base={base} onLeave={onLeave} />
      {banner && <div class="banner">{banner}</div>}

      <div class="felt" ref={feltRef}>
        {(['top', 'left', 'right'] as const).map((pos) => (
          <SeatPanel
            key={pos}
            pos={pos}
            seat={seatAt(pos)}
            view={view}
            remaining={remaining}
            // 观战：显示具体张数，点座位切换到这位玩家的视角
            showCount={!!spectate}
            onClick={spectate ? () => setWatchSeat(seatAt(pos).seat) : undefined}
          />
        ))}
        {POSITIONS.map((pos) => (
          <PlayZone
            key={pos}
            pos={pos}
            seat={seatAt(pos)}
            level={level}
            size={smallH}
            // 炸弹：只震动刚出的这几张牌
            shake={effect && SHAKES.has(effect.kind) && effect.seat === seatAt(pos).seat ? effect.kind : null}
          />
        ))}
        {/* 手机（.compact）上顶部栏放不下，贡牌信息改到台呢左上角 */}
        <TributeInfo view={view} base={base} />
        {overlay && <TransferAnimation overlay={overlay} view={view} size={smallH} />}
        {effect && <PlayEffect effect={effect} />}
      </div>

      <div class={`my-bar${myTurn || returning || tributing ? ' my-turn' : ''}${spectate ? ' watching' : ''}`}>
        {!spectate && <MyInfo seat={mySeat === null ? null : view.seats[mySeat]} view={view} remaining={remaining} />}
        {spectate && (
          <div class="watch-bar">
            {view.seats.map((s) => (
              <button
                key={s.seat}
                class={`btn small watch-tab team${s.seat % 2}${s.seat === base ? ' on' : ''}`}
                onClick={() => setWatchSeat(s.seat)}
                aria-pressed={s.seat === base}
              >
                {s.name}
                <span class="watch-count">{s.place ? PLACE_NAMES[s.place - 1] : s.cardCount}</span>
              </button>
            ))}
            <button class="btn small" onClick={() => setPanel('hands')}>
              全部手牌
            </button>
            <button class="btn small" onClick={() => setPanel('history')}>
              出牌记录
            </button>
            <button class="btn small ghost" onClick={() => send({ t: 'unwatch' })}>
              退出观战
            </button>
          </div>
        )}
        {mySeat !== null && hand.length >= 5 && (
          <StraightFlushHint
            hand={hand}
            level={level}
            locked={lockedCardIds}
            disabled={returning || tributing}
            onPick={(cards) => {
              setSelected(new Set(cards.map((c) => c.id)));
              setChoice(null);
            }}
          />
        )}
        <div class={`status-msg${myTurn || returning || tributing ? ' mine' : ''}`}>{center}</div>
        <div class="actions">
          {myTurn && (
            <>
              <button class="btn primary" disabled={playOptions.length === 0} onClick={onPlay}>
                出牌
              </button>
              <button class="btn" disabled={!round.table} onClick={onPass}>
                不出
              </button>
              <button class="btn" onClick={onHint}>
                提示
              </button>
              <button class="btn" onClick={() => setSelected(new Set())}>
                重选
              </button>
            </>
          )}
          {tributing && (
            <button class="btn primary" disabled={selected.size !== 1} onClick={onTribute}>
              进贡
            </button>
          )}
          {returning && (
            <button class="btn primary" disabled={selected.size !== 1} onClick={onReturn}>
              还贡
            </button>
          )}
        </div>
        {mySeat !== null && hand.length > 0 && (
          <div class="arrange-actions">
            <button class="btn small" onClick={onLock}>
              锁定
            </button>
            <button class="btn small" onClick={onAuto} aria-label="一键理牌">
              <span class="long-label">一键</span>理牌
            </button>
            {selectedGroups.length > 0 ? (
              <button class="btn small" onClick={onUnlock} aria-label="解锁选中的组">
                解锁<span class="long-label">选中</span>
              </button>
            ) : (
              <button
                class="btn small"
                disabled={arrangement.groups.length === 0}
                onClick={onUnlock}
                aria-label="全部解锁"
                title="先点一组锁定的牌，可以只解锁那一组"
              >
                全<span class="long-label">部</span>解<span class="long-label">锁</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div class="hand-area">
        {mySeat === null && spectate ? (
          // 观战：显示当前视角玩家的手牌（只能看）
          <div class="partner-view">
            <div class="partner-label">
              正在看 {view.seats[base].name} 的手牌，
              {spectate.hands[base].length > 0 ? `${spectate.hands[base].length} 张` : '已出完'}
            </div>
            <Hand
              key={`watch-${base}`}
              hand={spectate.hands[base]}
              level={level}
              arrangement={EMPTY_ARRANGEMENT}
              selected={NO_SELECTION}
              onSelect={() => {}}
              readOnly
              cardW={cardW}
              cardH={cardH}
              onGroupMenu={() => {}}
              onMoveGroup={() => {}}
            />
          </div>
        ) : mySeat === null ? (
          <div class="spectator">
            你在旁观，没有入座
            {view.settings.allowWatch && view.watchers.some((w) => w === null) && (
              <button class="btn small" onClick={() => send({ t: 'watch', slot: view.watchers.findIndex((w) => w === null) })}>
                进入观战位
              </button>
            )}
          </div>
        ) : hand.length === 0 && view.partnerHand ? (
          // 自己出完了：看队友的手牌（只能看）
          <div class="partner-view">
            <div class="partner-label">
              队友 {view.seats[(mySeat + 2) % 4].name} 的手牌，{view.partnerHand.length} 张（只能看）
            </div>
            <Hand
              hand={view.partnerHand}
              level={level}
              arrangement={EMPTY_ARRANGEMENT}
              selected={NO_SELECTION}
              onSelect={() => {}}
              readOnly
              cardW={cardW}
              cardH={cardH}
              onGroupMenu={() => {}}
              onMoveGroup={() => {}}
            />
          </div>
        ) : (
          <Hand
            key={view.roundNo}
            hand={hand}
            level={level}
            arrangement={arrangement}
            selected={selected}
            onSelect={(next) => {
              setSelected(next);
              setChoice(null);
            }}
            disabled={disabled}
            single={returning || tributing}
            cardW={cardW}
            cardH={cardH}
            onGroupMenu={(group, x, y) => setMenu({ group, x, y })}
            onMoveGroup={(id, index) => saveArrangement(moveGroup(arrangement, id, index))}
          />
        )}
      </div>

      {choice && (
        <div class="modal-backdrop" onClick={() => setChoice(null)}>
          <div class="modal choice" onClick={(e) => e.stopPropagation()}>
            <div class="modal-title">{choice.kind === 'play' ? '按哪种牌型出？' : '锁定成哪种牌型？'}</div>
            {choice.options.map((p, i) => (
              <button key={i} class={`btn${i === 0 ? ' primary' : ''}`} onClick={() => onChoose(p)}>
                {describeChoice(p, level)}
                {i === 0 ? '（最大）' : ''}
              </button>
            ))}
            <button class="btn ghost" onClick={() => setChoice(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      {menu && (
        <div
          class="context-menu"
          // 菜单出现在按住的位置上方，靠近边缘时收回到屏幕内
          style={{
            left: `${Math.max(8, Math.min(vp.width - MENU_W - 8, menu.x - MENU_W / 2))}px`,
            top: `${Math.max(8, menu.y - MENU_H - 12)}px`,
            width: `${MENU_W}px`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div class="menu-title">{groupTitle(menu.group, level)}</div>
          <button
            onClick={() => {
              saveArrangement(unlockGroup(arrangement, menu.group.id));
              setMenu(null);
            }}
          >
            解锁
          </button>
          <button
            onClick={() => {
              setSelected(new Set(menu.group.cardIds));
              setMenu(null);
            }}
          >
            选中这组
          </button>
        </div>
      )}

      {spectate && panel === 'hands' && (
        <div class="modal-backdrop" onClick={() => setPanel(null)}>
          <div class="modal watch-panel" onClick={(e) => e.stopPropagation()}>
            <div class="modal-title">全部手牌</div>
            {view.seats.map((s) => (
              <div key={s.seat} class={`all-hands-row team${s.seat % 2}`}>
                <span class="all-hands-name">
                  {s.name}
                  <small>{s.place ? PLACE_NAMES[s.place - 1] : `${spectate.hands[s.seat].length} 张`}</small>
                </span>
                {spectate.hands[s.seat].length > 0 ? (
                  <CardRow cards={spectate.hands[s.seat]} level={level} size={Math.round(smallH * 0.85)} />
                ) : (
                  <span class="muted">已出完</span>
                )}
              </div>
            ))}
            <button class="btn ghost" onClick={() => setPanel(null)}>
              关闭
            </button>
          </div>
        </div>
      )}

      {spectate && panel === 'history' && (
        <HistoryPanel history={spectate.history} view={view} level={level} size={Math.round(smallH * 0.7)} onClose={() => setPanel(null)} />
      )}

      {(view.phase === 'roundOver' || view.phase === 'matchOver') && <Settlement view={view} send={send} />}
    </div>
  );
}

/** 观战：本局全部出牌记录，最新的在最下面 */
function HistoryPanel(props: { history: readonly HistoryEntry[]; view: PlayerView; level: number; size: number; onClose(): void }) {
  const { history, view, level, size, onClose } = props;
  const listRef = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [history.length]);
  return (
    <div class="modal-backdrop" onClick={onClose}>
      <div class="modal watch-panel" onClick={(e) => e.stopPropagation()}>
        <div class="modal-title">出牌记录</div>
        {history.length === 0 ? (
          <div class="muted">还没有人出牌</div>
        ) : (
          <ol class="history-list" ref={listRef}>
            {history.map((h, i) => (
              <li key={i} class={`team${h.seat % 2}${h.pattern ? '' : ' passed'}`}>
                <span class="history-name">{view.seats[h.seat].name}</span>
                {h.pattern ? (
                  <>
                    <span class="history-type">{patternName(h.pattern)}</span>
                    <CardRow cards={h.pattern.cards} level={level} size={size} />
                  </>
                ) : (
                  <span class="history-type">不出</span>
                )}
              </li>
            ))}
          </ol>
        )}
        <button class="btn ghost" onClick={onClose}>
          关闭
        </button>
      </div>
    </div>
  );
}

function loadArrangement(key: string): Arrangement {
  try {
    const raw = storageGet(session, key);
    return raw ? (JSON.parse(raw) as Arrangement) : EMPTY_ARRANGEMENT;
  } catch {
    return EMPTY_ARRANGEMENT;
  }
}

function TopBar({ view, base, onLeave }: { view: PlayerView; base: Seat; onLeave(): void }) {
  const level = view.round?.level ?? view.match.levels[0];
  const declarer = view.match.declarer;
  return (
    <div class="topbar">
      <div class="level-chip">
        <span class="seal">{rankName(level)}</span>
        <span class="level-text">
          级牌
          <small>♥{rankName(level)} 逢人配</small>
        </span>
      </div>
      {[0, 1].map((t) => (
        <div key={t} class={`team-chip team${t}${declarer === t ? ' declarer' : ''}`}>
          {TEAM_NAMES[t]} 打 <b>{rankName(view.match.levels[t])}</b>
        </div>
      ))}
      <TributeInfo view={view} base={base} />
      {view.counter && <Counter counter={view.counter} level={level} />}
      <div class="spacer" />
      <div class="room-chip round-no">第 {view.roundNo} 局</div>
      <div class="room-chip">房间 {view.code}</div>
      <SkinToggle class="btn small ghost" />
      <button class="btn small ghost" onClick={onLeave}>
        离开
      </button>
    </div>
  );
}

const RELATIVE_NAMES = ['我', '下家', '对家', '上家'];

/**
 * 本局的贡牌（左上角，所有人都能看到）：第一行进贡，第二行还贡；抗贡时写「抗贡」。
 * 玩家看到的是相对位置（我、下家、对家、上家），观战的人看到名字。
 */
function TributeInfo({ view, base }: { view: PlayerView; base: Seat }) {
  const round = view.round;
  if (!round) return null;
  if (round.antiTribute) {
    return (
      <div class="tribute-info">
        <span class="tribute-info-title">贡牌</span>
        <span>抗贡</span>
      </div>
    );
  }
  if (round.tributes.length === 0) return null;
  const who = (seat: Seat) =>
    view.you.seat === null ? view.seats[seat].name : RELATIVE_NAMES[(seat - base + 4) % 4];
  const line = (label: string, list: readonly CardTransfer[]) =>
    list.length > 0 && (
      <div class="tribute-info-line">
        <span class="tribute-info-title">{label}</span>
        {list.map((t, i) => {
          const red = t.card.rank === BIG_JOKER || t.card.suit === 'H' || t.card.suit === 'D';
          return (
            <span key={i} class="tribute-info-item" title={`${view.seats[t.from].name} ${label === '进贡' ? '贡给' : '还给'} ${view.seats[t.to].name}：${cardLabel(t.card)}`}>
              <span class="tribute-info-name">{who(t.from)}</span>
              <b class={red ? 'red' : ''}>{cardLabel(t.card)}</b>→<span class="tribute-info-name">{who(t.to)}</span>
            </span>
          );
        })}
      </div>
    );
  return (
    <div class="tribute-info">
      {line('进贡', round.tributes)}
      {line('还贡', round.returned)}
    </div>
  );
}

/**
 * 座位上的状态：出完了盖名次章；剩 10 张及以下盖「报 N」章（按掼蛋的习惯，别人 10 张以上不显示张数）；
 * 自己的张数总是显示。
 */
function SeatStatus({ seat, view, mine = false }: { seat: SeatView; view: PlayerView; mine?: boolean }) {
  if (seat.place) return <span class="seal stamp">{PLACE_NAMES[seat.place - 1]}</span>;
  if (!view.round) return null;
  const reported = seat.cardCount > 0 && seat.cardCount <= REPORT_AT;
  return (
    <>
      {mine && <span class="seat-count">剩 {seat.cardCount} 张</span>}
      {reported && <span class="seal report">报 {seat.cardCount}</span>}
    </>
  );
}

function Countdown({ seconds }: { seconds: number }) {
  return <span class={`countdown${seconds <= 5 ? ' urgent' : ''}`}>{seconds}</span>;
}

/** 现在轮到这个座位行动吗（出牌、进贡或还贡） */
function isActive(view: PlayerView, seat: Seat): boolean {
  const round = view.round!;
  if (view.phase !== 'playing') return false;
  if (round.phase === 'playing') return round.turn === seat;
  if (round.phase === 'tributing') return round.waitingTributes.includes(seat);
  return round.waitingReturns.includes(seat);
}

interface SeatPanelProps {
  pos: string;
  seat: SeatView;
  view: PlayerView;
  remaining: number | null;
  /** 观战：总是显示具体张数 */
  showCount?: boolean;
  /** 观战：点座位切换到这位玩家的视角 */
  onClick?: () => void;
}

function SeatPanel({ pos, seat, view, remaining, showCount, onClick }: SeatPanelProps) {
  const active = isActive(view, seat.seat);
  return (
    <div
      class={`seat-panel ${pos} team${seat.seat % 2}${active ? ' active' : ''}${seat.place ? ' done' : ''}${onClick ? ' clickable' : ''}`}
      onClick={onClick}
      title={onClick ? `切换到 ${seat.name} 的视角` : undefined}
    >
      <AvatarBadge avatar={seat.avatar} name={seat.kind === 'bot' ? '机' : seat.name} />
      <div class="seat-info">
        <div class="seat-name">
          <span class="name-text">{seat.name}</span>
          {seat.kind === 'human' && !seat.connected && <span class="tag off">掉线</span>}
        </div>
        {seat.kind === 'bot' && <div class="seat-sub">机器人 · {DIFFICULTY_NAMES[seat.difficulty ?? 'normal']}</div>}
      </div>
      <SeatStatus seat={seat} view={view} mine={showCount} />
      {active && remaining !== null && <Countdown seconds={remaining} />}
    </div>
  );
}

function MyInfo({ seat, view, remaining }: { seat: SeatView | null; view: PlayerView; remaining: number | null }) {
  if (!seat) return <div class="my-info" />;
  const active = isActive(view, seat.seat);
  return (
    <div class={`my-info team${seat.seat % 2}${active ? ' active' : ''}`}>
      <AvatarBadge avatar={seat.avatar} name={seat.name} class="avatar mini" />
      <span class="seat-name">{seat.name}</span>
      <SeatStatus seat={seat} view={view} mine />
      {active && remaining !== null && <Countdown seconds={remaining} />}
    </div>
  );
}

/** 记牌器：外面（别人手里）还剩几张大王、小王、级牌、逢人配；出完了的压暗 */
function Counter({ counter, level }: { counter: CardCounter; level: number }) {
  const items: [string, number, string][] = [
    ['大王', counter.bigJoker, '大王'],
    ['小王', counter.smallJoker, '小王'],
    ['级牌', counter.level, `级牌（${rankName(level)}，不含红桃）`],
    ['配', counter.wild, `逢人配（♥${rankName(level)}）`],
  ];
  return (
    <div class="counter" title="记牌器：外面（别人手里）还剩几张">
      <span class="counter-title">记牌</span>
      {items.map(([label, n, full]) => (
        <span key={label} class={`counter-item${n === 0 ? ' gone' : ''}`} aria-label={`外面还剩${full} ${n} 张`}>
          {label}
          <b>{n}</b>
        </span>
      ))}
    </div>
  );
}

const SUIT_NAMES: Record<Suit, string> = { S: '黑桃', H: '红桃', C: '梅花', D: '方块' };

/** 同花顺提示：♠ ♥ ♣ ♦ 四个花色，手里能组成这个花色的同花顺就亮起，否则是灰色 */
interface StraightFlushHintProps {
  hand: readonly Card[];
  level: number;
  /** 锁定组里的牌：有两张同样的牌时优先选没锁定的 */
  locked: ReadonlySet<number>;
  /** 进贡、还贡时只能选一张，不响应点击 */
  disabled: boolean;
  onPick(cards: readonly Card[]): void;
}

/**
 * 同花顺提示：♠ ♥ ♣ ♦ 四个花色，手里能组成这个花色的同花顺就亮起，否则是灰色。
 * 点亮起的花色选中那组同花顺；同一花色有几种组法时，再点切换到下一种。
 */
function StraightFlushHint({ hand, level, locked, disabled, onPick }: StraightFlushHintProps) {
  const handKey = hand.map((c) => c.id).join(',');
  const options = useMemo(
    () => Object.fromEntries(SUITS.map((s) => [s, straightFlushOptions(hand, s, level, undefined, locked)])) as Record<Suit, Card[][]>,
    [handKey, level, locked],
  );
  const next = useRef<Record<string, number>>({});
  useEffect(() => {
    next.current = {};
  }, [handKey]);

  const pick = (s: Suit) => {
    const list = options[s];
    if (list.length === 0 || disabled) return;
    const i = next.current[s] ?? 0;
    next.current = { [s]: i + 1 };
    onPick(list[i % list.length]);
  };

  return (
    <div class="sf-hint" title="能组成同花顺的花色会亮起，点一下选中">
      <span class="sf-label">同花顺</span>
      {SUITS.map((s) => {
        const on = options[s].length > 0;
        return (
          <button
            key={s}
            type="button"
            class={`sf-suit ${s === 'H' || s === 'D' ? 'red' : 'black'}${on ? ' on' : ''}`}
            disabled={!on || disabled}
            onClick={() => pick(s)}
            aria-label={on ? `选中${SUIT_NAMES[s]}同花顺` : `${SUIT_NAMES[s]}不能组成同花顺`}
          >
            {SUIT_SYMBOLS[s]}
          </button>
        );
      })}
    </div>
  );
}

/** 每个人出的牌显示在自己座位前方，新一轮开始时清空 */
function PlayZone({ pos, seat, level, size, shake }: { pos: string; seat: SeatView; level: number; size: number; shake: string | null }) {
  const action = seat.action;
  if (!action) return null;
  return (
    <div class={`play-zone ${pos}${shake ? ` fx-shake-${shake}` : ''}`}>
      {action.kind === 'pass' ? (
        <div class="pass-mark">不出</div>
      ) : (
        <div class="played" key={action.pattern.cards.map((c) => c.id).join(',')}>
          <CardRow cards={action.pattern.cards} level={level} size={size} />
          <div class="played-name">{patternName(action.pattern)}</div>
        </div>
      )}
    </div>
  );
}

/** 进贡、还贡动画：牌从给出的人飞向收到的人，并写明谁给谁、给了什么（大家都能看到） */
interface TransferOverlay {
  readonly title: string;
  readonly transfers: readonly CardTransfer[];
}

function TransferAnimation({ overlay, view, size }: { overlay: TransferOverlay; view: PlayerView; size: number }) {
  const round = view.round!;
  const name = (seat: Seat) => view.seats[seat].name;
  const verb = overlay.title === '还贡' ? '还给' : '贡给';
  return (
    <div class="tribute-overlay">
      <div class="tribute-title">{overlay.title}</div>
      {overlay.transfers.length > 0 && (
        <>
          {overlay.transfers.map((t, i) => (
            <div key={i} class="tribute-row">
              <span class="tribute-name">{name(t.from)}</span>
              <div class="tribute-track" style={{ height: `${size}px`, '--cw': `${Math.round(size * 0.7)}px`, '--ch': `${size}px` }}>
                <div class="tribute-card" style={{ animationDelay: `${i * 400}ms` }}>
                  <CardView card={t.card} level={round.level} />
                </div>
              </div>
              <span class="tribute-name">{name(t.to)}</span>
              <div class="tribute-text">
                {name(t.from)} {verb} {name(t.to)}：{cardLabel(t.card)}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
