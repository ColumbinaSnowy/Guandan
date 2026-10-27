// iPhone 模拟：快速连点两次「提示」，第二次要切到下一个提示（说明补发的点击生效）；
// 快速点同一张牌两次，应该先选中再取消
import { chromium, devices } from 'playwright-core';

const d = devices['iPhone 13'];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await (await browser.newContext({ ...d, viewport: { width: d.viewport.height, height: d.viewport.width } })).newPage();
const clickText = (t) => page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t) && !b.disabled)?.click(), t);
await page.goto(`${process.env.ORIGIN ?? 'http://localhost:5173'}/?botDelay=40&turn=0`);
await page.fill('input[placeholder="输入昵称"]', '测试');
await clickText('进入游戏');
await clickText('创建房间');
await page.waitForSelector('.lobby');
await page.waitForFunction(() => !document.querySelector('.banner'));
await page.evaluate(() => document.querySelector('.lobby-seat.bottom button')?.click());
// 每次都等服务器回复、页面更新后再点下一个
await page.waitForSelector('.lobby-seat.me');
for (let i = 1; i <= 3; i++) {
  await clickText('设为');
  await page.waitForFunction((n) => [...document.querySelectorAll('.lobby-seat .tag')].filter((t) => t.textContent.startsWith('机器人')).length >= n, i);
}
await clickText('开始');
// 等到轮到自己先出
await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '提示') && !document.querySelector('.play-zone'), null, { timeout: 60000 }).catch(() => {});

const sel = () => page.locator('.card.in-hand.sel').evaluateAll((els) => els.map((e) => e.dataset.card).sort().join(','));
const tapButton = async (text) => {
  const box = await page.locator('button', { hasText: text }).first().boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
};
await tapButton('提示');
await page.waitForTimeout(500);
const first = await sel();
await tapButton('提示');
await page.waitForTimeout(120); // 两次间隔 < 350ms
await tapButton('提示');
await page.waitForTimeout(300);
const third = await sel();
await tapButton('重选');
await page.waitForTimeout(500);
console.log('第 1 次提示选中：', first || '（无）');
console.log('快速连点两次后：', third || '（无）', third && third !== first ? '→ 两次都生效，切到了后面的提示' : '→ 错误（第二次点击没生效）');
const scale = await page.evaluate(() => window.visualViewport?.scale);
console.log('页面缩放比例：', scale, scale === 1 ? '' : '→ 错误（页面被放大了）');

// 快速点同一张牌两次：先选中再取消
const box = await page.locator('.card.in-hand').nth(3).boundingBox();
await page.touchscreen.tap(box.x + 6, box.y + 20);
await page.waitForTimeout(120);
await page.touchscreen.tap(box.x + 6, box.y + 20);
await page.waitForTimeout(300);
const left = await page.locator('.card.in-hand.sel').count();
console.log('快速点同一张牌两次后选中张数：', left, left === 0 ? '（先选中再取消，正确）' : '→ 错误（应为 0）');
await browser.close();
