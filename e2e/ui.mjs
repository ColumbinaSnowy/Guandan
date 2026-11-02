// 界面测试：用本机 Edge 操作正式界面，截图检查布局
//   MODE=desktop（默认）电脑上和 3 个机器人打 ROUNDS 局（默认 2）
//   MODE=mobile        iPhone 13、Pixel 7 横竖屏
//   MODE=online        4 个标签页联机打一局
import { chromium, devices } from 'playwright-core';

const SHOTS = new URL('./shots/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:5173';
const BASE = process.env.BASE ?? `${ORIGIN}/?botDelay=40`;
const MODE = process.env.MODE ?? 'desktop';
const ROUNDS = Number(process.env.ROUNDS ?? 2);
const errors = [];

const browser = await chromium.launch({ channel: 'msedge', headless: true });

async function newPage(contextOptions, label) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${label} console: ${m.text()}`));
  return page;
}

const check = (ok, text) => console.log(ok ? `  ✓ ${text}` : `  ✗ ${text} → 错误`);

/** 房间页上至少有 n 个机器人（在页面里执行） */
const BOTS_AT_LEAST = (n) => [...document.querySelectorAll('.lobby-seat .tag')].filter((t) => t.textContent.startsWith('机器人')).length >= n;

const clickText = (page, text) =>
  page.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(t) && !x.disabled);
    b?.click();
    return !!b;
  }, text);

const hasButton = (page, text, enabledOnly = false) =>
  page.evaluate(([t, e]) => [...document.querySelectorAll('button')].some((x) => x.textContent.trim().startsWith(t) && (!e || !x.disabled)), [text, enabledOnly]);

/** 用真实的指针事件点一张牌（点它露出来的左边那一条） */
async function tapCard(page, selector, touch) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) return false;
  const x = box.x + Math.min(8, box.width / 2);
  const y = box.y + Math.min(12, box.height / 2);
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  return true;
}

async function setupBotRoom(page, name) {
  await page.goto(BASE);
  await page.fill('input[placeholder="输入昵称"]', name);
  await clickText(page, '进入游戏');
  await clickText(page, '创建房间');
  await page.waitForSelector('.lobby');
  await page.waitForFunction(() => !document.querySelector('.banner'), null, { timeout: 15000 });
  await page.evaluate(() => document.querySelector('.lobby-seat.bottom button')?.click());
  // 每一步都要等服务器回复、页面更新后再点下一个，否则会点到同一个座位上
  await page.waitForSelector('.lobby-seat.me');
  for (let i = 1; i <= 3; i++) {
    await clickText(page, '设为');
    await page.waitForFunction(BOTS_AT_LEAST, i);
  }
  console.log('  座位上的机器人：', (await page.locator('.lobby-seat .tag').allInnerTexts()).filter((t) => t.startsWith('机器人')).join('、'));
  if (process.env.COUNTER) {
    await clickText(page, '记牌器');
    await page.waitForTimeout(100);
  }
  // 房主的设置按钮（难度、时限、记牌器、观战、开始）在手机上也要放得下
  const lobby = await page.evaluate(() => {
    const el = document.querySelector('.lobby-actions');
    const r = el.getBoundingClientRect();
    const inside = [...el.children].every((c) => {
      const b = c.getBoundingClientRect();
      return b.left >= r.left - 1 && b.right <= r.right + 1;
    });
    // 台呢中间的文字（队伍、设置、观战位）有没有被座位卡片挡住
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const texts = [...document.querySelectorAll('.lobby-felt span, .watch-slot')].map((e) => e.getBoundingClientRect());
    const seats = [...document.querySelectorAll('.lobby-seat')].map((e) => e.getBoundingClientRect());
    const covered = texts.filter((t) => seats.some((s) => hit(t, s))).length;
    return { overflow: el.scrollWidth - el.clientWidth, inside, covered };
  });
  const bad = lobby.overflow > 0 || !lobby.inside || lobby.covered > 0;
  console.log(`  房间页：下方按钮栏溢出 ${lobby.overflow}px，台呢上被座位挡住的文字 ${lobby.covered} 处${bad ? ' → 错误' : ''}`);
  await page.screenshot({ path: SHOTS + `lobby-${name}-${page.viewportSize().width}x${page.viewportSize().height}.png` });
}

/** 轮到自己时：先「提示」，能出就出，有多种牌型就选第一个，否则不出；还贡时点一张能还的牌 */
let triedInvalidTribute = false;

async function act(page, touch) {
  if (await hasButton(page, '进贡')) {
    const cards = await page.locator('.card.in-hand').evaluateAll((els) =>
      els.map((e) => ({ id: e.dataset.card, x: e.getBoundingClientRect().left, wild: e.classList.contains('wild') })).sort((a, b) => a.x - b.x),
    );
    if (!triedInvalidTribute) {
      // 先故意选最小的那张，应该提示不合规定
      triedInvalidTribute = true;
      await tapCard(page, `[data-card="${cards.at(-1).id}"]`, touch);
      await clickText(page, '进贡');
      await page.waitForTimeout(100);
      console.log('  进贡选了最小的牌：', (await page.locator('.toast').allInnerTexts()).filter((t) => t.includes('不合规定')).join(' | ') || '没有提示「不合规定」 → 错误');
    }
    const biggest = cards.find((c) => !c.wild);
    await tapCard(page, `[data-card="${biggest.id}"]`, touch);
    await page.waitForTimeout(50);
    return clickText(page, '进贡');
  }
  if (await hasButton(page, '还贡')) {
    await tapCard(page, '.card.in-hand:not(.disabled)', touch);
    await page.waitForTimeout(50);
    return clickText(page, '还贡');
  }
  if (await page.locator('.modal.choice').count()) return clickText(page, (await page.locator('.modal.choice button').first().innerText()).slice(0, 2));
  if (!(await hasButton(page, '出牌'))) return false;
  await clickText(page, '提示');
  await page.waitForTimeout(30);
  if (await hasButton(page, '出牌', true)) {
    await clickText(page, '出牌');
    await page.waitForTimeout(30);
    if (await page.locator('.modal.choice').count()) await page.evaluate(() => document.querySelector('.modal.choice button')?.click());
    return true;
  }
  return clickText(page, '不出');
}

async function playRound(page, touch, label) {
  const start = Date.now();
  while (Date.now() - start < 240_000) {
    if (await page.locator('.settlement').count()) return;
    await act(page, touch);
    await page.waitForTimeout(60);
  }
  throw new Error(`${label} 超时`);
}

async function checkHandFits(page, label) {
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.card.in-hand')].map((c) => c.getBoundingClientRect());
    if (!cards.length) return null;
    // 屏幕坐标下的步长（旋转后牌沿屏幕竖直方向排列）
    const xs = cards.map((r) => r.left).sort((a, b) => a - b);
    const ys = cards.map((r) => r.top).sort((a, b) => a - b);
    const spanX = xs.at(-1) - xs[0];
    const spanY = ys.at(-1) - ys[0];
    const along = spanX >= spanY ? xs : ys;
    const steps = along.slice(1).map((v, i) => v - along[i]).filter((d) => d > 1);
    const vw = innerWidth, vh = innerHeight;
    const inside = cards.every((r) => r.left >= -1 && r.top >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1);
    return { count: cards.length, minStep: Math.min(...steps).toFixed(1), inside };
  });
  console.log(`  [${label}] 手牌 ${info?.count} 张，最小露出宽度 ${info?.minStep}px，全部在屏幕内：${info?.inside ? '是' : '否 → 错误'}`);
  return info;
}

// ---------- 桌面：1 人 + 3 机器人 ----------
async function desktop() {
  const page = await newPage({ viewport: { width: 1440, height: 860 } }, '桌面');
  const botLogs = [];
  page.on('console', (m) => m.text().startsWith('[机器人]') && botLogs.push(m.text()));
  setTimeout(() => console.log('  机器人决策日志（前 8 条）：\n    ' + botLogs.slice(0, 8).join('\n    ')), 25_000);
  await setupBotRoom(page, '小明');
  await page.screenshot({ path: SHOTS + 'desktop-lobby.png' });
  await clickText(page, '开始');
  await page.waitForSelector('.card.in-hand');
  await page.waitForTimeout(900);
  await page.screenshot({ path: SHOTS + 'desktop-table.png' });
  await checkHandFits(page, '桌面');

  // 理牌：按住横向滑动多选 5 张
  const boxes = await page.locator('.card.in-hand').evaluateAll((els) =>
    els.map((e) => ({ x: e.getBoundingClientRect().left, y: e.getBoundingClientRect().top })).sort((a, b) => a.x - b.x),
  );
  await page.mouse.move(boxes[0].x + 6, boxes[0].y + 30);
  await page.mouse.down();
  for (let i = 1; i < 5; i++) await page.mouse.move(boxes[i].x + 6, boxes[i].y + 30, { steps: 3 });
  await page.mouse.up();
  console.log('  滑动多选后选中张数：', await page.locator('.card.in-hand.sel').count());
  await clickText(page, '锁定');
  await page.waitForTimeout(100);
  console.log('  锁定提示：', await page.locator('.toast').allInnerTexts());
  await clickText(page, '重选');
  await clickText(page, '一键理牌');
  await page.waitForTimeout(150);
  console.log('  一键理牌后：', (await page.locator('.toast').allInnerTexts()).at(-1), '| 组：', await page.locator('.group-label').allInnerTexts());
  await page.screenshot({ path: SHOTS + 'desktop-arranged.png' });

  // 点一组锁定的牌 → 按钮变成「解锁选中」，只解锁这一组
  const unlockLabel = () =>
    page.evaluate(() => [...document.querySelectorAll('.arrange-actions button')].map((b) => b.getAttribute('aria-label')).find((t) => t?.includes('解锁')));
  const before = await page.locator('.group-label').count();
  if (before >= 2) {
    check(await unlockLabel() === '全部解锁', '没选牌时按钮是「全部解锁」');
    const first = await page.locator('.group-box').first().boundingBox();
    await page.mouse.click(first.x + 10, first.y + first.height - 20);
    await page.waitForTimeout(100);
    const selectedCount = await page.locator('.card.in-hand.sel').count();
    check(await unlockLabel() === '解锁选中的组', `点一组锁定的牌（选中 ${selectedCount} 张）后按钮变成「解锁选中」`);
    await page.evaluate(() => document.querySelector('.arrange-actions button[aria-label="解锁选中的组"]')?.click());
    await page.waitForTimeout(150);
    const after = await page.locator('.group-label').count();
    check(after === before - 1, `只解锁了这一组：组数 ${before} → ${after}`);
    check((await page.locator('.card.in-hand.sel').count()) === 0, '解锁后取消选中');
    await clickText(page, '一键理牌');
    await page.waitForTimeout(150);
  } else {
    console.log(`  一键理牌只锁了 ${before} 组，没法测单独解锁（不算失败）`);
  }

  // 右键锁定组 → 解锁
  const groups = await page.locator('.group-label').count();
  if (groups > 0) {
    const card = await page.locator('.group-box').first().boundingBox();
    await page.mouse.click(card.x + 12, card.y + 40, { button: 'right' });
    await page.waitForTimeout(100);
    console.log('  右键菜单：', await page.locator('.context-menu').allInnerTexts());
    await page.screenshot({ path: SHOTS + 'desktop-menu.png' });
    await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].find((b) => b.textContent === '解锁')?.click());
    await page.waitForTimeout(100);
    console.log(`  解锁后组数：${groups} → ${await page.locator('.group-label').count()}`);
  }

  // 记下打牌过程中出现过的出牌特效（机器人出什么牌是随机的，没出现不算失败）
  await page.evaluate(() => {
    window.__fx = {};
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) {
        const kind = n.classList?.contains('fx-layer') && [...n.classList].find((c) => c.endsWith('-layer') && c !== 'fx-layer');
        if (kind) window.__fx[kind] = (window.__fx[kind] ?? 0) + 1;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });

  for (let n = 1; n <= ROUNDS; n++) {
    let shot = false;
    const start = Date.now();
    while (Date.now() - start < 240_000) {
      if (await page.locator('.settlement').count()) break;
      if (!shot && (await page.locator('.played').count()) >= 3) {
        await page.waitForTimeout(700);
        await page.screenshot({ path: SHOTS + `desktop-r${n}-mid.png` });
        const op = await page.locator('.play-zone .card').evaluateAll((els) => els.map((e) => {
          let o = 1;
          for (let el = e; el; el = el.parentElement) o *= Number(getComputedStyle(el).opacity);
          return o.toFixed(2);
        }));
        console.log(`  第${n}局桌面上的牌实际不透明度：`, op.join(' '));
        shot = true;
      }
      const returnTitle = page.locator('.tribute-overlay .tribute-title', { hasText: '还贡' });
      if (n > 1 && (await returnTitle.count()) && !(await page.locator('.return-shot').count())) {
        await page.screenshot({ path: SHOTS + `desktop-r${n}-return.png` });
        console.log('  还贡动画：', (await page.locator('.tribute-overlay').innerText()).replace(/\n+/g, ' | '));
        await page.evaluate(() => document.body.classList.add('return-shot'));
      }
      if (n > 1 && (await page.locator('.tribute-overlay').count()) && !(await page.locator('.tribute-shot').count())) {
        await page.screenshot({ path: SHOTS + `desktop-r${n}-tribute.png` });
        await page.evaluate(() => document.body.classList.add('tribute-shot'));
      }
      await act(page, false);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: SHOTS + `desktop-r${n}-result.png` });
    const res = await page.locator('.settlement').innerText();
    console.log(`  第${n}局结算：`, res.replace(/\n+/g, ' | '));
    if (n < ROUNDS) {
      await clickText(page, '下一局');
      await page.waitForSelector('.card.in-hand');
      await page.waitForTimeout(400);
      console.log(`  第${n + 1}局开局提示：`, await page.locator('.toast').allInnerTexts());
    }
  }
  const fx = await page.evaluate(() => window.__fx);
  console.log(`  打牌过程中出现的出牌特效：${Object.entries(fx).map(([k, v]) => `${k.slice(3, -6)} ${v} 次`).join('，') || '没有'}`);
  // 最后一手可能正好是炸弹，特效还在播：等最长的特效（2.4 秒）播完再检查
  await page.waitForTimeout(2600);
  check((await page.locator('.fx-layer').count()) === 0, '牌局结束后没有残留的特效');
}

// ---------- 手机模拟 ----------
async function mobile(deviceName, landscape) {
  const d = devices[deviceName];
  const viewport = landscape ? { width: d.viewport.height, height: d.viewport.width } : d.viewport;
  const label = `${deviceName} ${landscape ? '横屏' : '竖屏'}`;
  const page = await newPage({ ...d, viewport }, label);
  await setupBotRoom(page, '手机');
  await clickText(page, '开始');
  await page.waitForSelector('.card.in-hand');
  await page.waitForTimeout(900);
  const tag = `${deviceName.replace(/\s+/g, '-')}-${landscape ? 'land' : 'port'}`;
  await page.screenshot({ path: SHOTS + `${tag}.png` });
  console.log(`  [${label}] 容器旋转：`, await page.locator('.stage.rotated').count() > 0, '| 横屏提示：', await page.locator('.rotate-tip').count() > 0);
  const bar = await page.evaluate(() => {
    const el = document.querySelector('.my-bar');
    const stage = document.querySelector('.stage');
    const table = document.querySelector('.table-screen');
    const sf = document.querySelectorAll('.sf-suit').length;
    const lit = document.querySelectorAll('.sf-suit.on').length;
    const top = document.querySelector('.topbar');
    return el ? {
      counter: document.querySelector('.counter')?.textContent ?? '（没有记牌器）',
      topOverflow: top.scrollWidth - top.clientWidth,
      overflow: el.scrollWidth - el.clientWidth,
      // 牌桌比游戏容器宽多少（容器旋转时用 offsetWidth，它不受旋转影响）
      tableWider: table.offsetWidth - stage.clientWidth,
      sf,
      lit,
    } : null;
  });
  // 贡牌信息最长的情况（双下：两张进贡、两张还贡）放进顶部栏，看放不放得下（第一局没有贡牌，这里直接塞一份）
  const tributeOverflow = await page.evaluate(() => {
    const top = document.querySelector('.topbar');
    const after = top.querySelectorAll('.team-chip')[1];
    const item = (a, card, b, red) =>
      `<span class="tribute-info-item"><span class="tribute-info-name">${a}</span><b class="${red ? 'red' : ''}">${card}</b>→<span class="tribute-info-name">${b}</span></span>`;
    const div = document.createElement('div');
    div.className = 'tribute-info';
    div.dataset.test = '1';
    div.innerHTML =
      `<div class="tribute-info-line"><span class="tribute-info-title">进贡</span>${item('下家', '大王', '我', true)}${item('上家', '♦10', '对家', true)}</div>` +
      `<div class="tribute-info-line"><span class="tribute-info-title">还贡</span>${item('我', '♣5', '下家')}${item('对家', '♠10', '上家')}</div>`;
    after.after(div);
    // 和页面一样也放一份到台呢里（手机上显示的是这一份）
    const felt = document.querySelector('.felt');
    const copy = div.cloneNode(true);
    felt.prepend(copy);
    const shown = [div, copy].find((e) => getComputedStyle(e).display !== 'none');
    const r = shown.getBoundingClientRect();
    const hit = [...document.querySelectorAll('.seat-panel, .play-zone')].some((el) => {
      const b = el.getBoundingClientRect();
      return r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
    });
    return (top.scrollWidth - top.clientWidth) + (hit ? 1000 : 0);
  });
  await page.screenshot({ path: SHOTS + `${tag}-tribute.png` });
  await page.evaluate(() => document.querySelectorAll('[data-test]').forEach((e) => e.remove()));
  console.log(`  [${label}] 加上双下的贡牌信息后：顶部栏溢出 ${tributeOverflow % 1000}px，${tributeOverflow >= 1000 ? '挡住了座位 → 错误' : '没挡住座位'}`);
  if (tributeOverflow > 0) console.log('  错误：贡牌信息放不下');
  const tooWide = !bar || bar.overflow > 0 || bar.tableWider > 0;
  console.log(`  [${label}] 下方栏溢出 ${bar?.overflow}px、牌桌比屏幕宽 ${bar?.tableWider}px${tooWide ? ' → 错误（都应为 0 或负数）' : ''}，同花顺提示 ${bar?.sf} 个花色，亮起 ${bar?.lit} 个`);
  console.log(`  [${label}] 记牌器：${bar?.counter}，顶部栏溢出 ${bar?.topOverflow}px`);
  await checkHandFits(page, label);

  // 用真实触摸点一张牌，看是否选中的是这张
  const target = await page.locator('.card.in-hand').nth(5).getAttribute('data-card');
  const all = await page.locator('.card.in-hand').evaluateAll((els) => els.map((e) => ({ id: e.dataset.card, r: e.getBoundingClientRect() })));
  // 找 z 序上露出部分：按显示顺序排序后取第 6 张
  const rotated = (await page.locator('.stage.rotated').count()) > 0;
  const ordered = all.sort((a, b) => (rotated ? a.r.top - b.r.top : a.r.left - b.r.left));
  const sixth = ordered[5];
  const tx = rotated ? sixth.r.left + sixth.r.width / 2 : sixth.r.left + 6;
  const ty = rotated ? sixth.r.top + 6 : sixth.r.top + sixth.r.height / 2;
  await page.touchscreen.tap(tx, ty);
  await page.waitForTimeout(80);
  const sel = await page.locator('.card.in-hand.sel').evaluateAll((els) => els.map((e) => e.dataset.card));
  console.log(`  [${label}] 点第 6 张牌：选中 ${JSON.stringify(sel)}，期望 ${sixth.id} → ${sel.length === 1 && sel[0] === sixth.id ? '正确' : '错误'}`);
  void target;

  // 滑动多选：沿手牌方向拖过 4 张
  await page.touchscreen.tap(tx, ty); // 先取消
  const pts = ordered.slice(8, 12).map((c) => (rotated ? { x: c.r.left + c.r.width / 2, y: c.r.top + 6 } : { x: c.r.left + 6, y: c.r.top + c.r.height / 2 }));
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 3 });
  await page.mouse.up();
  const dragSel = await page.locator('.card.in-hand.sel').evaluateAll((els) => els.map((e) => e.dataset.card));
  const expect = ordered.slice(8, 12).map((c) => c.id);
  console.log(`  [${label}] 滑动多选：选中 ${dragSel.length} 张 → ${expect.every((id) => dragSel.includes(id)) && dragSel.length === 4 ? '正确' : '错误 ' + JSON.stringify(dragSel)}`);
  await clickText(page, '重选');

  // 锁定一组后长按 → 菜单
  await clickText(page, '一键理牌');
  // 等牌移动的过渡动画（0.2s）结束再长按
  await page.waitForTimeout(500);
  if (await page.locator('.group-box').count()) {
    const gb = await page.locator('.group-box').first().boundingBox();
    const gx = rotated ? gb.x + gb.width / 2 : gb.x + 14;
    const gy = rotated ? gb.y + 14 : gb.y + gb.height / 2;
    const logs = [];
    page.on('console', (m) => m.text().startsWith('[lp]') && logs.push(m.text()));
    console.log(`  [${label}] 长按位置下的元素：`, await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return `${el?.className} / card=${el?.closest('[data-card]')?.getAttribute('data-card')}`;
    }, [gx, gy]));
    setTimeout(() => console.log(`  [${label}] 日志：`, logs.join(' | ')), 1500);
    await page.mouse.move(gx, gy);
    await page.mouse.down();
    await page.waitForTimeout(1000);
    const before = await page.locator('.context-menu').count();
    await page.mouse.up();
    const menu = await page.locator('.context-menu').count();
    console.log(`  [${label}] 长按时菜单：${before}，松开后：${menu}`);
    const mb = menu ? await page.locator('.context-menu').boundingBox() : null;
    const inside = mb && mb.x >= 0 && mb.y >= 0 && mb.x + mb.width <= viewport.width && mb.y + mb.height <= viewport.height;
    console.log(`  [${label}] 长按锁定组：${menu ? '出现菜单' : '没有菜单 → 错误'}，菜单在屏幕内：${inside ? '是' : '否 → 错误'}`);
    await page.screenshot({ path: SHOTS + `${tag}-menu.png` });
    await page.evaluate(() => [...document.querySelectorAll('.context-menu button')].find((b) => b.textContent === '解锁')?.click());
  }

  await playRound(page, true, label);
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS + `${tag}-result.png` });
  console.log(`  [${label}] 完整一局结束：`, (await page.locator('.settlement .modal-title').innerText()));
}

// ---------- 4 个标签联机（新界面） ----------
async function online() {
  const host = await newPage({ viewport: { width: 1280, height: 760 } }, '房主');
  await host.goto(BASE);
  await host.fill('input[placeholder="输入昵称"]', '房主');
  await clickText(host, '进入游戏');
  await clickText(host, '创建房间');
  await host.waitForSelector('.lobby');
  await host.waitForFunction(() => !document.querySelector('.banner'), null, { timeout: 15000 });
  const code = (await host.locator('.room-code b').innerText()).trim();
  await host.evaluate(() => document.querySelector('.lobby-seat.bottom button')?.click());
  const pages = [host];
  for (const [i, name] of ['甲', '乙', '丙'].entries()) {
    const p = await newPage({ viewport: { width: 1280, height: 760 } }, name);
    await p.goto(BASE);
    await p.fill('input[placeholder="输入昵称"]', name);
    await clickText(p, '进入游戏');
    await p.fill('input[placeholder="6 位房间号"]', code);
    await clickText(p, '加入');
    await p.waitForSelector('.lobby', { timeout: 20000 });
    // 座位按自己的视角显示：甲乙丙依次坐座位2、3、4
    await p.waitForFunction((s) => [...document.querySelectorAll('.lobby-seat')].some((el) => el.querySelector('.seat-no')?.textContent === `座位${s}` && el.querySelector('button')), i + 2);
    await p.evaluate((s) => {
      const seat = [...document.querySelectorAll('.lobby-seat')].find((el) => el.querySelector('.seat-no')?.textContent === `座位${s}`);
      seat?.querySelector('button')?.click();
    }, i + 2);
    await p.waitForTimeout(300);
    await clickText(p, '准备');
    pages.push(p);
  }
  await host.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '开始' && !b.disabled), null, { timeout: 15000 });
  console.log('  [联机] 三个客户端已连上、入座并准备，房主可以开始');
  await clickText(host, '开始');
  await Promise.all(pages.map((p) => p.waitForSelector('.card.in-hand', { timeout: 20000 })));
  const counts = await Promise.all(pages.map((p) => p.locator('.card.in-hand').count()));
  console.log('  [联机] 每人手牌：', counts.join(', '));
  // 头像：每个人都应该看到另外三个人的头像（没选过的会随机分到一个）
  const seen = await Promise.all(pages.map((p) => p.locator('.seat-panel .avatar.has-img svg').count()));
  check(seen.every((n) => n === 3), `每个人都看到另外三人的头像：${seen.join(', ')}`);
  const start = Date.now();
  let moves = 0;
  while (Date.now() - start < 300_000) {
    if (await host.locator('.settlement').count()) break;
    for (const p of pages) if (await act(p, false)) moves++;
    await host.waitForTimeout(80);
  }
  const results = await Promise.all(pages.map((p) => p.locator('.settlement .modal-title').count()));
  const allShown = results.every((n) => n === 1);
  console.log(`  [联机] 4 人手动打完一局（操作 ${moves} 次），四个标签都显示结算：${allShown ? '是' : '否 → 错误'}`);
  await pages[2].screenshot({ path: SHOTS + 'online-client-result.png' });
}

if (MODE === 'desktop') await desktop();
else if (MODE === 'online') await online();
else {
  for (const name of ['iPhone 13', 'Pixel 7']) {
    for (const landscape of [true, false]) await mobile(name, landscape);
  }
}
console.log(errors.length ? `页面错误：\n${errors.join('\n')}` : '页面没有报错');
await browser.close();
