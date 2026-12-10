// 项目页接口测试（server/project-routes.mjs）：起真服务走 GET /api/projects，不泄露项目卡正文。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCards } from '../server/project-routes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14885;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'cc-project-routes-'));
const vaultDir = path.join(dir, 'vault');
const localDir = path.join(dir, 'local');
const todoPath = path.join(vaultDir, 'TODO.md');
let server;

before(async () => {
  mkdirSync(vaultDir, { recursive: true });
  mkdirSync(localDir, { recursive: true });
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), todoPath);
  cpSync(path.join(root, 'tests', 'fixtures', 'projects'), path.join(vaultDir, 'projects'), { recursive: true });
  appendFileSync(path.join(vaultDir, 'projects', '示例内容甲.md'), '\n- SECRET_MARK_7f3\n');

  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      CC_PORT: String(PORT),
      CC_VAULT: vaultDir,
      CC_TODO: todoPath,
      CC_LOCAL: localDir,
      CC_FEISHU: '0',
      CC_AUTO_SORT: '0',
      CC_DEEPSEEK_KEY: '',
      CC_AUTOLOOP: '0',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/health`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('测试服务没起来');
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    await new Promise(resolve => {
      server.once('exit', resolve);
      server.kill();
    });
  }
  rmSync(dir, { recursive: true, force: true });
});

test('GET /api/projects: 返回全部卡片分组、missing 仅含未勾选且缺卡的项目、不泄露正文记号', async () => {
  const res = await fetch(`${base}/api/projects`);
  assert.equal(res.status, 200);
  const text = await res.text();
  const body = JSON.parse(text);
  assert.equal(body.total, 9);
  assert.deepEqual(body.missing, ['示例作业']);
  // todo-sample 冻结一末尾同时链了 示例内容甲 与 示例内容乙，两个都应在 waiting 里
  const waitingNames = body.groups.waiting.map(p => p.name);
  assert.ok(waitingNames.includes('示例内容甲'));
  assert.ok(waitingNames.includes('示例内容乙'));
  assert.ok(!text.includes('SECRET_MARK_7f3'));
});

test('POST /api/projects 不允许写入', async () => {
  const res = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 405);
});

test('非本机 Host 被拒绝', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/projects', headers: { host: 'evil.example' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
});

test('readCards: projects/ 不存在返回空数组，跳过下划线和点开头的文件', async () => {
  const emptyVault = mkdtempSync(path.join(tmpdir(), 'cc-cards-empty-'));
  try {
    assert.deepEqual(await readCards(emptyVault), []);
    mkdirSync(path.join(emptyVault, 'projects'));
    writeFileSync(path.join(emptyVault, 'projects', '_draft.md'), '# 草稿\n');
    writeFileSync(path.join(emptyVault, 'projects', '.hidden.md'), '# 隐藏\n');
    writeFileSync(path.join(emptyVault, 'projects', 'normal.md'), '# 正常卡\n');
    const cards = await readCards(emptyVault);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].name, 'normal');
  } finally {
    rmSync(emptyVault, { recursive: true, force: true });
  }
});
