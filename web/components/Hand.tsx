import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  PATTERN_NAMES,
  groupOf,
  handSegments,
  rankName,
  selectionFor,
  type Arrangement,
  type Card,
  type LockGroup,
} from '../../src';
import { toLocal, useViewport } from '../orientation';
import { CardView, SUIT_SYMBOLS } from './Card';

const LONG_PRESS_MS = 550;

export function groupTitle(group: LockGroup, level: number): string {
  const name = group.type === 'bomb' ? `${group.cardIds.length}张炸弹` : PATTERN_NAMES[group.type];
  const subs = group.substitutions.map(
    (s) => `♥${rankName(level)}当${group.type === 'straightFlush' ? SUIT_SYMBOLS[s.suit] : ''}${rankName(s.rank)}`,
  );
  return [name, ...subs].join(' · ');
}

interface HandProps {
  hand: readonly Card[];
  level: number;
  arrangement: Arrangement;
  selected: ReadonlySet<number>;
  onSelect(next: Set<number>): void;
  /** 不可选的牌（还贡时不符合规则的牌） */
  disabled?: ReadonlySet<number>;
  /** 只能选一张（还贡） */
  single?: boolean;
  /** 只能看、不能选（出完牌后看队友的手牌） */
  readOnly?: boolean;
  cardW: number;
  cardH: number;
  /** 长按或右键锁定组：x/y 为游戏容器内坐标 */
  onGroupMenu(group: LockGroup, x: number, y: number): void;
  onMoveGroup(groupId: number, index: number): void;
}

interface Drag {
  id: number;
  on: boolean;
  visited: Set<number>;
  moved: boolean;
  sel: Set<number>;
  timer?: number;
}

/**
 * 底部手牌：部分重叠排成一排，锁定组在前、各自留出间隔。
 * 点选 / 按住横向滑动连续多选 / 长按（右键）锁定组弹出菜单 / 拖动组名调整组的位置。
 */
export function Hand(props: HandProps) {
  const { hand, level, arrangement, selected, disabled, cardW, cardH } = props;
  const vp = useViewport();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const drag = useRef<Drag | null>(null);
  const [groupDrag, setGroupDrag] = useState<{ id: number; startX: number; dx: number } | null>(null);

  // 在第一次绘制前就量好宽度
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // ---- 布局 ----
  const segments = handSegments(arrangement, hand, level);
  const n = hand.length;
  const s = segments.length;
  const gap = Math.round(cardW * 0.3);
  const maxStep = cardW * 0.52;
  const fit = n > s ? (width - s * cardW - Math.max(0, s - 1) * gap) / (n - s) : maxStep;
  const step = Math.max(6, Math.min(maxStep, fit));
  const total = s * cardW + (n - s) * step + Math.max(0, s - 1) * gap;
  const labelH = arrangement.groups.length > 0 ? Math.round(cardH * 0.24) : 0;
  const lift = Math.round(cardH * 0.18);

  const positions = new Map<number, { x: number; order: number }>();
  const boxes: { group: LockGroup; x0: number; x1: number }[] = [];
  let x = Math.max(0, (width - total) / 2);
  let order = 0;
  for (const seg of segments) {
    const x0 = x;
    const dx = seg.kind === 'group' && groupDrag?.id === seg.group.id ? groupDrag.dx : 0;
    seg.cards.forEach((card, i) => {
      positions.set(card.id, { x: x + dx, order: order++ });
      x += i < seg.cards.length - 1 ? step : cardW;
    });
    if (seg.kind === 'group') boxes.push({ group: seg.group, x0: x0 + dx, x1: x + dx });
    x += gap;
  }

  // ---- 选择 ----
  const apply = (sel: Set<number>, id: number, on: boolean) => {
    if (disabled?.has(id)) return;
    if (props.single) {
      sel.clear();
      if (on) sel.add(id);
      return;
    }
    for (const cid of selectionFor(arrangement, id)) {
      if (on) sel.add(cid);
      else sel.delete(cid);
    }
  };

  const cardAt = (clientX: number, clientY: number): number | undefined => {
    const el = document.elementFromPoint(clientX, clientY)?.closest('[data-card]');
    if (!el || !ref.current?.contains(el)) return undefined;
    return Number(el.getAttribute('data-card'));
  };

  const onPointerDown = (e: PointerEvent) => {
    if (props.readOnly) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as Element;
    const label = target.closest('[data-group]');
    // 指针已经松开时（极快的点击）浏览器会拒绝捕获，不影响选牌，忽略即可
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      /* 忽略 */
    }
    if (label) {
      setGroupDrag({ id: Number(label.getAttribute('data-group')), startX: toLocal(vp, e.clientX, e.clientY).x, dx: 0 });
      return;
    }
    const id = cardAt(e.clientX, e.clientY);
    if (id === undefined) return;
    const group = groupOf(arrangement, id);
    const d: Drag = { id, on: !selected.has(id), visited: new Set([id]), moved: false, sel: new Set(selected) };
    if (group) {
      const { clientX, clientY } = e;
      d.timer = window.setTimeout(() => {
        if (drag.current !== d || d.moved) return;
        drag.current = null;
        const p = toLocal(vp, clientX, clientY);
        props.onGroupMenu(group, p.x, p.y);
      }, LONG_PRESS_MS);
    }
    drag.current = d;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (groupDrag) {
      setGroupDrag({ ...groupDrag, dx: toLocal(vp, e.clientX, e.clientY).x - groupDrag.startX });
      return;
    }
    const d = drag.current;
    if (!d) return;
    const id = cardAt(e.clientX, e.clientY);
    if (id === undefined || d.visited.has(id)) return;
    if (!d.moved) {
      d.moved = true;
      window.clearTimeout(d.timer);
      apply(d.sel, d.id, d.on);
    }
    d.visited.add(id);
    apply(d.sel, id, d.on);
    props.onSelect(new Set(d.sel));
  };

  const onPointerUp = () => {
    if (groupDrag) {
      finishGroupDrag();
      return;
    }
    const d = drag.current;
    if (!d) return;
    window.clearTimeout(d.timer);
    drag.current = null;
    if (!d.moved) {
      apply(d.sel, d.id, d.on);
      props.onSelect(new Set(d.sel));
    }
  };

  const onPointerCancel = () => {
    if (drag.current) window.clearTimeout(drag.current.timer);
    drag.current = null;
    setGroupDrag(null);
  };

  const finishGroupDrag = () => {
    const g = groupDrag;
    setGroupDrag(null);
    if (!g || Math.abs(g.dx) < 8) return;
    const me = boxes.find((b) => b.group.id === g.id);
    if (!me) return;
    const center = (me.x0 + me.x1) / 2;
    const index = boxes.filter((b) => b.group.id !== g.id && (b.x0 + b.x1) / 2 < center).length;
    props.onMoveGroup(g.id, index);
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    if (props.readOnly) return;
    const id = cardAt(e.clientX, e.clientY);
    const group = id === undefined ? undefined : groupOf(arrangement, id);
    if (!group) return;
    drag.current = null;
    const p = toLocal(vp, e.clientX, e.clientY);
    props.onGroupMenu(group, p.x, p.y);
  };

  // DOM 里按 id 排序、用 z-index 控制叠放，避免重排时打断发牌动画。
  // 量到宽度之前不画牌：否则牌会先按宽度 0 画在最左边，再带着 left 过渡滑到正确位置
  const sorted = width > 0 ? [...hand].sort((a, b) => a.id - b.id) : [];

  return (
    <div
      ref={ref}
      class={`hand${props.readOnly ? ' read-only' : ''}`}
      style={{ height: `${labelH + lift + cardH + 4}px`, '--cw': `${cardW}px`, '--ch': `${cardH}px` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={onContextMenu}
    >
      {boxes.map((b) => (
        <div
          key={`box${b.group.id}`}
          class={`group-box c${b.group.color}`}
          style={{ left: `${b.x0 - 4}px`, width: `${b.x1 - b.x0 + 8}px`, top: `${labelH + lift - 4}px`, height: `${cardH + 8}px` }}
        />
      ))}
      {boxes.map((b) => (
        <div
          key={`label${b.group.id}`}
          class={`group-label c${b.group.color}${groupDrag?.id === b.group.id ? ' dragging' : ''}`}
          data-group={b.group.id}
          style={{ left: `${b.x0 - 4}px`, maxWidth: `${Math.max(b.x1 - b.x0 + 8, cardW * 2)}px`, height: `${labelH}px` }}
          title="拖动可以调整这组的位置"
        >
          {groupTitle(b.group, level)}
        </div>
      ))}
      {sorted.map((card) => {
        const pos = positions.get(card.id)!;
        const sel = selected.has(card.id);
        const off = disabled?.has(card.id);
        return (
          <CardView
            key={card.id}
            card={card}
            level={level}
            class={`in-hand${sel ? ' sel' : ''}${off ? ' disabled' : ''}`}
            style={{
              left: `${pos.x}px`,
              top: `${labelH + (sel ? 0 : lift)}px`,
              zIndex: pos.order + 1,
              animationDelay: `${pos.order * 22}ms`,
            }}
          />
        );
      })}
    </div>
  );
}
