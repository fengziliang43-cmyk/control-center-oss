// 本机页接口：起一个真服务和一个假引擎（照引擎 /v1 协议），走一遍 GET /api/local。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARD_TEXT_MARK, OWNER_KEY, localScenario, writeScenario } from './fixtures/local-fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = 'http://127.0.0.1:14886';
const dir = mkdtempSync(path.join(tmpdir(), 'cc-local-routes-'));
const now = Date.now();
const { state } = localScenario(now);
const scenario = writeScenario(dir, now);
const autoloopDir = path.join(dir, 'autoloop');
const todo = path.join(dir, 'TODO.md');
let server, fake, fail = false, authorized = 0;
let paged = null, olderAsked = 0; // paged：{ first, older, olderFail } 时照引擎分页（?before=）回答

before(async () => {
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), todo);
  fake = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const older = url.searchParams.has('before');
    const body = older ? paged?.older : (paged?.first ?? state);
    if (req.method === 'GET' && url.pathname === '/v1/state' && body && req.headers.authorization === 'Bearer ' + OWNER_KEY) {
      authorized++;
      if (older) olderAsked++;
      const down = fail || (older && paged.olderFail);
      res.writeHead(down ? 503 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(down ? { error: 'unavailable' } : body));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => {
    fake.once('error', reject);
    fake.listen(14887, '127.0.0.1', resolve);
  });
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: '14886', CC_LOCAL: scenario.localDir, CC_TODO: todo, CC_VAULT: dir,
      CC_FEISHU: '0', CC_AUTO_SORT: '0', CC_DEEPSEEK_KEY: '', CC_QUANT_SITE: 'http://127.0.0.1:9',
      CC_AUTOLOOP_URL: 'http://127.0.0.1:14887', CC_AUTOLOOP_OWNER_KEY: OWNER_KEY,
      CC_AUTOLOOP_HOME: autoloopDir,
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
  if (fake?.listening) await new Promise(resolve => fake.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

test('GET /api/local：用本人钥匙只读引擎，截断开卡标题，不返回钥匙、卡片正文或路径', async () => {
  state.cards.push({
    id: 88, rule: '每周整理', kind: 'ask', state: 'open',
    title: '每周整理建议需要立刻查看详情', text: CARD_TEXT_MARK, createdAt: new Date(now - 60_000).toISOString(),
  });
  state.totals.attention++;
  try {
    const res = await fetch(`${base}/api/local`);
    assert.equal(res.status, 200);
    const text = await res.text(), body = JSON.parse(text);
    assert.equal(body.summary.label, '1 处要看');
    assert.equal(body.engine.state, 'running');
    assert.equal(body.flows.length, 1);
    assert.equal(body.flows[0].steps[2].wait, true);
    assert.ok(!text.includes(OWNER_KEY));
    assert.ok(!text.includes(CARD_TEXT_MARK));
    assert.ok(!text.includes('/Users' + '/'));
    assert.ok(authorized >= 1);
  } finally {
    state.cards.pop();
    state.totals.attention--;
  }
});

test('引擎返回 503：显示没回应', async () => {
  fail = true;
  const res = await fetch(`${base}/api/local`);
  const body = await res.json();
  assert.equal(body.engine.state, 'down');
  assert.equal(body.engine.note, '引擎返回 503');
});

test('非本机 Host 被拒绝', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 14886, path: '/api/local', headers: { host: 'evil.example' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
});

test('POST /api/local 不允许写入', async () => {
  const res = await fetch(`${base}/api/local`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 405);
});

test('GET /api/local：读取 rules.json 的定时规则，不泄露飞书主人编号', async () => {
  fail = false;
  mkdirSync(autoloopDir, { recursive: true });
  const rulesFile = path.join(autoloopDir, 'rules.json');
  writeFileSync(rulesFile, JSON.stringify({
    channels: { feishu: { answerers: ['ou_secret'] } },
    rules: [
      { name: '测试定时核验', when: { cron: '0 * * * *' }, to: 'scheduled-check' },
      { name: '引擎自检', when: { source: 'cc', types: ['cc.selftest'] }, to: 'selftest' },
    ],
  }));
  const back = new Date(Date.now() - 3 * 3600_000);
  utimesSync(rulesFile, back, back);

  const res = await fetch(`${base}/api/local`);
  assert.equal(res.status, 200);
  const text = await res.text(), body = JSON.parse(text);
  assert.ok(body.schedules.some(s => s.rule === '测试定时核验' && s.slots >= 2));
  assert.ok(!body.schedules.some(s => s.rule === '引擎自检'));
  assert.ok(!text.includes('ou_secret'));
});

test('GET /api/local：定时规则要看的时间不在第一页时往前翻；翻不到的更早时间点不判断，不误报没跑', async () => {
  fail = false;
  const HOUR = 3600_000;
  const h0 = Math.floor((Date.now() - 10 * 60_000) / HOUR) * HOUR; // 最近一个已经过了 10 分钟的整点
  const rulesFile = path.join(autoloopDir, 'rules.json');
  writeFileSync(rulesFile, JSON.stringify({ rules: [{ name: '测试定时核验', when: { cron: '0 * * * *' } }] }));
  const back = new Date(h0 - 3.5 * HOUR); // 该跑的：h0-3h、h0-2h、h0-1h、h0，每次都按时跑了
  utimesSync(rulesFile, back, back);
  const run = (id, at) => ({ id, rule: '测试定时核验', agent: 'scheduled-check', state: 'nothing', attempts: 1, createdAt: new Date(at).toISOString(), summary: '定时检查正常', error: null, events: [] });
  paged = {
    first: { ...state, runs: [run(1004, h0), run(1003, h0 - HOUR)], hasMore: true, nextBefore: 1003 },
    older: { ...state, runs: [run(1002, h0 - 2 * HOUR), run(1001, h0 - 3 * HOUR)], hasMore: false, nextBefore: null },
    olderFail: false,
  };
  try {
    olderAsked = 0;
    let body = await fetch(`${base}/api/local`).then(r => r.json());
    assert.equal(olderAsked, 1);
    assert.deepEqual(body.schedules, [{ rule: '测试定时核验', days: 1, slots: 4, rows: [] }]);

    // 第二页读不到：只判断第一页盖得住的 h0-1h、h0，前两次不说「没跑」
    paged.olderFail = true;
    body = await fetch(`${base}/api/local`).then(r => r.json());
    assert.deepEqual(body.schedules, [{ rule: '测试定时核验', days: 1, slots: 2, rows: [] }]);
  } finally {
    paged = null;
  }
});
