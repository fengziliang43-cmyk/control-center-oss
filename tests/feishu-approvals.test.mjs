// 飞书上批灵感和待办：假飞书 + 假 DeepSeek + 真服务，走一遍手机上会发生的事。
// 重点是不该生效的都不生效：陌生人、别的会话、伪造、过期、重复点、Mac 上已经处理过、文件被改过、处理到一半断电。
// 全是假数据，TODO.md 用临时目录里的副本。端口 14892。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeFeishu } from './fixtures/fake-feishu.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14892;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-approvals-'));
const LOCAL = path.join(dir, '.local');
const TODO = path.join(dir, 'TODO.md');
const RECORD = path.join(dir, 'archive', '行动记录.md');
const NOTE = path.join(dir, 'archive', '灵感记录.md');
const APPROVALS = path.join(LOCAL, 'approvals.json');
const IDEAS = path.join(LOCAL, 'ideas.json');
const APP = { id: 'cli_test_app', secret: 'test-secret-value' };
const OWNER = 'ou_owner', CHAT = 'oc_chat';
const feishu = createFakeFeishu({ app: APP, owner: OWNER, chat: CHAT });

// 按灵感原文决定假 DeepSeek 怎么回
const ask = (o = {}) => ({ kind: 'todo', title: '某件事', body: '', reason: '要做的事', project: '', report: '', decide: 'ask', ask_why: '要你定', ...o });
const REPLIES = {
  '要不要把量化转实盘': ask({ title: '量化转实盘', body: '先算清风险', project: '示例项目甲', ask_why: '涉及真钱，要你定' }),
  '想到一个说法': ask({ kind: 'note', title: '一个说法', report: '一段汇报', ask_why: '要不要留着' }),
  '留着的灵感': ask({ title: '留着的事' }),
  '要删的灵感': ask({ kind: 'note', title: '要删的事', report: '要删的汇报' }),
  'Mac 上记的密码是多少': ask({ title: 'Mac 上的事', ask_why: '提到了密码' }),
  '在 Mac 上追问过的灵感': ask({ title: '追问前的建议' }),
  '发两次卡片的灵感': ask({ title: '发两次的事' }),
  '陌生人来点的灵感': ask({ title: '陌生人的事' }),
};
let fake, server;

const ideas = () => JSON.parse(readFileSync(IDEAS, 'utf8'));
const todo = () => readFileSync(TODO, 'utf8');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(check, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await check();
    if (v) return v;
    await pause(40);
  }
  throw new Error(`等不到：${what}`);
}
const blocks = c => c.body.elements.filter(e => e.tag === 'interactive_container');
const words = c => JSON.stringify(c);
let msgNo = 0;
const say = text => {
  const id = `om_say_${++msgNo}`;
  feishu.push(feishu.event(id, { text }));
  return id;
};
const cardWith = (text, from = 0) => waitFor(() => {
  const card = feishu.pushed.slice(from).find(p => words(p.card).includes(text));
  if (!card) return null;
  const todoSession = blocks(card.card).flatMap(block => block.behaviors ?? []).find(b => b.value?.cc === 'todo');
  if (!todoSession) return card;
  // 假飞书记录收到卡片时，服务可能还在等发送回应，尚未保存消息 ID。
  const bound = JSON.parse(readFileSync(APPROVALS, 'utf8')).some(
    item => item.id === todoSession.value.id && item.messageId === card.messageId,
  );
  return bound ? card : null;
}, `带「${text}」的卡片`);
async function clickValue(value, messageId, over = {}) {
  const id = feishu.push(feishu.clickEvent({ value, messageId, ...over }));
  return feishu.ackBody(await waitFor(() => feishu.acksFor(id)[0], '点击的回执'));
}
function buttonOf(card, label) {
  const b = blocks(card).find(x => x.elements[0].text.content.startsWith(label));
  assert.ok(b, `卡片上没有「${label}」`);
  return b.behaviors[0].value;
}
const click = (msg, label, over) => clickValue(buttonOf(msg.card, label), msg.messageId, over);

before(async () => {
  fake = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const text = JSON.parse(raw).messages.at(-1).content.replace(/^灵感原文：/, '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(REPLIES[text] ?? ask()) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  await feishu.listen();

  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), TODO);
  mkdirSync(path.dirname(RECORD));
  writeFileSync(RECORD, '# 行动记录\n\n- 2026-09-05：旧的一条。\n');
  mkdirSync(path.join(dir, 'projects'));
  writeFileSync(path.join(dir, 'projects', '示例项目甲.md'), 'x');
  mkdirSync(LOCAL);
  writeFileSync(path.join(LOCAL, 'feishu.json'), JSON.stringify({ owner: OWNER, chatId: CHAT, lastTime: Date.now(), seen: [] }));
  // 上次的状态：处理到一半断电的、早就过期的；还有早先留下的「等你定」
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const stale = id => ({ id, kind: 'idea', ideaId: 'seed-idea', title: '旧卡片的事', choices: ['add', 'keep', 'drop'], plan: { add: { title: '不该写进去的事', body: '' }, note: null, suggestionAt: 'x' }, state: 'pending', messageId: 'om_old', createdAt: new Date().toISOString() });
  writeFileSync(APPROVALS, JSON.stringify([
    { ...stale('ap-running'), state: 'running', choice: 'add' },
    { ...stale('ap-old'), createdAt: old },
  ]));
  writeFileSync(IDEAS, JSON.stringify([
    { id: 'seed-idea', text: '早先记的灵感', createdAt: old, source: 'feishu', status: 'pending', suggestion: { kind: 'todo', title: '早先的事', body: '', reason: '', project: '', report: '', at: 'x' }, auto: { state: 'ask', askWhy: '早先要你定的', at: old } },
  ]));
  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(PORT), CC_LOCAL: LOCAL, CC_TODO: TODO, CC_VAULT: dir, CC_APPLE: path.join(dir, 'apple'), CC_AUTOLOOP: '0',
      CC_DEEPSEEK_BASE: `http://127.0.0.1:${fake.address().port}`, CC_DEEPSEEK_KEY: 'test-key',
      CC_FEISHU_BASE: feishu.url, CC_FEISHU_APP_ID: APP.id, CC_FEISHU_APP_SECRET: APP.secret,
    },
    stdio: 'ignore',
  });
  await waitFor(() => feishu.connected, '连上假飞书', 10_000);
  await waitFor(() => fetch(`${base}/api/feishu/status`).then(r => r.json()).then(s => s.connected, () => false), '状态是连上了');
});

after(() => {
  server?.kill();
  feishu.close();
  fake?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('飞书上记的灵感判成等你定：推一张卡片；点「加入待办」写进收件箱、灵感删掉、卡片改成结果；再点一次不会多写', async () => {
  const before = todo();
  say('要不要把量化转实盘');
  const msg = await cardWith('量化转实盘');
  assert.deepEqual([msg.receiveId, msg.idType, msg.msgType], [CHAT, 'chat_id', 'interactive']);
  for (const shown of ['要不要把量化转实盘', '涉及真钱，要你定', '先算清风险']) assert.ok(words(msg.card).includes(shown), shown);
  assert.equal(todo(), before, '点之前不写');
  assert.ok(ideas().some(i => i.text === '要不要把量化转实盘'));

  const { code, result } = await click(msg, '加入待办');
  assert.equal(code, 200);
  assert.equal(result.toast.type, 'success');
  assert.equal(blocks(result.card.data).length, 0, '办完没有按钮');
  assert.match(words(result.card.data), /已加入待办/);
  assert.ok(todo().includes('- [ ] **量化转实盘**：先算清风险 [[projects/示例项目甲]]'));
  assert.ok(!ideas().some(i => i.text === '要不要把量化转实盘'));

  const again = await click(msg, '加入待办');
  assert.match(again.result.toast.content, /处理过/);
  assert.match(words(again.result.card.data), /已加入待办/, '重推和连点得到同一个结果');
  assert.equal(todo().split('**量化转实盘**').length - 1, 1, '只写一次');
  const other = await click(msg, '删掉');
  assert.match(other.result.toast.content, /处理过/);
});

test('建议写汇报的：点「写进灵感记录」写进 vault，不碰 TODO.md', async () => {
  const before = todo();
  say('想到一个说法');
  const msg = await cardWith('一段汇报');
  const { result } = await click(msg, '写进灵感记录');
  assert.equal(result.toast.type, 'success');
  assert.match(readFileSync(NOTE, 'utf8'), /## \d{4}-\d{2}-\d{2} 一个说法\n\n一段汇报\n\n原话：「想到一个说法」/);
  assert.equal(todo(), before);
  assert.ok(!ideas().some(i => i.text === '想到一个说法'));
});

test('「留着」：灵感还在、还是等你定，卡片结束；「删掉」：进自动处理记录，能放回', async () => {
  say('留着的灵感');
  const kept = await cardWith('留着的事');
  const r1 = await click(kept, '留着');
  assert.match(words(r1.result.card.data), /留着了/);
  const idea = ideas().find(i => i.text === '留着的灵感');
  assert.equal(idea.auto.state, 'ask');

  say('要删的灵感');
  const del = await cardWith('要删的事');
  const r2 = await click(del, '删掉');
  assert.match(words(r2.result.card.data), /删掉了/);
  assert.ok(!ideas().some(i => i.text === '要删的灵感'));
  const overview = await fetch(`${base}/api/overview`).then(r => r.json());
  const rec = overview.autoSort.recent.find(x => x.text === '要删的灵感');
  assert.deepEqual([rec.action, rec.report], ['dropped', '要删的汇报']);
  const back = await fetch(`${base}/api/ideas/auto/${rec.logId}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(back.status, 200);
  assert.ok(ideas().some(i => i.text === '要删的灵感'));
});

test('Mac 上记的灵感判成等你定：原话不发到飞书；发「灵感」只报条数', async () => {
  const from = feishu.pushed.length;
  const created = await fetch(`${base}/api/ideas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Mac 上记的密码是多少' }) }).then(r => r.json());
  await waitFor(() => ideas().find(i => i.id === created.id && i.auto?.state === 'ask'), '分拣完');
  await pause(300);
  assert.ok(!feishu.pushed.slice(from).some(p => words(p.card).includes('密码')), '不发卡片');

  const id = say('灵感');
  await waitFor(() => feishu.replies.find(r => r.messageId === id), '「灵感」的回复');
  const reply = feishu.replies.find(r => r.messageId === id).text;
  assert.match(reply, /Mac 上记的还有 \d+ 条/);
  assert.ok(!reply.includes('密码'));
  assert.ok(!feishu.pushed.slice(from).some(p => words(p.card).includes('密码')), '发「灵感」也不发原话');
});

test('发「灵感」：把早先留下的等你定再发一遍；新卡片能用，同一条的旧卡片作废', async () => {
  const from = feishu.pushed.length;
  say('灵感');
  const first = await cardWith('早先的事', from);
  const from2 = feishu.pushed.length;
  say('灵感');
  const second = await cardWith('早先的事', from2);
  assert.notEqual(first.messageId, second.messageId);
  const stale = await click(first, '留着');
  assert.equal(stale.result.toast.type, 'warning');
  const fresh = await click(second, '留着');
  assert.match(words(fresh.result.card.data), /留着了/);
});

test('建议在 Mac 上被追问改过、或者灵感已经处理掉：旧卡片不生效，不写 TODO.md', async () => {
  const before = todo();
  say('在 Mac 上追问过的灵感');
  const msg = await cardWith('追问前的建议');
  const list = ideas();
  list.find(i => i.text === '在 Mac 上追问过的灵感').suggestion.at = '2099-01-01T00:00:00.000Z';
  writeFileSync(IDEAS, JSON.stringify(list));
  const { result } = await click(msg, '加入待办');
  assert.match(words(result.card.data), /Mac 上处理或改过/);
  assert.equal(todo(), before);
  assert.ok(ideas().some(i => i.text === '在 Mac 上追问过的灵感'), '灵感还在');

  say('发两次卡片的灵感');
  const msg2 = await cardWith('发两次的事');
  const idea = ideas().find(i => i.text === '发两次卡片的灵感');
  const removed = await fetch(`${base}/api/ideas/${idea.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
  assert.equal(removed.status, 200);
  const gone = await click(msg2, '加入待办');
  assert.match(words(gone.result.card.data), /Mac 上处理或改过/);
  assert.equal(todo(), before);
});

test('不算数的点击：陌生人、别的会话、别的消息、伪造的编号、过期的、断电时处理到一半的，都不写', async () => {
  const before = todo();
  say('陌生人来点的灵感');
  const msg = await cardWith('陌生人的事');
  const value = buttonOf(msg.card, '加入待办');

  const stranger = await clickValue(value, msg.messageId, { openId: 'ou_other' });
  assert.equal(stranger.result.toast.type, 'error');
  assert.equal(stranger.result.card, undefined);
  const group = await clickValue(value, msg.messageId, { chatId: 'oc_group' });
  assert.equal(group.result.toast.type, 'error');
  const wrongMsg = await clickValue(value, 'om_another');
  assert.equal(wrongMsg.result.toast.type, 'warning');
  const forged = await clickValue({ cc: 'idea', id: 'no-such-id', c: 'add' }, msg.messageId);
  assert.equal(forged.result.toast.type, 'warning');
  const badChoice = await clickValue({ ...value, c: 'rm -rf' }, msg.messageId);
  assert.equal(badChoice.result.toast.type, 'warning');
  const note = await clickValue({ ...value, c: 'note' }, msg.messageId);
  assert.equal(note.result.toast.type, 'warning', '这张卡片没有的选项不算');

  for (const value2 of [{ cc: 'sentinel', action: 'stop', id: 'resume-site' }, { cc: 'storage', action: 'trash' }, { cc: 'quant' }, { path: '/etc/passwd' }]) {
    const r = await clickValue(value2, msg.messageId);
    assert.equal(r.result.toast.type, 'warning', JSON.stringify(value2));
  }
  assert.equal(todo(), before);
  assert.ok(ideas().some(i => i.text === '陌生人来点的灵感'), '灵感还在，主人还能点');

  const old = await clickValue({ cc: 'idea', id: 'ap-old', c: 'add' }, 'om_old');
  assert.match(old.result.toast.content, /过期/);
  const half = await clickValue({ cc: 'idea', id: 'ap-running', c: 'add' }, 'om_old');
  assert.match(half.result.toast.content, /断了/);
  assert.equal(todo(), before);
  assert.ok(!todo().includes('不该写进去的事'));

  const ok = await click(msg, '加入待办');
  assert.equal(ok.result.toast.type, 'success', '前面那些都没把卡片弄坏');
  assert.equal(statSync(APPROVALS).mode & 0o777, 0o600);
  const stored = readFileSync(APPROVALS, 'utf8');
  assert.ok(!stored.includes(APP.secret));
});

test('发「待办」：回一张卡片，只带标题、时间、下一步；飞书发不出卡片时退回文字', async () => {
  const from = feishu.pushed.length;
  say('待办');
  const msg = await cardWith('示例头像', from);
  const text = words(msg.card);
  for (const hidden of ['示例冻结一', '示例等待', '已勾选的事', '其余背景见']) assert.ok(!text.includes(hidden), hidden);

  feishu.failPush = true;
  const id = say('待办');
  const reply = await waitFor(() => feishu.replies.find(r => r.messageId === id), '退回文字');
  feishu.failPush = false;
  assert.match(reply.text, /示例头像/);
});

test('改待办：点一条 → 选勾掉 → 看要改什么（这时还没写）→ 确认才写；行动记录记一行；重推不会多改', async () => {
  const from = feishu.pushed.length;
  say('待办');
  const msg = await cardWith('示例头像', from);
  const before = todo();
  const open = await click(msg, '示例头像');
  assert.ok(words(open.result.card.data).includes('做完了，勾掉'));
  assert.equal(open.result.toast, undefined);
  const pick = await clickValue(buttonOf(open.result.card.data, '做完了'), msg.messageId);
  assert.match(words(pick.result.card.data), /移出看板/);
  assert.equal(todo(), before, '看改动时还没写');

  const confirm = buttonOf(pick.result.card.data, '确认');
  const done = await clickValue(confirm, msg.messageId);
  assert.equal(done.result.toast.type, 'success');
  assert.ok(!todo().includes('**示例头像**'));
  assert.match(readFileSync(RECORD, 'utf8'), /在中控台勾掉「示例头像」/);
  assert.ok(!words(done.result.card.data).includes('示例头像'), '回到新的列表，这一条没了');
  assert.ok(words(done.result.card.data).includes('示例主线 A'));

  const after = todo();
  const again = await clickValue(confirm, msg.messageId);
  assert.notEqual(again.result.toast.type, 'success');
  assert.equal(todo(), after, '重推不会多改');
  assert.equal(readFileSync(RECORD, 'utf8').split('勾掉「示例头像」').length - 1, 1);
});

test('改待办：挪到别的小节；算了就不改；这一条被别处改过就拒绝，不写', async () => {
  const from = feishu.pushed.length;
  say('待办');
  const msg = await cardWith('示例主线 B', from);
  const open = await click(msg, '示例主线 B');

  const pick = await clickValue(buttonOf(open.result.card.data, '挪到不用盯'), msg.messageId);
  assert.match(words(pick.result.card.data), /从「主线」挪到「不用盯」/);
  const before = todo();
  const cancel = await clickValue(buttonOf(pick.result.card.data, '算了'), msg.messageId);
  assert.ok(words(cancel.result.card.data).includes('做完了，勾掉'));
  assert.equal(todo(), before);

  const done = await clickValue(buttonOf(pick.result.card.data, '确认'), msg.messageId);
  assert.equal(done.result.toast.type, 'success');
  const lines = todo().split('\n');
  const at = lines.findIndex(l => l.includes('**示例主线 B**'));
  assert.ok(at > lines.indexOf('## 不用盯'), '挪到了不用盯');
  // 用户随后在 Mac 上又挪回了主线：旧卡片上的这个确认再点一次（或飞书重发了点击），不再挪
  writeFileSync(TODO, before);
  const replay = await clickValue(buttonOf(pick.result.card.data, '确认'), msg.messageId);
  assert.equal(replay.result.toast.type, 'info');
  assert.equal(todo(), before, '旧确认不再生效');

  const from2 = feishu.pushed.length;
  say('待办');
  const msg2 = await cardWith('示例主线 A', from2);
  const open2 = await click(msg2, '示例主线 A');
  const pick2 = await clickValue(buttonOf(open2.result.card.data, '做完了'), msg2.messageId);
  writeFileSync(TODO, todo().replace('**示例主线 A**', '**示例主线 A（别人刚改过）**'));
  const changed = todo();
  const stale = await clickValue(buttonOf(pick2.result.card.data, '确认'), msg2.messageId);
  assert.equal(stale.result.toast.type, 'warning');
  assert.match(stale.result.toast.content, /改过/);
  assert.equal(todo(), changed);

  const list = await clickValue({ cc: 'todo', id: 'no-such-list', i: 0 }, msg2.messageId);
  assert.equal(list.result.toast.type, 'warning');
  const badIndex = await clickValue({ ...buttonOf(msg2.card, '示例推送'), i: 999 }, msg2.messageId);
  assert.equal(badIndex.result.toast.type, 'warning');
  const badAction = await clickValue({ ...buttonOf(msg2.card, '示例推送'), a: 'rm', ok: 1 }, msg2.messageId);
  assert.equal(badAction.result.toast.type, 'warning');
  assert.equal(todo(), changed);
});

test('飞书敏感灵感被前置守卫拦下（没有 suggestion）：发「灵感」如实提示留在 Mac 收件箱，不误报处理完了', async () => {
  const fromIdeas = ideas();
  say('查看账号密码怎么保存');
  await waitFor(() => ideas().find(i => i.source === 'feishu' && i.text === '查看账号密码怎么保存' && i.auto?.state === 'ask' && !i.suggestion), '敏感灵感被前置拦截');

  const remaining = ideas().filter(i => !(i.source === 'feishu' && i.suggestion));
  writeFileSync(IDEAS, JSON.stringify(remaining));
  try {
    const id = say('灵感');
    const reply = await waitFor(() => feishu.replies.find(r => r.messageId === id), '「灵感」的回复');
    assert.match(reply.text, /涉及敏感内容未发给 DeepSeek，留在 Mac 收件箱等你定/);
    assert.doesNotMatch(reply.text, /飞书上记的灵感都处理完了/);
  } finally {
    writeFileSync(IDEAS, JSON.stringify(fromIdeas));
  }
});
