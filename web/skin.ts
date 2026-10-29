import { local, storageGet, storageSet } from './storage';

/** 牌桌皮肤：tea 茶馆（默认），moon 月色。只是本机的显示偏好，不影响别人 */
export type Skin = 'tea' | 'moon';

const KEY = 'guandan:skin';
/** 浏览器地址栏和系统状态栏的颜色，跟着桌沿走 */
const THEME_COLOR: Record<Skin, string> = { tea: '#2e1b10', moon: '#0c1022' };

export function savedSkin(): Skin {
  return storageGet(local, KEY) === 'moon' ? 'moon' : 'tea';
}

/** 换皮肤：改根元素的 data-skin（CSS 据此换一套颜色变量），并记住选择 */
export function applySkin(skin: Skin, save = true): void {
  const root = document.documentElement;
  if (skin === 'moon') root.dataset.skin = 'moon';
  else delete root.dataset.skin;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[skin]);
  if (save) storageSet(local, KEY, skin);
}
