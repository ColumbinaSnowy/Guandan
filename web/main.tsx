import { render } from 'preact';
import { App } from './app';
import { applySkin, savedSkin } from './skin';
import './styles.css';

/**
 * 防止 iOS 上误触缩放导致界面显示不全。
 * iOS Safari（和微信内置浏览器）会忽略 viewport 里的 user-scalable=no，所以这里自己处理：
 * 双指缩放、双击放大都拦掉；万一还是被放大了，自动缩回去。
 */
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('gesturechange', (e) => e.preventDefault());

if (isIOS) {
  // 双指缩放
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );

  // 双击放大：两次触摸间隔很短时阻止默认行为（放大），再手动补一次点击，保证快速连点按钮仍然有效。
  // 手牌用的是 pointer 事件，在 touchend 之前已经处理完，不受影响。
  let lastTouchEnd = 0;
  document.addEventListener(
    'touchend',
    (e) => {
      const now = Date.now();
      if (now - lastTouchEnd < 350) {
        e.preventDefault();
        const target = e.target as HTMLElement;
        if (target.matches('input, select, textarea')) target.focus();
        else target.click();
      }
      lastTouchEnd = now;
    },
    { passive: false },
  );

  // 兜底：如果页面还是被放大了，重新设置一次 viewport 让它缩回原始大小
  const viewport = document.querySelector('meta[name="viewport"]');
  const original = viewport?.getAttribute('content') ?? '';
  window.visualViewport?.addEventListener('resize', () => {
    if (!viewport || (window.visualViewport?.scale ?? 1) <= 1.01) return;
    viewport.setAttribute('content', `${original}, initial-scale=1`);
    requestAnimationFrame(() => viewport.setAttribute('content', original));
  });
}

// 先换好皮肤再画界面，打开时不会闪一下默认颜色
applySkin(savedSkin(), false);
render(<App />, document.getElementById('app')!);
