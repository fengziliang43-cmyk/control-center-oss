// 灵感自动分拣：起一个假 DeepSeek，再起中控台服务指向它，走一遍「记灵感 → 自动分拣 → 直接加待办 / 直接删 / 留给决定 → 放回」。
// 不碰真实钥匙串和真实 DeepSeek（设了 CC_DEEPSEEK_KEY），TODO.md 用临时目录里的副本。端口 14893。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14893;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-auto-'));
const TODO = path.join(dir, 'TODO.md');
const IDEAS = path.join(dir, '.local', 'ideas.json');
const OLD_ID = 'old-idea-before-auto';
const HALF_ID = 'half-done-idea';

// 按灵感原文决定假 DeepSeek 怎么回
const REPLIES = {
  '给中控台加个夜间模式开关': { kind: 'todo', title: '中控台夜间开关', body: '放在顶栏', reason: '具体小事', project: '示例项目甲', report: '', decide: 'auto', ask_why: '' },
  '今天天气不错': { kind: 'note', title: '天气', body: '', reason: '随口一句', project: '', report: '', decide: 'auto', ask_why: '' },
  '要不要把量化转实盘': { kind: 'todo', title: '量化转实盘', body: '', reason: '要做的事', project: '', report: '', decide: 'ask', ask_why: '涉及真钱，要你定' },
  '没写 decide 的灵感': { kind: 'todo', title: '某件事', body: '', reason: '', project: '', report: '' },
  '给房东转账三千': { kind: 'todo', title: '转账', body: '', reason: '清楚的小事', project: '', report: '', decide: 'auto', ask_why: '' },
  '把旧简历都删掉算了': { kind: 'note', title: '旧简历', body: '', reason: '随口一句', project: '', report: '用户想删旧简历。', decide: 'auto', ask_why: '' },
  '关机时发的灵感': { kind: 'todo', title: '关机时的事', body: '', reason: '', project: '', report: '', decide: 'ask', ask_why: '要你定' },
  '以后可以给中控台做一个按月统计误判率的小面板用来调优': { kind: 'note', title: '误判率统计面板', body: '', reason: '随口说说', project: '中控台', report: '建议统计放回次数用来调优提示词。', decide: 'auto', ask_why: '' },
};
let fake, server, calls = 0;

const json = (method, url, body) => fetch(url, {
  method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const overview = () => json('GET', `${base}/api/overview`).then(r => r.body);
const ideas = () => JSON.parse(readFileSync(IDEAS, 'utf8'));

async function waitFor(check, what) {
  for (let i = 0; i < 100; i++) {
    const v = await check();
    if (v) return v;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`等不到：${what}`);
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    calls++;
    let raw = '';
    for await (const c of req) raw += c;
    const msgs = JSON.parse(raw).messages;
    const text = msgs.at(-1).content.replace(/^灵感原文：/, '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(REPLIES[text] ?? REPLIES['没写 decide 的灵感']) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), TODO);
  mkdirSync(path.join(dir, '.local'));
  mkdirSync(path.join(dir, 'projects'));
  writeFileSync(path.join(dir, 'projects', '示例项目甲.md'), 'x');
  // 功能上线前记的旧灵感：不该被自动分拣
  writeFileSync(IDEAS, JSON.stringify([
    { id: OLD_ID, text: '旧灵感', createdAt: '2026-01-01T00:00:00.000Z', source: 'mac', status: 'pending' },
    // 上次写 TODO.md 写到一半服务断了：不知道到底加进去没有
    { id: HALF_ID, text: '断电前的灵感', createdAt: '2026-01-01T00:00:00.000Z', source: 'mac', status: 'pending', suggestion: { kind: 'todo', title: '断电前的事', body: '', reason: '', project: '', report: '' }, auto: { state: 'adding', at: '2026-01-01T00:00:01.000Z' } },
  ]));
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(PORT), CC_FEISHU: '0', CC_TODO: TODO, CC_VAULT: dir, CC_LOCAL: path.join(dir, '.local'),
      CC_DEEPSEEK_BASE: `http://127.0.0.1:${fake.address().port}`, CC_DEEPSEEK_KEY: 'test-key',
    },
    stdio: 'ignore',
  });
  await waitFor(() => fetch(`${base}/api/health`).then(r => r.ok, () => false), '服务起来');
});

after(() => {
  server?.kill();
  fake?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('清楚的小事：不用点，直接加进 TODO.md 收件箱（带项目链接），灵感删掉，留一条记录；原来的行一行没动', async () => {
  const before = readFileSync(TODO, 'utf8');
  const idea = (await json('POST', `${base}/api/ideas`, { text: '给中控台加个夜间模式开关' })).body;
  await waitFor(() => !ideas().some(i => i.id === idea.id), '灵感被处理掉');
  const after = readFileSync(TODO, 'utf8');
  assert.ok(after.includes('## 收件箱'));
  assert.ok(after.includes('- [ ] **中控台夜间开关**：放在顶栏 [[projects/示例项目甲]]'));
  const removed = before.split('\n').filter(l => !after.split('\n').includes(l));
  assert.deepEqual(removed, [], '不该删改原有的行');
  const rec = (await overview()).autoSort.recent[0];
  assert.deepEqual([rec.action, rec.title, rec.text], ['added', '中控台夜间开关', '给中控台加个夜间模式开关']);
});

test('没价值的随口记录：直接删掉，记录里留着原话；能放回收件箱，放回的不再自动分拣', async () => {
  const idea = (await json('POST', `${base}/api/ideas`, { text: '今天天气不错' })).body;
  await waitFor(() => !ideas().some(i => i.id === idea.id), '灵感被删掉');
  const rec = (await overview()).autoSort.recent.find(r => r.text === '今天天气不错');
  assert.deepEqual([rec.action, rec.text], ['dropped', '今天天气不错']);

  const n = calls;
  const back = await json('POST', `${base}/api/ideas/auto/${rec.logId}/restore`, {});
  assert.equal(back.status, 200);
  assert.equal(back.body.auto.state, 'restored');
  assert.equal(back.body.id, rec.logId, '放回的编号固定，放回到一半断了再放一次也不会多出一条');
  await new Promise(r => setTimeout(r, 400));
  assert.equal(calls, n, '放回的不该再分拣');
  assert.ok(ideas().some(i => i.text === '今天天气不错' && !i.suggestion));
  assert.equal((await json('POST', `${base}/api/ideas/auto/${rec.logId}/restore`, {})).status, 404, '不能放回两次');
});

test('要决定的：留在灵感里，带建议和要定什么；没写 decide 也当成要问', async () => {
  const a = (await json('POST', `${base}/api/ideas`, { text: '要不要把量化转实盘' })).body;
  const kept = await waitFor(() => ideas().find(i => i.id === a.id && i.auto), '分拣完');
  assert.deepEqual([kept.auto.state, kept.auto.askWhy, kept.suggestion.title], ['ask', '涉及真钱，要你定', '量化转实盘']);
  assert.ok(!readFileSync(TODO, 'utf8').includes('量化转实盘'));

  const b = (await json('POST', `${base}/api/ideas`, { text: '没写 decide 的灵感' })).body;
  const kept2 = await waitFor(() => ideas().find(i => i.id === b.id && i.auto), '分拣完');
  assert.equal(kept2.auto.state, 'ask');
});

test('像是有身份证号、病历编号或钥匙的：收件时就退回（422，不存）；以前存下的也不交给 DeepSeek，留给用户定', async () => {
  const before = calls;
  const r = await json('POST', `${base}/api/ideas`, { text: '3床患者明早抽血，住院号：A12345' });
  assert.equal(r.status, 422);
  assert.match(r.body.error, /这类内容不存/);
  assert.ok(!ideas().some(i => i.text.includes('A12345')), '不该存下来');
  // 放回来的、以前记的：在收件那一步没拦过，自动分拣这一步兜住
  const id = 'stored-private-idea';
  const list = ideas();
  writeFileSync(IDEAS, JSON.stringify([{ id, text: '回电话 13812345678', createdAt: new Date().toISOString(), source: 'mac', status: 'pending' }, ...list]));
  await json('POST', `${base}/api/ideas`, { text: '给中控台加个夜间模式开关' }); // 叫醒一轮自动分拣
  const t = await waitFor(() => ideas().find(i => i.id === id && i.auto), '敏感灵感被标成等你定');
  assert.equal(t.auto.state, 'ask');
  assert.match(t.auto.askWhy, /手机号.*没交给 DeepSeek/);
  assert.equal(calls, before + 1, '只有那条普通灵感发给了 DeepSeek');
  const sort = await json('POST', `${base}/api/ideas/${id}/sort`, {});
  assert.equal(sort.status, 422);
  assert.equal(calls, before + 1, '手动分拣也不发');
});

test('功能上线前记的旧灵感不自动分拣', async () => {
  const old = ideas().find(i => i.id === OLD_ID);
  assert.ok(old && !old.suggestion && !old.auto);
});

test('花钱、删除这些事：DeepSeek 判 auto 也不算数，留给决定，TODO.md 和灵感都不动', async () => {
  const money = (await json('POST', `${base}/api/ideas`, { text: '给房东转账三千' })).body;
  const kept = await waitFor(() => ideas().find(i => i.id === money.id && i.auto), '分拣完');
  assert.equal(kept.auto.state, 'ask');
  assert.match(kept.auto.askWhy, /转账/);
  assert.ok(!readFileSync(TODO, 'utf8').includes('**转账**'));

  const del = (await json('POST', `${base}/api/ideas`, { text: '把旧简历都删掉算了' })).body;
  const kept2 = await waitFor(() => ideas().find(i => i.id === del.id && i.auto), '分拣完');
  assert.equal(kept2.auto.state, 'ask');
  assert.match(kept2.auto.askWhy, /删掉/);
});

test('上次写到一半断了的：不再加一遍，改成留给用户看', async () => {
  const half = await waitFor(() => ideas().find(i => i.id === HALF_ID && i.auto?.state === 'ask'), '重启后转成等你定');
  assert.match(half.auto.askWhy, /可能已经加进待办/);
  assert.equal(half.suggestion.title, '断电前的事');
  assert.ok(!readFileSync(TODO, 'utf8').includes('断电前的事'));
});

test('飞书补拉的灵感：原话发得早，但刚收到，照样分拣（看收到的时间，不看发送的时间）', async () => {
  const list = ideas();
  list.unshift({ id: 'caught-up', text: '关机时发的灵感', createdAt: '2026-01-02T00:00:00.000Z', receivedAt: new Date().toISOString(), source: 'feishu', status: 'pending' });
  writeFileSync(IDEAS, JSON.stringify(list));
  await json('POST', `${base}/api/ideas`, { text: '没写 decide 的灵感' }); // 记一条，让它马上再看一遍
  const got = await waitFor(() => ideas().find(i => i.id === 'caught-up' && i.auto), '分拣完');
  assert.equal(got.auto.state, 'ask');
});

test('自动加待办和手动确认同时写 TODO.md：写成了的都在，谁也不把谁盖掉', async () => {
  for (let n = 0; n < 8; n++) {
    const manual = { op: 'add', title: `手动第${n}条`, body: '' };
    const pre = await json('POST', `${base}/api/todo/preview`, manual);
    REPLIES[`自动第${n}条灵感`] = { kind: 'todo', title: `自动第${n}条`, body: '', reason: '', project: '', report: '', decide: 'auto', ask_why: '' };
    const [idea, applied] = await Promise.all([
      json('POST', `${base}/api/ideas`, { text: `自动第${n}条灵感` }),
      json('POST', `${base}/api/todo/apply`, { ...manual, baseHash: pre.body.baseHash }),
    ]);
    await waitFor(() => !ideas().some(i => i.id === idea.body.id), '自动分拣完');
    const todo = readFileSync(TODO, 'utf8');
    assert.ok(todo.includes(`**自动第${n}条**`), `自动第${n}条丢了`);
    if (applied.status === 200) assert.ok(todo.includes(`**手动第${n}条**`), `手动第${n}条丢了`);
    else assert.equal(applied.status, 409);
  }
});

test('Mac 上删掉的灵感：先记原文再删（by: mac），在自动处理记录里能放回', async () => {
  const idea = (await json('POST', `${base}/api/ideas`, { text: 'Mac 上手删的灵感' })).body;
  await waitFor(() => ideas().find(i => i.id === idea.id && i.auto), '分拣完');

  const del = await fetch(`${base}/api/ideas/${idea.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
  assert.equal(del.status, 200);
  assert.ok(!ideas().some(i => i.id === idea.id));

  const rec = (await overview()).autoSort.recent.find(r => r.text === 'Mac 上手删的灵感');
  assert.ok(rec);
  assert.deepEqual([rec.action, rec.by, rec.text], ['dropped', 'mac', 'Mac 上手删的灵感']);

  const back = await json('POST', `${base}/api/ideas/auto/${rec.logId}/restore`, {});
  assert.equal(back.status, 200);
  assert.ok(ideas().some(i => i.id === rec.logId && i.text === 'Mac 上手删的灵感' && i.auto?.state === 'restored'));
});

test('高敏（账号密码/吃药）前置拦截不发 DeepSeek；长/关联项目的 note 强转 ask；自动入箱支持无痕撤回且记录超过10条全露出', async () => {
  const beforeCalls = calls;
  const pwd = (await json('POST', `${base}/api/ideas`, { text: '记一下邮箱密码临时改掉' })).body;
  const pwdKept = await waitFor(() => ideas().find(i => i.id === pwd.id && i.auto), '密码前置拦截');
  assert.equal(pwdKept.auto.state, 'ask');
  assert.match(pwdKept.auto.askWhy, /不自动发给 DeepSeek/);
  assert.equal(calls, beforeCalls, '账号密码不发给 DeepSeek');

  const longNote = (await json('POST', `${base}/api/ideas`, { text: '以后可以给中控台做一个按月统计误判率的小面板用来调优' })).body;
  const noteKept = await waitFor(() => ideas().find(i => i.id === longNote.id && i.auto), '长想法拦截');
  assert.equal(noteKept.auto.state, 'ask');
  assert.match(noteKept.auto.askWhy, /内容较长或关联了项目/);

  // 测试无痕撤回自动入箱
  REPLIES['明早买咖啡豆'] = { kind: 'todo', title: '买咖啡豆', body: '', reason: '清楚小事', project: '', report: '', decide: 'auto', ask_why: '' };
  const addRecIdea = (await json('POST', `${base}/api/ideas`, { text: '明早买咖啡豆' })).body;
  await waitFor(() => !ideas().some(i => i.id === addRecIdea.id), '咖啡豆自动入箱');
  assert.ok(readFileSync(TODO, 'utf8').includes('**买咖啡豆**'));
  const addedEntry = (await overview()).autoSort.recent.find(r => r.text === '明早买咖啡豆' && r.action === 'added');
  assert.ok(addedEntry);

  const beforeUndo = readFileSync(TODO, 'utf8');
  writeFileSync(TODO, beforeUndo.replace(addedEntry.addedRaw, `${addedEntry.addedRaw}\n${addedEntry.addedRaw}`));
  const ambiguous = readFileSync(TODO, 'utf8');
  const refused = await json('POST', `${base}/api/ideas/auto/${addedEntry.logId}/undo`, {});
  assert.equal(refused.status, 409);
  assert.equal(readFileSync(TODO, 'utf8'), ambiguous);
  writeFileSync(TODO, beforeUndo);

  const undo = await json('POST', `${base}/api/ideas/auto/${addedEntry.logId}/undo`, {});
  assert.equal(undo.status, 200);
  assert.ok(!readFileSync(TODO, 'utf8').includes('**买咖啡豆**'), '撤回后已从 TODO.md 移除');
  const recordPath = path.join(dir, 'archive', '行动记录.md');
  assert.ok(!existsSync(recordPath) || !readFileSync(recordPath, 'utf8').includes('买咖啡豆'), '不记入行动记录');
  assert.ok(ideas().some(i => i.id === addedEntry.logId && i.auto?.state === 'restored'), '退回灵感收件箱');

  // 制造超过 10 条自动记录，验证 recent 不再被 slice(0, 10) 截断
  for (let k = 0; k < 10; k++) {
    const it = (await json('POST', `${base}/api/ideas`, { text: `手动删第${k}条` })).body;
    await fetch(`${base}/api/ideas/${it.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
  }
  const ov = await overview();
  assert.ok(ov.autoSort.recent.length > 10, `recent 应大于 10 条，实际 ${ov.autoSort.recent.length}`);
});
