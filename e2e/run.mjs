// 界面测试入口：npm run e2e（全部），或 npm run e2e -- spectate partner（只跑其中几个）
// 需要本机装有 Edge（playwright-core 不自带浏览器）。
// 5173 端口已经有 npm run dev 在跑时直接用它，否则自己启动一个开发服务器，跑完关掉。
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = 'http://localhost:5173';

/** 每个测试：脚本、环境变量、说明 */
const SUITES = {
  desktop: { file: 'ui.mjs', env: { MODE: 'desktop', ROUNDS: '2' }, about: '电脑：理牌、右键菜单、进贡还贡、打两局' },
  mobile: { file: 'ui.mjs', env: { MODE: 'mobile' }, about: '手机横竖屏：布局、点牌、滑动多选、长按菜单、打一局' },
  online: { file: 'ui.mjs', env: { MODE: 'online' }, about: '4 个标签页联机打一局' },
  partner: { file: 'partner.mjs', env: {}, about: '出完后看队友的手牌' },
  spectate: { file: 'spectate.mjs', env: {}, about: '观战位' },
  hostleave: { file: 'hostleave.mjs', env: {}, about: '房主中途关掉页面，牌局继续；房主回来接着打' },
  sf: { file: 'sf.mjs', env: {}, about: '点同花顺花色选中那组牌' },
  dbltap: { file: 'dbltap.mjs', env: {}, about: 'iOS 快速连点不放大页面' },
};

// 输出里出现这些就算失败（脚本在检查不通过时会打印「错误」）
const FAILURE = /错误|超时/;

const names = process.argv.slice(2);
for (const n of names) {
  if (!SUITES[n]) {
    console.error(`没有叫 ${n} 的测试，可选：${Object.keys(SUITES).join('、')}`);
    process.exit(2);
  }
}
const selected = names.length ? names : Object.keys(SUITES);

async function isUp() {
  try {
    return (await fetch(ORIGIN)).ok;
  } catch {
    return false;
  }
}

let server = null;
if (await isUp()) {
  console.log(`使用已经在运行的开发服务器 ${ORIGIN}`);
} else {
  server = await createServer({ configFile: `${ROOT}vite.config.ts`, server: { strictPort: true }, logLevel: 'warn' });
  await server.listen();
  console.log(`已启动开发服务器 ${ORIGIN}`);
}
mkdirSync(new URL('./shots/', import.meta.url), { recursive: true });

function run(name) {
  const { file, env } = SUITES[name];
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url))], {
      env: { ...process.env, ORIGIN, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onData = (d) => {
      out += d;
      process.stdout.write(d);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => resolve({ code, out }));
  });
}

const results = [];
for (const name of selected) {
  console.log(`\n=== ${name}：${SUITES[name].about} ===`);
  const started = Date.now();
  const { code, out } = await run(name);
  const failed = code !== 0 || FAILURE.test(out);
  results.push({ name, failed, seconds: Math.round((Date.now() - started) / 1000) });
}

await server?.close();
console.log('\n=== 结果 ===');
for (const r of results) console.log(`${r.failed ? '✗ 失败' : '✓ 通过'}  ${r.name}（${r.seconds} 秒）`);
console.log(`截图在 e2e/shots/`);
// 信令服务器（PeerServer）不会随 vite 关闭，直接退出
process.exit(results.some((r) => r.failed) ? 1 : 0);
