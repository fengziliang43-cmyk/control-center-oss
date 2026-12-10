import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14890;
const base = `http://127.0.0.1:${PORT}`;
let child;

before(async () => {
  child = spawn(process.execPath, [path.join(root, 'scripts', 'demo.mjs')], {
    env: { ...process.env, CC_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('等待 demo.mjs 启动超时')), 10000);
    const onData = d => {
      out += d.toString();
      if (out.includes('中控台已启动')) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`demo.mjs 提前退出，退出码 ${code}`)); });
  });
});

after(() => {
  child?.kill();
});

test('demo 接口：使用假数据、不连真实服务', async () => {
  const overviewRes = await fetch(`${base}/api/overview`);
  assert.equal(overviewRes.status, 200);
  const overview = await overviewRes.json();
  assert.equal(overview.demo, true);
  assert.equal(overview.apple.health.stale, false);
  assert.equal(overview.apple.calendar.stale, false);
  assert.ok(overview.todo.items.some(i => i.title === '示例主线 A'));
  assert.equal(overview.ideas.length, 2);
  assert.ok(!overview.vaultDir.startsWith(path.join(os.homedir(), 'Documents')));
  assert.equal(overview.apple.health.status, 'ok');
  const bjToday = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const healthAgeDays = (Date.parse(bjToday) - Date.parse(overview.apple.health.anchor)) / 86_400_000;
  assert.ok(healthAgeDays >= 0 && healthAgeDays <= 1, '演示健康数据最近一天应是北京时间今天或昨天');

  const feishuRes = await fetch(`${base}/api/feishu/status`);
  assert.equal(feishuRes.status, 200);
  const feishu = await feishuRes.json();
  assert.equal(feishu.configured, false);

  const autoloopRes = await fetch(`${base}/api/autoloop/status`);
  assert.equal(autoloopRes.status, 200);
  const autoloop = await autoloopRes.json();
  assert.equal(autoloop.enabled, false);
});

test('demo 本机页：用假的引擎状态', async () => {
  const res = await fetch(`${base}/api/local`);
  assert.equal(res.status, 200);
  const text = await res.text(), body = JSON.parse(text);
  assert.equal(body.summary.label, '一切正常');
  assert.equal(body.engine.state, 'running');
  assert.ok(!text.includes(os.homedir()));
});
