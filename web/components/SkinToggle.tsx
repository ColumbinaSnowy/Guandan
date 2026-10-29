import { useState } from 'preact/hooks';
import { applySkin, savedSkin } from '../skin';

/** 月色皮肤开关：只改自己这台设备上的颜色 */
export function SkinToggle({ class: cls = 'btn small' }: { class?: string }) {
  const [skin, setSkin] = useState(savedSkin());
  const on = skin === 'moon';
  return (
    <button
      type="button"
      class={`${cls} skin-toggle${on ? ' on' : ''}`}
      aria-pressed={on}
      title="只改你自己这台设备上的牌桌颜色"
      onClick={() => {
        const next = on ? 'tea' : 'moon';
        applySkin(next);
        setSkin(next);
      }}
    >
      月色皮肤：{on ? '开' : '关'}
    </button>
  );
}
