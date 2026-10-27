// 观战位：房主不入座、4 个机器人打，房主和一个联机客户端坐两个观战位
import { chromium, devices } from 'playwright-core';

const SHOTS = new URL('./shots/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const BASE = `${process.env.ORIGIN ?? 'http://localhost:5173'}/?botDelay=${process.env.DELAY ?? 300}`;
const check = (ok, text) => console.log(ok ? `  ✓ ${text}` : `  ✗ ${text} → 错误`);
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
async function newPage(opts, label) {
  const page = await (await browser.newContext(opts)).newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  return page;
}
const clickText = (page, t) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(t) && !x.disabled);
    b?.click();
    return !!b;
  }, t);

const host = await newPage({ viewport: { width: 1440, height: 860 } }, '房主');
await host.goto(BASE);
await host.fill('input[placeholder="输入昵称"]', '房主');
await clickText(host, '进入游戏');
await clickText(host, '创建房间');
await host.waitForSelector('.lobby');
await host.waitForFunction(() => !document.querySelector('.banner'), null, { timeout: 15000 });
const code = (await host.locator('.room-code b').innerText()).trim();
// 每次都等服务器回复、页面更新后再点下一个
for (let i = 1; i <= 4; i++) {
  await clickText(host, '设为');
  await host.waitForFunction((n) => [...document.querySelectorAll('.lobby-seat .tag')].filter((t) => t.textContent.startsWith('机器人')).length >= n, i);
}
// 先关掉观战看看，再打开
await clickText(host, '观战：允许');
await host.waitForFunction(() => document.querySelector('.watch-slots')?.textContent === '房主关闭了观战');
check(!(await host.locator('.watch-slot button').count()), '关闭观战后房间页没有「观战」按钮');
await clickText(host, '观战：关');
await host.waitForSelector('.watch-slot button');
check(await clickText(host, '观战'), '重新允许后，房主不入座，点「观战」');

// 手机横屏的联机客户端坐第二个观战位
const phone = await newPage({ ...devices['iPhone 13 landscape'] }, '手机观战');
await phone.goto(BASE);
await phone.fill('input[placeholder="输入昵称"]', '小红');
await clickText(phone, '进入游戏');
await phone.fill('input[placeholder="6 位房间号"]', code);
await clickText(phone, '加入');
await phone.waitForSelector('.lobby', { timeout: 20000 });
await phone.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '观战'));
await clickText(phone, '观战');
await host.waitForFunction(() => document.querySelectorAll('.watch-slot b').length === 2, null, { timeout: 10000 });
check((await host.locator('.watch-slot b').allInnerTexts()).join(',') === '房主,小红', '房间页两个观战位：房主、小红');
await host.screenshot({ path: SHOTS + 'spectate-lobby.png' });

await clickText(host, '开始');
await Promise.all([host, phone].map((p) => p.waitForSelector('.partner-view .card', { timeout: 20000 })));
await host.waitForTimeout(6000);

for (const [label, p] of [['房主', host], ['手机', phone]]) {
  const info = await p.evaluate(() => {
    const bar = document.querySelector('.watch-bar');
    return {
      label: document.querySelector('.partner-label')?.textContent ?? '',
      cards: document.querySelectorAll('.partner-view .card').length,
      tabs: document.querySelectorAll('.watch-tab').length,
      overflow: document.documentElement.scrollWidth - innerWidth,
      barOverflow: bar.scrollWidth - bar.clientWidth,
    };
  });
  console.log(`[${label}] ${info.label}`);
  check(info.cards === Number(info.label.match(/(\d+) 张/)?.[1]), `显示的张数和标签一致（${info.cards} 张）`);
  check(info.tabs === 4, '有 4 个切换视角的按钮');
  check(info.overflow <= 0 && info.barOverflow <= 0, `页面和按钮栏不超出屏幕（${info.overflow}px / ${info.barOverflow}px）`);
}
await host.screenshot({ path: SHOTS + 'spectate-main.png' });
await phone.screenshot({ path: SHOTS + 'spectate-phone.png' });

// 切换视角：点第 3 个按钮（座位3），再点右边的座位面板
await host.evaluate(() => document.querySelectorAll('.watch-tab')[2].click());
await host.waitForTimeout(300);
const seat3 = await host.locator('.partner-label').innerText();
const top = await host.locator('.seat-panel.top .name-text').innerText();
check(seat3.includes('机器人3') && top === '机器人1', `点第 3 个按钮切到机器人3，对家机器人1 在上方（${seat3}）`);
const rightName = await host.locator('.seat-panel.right .name-text').innerText();
await host.click('.seat-panel.right');
await host.waitForTimeout(300);
check((await host.locator('.partner-label').innerText()).includes(rightName), `点右边座位切到 ${rightName}`);
await host.screenshot({ path: SHOTS + 'spectate-switched.png' });

// 全部手牌
await clickText(host, '全部手牌');
await host.waitForTimeout(300);
// 机器人还在出牌，所以在同一时刻读弹窗里的张数和按钮上的张数
const { rows, counts } = await host.evaluate(() => ({
  rows: [...document.querySelectorAll('.all-hands-row')].map((e) => e.querySelectorAll('.card').length),
  counts: [...document.querySelectorAll('.watch-count')].map((e) => Number(e.textContent) || 0),
}));
check(rows.length === 4 && rows.every((n, i) => n === counts[i]), `全部手牌四人张数 ${rows.join(',')}，和按钮上的 ${counts.join(',')} 一致`);
await host.screenshot({ path: SHOTS + 'spectate-all.png' });
await clickText(host, '关闭');

// 出牌记录
await clickText(host, '出牌记录');
await host.waitForTimeout(300);
const hist = await host.locator('.history-list li').count();
const last = await host.locator('.history-list').evaluate((el) => ({ atBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 2 }));
check(hist > 0 && last.atBottom, `出牌记录 ${hist} 条，打开时滚到最新一手`);
await host.screenshot({ path: SHOTS + 'spectate-history.png' });
await clickText(host, '关闭');

await clickText(phone, '全部手牌');
await phone.waitForTimeout(300);
await phone.screenshot({ path: SHOTS + 'spectate-phone-all.png' });
await clickText(phone, '关闭');

// 等一局打完
await host.waitForSelector('.settlement', { timeout: 300000 });
await phone.waitForSelector('.settlement', { timeout: 10000 }).catch(() => {});
check((await phone.locator('.settlement').count()) === 1, '一局打完，手机上观战的人也看到结算');
console.log(errors.length ? '页面错误：' + errors.join('; ') : '页面没有报错');
await browser.close();
