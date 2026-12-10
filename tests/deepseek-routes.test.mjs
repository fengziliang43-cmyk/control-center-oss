// DeepSeek 分拣灵感的接口：起一个假 DeepSeek，再起中控台服务指向它，走一遍「记灵感 → 分拣 → 追问 → 记账」。
// 不碰真实钥匙串和真实 DeepSeek：CC_DEEPSEEK_KEY 一旦设了（哪怕是空串）就只用它。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIn } from '../server/lib/clock.mjs';
import { monthKey } from '../server/lib/deepseek.mjs';
import { handleDeepseek } from '../server/deepseek-routes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14897;
const PORT_NOKEY = 14896;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-deepseek-'));
const dirNoKey = mkdtempSync(path.join(tmpdir(), 'control-center-deepseek-nokey-'));
const USAGE = path.join(dir, '.local', 'deepseek-usage.json');
const IDEAS = path.join(dir, '.local', 'ideas.json');
const KEY = 'test-key-123';
const REPLY = { kind: 'todo', title: '重写简历第二页', body: '周末做', reason: '是具体要做的事', project: '示例求职', report: '' };
const NOTE_REPLY = { kind: 'note', title: '简历的一个想法', body: '先记着', reason: '没有具体动作', project: '示例求职', report: '整理成一段汇报' };
const USAGE_REPLY = { prompt_tokens: 1000, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1000, completion_tokens: 200, total_tokens: 1200 };
const COST = (1000 * 9 + 200 * 27) / 1e6;
let fake, server, serverNoKey, mode = 'ok', reply = REPLY, last = null, hits = 0;

const json = (method, url, body) => fetch(url, {
  method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async r => ({ status: r.status, text: await r.text() })).then(r => ({ ...r, body: r.text ? JSON.parse(r.text) : null }));
const addIdea = text => json('POST', `${base}/api/ideas`, { text }).then(r => r.body);
const sort = (id, b = base, body = {}) => json('POST', `${b}/api/ideas/${id}/sort`, body);
const usage = (b = base) => json('GET', `${b}/api/deepseek/usage`).then(r => r.body);
const savedIdea = id => JSON.parse(readFileSync(IDEAS, 'utf8')).find(i => i.id === id);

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
    if (mode === '401' || mode === '500') {
      res.writeHead(Number(mode), { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'nope' } }));
    }
    const content = mode === 'bad' ? '   ' : JSON.stringify(reply);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', model: 'deepseek-v4-pro', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: USAGE_REPLY }));
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const fakeBase = `http://127.0.0.1:${fake.address().port}`;
  for (const d of [dir, dirNoKey]) {
    copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), path.join(d, 'TODO.md'));
    mkdirSync(path.join(d, '.local'));
    mkdirSync(path.join(d, 'projects'));
    for (const name of ['示例项目甲', '示例求职']) writeFileSync(path.join(d, 'projects', `${name}.md`), '卡片正文不该发出去');
  }
  const env = (d, port, key) => ({
    ...process.env, CC_PORT: String(port), CC_FEISHU: '0', CC_AUTO_SORT: '0', CC_TODO: path.join(d, 'TODO.md'), CC_VAULT: d, CC_LOCAL: path.join(d, '.local'),
    CC_DEEPSEEK_BASE: fakeBase, CC_DEEPSEEK_KEY: key,
  });
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], { env: env(dir, PORT, KEY), stdio: 'ignore' });
  serverNoKey = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], { env: env(dirNoKey, PORT_NOKEY, ''), stdio: 'ignore' });
  await waitUp(base);
  await waitUp(`http://127.0.0.1:${PORT_NOKEY}`);
});

after(() => {
  server?.kill();
  serverNoKey?.kill();
  fake?.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(dirNoKey, { recursive: true, force: true });
});

test('用量：一开始是 0，上限 30 元，key 已配置，写明模型和价格核对日期', async () => {
  const u = await usage();
  assert.deepEqual(u, {
    month: monthKey(nowIn('Asia/Shanghai')), spentYuan: 0, capYuan: 30, calls: 0, keyConfigured: true, model: 'deepseek-v4-pro', priceCheckedAt: '2026-11-02',
  });
});

test('分拣：请求带项目卡名字、不带卡片内容和 TODO.md 条目；建议和对话存到这条灵感上，记一笔账，回应里没有 key', async () => {
  const idea = await addIdea('周末把简历第二页重写一下');
  mode = 'ok';
  reply = REPLY;
  const r = await sort(idea.id);
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.body.suggestion, at: undefined }, { ...REPLY, at: undefined });
  assert.equal(typeof r.body.suggestion.at, 'string');
  assert.deepEqual([r.body.rounds, r.body.roundsMax], [0, 5]);
  assert.ok(!r.text.includes(KEY));

  assert.equal(last.method, 'POST');
  assert.equal(last.url, '/chat/completions');
  assert.equal(last.auth, `Bearer ${KEY}`);
  assert.equal(last.body.model, 'deepseek-v4-pro');
  assert.deepEqual(last.body.thinking, { type: 'enabled' });
  assert.deepEqual(last.body.response_format, { type: 'json_object' });
  assert.ok(last.body.max_tokens > 0 && last.body.max_tokens <= 8192);
  assert.equal(last.body.messages.length, 2);
  const sent = JSON.stringify(last.body.messages);
  assert.ok(sent.includes('周末把简历第二页重写一下'));
  assert.ok(sent.includes('示例求职、示例项目甲'), '要带项目卡名字（按字符串排序）');
  assert.ok(!sent.includes('卡片正文不该发出去'), '不该读项目卡内容');
  assert.ok(!sent.includes('示例头像'), '不该把 TODO.md 里的条目发出去');

  const saved = savedIdea(idea.id);
  assert.equal(saved.suggestion.kind, 'todo');
  assert.equal(saved.suggestion.project, '示例求职');
  assert.equal(saved.text, '周末把简历第二页重写一下');
  assert.equal(saved.chat.length, 1);
  assert.equal(saved.chat[0].role, 'assistant');
  assert.deepEqual(JSON.parse(saved.chat[0].content), REPLY);
  const overview = await json('GET', `${base}/api/overview`).then(x => x.body);
  assert.equal(overview.ideas.find(i => i.id === idea.id).suggestion.title, REPLY.title);

  const u = await usage();
  assert.equal(u.calls, 1);
  assert.ok(Math.abs(u.spentYuan - COST) < 1e-6, String(u.spentYuan));
  assert.ok(!readFileSync(USAGE, 'utf8').includes(KEY));
});

test('追问：带上之前的建议和用户的意见再问一次，换成新建议，对话记三条', async () => {
  const idea = await addIdea('简历的一个想法');
  mode = 'ok';
  reply = REPLY;
  assert.equal((await sort(idea.id)).status, 200);
  reply = NOTE_REPLY;
  const r = await sort(idea.id, base, { followup: ' 其实不用做，写成汇报 ' });
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.body.suggestion, at: undefined }, { ...NOTE_REPLY, at: undefined });
  assert.deepEqual([r.body.rounds, r.body.roundsMax], [1, 5]);

  const msgs = last.body.messages;
  assert.deepEqual(msgs.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  assert.deepEqual(JSON.parse(msgs[2].content), REPLY);
  assert.ok(msgs[3].content.includes('其实不用做，写成汇报'));

  const saved = savedIdea(idea.id);
  assert.equal(saved.suggestion.kind, 'note');
  assert.equal(saved.suggestion.report, '整理成一段汇报');
  assert.deepEqual(saved.chat.map(c => c.role), ['assistant', 'user', 'assistant']);
  assert.equal(saved.chat[1].content, '其实不用做，写成汇报');
  assert.deepEqual(JSON.parse(saved.chat[2].content), NOTE_REPLY);
  reply = REPLY;
});

test('追问：旧版存的建议没有对话记录，也能接着问', async () => {
  const idea = await addIdea('旧版分拣过的一条');
  const ideas = JSON.parse(readFileSync(IDEAS, 'utf8'));
  ideas.find(i => i.id === idea.id).suggestion = { ...REPLY, at: '2026-11-02T00:00:00.000Z' };
  writeFileSync(IDEAS, JSON.stringify(ideas));
  mode = 'ok';
  reply = NOTE_REPLY;
  const r = await sort(idea.id, base, { followup: '改成汇报' });
  assert.equal(r.status, 200);
  assert.deepEqual(last.body.messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  assert.deepEqual(JSON.parse(last.body.messages[2].content), REPLY);
  assert.deepEqual(savedIdea(idea.id).chat.map(c => c.role), ['assistant', 'user', 'assistant']);
  reply = REPLY;
});

test('不带追问再分拣一次：从头来，对话只剩新的一条', async () => {
  const idea = await addIdea('从头再来');
  mode = 'ok';
  reply = REPLY;
  await sort(idea.id);
  await sort(idea.id, base, { followup: '换个标题' });
  assert.equal(savedIdea(idea.id).chat.length, 3);
  const r = await sort(idea.id);
  assert.equal(r.status, 200);
  assert.equal(r.body.rounds, 0);
  assert.equal(last.body.messages.length, 2);
  assert.equal(savedIdea(idea.id).chat.length, 1);
});

test('追问的字段不对：400，不去问 DeepSeek', async () => {
  const idea = await addIdea('字段检查');
  mode = 'ok';
  reply = REPLY;
  await sort(idea.id);
  const before = hits;
  for (const [body, code] of [
    [{ followup: '' }, 'BAD_FOLLOWUP'],
    [{ followup: '   ' }, 'BAD_FOLLOWUP'],
    [{ followup: '长'.repeat(501) }, 'BAD_FOLLOWUP'],
    [{ followup: 5 }, 'BAD_FOLLOWUP'],
    [{ followup: '好', extra: 1 }, 'BAD_FIELD'],
    [{ other: 1 }, 'BAD_FIELD'],
    [[], 'BAD_FIELD'],
  ]) {
    const r = await sort(idea.id, base, body);
    assert.deepEqual([r.status, r.body.code], [400, code], JSON.stringify(body));
  }
  assert.equal(hits, before);
});

test('没分拣过就追问：400 NO_SUGGESTION；追问满 5 次：400 CHAT_LIMIT；都不去问 DeepSeek', async () => {
  const idea = await addIdea('追问上限');
  let before = hits;
  let r = await sort(idea.id, base, { followup: '先追问' });
  assert.deepEqual([r.status, r.body.code], [400, 'NO_SUGGESTION']);
  assert.equal(hits, before);

  mode = 'ok';
  reply = REPLY;
  await sort(idea.id);
  for (let i = 0; i < 5; i++) {
    r = await sort(idea.id, base, { followup: '长'.repeat(500) });
    assert.equal(r.status, 200);
    assert.equal(r.body.rounds, i + 1);
  }
  before = hits;
  r = await sort(idea.id, base, { followup: '第六次' });
  assert.deepEqual([r.status, r.body.code], [400, 'CHAT_LIMIT']);
  assert.equal(hits, before);
});

test('DeepSeek 回了不合格的内容：502 BAD_REPLY，钱照记（token 已经花了），灵感上不留建议', async () => {
  const idea = await addIdea('一句随便的话');
  const before = (await usage()).calls;
  mode = 'bad';
  const r = await sort(idea.id);
  assert.equal(r.status, 502);
  assert.equal(r.body.code, 'BAD_REPLY');
  assert.equal((await usage()).calls, before + 1);
  const saved = savedIdea(idea.id);
  assert.equal(saved.suggestion, undefined);
  assert.equal(saved.chat, undefined);
  mode = 'ok';
});

test('DeepSeek 报错：401 → BAD_KEY，其他 → UPSTREAM，都是 502，不记账', async () => {
  const idea = await addIdea('再来一句');
  const before = await usage();
  mode = '401';
  let r = await sort(idea.id);
  assert.deepEqual([r.status, r.body.code], [502, 'BAD_KEY']);
  mode = '500';
  r = await sort(idea.id);
  assert.deepEqual([r.status, r.body.code], [502, 'UPSTREAM']);
  const after = await usage();
  assert.deepEqual([after.calls, after.spentYuan], [before.calls, before.spentYuan]);
  mode = 'ok';
});

test('没有这条灵感：404，不去问 DeepSeek', async () => {
  const before = hits;
  const r = await sort('no-such-idea');
  assert.equal(r.status, 404);
  assert.equal(hits, before);
});

test('本月快到上限：402 BUDGET，不去问 DeepSeek', async () => {
  const idea = await addIdea('预算测试');
  const month = monthKey(nowIn('Asia/Shanghai'));
  const saved = readFileSync(USAGE, 'utf8');
  writeFileSync(USAGE, JSON.stringify({ [month]: { yuan: 29.9999, calls: 7 } }));
  const before = hits;
  const r = await sort(idea.id);
  assert.deepEqual([r.status, r.body.code], [402, 'BUDGET']);
  assert.equal(hits, before);
  const u = await usage();
  assert.deepEqual([u.calls, u.spentYuan], [7, 29.9999]);
  writeFileSync(USAGE, saved);
});

test('没配 key：503 NO_KEY，用量里 keyConfigured 是 false', async () => {
  const b = `http://127.0.0.1:${PORT_NOKEY}`;
  const idea = await json('POST', `${b}/api/ideas`, { text: '没 key 的时候' }).then(r => r.body);
  const before = hits;
  const r = await sort(idea.id, b);
  assert.deepEqual([r.status, r.body.code], [503, 'NO_KEY']);
  assert.equal(hits, before);
  assert.equal((await usage(b)).keyConfigured, false);
});

test('不是从 Mac 本机来的分拣请求：403，在读请求内容之前就拒绝', async () => {
  const sent = [];
  const req = { method: 'POST', socket: { remoteAddress: '192.168.1.8' }, headers: {} };
  const readBody = async () => { throw new Error('不该读'); };
  const handled = await handleDeepseek(req, {}, '/api/ideas/abc/sort', { send: (_r, s, d) => sent.push([s, d]), readBody });
  assert.equal(handled, true);
  assert.deepEqual(sent, [[403, { error: '只能在 Mac 上操作' }]]);
});

test('别的路径不归 DeepSeek 管', async () => {
  const req = { method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers: {} };
  assert.equal(await handleDeepseek(req, {}, '/api/overview', { send: () => {}, readBody: async () => ({}) }), false);
  assert.equal(await handleDeepseek(req, {}, '/api/ideas/abc', { send: () => {}, readBody: async () => ({}) }), false);
});
