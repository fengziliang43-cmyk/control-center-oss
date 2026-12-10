// 回顾页接口测试（server/recap-routes.mjs）：端口 14884，假 DeepSeek 端口 14883。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bjDate, rangeOf } from '../server/lib/recap.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14884;
const DS_PORT = 14883;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'cc-recap-routes-'));
const vaultDir = path.join(dir, 'vault');
const localDir = path.join(dir, 'local');
const appleDir = path.join(dir, 'apple');
let server, fakeDs, dsMode = 'ok', dsCalls = 0, lastDsBody = null;

// 按当前北京时间动态算上周的两个日期，不会因日期推移失效
const lastWeek = rangeOf('last-week', Date.now());
const lwDay1 = bjDate(lastWeek.from + 86_400_000);
const lwDay2 = bjDate(lastWeek.from + 2 * 86_400_000);

before(async () => {
  mkdirSync(path.join(vaultDir, 'archive'), { recursive: true });
  mkdirSync(localDir, { recursive: true });
  mkdirSync(appleDir, { recursive: true });

  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), path.join(vaultDir, 'TODO.md'));
  writeFileSync(path.join(vaultDir, 'archive', '行动记录.md'), [
    '# 行动记录',
    `- ${lwDay1}：在中控台勾掉「私密待办标题甲」。原文：只供测试。详见 [[projects/私密项目乙]]。`,
    `- ${lwDay2}：在中控台勾掉「私密待办标题丙」。原文：只供测试。详见 [[projects/私密项目乙]]。`,
  ].join('\n'));
  writeFileSync(path.join(localDir, 'ideas.json'), '[]');
  writeFileSync(path.join(localDir, 'idea-auto.json'), JSON.stringify({ log: [] }));

  fakeDs = http.createServer(async (req, res) => {
    dsCalls++;
    let raw = '';
    for await (const c of req) raw += c;
    lastDsBody = JSON.parse(raw || '{}');
    const content = dsMode === 'bad' ? '不是 JSON' : JSON.stringify({ say: '这段时间稳步推进。' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'ds-1',
      model: 'deepseek-v4-pro',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 500, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 500, completion_tokens: 60, total_tokens: 560 },
    }));
  });
  await new Promise((resolve, reject) => {
    fakeDs.once('error', reject);
    fakeDs.listen(DS_PORT, '127.0.0.1', resolve);
  });

  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      CC_PORT: String(PORT),
      CC_VAULT: vaultDir,
      CC_TODO: path.join(vaultDir, 'TODO.md'),
      CC_LOCAL: localDir,
      CC_APPLE: appleDir,
      CC_QUANT_SITE: 'http://127.0.0.1:9',
      CC_AUTOLOOP: '0',
      CC_FEISHU: '0',
      CC_AUTO_SORT: '0',
      CC_DEEPSEEK_KEY: 'test-key',
      CC_DEEPSEEK_BASE: `http://127.0.0.1:${DS_PORT}`,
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
  if (fakeDs?.listening) await new Promise(resolve => fakeDs.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

test('GET /api/recap: 参数校验（含缺 range 回 400）、缺源不报错与返回结构', async () => {
  const ok = await fetch(`${base}/api/recap?range=last-week`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.range.label.startsWith('上周'));
  assert.equal(body.done.total, 2);
  assert.deepEqual(body.done.groups[0].titles, ['私密待办标题丙', '私密待办标题甲']);
  assert.equal(Object.hasOwn(body, 'paper'), false);
  assert.equal(body.health, null);
  assert.equal(body.sayReady, true);

  const missingRange = await fetch(`${base}/api/recap`);
  assert.equal(missingRange.status, 400);

  const bad = await fetch(`${base}/api/recap?range=nope`);
  assert.equal(bad.status, 400);
});

test('POST /api/recap/say: 脱敏、已过完时段数变了也不重复花钱、校验多余字段、坏回复与坏 JSON 降级', async () => {
  const r1 = await fetch(`${base}/api/recap/say`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ range: 'last-week' }),
  });
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.say, '这段时间稳步推进。');
  assert.equal(dsCalls, 1);
  const sent = JSON.stringify(lastDsBody);
  const userSummary = JSON.parse(lastDsBody.messages[1].content);
  assert.equal(userSummary.done.total, 2);
  assert.ok(!sent.includes('私密待办标题甲'));
  assert.ok(!sent.includes('私密待办标题丙'));
  assert.ok(!sent.includes('私密项目乙'));

  // 改动 ideas.json 让 ideas.waiting 变化；last-week 已过完，仍应命中旧缓存、不再花钱重调
  writeFileSync(path.join(localDir, 'ideas.json'), JSON.stringify([
    { id: 'x', createdAt: new Date().toISOString(), text: '新灵感', auto: { state: 'ask' } },
  ]));
  const r2 = await fetch(`${base}/api/recap/say`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ range: 'last-week' }),
  });
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.cached, true);
  assert.equal(dsCalls, 1);

  const g = await fetch(`${base}/api/recap?range=last-week`).then(r => r.json());
  assert.equal(g.say, '这段时间稳步推进。');

  const extra = await fetch(`${base}/api/recap/say`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ range: 'last-week', extra: 1 }),
  });
  assert.equal(extra.status, 400);
  assert.equal((await extra.json()).code, 'BAD_FIELD');

  dsMode = 'bad';
  const badReply = await fetch(`${base}/api/recap/say`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ range: 'this-week' }),
  });
  assert.equal(badReply.status, 502);
  assert.equal((await badReply.json()).code, 'BAD_REPLY');

  // 某数据文件 JSON 损坏时，GET 降级返回 200 而不是 500
  writeFileSync(path.join(localDir, 'ideas.json'), '{坏了');
  const degraded = await fetch(`${base}/api/recap?range=last-week`);
  assert.equal(degraded.status, 200);
  writeFileSync(path.join(localDir, 'ideas.json'), '[]');
});

test('GET /api/recap: 期中写的「这周」那句，到了「上周」不冒充期末总结；过完之后写的照旧复用', async () => {
  const cacheFile = path.join(localDir, 'deepseek-recap.json');
  const saved = existsSync(cacheFile) ? readFileSync(cacheFile, 'utf8') : null;
  try {
    const mid = new Date(lastWeek.from + 2 * 86_400_000).toISOString();
    writeFileSync(cacheFile, JSON.stringify({ [lastWeek.key]: { hash: '旧指纹', say: '期中写的半截总结。', at: mid, closed: false } }));
    assert.equal((await fetch(`${base}/api/recap?range=last-week`).then(r => r.json())).say, null);
    // 旧记录没有 closed：看写的时间
    writeFileSync(cacheFile, JSON.stringify({ [lastWeek.key]: { hash: '旧指纹', say: '期中写的半截总结。', at: mid } }));
    assert.equal((await fetch(`${base}/api/recap?range=last-week`).then(r => r.json())).say, null);
    const after = new Date(lastWeek.end + 3600_000).toISOString();
    writeFileSync(cacheFile, JSON.stringify({ [lastWeek.key]: { hash: '旧指纹', say: '过完以后写的总结。', at: after } }));
    assert.equal((await fetch(`${base}/api/recap?range=last-week`).then(r => r.json())).say, '过完以后写的总结。');
  } finally {
    if (saved === null) rmSync(cacheFile, { force: true });
    else writeFileSync(cacheFile, saved);
  }
});
