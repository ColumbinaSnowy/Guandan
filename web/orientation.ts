import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';

/**
 * 游戏容器始终是横向的。手机竖屏时（包括 iPhone 和锁定了自动旋转的手机）把容器旋转 90°：
 * width / height 是容器（横向）的尺寸，rotated 表示容器被旋转了。
 */
export interface Viewport {
  readonly rotated: boolean;
  readonly width: number;
  readonly height: number;
  /** 屏幕（未旋转）的宽度，用于坐标换算 */
  readonly screenWidth: number;
  readonly touch: boolean;
}

function measure(): Viewport {
  const sw = window.innerWidth;
  const sh = window.innerHeight;
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const rotated = touch && sh > sw;
  return rotated
    ? { rotated, width: sh, height: sw, screenWidth: sw, touch }
    : { rotated, width: sw, height: sh, screenWidth: sw, touch };
}

export function useViewportState(): Viewport {
  const [vp, setVp] = useState(measure);
  useEffect(() => {
    const update = () => setVp(measure());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    screen.orientation?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      screen.orientation?.removeEventListener?.('change', update);
    };
  }, []);
  return vp;
}

export const ViewportContext = createContext<Viewport>(measure());
export const useViewport = () => useContext(ViewportContext);

/**
 * 屏幕坐标（clientX/clientY）→ 游戏容器内的坐标。
 * 容器顺时针旋转 90° 后：容器的 x 轴对应屏幕向下，y 轴对应屏幕向左。
 * 只有需要位移和定位时才用；判断点中了哪张牌直接用 elementFromPoint，它本身就考虑了旋转。
 */
export function toLocal(vp: Viewport, clientX: number, clientY: number): { x: number; y: number } {
  return vp.rotated ? { x: clientY, y: vp.screenWidth - clientX } : { x: clientX, y: clientY };
}

/** 「进入游戏」：手机上请求全屏并锁定横屏；不支持或被拒绝时静默降级 */
export async function enterGameMode(): Promise<void> {
  if (!window.matchMedia('(pointer: coarse)').matches) return;
  try {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    /* 静默降级 */
  }
  try {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await orientation.lock?.('landscape');
  } catch {
    /* 静默降级：仍是竖屏时由 CSS 旋转 */
  }
}
