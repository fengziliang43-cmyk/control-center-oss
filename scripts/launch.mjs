// npm run open 调用（原来给桌面启动器用，2026-11-02 起日常入口换成 中控台.app）：
// 中控台已经在跑就直接打开网页；没在跑就在这个终端窗口里启动，再打开网页。
// 关掉这个终端窗口只会停掉中控台本身。
// 用法：node scripts/launch.mjs [storage|runtime] [--no-open]；环境变量 CC_NO_OPEN=1 等同 --no-open（测试启动器时用）
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../server/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = { storage: '#storage', runtime: '#tasks' };
const args = process.argv.slice(2);
const view = VIEWS[args.find(a => Object.hasOwn(VIEWS, a))] || '';
const base = `http://${config.host}:${config.port}`;
const url = `${base}/${view}`;

async function running() {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).service === 'control-center';
  } catch {
    return false;
  }
}

function openPage() {
  if (args.includes('--no-open') || process.env.CC_NO_OPEN === '1') {
    console.log(url);
    return;
  }
  execFile('open', [url], err => {
    if (err) console.error(`打不开浏览器，请手动打开 ${url}`);
  });
}

if (await running()) {
  console.log('中控台已经在运行，直接打开。');
  openPage();
} else {
  const child = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], { cwd: root, stdio: 'inherit' });
  child.on('exit', code => process.exit(code ?? 0));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill('SIGTERM'));
  for (let i = 0; i < 40 && !(await running()); i++) await new Promise(r => setTimeout(r, 250));
  if (await running()) openPage();
  else console.error('中控台没有按时启动，看看上面的报错。');
}
