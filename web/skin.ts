import { local, storageGet, storageSet } from './storage';

/**
 * 皮肤：每套都有自己的牌桌和配套的纸牌。只是本机的显示偏好，不影响别人。
 *   tea     茶馆（默认）：胡桃木、墨绿台呢、米白纸牌
 *   moon    月色：夜色深蓝、靛青台呢、月白纸牌（右上角一弯新月）
 *   spring  新春金色：漆红桌沿、正红台呢、金色纸牌（红线框、金钱纹）
 */
export type Skin = 'tea' | 'moon' | 'spring';

export const SKINS: readonly Skin[] = ['tea', 'moon', 'spring'];
export const SKIN_NAMES: Record<Skin, string> = { tea: '茶馆', moon: '月色', spring: '新春' };

const KEY = 'guandan:skin';
/** 浏览器地址栏和系统状态栏的颜色，跟着桌沿走 */
const THEME_COLOR: Record<Skin, string> = { tea: '#2e1b10', moon: '#0c1022', spring: '#2c0707' };

export function savedSkin(): Skin {
  const saved = storageGet(local, KEY);
  return SKINS.includes(saved as Skin) ? (saved as Skin) : 'tea';
}

/** 换皮肤：改根元素的 data-skin（CSS 据此换一套颜色变量），并记住选择 */
export function applySkin(skin: Skin, save = true): void {
  const root = document.documentElement;
  if (skin === 'tea') delete root.dataset.skin;
  else root.dataset.skin = skin;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[skin]);
  if (save) storageSet(local, KEY, skin);
}
