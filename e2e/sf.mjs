// iPhone 模拟：点亮起的同花顺花色，检查选中的牌；再点一次看是否切换到下一种组法
import { chromium, devices } from 'playwright-core';

const d = devices['iPhone 13'];
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const clickText = (page, t) =>
  page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t) && !b.disabled)?.click(), t);

for (let attempt = 1; attempt <= 15; attempt++) {
  const page = await (await browser.newContext({ ...d, viewport: { width: d.viewport.height, height: d.viewport.width } })).newPage();
  await page.goto(`${process.env.ORIGIN ?? 'http://localhost:5173'}/?botDelay=40&turn=0`);
  await page.fill('input[placeholder="输入昵称"]', '测试');
  await clickText(page, '进入游戏');
  await clickText(page, '创建房间');
  await page.waitForSelector('.lobby');
  await page.waitForFunction(() => !document.querySelector('.banner'));
  await page.evaluate(() => document.querySelector('.lobby-seat.bottom button')?.click());
  // 每次都等服务器回复、页面更新后再点下一个
  await page.waitForSelector('.lobby-seat.me');
  for (let i = 1; i <= 3; i++) {
    await clickText(page, '设为');
    await page.waitForFunction((n) => [...document.querySelectorAll('.lobby-seat .tag')].filter((t) => t.textContent.startsWith('机器人')).length >= n, i);
  }
  await clickText(page, '开始');
  await page.waitForSelector('.sf-hint');
  await page.waitForTimeout(500);
  const lit = page.locator('.sf-suit.on');
  if ((await lit.count()) === 0) {
    await page.context().close();
    continue;
  }
  const selected = () => page.locator('.card.in-hand.sel').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, '')).join(' '));
  const box = await lit.first().boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  const first = await selected();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(200);
  const second = await selected();
  const suit = await lit.first().innerText();
  console.log(`第 ${attempt} 局手牌有 ${suit} 同花顺`);
  const n = first ? first.split(' ').length : 0;
  console.log(`  点一下选中：${first}（${n} 张）${n === 5 ? '' : ' → 错误（同花顺应是 5 张）'}`);
  console.log(`  再点一下：${second}${second === first ? '（只有一种组法）' : '（切换到下一种组法）'}`);
  // 等轮到自己先出时看「出牌」能不能点
  const canPlay = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '出牌');
    return b ? !b.disabled : null;
  });
  console.log(`  出牌按钮：${canPlay === null ? '还没轮到自己' : canPlay ? '可以点（选中的牌合法）' : '不能点'}`);
  break;
}
await browser.close();
