// 改 TODO.md 的接口：起一个真服务，指向临时目录里的假看板，走一遍预览 → 确认写入。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTodo } from '../server/lib/todo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14899;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-todo-'));
const TODO = path.join(dir, 'TODO.md');
const RECORD = path.join(dir, 'archive', '行动记录.md');
const NOTE = path.join(dir, 'archive', '灵感记录.md');
let server;

const post = (p, body, headers = {}) => fetch(base + p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json() }));
const ref = title => {
  const i = parseTodo(readFileSync(TODO, 'utf8')).items.find(x => x.title === title);
  return { line: i.line, raw: i.raw };
};

before(async () => {
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), TODO);
  mkdirSync(path.dirname(RECORD));
  writeFileSync(RECORD, '# 行动记录\n\n- 2026-09-05：旧的一条。\n');
  mkdirSync(path.join(dir, 'projects'));
  writeFileSync(path.join(dir, 'projects', '示例项目甲.md'), '');
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: { ...process.env, CC_PORT: String(PORT), CC_FEISHU: '0', CC_AUTO_SORT: '0', CC_TODO: TODO, CC_VAULT: dir, CC_LOCAL: path.join(dir, '.local') },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/health`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('测试服务没起来');
});

after(() => {
  server?.kill();
  rmSync(dir, { recursive: true, force: true });
});

test('勾掉：预览不写文件，确认后删掉这一条并记一行行动记录', async () => {
  const before = readFileSync(TODO, 'utf8');
  const op = { op: 'complete', ...ref('示例头像') };
  const pre = await post('/api/todo/preview', op);
  assert.equal(pre.status, 200);
  assert.equal(pre.body.summary, '勾掉「示例头像」');
  assert.deepEqual(pre.body.diff.map(d => d.type), ['-']);
  assert.deepEqual(pre.body.recordDiff.map(d => d.type), ['+', '+']);
  assert.equal(readFileSync(TODO, 'utf8'), before);

  const stale = await post('/api/todo/apply', { ...op, baseHash: '0'.repeat(64), recordHash: pre.body.recordHash });
  assert.equal(stale.status, 409);
  assert.equal(readFileSync(TODO, 'utf8'), before);

  const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash, recordHash: pre.body.recordHash });
  assert.equal(done.status, 200);
  assert.ok(!readFileSync(TODO, 'utf8').includes('**示例头像**'));
  assert.match(readFileSync(RECORD, 'utf8'), /^# 行动记录\n\n- \d{4}-\d{2}-\d{2}：在中控台勾掉「示例头像」。原文：.*详见 \[\[projects\/示例头像\]\]。\n\n- 2026-09-05：旧的一条。\n$/);
});

test('勾掉：还没有行动记录（第一次用）时当空的算，确认后新建这个文件', async () => {
  const saved = readFileSync(RECORD, 'utf8');
  rmSync(RECORD);
  try {
    const op = { op: 'complete', ...ref('没有加粗标题的一条') };
    const pre = await post('/api/todo/preview', op);
    assert.equal(pre.status, 200);
    assert.deepEqual(pre.body.recordDiff.map(d => d.type), ['+', '+']);
    const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash, recordHash: pre.body.recordHash });
    assert.equal(done.status, 200);
    assert.match(readFileSync(RECORD, 'utf8'), /^- \d{4}-\d{2}-\d{2}：在中控台勾掉「没有加粗标题的一条」。/);
  } finally {
    writeFileSync(RECORD, saved);
  }
});

test('改分量：确认后挪到别的小节', async () => {
  const op = { op: 'move', ...ref('示例等待'), toTier: 'side' };
  const pre = await post('/api/todo/preview', op);
  assert.equal(pre.status, 200);
  assert.equal(pre.body.recordDiff, null);
  const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash });
  assert.equal(done.status, 200);
  assert.equal(parseTodo(readFileSync(TODO, 'utf8')).items.find(i => i.title === '示例等待').tier, 'side');
});

test('排期：预览不写文件，确认后改写下一步时间', async () => {
  const op = { op: 'schedule', ...ref('示例等待'), date: '12-10', time: '14:30' };
  const pre = await post('/api/todo/preview', op);
  assert.equal(pre.status, 200);
  assert.ok(pre.body.summary.includes('示例等待'));
  const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash });
  assert.equal(done.status, 200);
  assert.ok(readFileSync(TODO, 'utf8').includes('12-10 14:30'));
});

test('加入收件箱：第一次会建「收件箱」一节', async () => {
  const op = { op: 'add', title: '新灵感', body: '先列提纲' };
  const pre = await post('/api/todo/preview', op);
  const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash });
  assert.equal(done.status, 200);
  assert.equal(parseTodo(readFileSync(TODO, 'utf8')).items.find(i => i.title === '新灵感').tier, 'inbox');
});

test('预览之后文件被别人改过，确认会被拒绝', async () => {
  const op = { op: 'complete', ...ref('示例推送') };
  const pre = await post('/api/todo/preview', op);
  writeFileSync(TODO, readFileSync(TODO, 'utf8') + '\n<!-- 别人刚改的 -->\n');
  const res = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash, recordHash: pre.body.recordHash });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'STALE');
  assert.ok(readFileSync(TODO, 'utf8').includes('**示例推送（交给 Codex）**'));
});

test('写进灵感记录：第一次会建文件；预览不写，确认后只改灵感记录；被别处改过就拒绝；新的放最上面；只认真有的项目卡', async () => {
  const op = { op: 'note', title: '按精力排待办', body: '一段汇报', project: '示例项目甲', quote: '看到一个说法' };
  const pre = await post('/api/todo/preview', op);
  assert.equal(pre.status, 200);
  assert.equal(pre.body.summary, '把「按精力排待办」写进灵感记录');
  assert.equal(pre.body.file, 'archive/灵感记录.md');
  assert.equal(pre.body.recordDiff, null);
  assert.ok(pre.body.diff.some(d => d.type === '+' && d.text === '原话：「看到一个说法」 · [[projects/示例项目甲]]'));
  assert.ok(!existsSync(NOTE), '预览不写文件');
  const todoBefore = readFileSync(TODO, 'utf8');

  const done = await post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash });
  assert.equal(done.status, 200);
  assert.match(readFileSync(NOTE, 'utf8'), /^# 灵感记录\n\n.+\n\n## \d{4}-\d{2}-\d{2} 按精力排待办\n\n一段汇报\n\n原话：「看到一个说法」 · \[\[projects\/示例项目甲\]\]\n$/);
  assert.equal(readFileSync(TODO, 'utf8'), todoBefore, '不碰 TODO.md');

  const again = { op: 'note', title: '第二条', body: '再一段' };
  const pre2 = await post('/api/todo/preview', again);
  writeFileSync(NOTE, readFileSync(NOTE, 'utf8') + '\n别人刚改的\n');
  const stale = await post('/api/todo/apply', { ...again, baseHash: pre2.body.baseHash });
  assert.deepEqual([stale.status, stale.body.code], [409, 'STALE']);
  const pre3 = await post('/api/todo/preview', again);
  assert.equal((await post('/api/todo/apply', { ...again, baseHash: pre3.body.baseHash })).status, 200);
  const text = readFileSync(NOTE, 'utf8');
  assert.ok(text.indexOf('## ') < text.indexOf('第二条') && text.indexOf('第二条') < text.indexOf('按精力排待办'), '新的在上面');
  assert.ok(text.includes('别人刚改的'));

  for (const bad of [{ ...op, project: '没有这张卡' }, { ...op, body: '   ' }, { ...op, body: '长'.repeat(2001) }, { ...op, title: '' }, { ...op, quote: 5 }, { ...op, project: 5 }]) {
    assert.equal((await post('/api/todo/preview', bad)).status, 400, JSON.stringify(bad).slice(0, 80));
  }
});

test('同时来 20 个确认：只有一个写成，其余被指纹拒绝；不丢内容、不重复，也不留临时文件', async () => {
  const op = { op: 'add', title: '并发的一条', body: '' };
  const pre = await post('/api/todo/preview', op);
  const results = await Promise.all(Array.from({ length: 20 }, () => post('/api/todo/apply', { ...op, baseHash: pre.body.baseHash })));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(results.filter(r => r.status === 409).length, 19);
  assert.equal(readFileSync(TODO, 'utf8').split('**并发的一条**').length - 1, 1);
  assert.deepEqual(readdirSync(dir).filter(n => n.endsWith('.tmp')), []);
});

test('同时写进灵感记录：只有一个写成；两条不同的内容不会互相盖掉', async () => {
  const first = { op: 'note', title: '同时一', body: '甲' }, second = { op: 'note', title: '同时二', body: '乙' };
  const [a, b] = await Promise.all([post('/api/todo/preview', first), post('/api/todo/preview', second)]);
  const results = await Promise.all([
    post('/api/todo/apply', { ...first, baseHash: a.body.baseHash }),
    post('/api/todo/apply', { ...second, baseHash: b.body.baseHash }),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const text = readFileSync(NOTE, 'utf8');
  assert.equal(results[0].status === 200, text.includes('同时一'));
  assert.equal(results[1].status === 200, text.includes('同时二'));
});

test('带上灵感编号：写好后服务端顺手删掉这条灵感，不靠浏览器第二步；预览不删，被拒绝也不删', async () => {
  const ideas = () => JSON.parse(readFileSync(path.join(dir, '.local', 'ideas.json'), 'utf8'));
  const idea = (await post('/api/ideas', { text: '要写进记录的灵感' })).body;
  const note = { op: 'note', title: '写记录', body: '汇报', quote: '要写进记录的灵感', ideaId: idea.id };
  const pre = await post('/api/todo/preview', note);
  assert.equal(pre.status, 200);
  assert.ok(ideas().some(i => i.id === idea.id), '预览不删');
  const stale = await post('/api/todo/apply', { ...note, baseHash: '0'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.ok(ideas().some(i => i.id === idea.id), '被拒绝不删');
  const done = await post('/api/todo/apply', { ...note, baseHash: pre.body.baseHash });
  assert.equal(done.status, 200);
  assert.equal(done.body.ideaLeft, undefined);
  assert.ok(!ideas().some(i => i.id === idea.id), '写好就删');

  const other = (await post('/api/ideas', { text: '要加入待办的灵感' })).body;
  const add = { op: 'add', title: '灵感变待办', body: '', ideaId: other.id };
  const preAdd = await post('/api/todo/preview', add);
  assert.equal((await post('/api/todo/apply', { ...add, baseHash: preAdd.body.baseHash })).status, 200);
  assert.ok(!ideas().some(i => i.id === other.id));
  assert.ok(readFileSync(TODO, 'utf8').includes('**灵感变待办**'));

  const autoLog = JSON.parse(readFileSync(path.join(dir, '.local', 'idea-auto.json'), 'utf8')).log ?? [];
  assert.ok(autoLog.some(e => e.text === '要写进记录的灵感' && e.action === 'noted' && e.by === 'mac'));
  assert.ok(autoLog.some(e => e.text === '要加入待办的灵感' && e.action === 'added' && e.by === 'mac'));

  // 这条灵感已经不在了也算成功：要写的已经写好了
  const gone = { op: 'add', title: '灵感已经没了', body: '', ideaId: 'no-such-idea' };
  const preGone = await post('/api/todo/preview', gone);
  assert.equal((await post('/api/todo/apply', { ...gone, baseHash: preGone.body.baseHash })).status, 200);

  assert.equal((await post('/api/todo/preview', { op: 'add', title: 'x', ideaId: '../../etc/passwd' })).status, 400);
  assert.equal((await post('/api/todo/preview', { op: 'complete', ...ref('跨行的事'), ideaId: other.id })).status, 400);
});

test('多余字段、乱写的操作、外站来源、不是 JSON 都被拒绝', async () => {
  assert.equal((await post('/api/todo/preview', { op: 'complete', ...ref('跨行的事'), path: '/etc/passwd' })).status, 400);
  assert.equal((await post('/api/todo/preview', { op: 'delete-all' })).status, 400);
  assert.equal((await post('/api/todo/preview', { op: 'move', ...ref('跨行的事'), toTier: 'inbox' })).status, 400);
  assert.equal((await post('/api/todo/preview', { op: 'complete', ...ref('跨行的事') }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/todo/preview`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
});

test('初始化空白 TODO.md：已有文件拒绝，没有时先预览再创建', async () => {
  const already = await post('/api/todo/preview', { op: 'init' });
  assert.equal(already.status, 409);

  const saved = readFileSync(TODO, 'utf8');
  rmSync(TODO);
  try {
    const pre = await post('/api/todo/preview', { op: 'init' });
    assert.equal(pre.status, 200);
    assert.ok(!existsSync(TODO), '预览不新建文件');
    const done = await post('/api/todo/apply', { op: 'init', baseHash: pre.body.baseHash });
    assert.equal(done.status, 200);
    assert.ok(readFileSync(TODO, 'utf8').includes('## 主线'));
  } finally {
    writeFileSync(TODO, saved);
  }
});
