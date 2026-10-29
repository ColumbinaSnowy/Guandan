import { useEffect, useState } from 'preact/hooks';
import { SKINS, SKIN_NAMES, applySkin, savedSkin, type Skin } from '../skin';

/** 页面上可能同时有几个切换按钮（首页、房间、牌桌），换了皮肤要通知其他按钮刷新文字 */
const EVENT = 'guandan:skin';

/** 切换皮肤：每点一次换下一套（茶馆 → 月色 → 新春 → 茶馆），只改自己这台设备 */
export function SkinToggle({ class: cls = 'btn small' }: { class?: string }) {
  const [skin, setSkin] = useState<Skin>(savedSkin());
  useEffect(() => {
    const sync = () => setSkin(savedSkin());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  const next = SKINS[(SKINS.indexOf(skin) + 1) % SKINS.length];
  return (
    <button
      type="button"
      class={`${cls} skin-toggle`}
      data-skin-name={skin}
      title={`换皮肤（只改你自己这台设备）。下一套：${SKIN_NAMES[next]}`}
      aria-label={`皮肤：${SKIN_NAMES[skin]}，点一下换成${SKIN_NAMES[next]}`}
      onClick={() => {
        applySkin(next);
        setSkin(next);
        window.dispatchEvent(new Event(EVENT));
      }}
    >
      <span class="skin-dot" aria-hidden="true" />
      <span class="long-label">皮肤：</span>
      {SKIN_NAMES[skin]}
    </button>
  );
}
