// 自己出完、牌局没结束时，手牌区显示队友的手牌（只能看）
import { chromium } from 'playwright-core';

const SHOTS = new URL('./shots/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 860 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const clickText = (t) => page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t) && !b.disabled)?.click(), t);
const has = (t, enabled) => page.evaluate(([t, e]) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith(t) && (!e || !b.disabled)), [t, enabled]);

// 机器人慢一点（默认 1.5 秒一步），找到队友手牌后来得及截图和点牌
await page.goto(`${process.env.ORIGIN ?? 'http://localhost:5173'}/?botDelay=${process.env.DELAY ?? 1500}&turn=0`);
await page.fill('input[placeholder="输入昵称"]', '小明');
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

let found = false;
for (let round = 1; round <= 8 && !found; round++) {
  const start = Date.now();
  while (Date.now() - start < 120_000) {
    if (await page.locator('.partner-view').count()) {
      found = true;
      break;
    }
    if (await page.locator('.settlement').count()) break;
    // 自己的回合：进贡选最大、还贡选能还的、出牌用提示，压不过就不出
    if (await has('进贡')) {
      await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.card.in-hand:not(.wild)')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        cards[0]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cards[0].getBoundingClientRect().left + 5, clientY: cards[0].getBoundingClientRect().top + 20 }));
      });
    }
    if (await has('还贡')) {
      const box = await page.locator('.card.in-hand:not(.disabled)').last().boundingBox();
      await page.mouse.click(box.x + 5, box.y + 20);
      await clickText('还贡');
    } else if (await has('进贡')) {
      const cards = await page.locator('.card.in-hand:not(.wild)').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left));
      await page.mouse.click(cards[0].left + 5, cards[0].top + 20);
      await clickText('进贡');
    } else if (await has('出牌')) {
      await clickText('提示');
      if (await has('出牌', true)) await clickText('出牌');
      else await clickText('不出');
      if (await page.locator('.modal.choice').count()) await page.evaluate(() => document.querySelector('.modal.choice button')?.click());
    }
    await page.waitForTimeout(50);
  }
  if (!found) {
    console.log(`第 ${round} 局没有出现「自己先出完、队友还在打」的情况`);
    if (await page.locator('.settlement').count()) {
      await clickText('下一局');
      await page.waitForTimeout(500);
    }
  }
}

if (found) {
  const label = await page.locator('.partner-label').innerText();
  const n = await page.locator('.partner-view .card.in-hand').count();
  const labelCount = Number(label.match(/(\d+) 张/)?.[1]);
  console.log('手牌区：', label, `| 显示 ${n} 张${n === labelCount ? '' : ' → 错误（和标签上的张数不一致）'}`);
  // 牌的中心和容器中心差多少（0 表示居中）
  const offCenter = await page.evaluate(() => {
    const hand = document.querySelector('.partner-view .hand');
    const cards = [...hand.querySelectorAll('.card')].map((c) => c.getBoundingClientRect());
    const h = hand.getBoundingClientRect();
    return Math.round((Math.min(...cards.map((r) => r.left)) + Math.max(...cards.map((r) => r.right))) / 2 - (h.left + h.width / 2));
  });
  console.log(`队友手牌偏离中心 ${offCenter}px${Math.abs(offCenter) > 2 ? ' → 错误' : ''}`);
  await page.screenshot({ path: SHOTS + 'partner-view.png' });
  const box = await page.locator('.partner-view .card.in-hand').first().boundingBox();
  await page.mouse.click(box.x + 5, box.y + 20);
  await page.waitForTimeout(150);
  const sel = await page.locator('.partner-view .card.sel').count();
  console.log(`点队友的牌后选中 ${sel} 张${sel === 0 ? '（只能看，正确）' : ' → 错误（应为 0）'}`);
} else {
  console.log('8 局都没遇到「自己先出完、队友还在打」，没测到（不算失败）');
}
console.log(errors.length ? '页面错误：' + errors.join('; ') : '页面没有报错');
await browser.close();
