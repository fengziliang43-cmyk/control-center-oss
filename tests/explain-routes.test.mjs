// 白话解读的接口：起一个假 DeepSeek，再起中控台服务指向它；汇总数字用 CC_SUMMARY_FIXTURE 指向的假文件。
// 不碰真实钥匙串和真实 DeepSeek，CC_FEISHU=0 不连飞书。端口 14894（14895 飞书、14896–14899 其他测试在用）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPLAIN_MAX_TOKENS, REFS } from '../server/lib/explain.mjs';
import { handleExplain } from '../server/explain-routes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14894;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-explain-'));
const LOCAL = path.join(dir, '.local');
const CACHE = path.join(LOCAL, 'deepseek-explain.json');
const FIXTURE = path.join(dir, 'summaries.json');
const KEY = 'test-key-456';
const HEALTH = { period: '2026-10-27~2026-11-02', metrics: [{ label: '平均睡眠', value: 6.8, unit: '小时', compare: 7.1, compareLabel: '前 7 天' }] };
const REPLY = { headline: '这周睡得偏少', points: [{ text: '平均 6.8 小时，低于成人建议的 7 小时', ref: 'aasm-2015' }], caveat: '' };
const USAGE_REPLY = { prompt_tokens: 1000, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1000, completion_tokens: 200, total_tokens: 1200 };
let fake, server, mode = 'ok', last = null, hits = 0;

const json = (method, url, body) => fetch(url, {
  method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async r => ({ status: r.status, text: await r.text() })).then(r => ({ ...r, body: r.text ? JSON.parse(r.text) : null }));
const explain = (kind, body = {}) => json('POST', `${base}/api/explain/${kind}`, body);
const cachedExplain = kind => json('GET', `${base}/api/explain/${kind}`);
const usageCalls = () => json('GET', `${base}/api/deepseek/usage`).then(r => r.body.calls);
const setSummaries = all => writeFileSync(FIXTURE, JSON.stringify(all));

async function waitUp(b) {
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${b}/api/health`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('测试服务没起来');
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    hits++;
    let raw = '';
    for await (const c of req) raw += c;
    last = { url: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(raw || '{}') };
    const content = mode === 'bad' ? '{"headline":""}' : JSON.stringify(REPLY);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', model: 'deepseek-v4-pro', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: USAGE_REPLY }));
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), path.join(dir, 'TODO.md'));
  mkdirSync(LOCAL);
  setSummaries({ health: HEALTH });
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(PORT), CC_FEISHU: '0', CC_AUTO_SORT: '0', CC_TODO: path.join(dir, 'TODO.md'), CC_VAULT: dir, CC_LOCAL: LOCAL,
      CC_DEEPSEEK_BASE: `http://127.0.0.1:${fake.address().port}`, CC_DEEPSEEK_KEY: KEY, CC_SUMMARY_FIXTURE: FIXTURE,
    },
    stdio: 'ignore',
  });
  await waitUp(base);
});

after(() => {
  server?.kill();
  fake?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('还没解读过：GET 回 404 NOT_YET，不花钱', async () => {
  const before = hits;
  const r = await cachedExplain('health');
  assert.deepEqual([r.status, r.body.code], [404, 'NOT_YET']);
  assert.equal(hits, before);
});

test('解读：发给 DeepSeek 的只有规则和汇总数字；回来的解读带依据全名，存一份，记一笔账', async () => {
  mode = 'ok';
  const r = await explain('health');
  assert.equal(r.status, 200);
  assert.equal(r.body.cached, false);
  assert.equal(r.body.explain.headline, REPLY.headline);
  assert.deepEqual(r.body.explain.points, [{ ...REPLY.points[0], refName: REFS['aasm-2015'].name }]);
  assert.equal(r.body.explain.caveat, '');
  assert.equal(r.body.explain.period, HEALTH.period);
  assert.equal(typeof r.body.explain.at, 'string');
  assert.equal(r.body.usage.capYuan, 30);
  assert.ok(!r.text.includes(KEY));

  assert.equal(last.url, '/chat/completions');
  assert.equal(last.auth, `Bearer ${KEY}`);
  assert.equal(last.body.model, 'deepseek-v4-pro');
  assert.deepEqual(last.body.thinking, { type: 'enabled' });
  assert.deepEqual(last.body.response_format, { type: 'json_object' });
  assert.equal(last.body.max_tokens, EXPLAIN_MAX_TOKENS);
  assert.equal(last.body.messages.length, 2);
  assert.equal(last.body.messages[1].content, '健康，2026-10-27~2026-11-02：\n- 平均睡眠：6.8小时（前 7 天：7.1小时）');
  assert.ok(!JSON.stringify(last.body.messages).includes('示例头像'), '不该把 TODO.md 发出去');

  assert.equal(await usageCalls(), 1);
  const cache = JSON.parse(readFileSync(CACHE, 'utf8'));
  assert.match(cache.health.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(cache.health.explain, r.body.explain);
});

test('同一份汇总再要：直接给存着的，不再花钱；GET 也能拿到', async () => {
  const before = hits;
  const r = await explain('health');
  assert.deepEqual([r.status, r.body.cached], [200, true]);
  assert.equal(r.body.explain.headline, REPLY.headline);
  const g = await cachedExplain('health');
  assert.deepEqual([g.status, g.body.cached], [200, true]);
  assert.deepEqual(g.body.explain, r.body.explain);
  assert.equal(hits, before);
  assert.equal(await usageCalls(), 1);
});

test('汇总数字变了：GET 说还没解读，POST 重新解读，再记一笔', async () => {
  setSummaries({ health: { ...HEALTH, metrics: [{ ...HEALTH.metrics[0], value: 7.3 }] } });
  const before = hits;
  const g = await cachedExplain('health');
  assert.deepEqual([g.status, g.body.code], [404, 'NOT_YET']);
  const r = await explain('health');
  assert.deepEqual([r.status, r.body.cached], [200, false]);
  assert.equal(hits, before + 1);
  assert.ok(last.body.messages[1].content.includes('7.3小时'));
  assert.equal(await usageCalls(), 2);
});

test('没接上的数据 404 NO_DATA；格式不对的汇总 500 BAD_SUMMARY（不回原文）；没有这类 404 UNKNOWN_KIND；都不花钱', async () => {
  setSummaries({ health: HEALTH, calendar: { period: 'p', metrics: [{ label: '会议', value: 2 }], raw: '不该有的原文' } });
  const before = hits;
  let r = await explain('screentime');
  assert.deepEqual([r.status, r.body.code], [404, 'NO_DATA']);
  r = await explain('calendar');
  assert.deepEqual([r.status, r.body.code], [500, 'BAD_SUMMARY']);
  assert.ok(!r.text.includes('不该有的原文'));
  r = await explain('weather');
  assert.deepEqual([r.status, r.body.code], [404, 'UNKNOWN_KIND']);
  assert.equal(hits, before);
});

test('请求带了任何字段：400 BAD_FIELD，不花钱', async () => {
  const before = hits;
  for (const body of [{ summary: HEALTH }, { kind: 'health' }, []]) {
    const r = await explain('health', body);
    assert.deepEqual([r.status, r.body.code], [400, 'BAD_FIELD'], JSON.stringify(body));
  }
  assert.equal(hits, before);
});

test('DeepSeek 回了不合格的内容：502 BAD_REPLY，钱照记，存着的解读不变', async () => {
  setSummaries({ health: { ...HEALTH, metrics: [{ ...HEALTH.metrics[0], value: 5.5 }] } });
  const calls = await usageCalls();
  const cacheBefore = readFileSync(CACHE, 'utf8');
  mode = 'bad';
  const r = await explain('health');
  assert.deepEqual([r.status, r.body.code], [502, 'BAD_REPLY']);
  assert.equal(await usageCalls(), calls + 1);
  assert.equal(readFileSync(CACHE, 'utf8'), cacheBefore);
  mode = 'ok';
});

test('不是从 Mac 本机来的：403，在读请求内容之前就拒绝', async () => {
  const sent = [];
  const req = { method: 'POST', socket: { remoteAddress: '192.168.1.8' }, headers: {} };
  const readBody = async () => { throw new Error('不该读'); };
  const handled = await handleExplain(req, {}, '/api/explain/health', { send: (_r, s, d) => sent.push([s, d]), readBody });
  assert.equal(handled, true);
  assert.deepEqual(sent, [[403, { error: '只能在 Mac 上操作' }]]);
});

test('别的路径和方法不归白话解读管', async () => {
  const ctx = { send: () => { throw new Error('不该回'); }, readBody: async () => ({}) };
  const local = method => ({ method, socket: { remoteAddress: '127.0.0.1' }, headers: {} });
  assert.equal(await handleExplain(local('GET'), {}, '/api/overview', ctx), false);
  assert.equal(await handleExplain(local('GET'), {}, '/api/explain', ctx), false);
  assert.equal(await handleExplain(local('GET'), {}, '/api/explain/health/x', ctx), false);
  assert.equal(await handleExplain(local('DELETE'), {}, '/api/explain/health', ctx), false);
});
