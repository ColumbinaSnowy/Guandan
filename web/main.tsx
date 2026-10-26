import { render } from 'preact';
import { App } from './app';
import './styles.css';

// 选牌时避免误触缩放：iOS Safari 忽略 viewport 的 user-scalable=no，这里再拦一次双指缩放；
// 双击放大由 CSS 的 touch-action: manipulation 关闭
document.addEventListener('gesturestart', (e) => e.preventDefault());

render(<App />, document.getElementById('app')!);
