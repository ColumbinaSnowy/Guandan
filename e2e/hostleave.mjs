// 房主中途关掉页面：牌局在服务器上继续（他的回合超时自动出牌），朋友照常打；
// 房主重新打开页面、用同一个昵称回来，回到原来的座位，手牌是原来那手牌剩下的
import { chromium } from 'playwright-core';

const ORIGIN = process.env.ORIGIN ?? 'http://localhost:5173';
const BASE = `${ORIGIN}/?botDelay=40&turn=3`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const check = (ok, text) => console.log(ok ? `  ✓ ${text}` : `  ✗ ${text} → 错误`);

async function newPage(label) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 } })).newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  return page;
}
const clickText = (page, t) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(t) && !x.disabled);
    b?.click();
    return !!b;
  }, t);
const has = (page, t, enabled) =>
  page.evaluate(([t, e]) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim().startsWith(t) && (!e || !b.disabled)), [t, enabled]);
const handIds = (page) => page.locator('.hand:not(.read-only) .card.in-hand').evaluateAll((els) => els.map((e) => Number(e.dataset.card)).sort((a, b) => a - b));

/** 轮到自己就用「提示」出牌，压不过就不出 */
async function act(page) {
  if (await has(page, '还贡')) {
    const box = await page.locator('.card.in-hand:not(.disabled)').last().boundingBox();
    await page.mouse.click(box.x + 5, box.y + 20);
    return clickText(page, '还贡');
  }
  if (await has(page, '进贡')) {
    const cards = await page.locator('.card.in-hand:not(.wild)').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left));
    await page.mouse.click(cards[0].left + 5, cards[0].top + 20);
    return clickText(page, '进贡');
  }
  if (!(await has(page, '出牌'))) return false;
  await clickText(page, '提示');
  if (await has(page, '出牌', true)) await clickText(page, '出牌');
  else await clickText(page, '不出');
  if (await page.locator('.modal.choice').count()) await page.evaluate(() => document.querySelector('.modal.choice button')?.click());
  return true;
}

async function enter(page, name) {
  await page.goto(BASE);
  await page.fill('input[placeholder="输入昵称"]', name);
  await clickText(page, '进入游戏');
}

// 房主建房坐座位1；朋友坐座位3（房主的对家）；另外两个座位是机器人
let host = await newPage('房主');
await enter(host, '房主');
await clickText(host, '创建房间');
await host.waitForSelector('.lobby');
const code = (await host.locator('.room-code b').innerText()).trim();
await host.evaluate(() => document.querySelector('.lobby-seat.bottom button')?.click());
await host.waitForSelector('.lobby-seat.me');

const friend = await newPage('朋友');
await enter(friend, '朋友');
await friend.fill('input[placeholder="6 位房间号"]', code);
await clickText(friend, '加入');
await friend.waitForSelector('.lobby');
await friend.evaluate(() => [...document.querySelectorAll('.lobby-seat')].find((el) => el.querySelector('.seat-no')?.textContent === '座位3')?.querySelector('button')?.click());
await friend.waitForSelector('.lobby-seat.me');
await clickText(friend, '准备');
// 每次都等服务器回复、页面更新后再点下一个
for (let i = 1; i <= 2; i++) {
  await clickText(host, '设为');
  await host.waitForFunction((n) => [...document.querySelectorAll('.lobby-seat .tag')].filter((t) => t.textContent.startsWith('机器人')).length >= n, i);
}
await host.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '开始' && !b.disabled));
await clickText(host, '开始');
await Promise.all([host, friend].map((p) => p.waitForSelector('.card.in-hand')));
await host.waitForTimeout(500);
const before = await handIds(host);
check(before.length === 27, `开局房主 27 张牌`);

// 房主直接关掉页面
await host.context().close();
await friend.waitForSelector('.seat-panel.top .tag.off', { timeout: 15000 }).catch(() => {});
check((await friend.locator('.seat-panel.top .tag.off').count()) === 1, '朋友看到对家「房主」掉线');

// 朋友继续打 15 秒：房主的回合 3 秒超时后自动出牌，牌局不停
const friendStart = (await handIds(friend)).length;
const t0 = Date.now();
while (Date.now() - t0 < 15000) {
  if (await friend.locator('.settlement').count()) break;
  await act(friend);
  await friend.waitForTimeout(80);
}
const friendNow = (await handIds(friend)).length;
check(friendNow < friendStart || (await friend.locator('.settlement').count()) > 0, `房主不在，牌局照常进行：朋友 15 秒里出了 ${friendStart - friendNow} 张牌`);

// 房主重新打开页面（新标签页，playerId 变了），用同一个昵称、按房间号回来
host = await newPage('房主回来');
await enter(host, '房主');
await host.fill('input[placeholder="6 位房间号"]', code);
await clickText(host, '加入');
await host.waitForSelector('.table-screen, .settlement', { timeout: 15000 });
await host.waitForTimeout(500);
const after = await handIds(host);
const settled = (await host.locator('.settlement').count()) > 0;
check(settled || (after.length > 0 && after.every((id) => before.includes(id))), `房主回到原座位，手牌是原来那手牌剩下的 ${after.length} 张`);
check((await friend.locator('.seat-panel.top .tag.off').count()) === 0, '朋友看到房主重新在线');

// 两人一起打完这一局
const t1 = Date.now();
while (Date.now() - t1 < 240_000) {
  if ((await friend.locator('.settlement').count()) && (await host.locator('.settlement').count())) break;
  await act(friend);
  await act(host);
  await friend.waitForTimeout(60);
}
check((await friend.locator('.settlement').count()) === 1 && (await host.locator('.settlement').count()) === 1, '这一局打完，两人都看到结算');
console.log(errors.length ? '页面错误：' + errors.join('; ') : '页面没有报错');
await browser.close();
