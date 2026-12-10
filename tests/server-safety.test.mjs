// 服务本身的几道保护：只监听本机（监听地址改成别的就不启动）、网页不让别的页面嵌进去、web/ 里的软链接指不到外面。端口 14876。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14876;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-safety-'));
const env = { ...process.env, CC_PORT: String(PORT), CC_FEISHU: '0', CC_AUTO_SORT: '0', CC_AUTOLOOP: '0', CC_TODO: path.join(dir, 'TODO.md'), CC_VAULT: dir, CC_LOCAL: path.join(dir, '.local') };
const link = path.join(root, 'web', `.safety-link-${process.pid}.txt`);
let server;

before(async () => {
  writeFileSync(path.join(dir, 'TODO.md'), '## 主线\n');
  mkdirSync(path.join(dir, '.local'), { recursive: true });
  writeFileSync(path.join(dir, 'secret.txt'), '外面的文件');
  symlinkSync(path.join(dir, 'secret.txt'), link);
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/health`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('测试服务没起来');
});

after(() => {
  server?.kill();
  rmSync(link, { force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('监听地址不是本机就不启动', () => {
  const r = spawnSync(process.execPath, [path.join(root, 'server', 'server.mjs')], { env: { ...env, CC_PORT: '14877', CC_HOST: '0.0.0.0' }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /只监听本机地址/);
});

test('网页带上「不许被嵌入」的响应头', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

test('web/ 里指到外面的软链接读不到', async () => {
  const r = await fetch(`${base}/${path.basename(link)}`);
  assert.equal(r.status, 403);
  assert.ok(!(await r.text()).includes('外面的文件'));
});

test('.local 里的灵感、提示、自动分拣记录坏了：首页照样打得开（先按空的显示），文件不被盖掉', async () => {
  const local = path.join(dir, '.local');
  for (const name of ['ideas.json', 'hints.json', 'idea-auto.json']) writeFileSync(path.join(local, name), '{写坏了');
  const r = await fetch(`${base}/api/overview`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.ideas, []);
  assert.equal(body.todo.ok, true);
  assert.equal(readFileSync(path.join(local, 'ideas.json'), 'utf8'), '{写坏了');
});
