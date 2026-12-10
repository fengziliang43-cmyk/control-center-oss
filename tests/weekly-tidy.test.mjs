// 每周整理脚本整条跑一遍：临时目录里的假 vault、假 agy（不花额度）、假引擎状态，不碰真实 vault 和引擎。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseTodo } from '../server/lib/todo.mjs';
import { writeScenario } from './fixtures/local-fixture.mjs';

const NOW = '2026-11-15T20:00:00+08:00';
const MD = `# 行动看板

## 主线
- [ ] **主线一**：下一步：11-20 交材料。

## 收件箱

中控台加进来、还没整理归位的新事。

- [ ] **想法甲**：一个新点子。
- [ ] **想法乙**：挂了卡的点子。[[projects/大卡]]

## 冻结
- **冻结一**：暂停。
`;
const historyLines = Array.from({ length: 30 }, (_, k) => `- 第 ${k + 1} 步：` + '流水'.repeat(30));
const historyBlock = '## 历史\n\n' + historyLines.join('\n');
const bigCard = '# 大卡\n\n## 现状\n\n- 正在做。' + '现状'.repeat(5000) + '\n\n' + historyBlock + '\n\n## 下一步\n\n- 写完。\n';
const idea = parseTodo(MD).items.find(i => i.title === '想法甲');
const OUT = {
  inbox: [{ line: idea.line, raw: idea.raw, action: 'move', toTier: 'frozen', why: '先冻结' }],
  history: [{ card: 'projects/大卡', start: '## 历史', end: historyLines.at(-1), why: '旧过程已经做完' }],
  missing: [],
};
const FAKE_AGY = `#!${process.execPath}
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1];
const lines = prompt.split('\\n');
const out = lines[lines.findIndex(line => line.includes('写成 JSON 存到这个文件')) + 1];
writeFileSync(out, process.env.FAKE_WEEKLY_OUT);
if (process.env.FAKE_WEEKLY_TOUCH) appendFileSync(path.join(process.env.CC_VAULT, process.env.FAKE_WEEKLY_TOUCH), '\\n越界追加。\\n');
// 装成「agy 跑着时中控台服务自己写了 TODO.md」（用户在飞书上点卡片加了一条）：走中控台写 vault 的同一个函数，会记账
if (process.env.FAKE_WEEKLY_SELF) {
  const { writeVault } = await import(process.env.FAKE_WEEKLY_SELF);
  const { readFileSync } = await import('node:fs');
  const todo = path.join(process.env.CC_VAULT, 'TODO.md'), before = readFileSync(todo, 'utf8');
  await writeVault(todo, before + '- [ ] **飞书加的**：用户在飞书上点卡片加的。\\n', { expect: before });
}
appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ model: args[args.indexOf('--model') + 1], cwd: process.cwd() }) + '\\n');
console.log(JSON.stringify({ conversation_id: 'c1', status: 'SUCCESS', response: '清单写好了', usage: {} }));
`;

function setup(t) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cc-weekly-tidy-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const engine = mkdtempSync(path.join(os.tmpdir(), 'cc-weekly-engine-'));
  t.after(() => rmSync(engine, { recursive: true, force: true }));
  const { stateFile } = writeScenario(engine, Date.parse(NOW));
  const vault = path.join(tmp, 'vault');
  const local = path.join(tmp, 'local');
  mkdirSync(path.join(vault, 'projects'), { recursive: true });
  mkdirSync(path.join(vault, 'archive'), { recursive: true });
  mkdirSync(local);
  const todo = path.join(vault, 'TODO.md');
  const card = path.join(vault, 'projects', '大卡.md');
  writeFileSync(todo, MD);
  writeFileSync(card, bigCard);
  writeFileSync(path.join(vault, 'archive', '行动记录.md'), '# 行动记录\n\n- 2026-11-14：完成假任务。\n');
  const agy = path.join(tmp, 'fake-agy.mjs');
  writeFileSync(agy, FAKE_AGY);
  chmodSync(agy, 0o755);
  return {
    tmp, vault, local, todo, card, agy, stateFile,
    log: path.join(tmp, 'agy-calls.log'), context: path.join(tmp, 'context.json'),
    state: path.join(local, 'weekly', 'state.json'), backup: path.join(local, 'weekly', 'backup'),
  };
}

function run(s, context = { events: [{ type: 'schedule.tick' }] }, extra = {}) {
  writeFileSync(s.context, JSON.stringify(context));
  const r = spawnSync(process.execPath, ['scripts/weekly-tidy.mjs'], {
    env: {
      ...process.env, HOME: s.tmp, CC_VAULT: s.vault, CC_TODO: s.todo, CC_LOCAL: s.local,
      CC_NOW: NOW, CC_AGY_BIN: s.agy, CC_AUTOLOOP_STATE_FIXTURE: s.stateFile,
      CC_FEISHU: '0', CC_AUTOLOOP: '0', AGENT_AUTOLOOP_CONTEXT: s.context,
      FAKE_WEEKLY_OUT: JSON.stringify(OUT), FAKE_AGY_LOG: s.log, FAKE_WEEKLY_TOUCH: '', ...extra,
    },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const block = r.stdout.match(/```agent-autoloop\n([\s\S]*?)\n```/);
  return { first: r.stdout.split('\n')[0], body: block ? JSON.parse(block[1]) : {}, out: r.stdout };
}

const stateOf = s => JSON.parse(readFileSync(s.state, 'utf8'));
const callsOf = s => existsSync(s.log) ? readFileSync(s.log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const answer = (id, choice = 0) => ({ answers: [{ card: 7, choice, about: JSON.stringify({ id }) }] });
const pendingOf = (s, type) => Object.values(stateOf(s).pending).find(a => a.type === type);

test('定时一轮：发周报和两条建议，备份清掉，vault 原文不变', t => {
  const s = setup(t);
  assert.ok(bigCard.length > 10000);
  assert.ok(historyBlock.length <= bigCard.length * 0.7);
  const r = run(s);
  assert.equal(r.first, '做完了：周报 + 2 条整理建议');
  assert.equal(r.body.notice[0].title, '每周整理：11-15 周报');
  assert.equal(r.body.notice[0].fyi, true);
  assert.ok(r.body.notice[0].text.includes('这次整理建议 2 条'));
  assert.equal(r.body.ask.length, 2);
  assert.ok(r.body.ask.every(a => a.key.startsWith('weekly-')));
  const state = stateOf(s);
  assert.equal(Object.keys(state.pending).length, 2);
  assert.match(state.lastFingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(readdirSync(s.backup), []);
  assert.deepEqual(callsOf(s).map(c => c.model), ['gemini-4-hydrogen-xhigh']);
  assert.notEqual(callsOf(s)[0].cwd, s.vault);
  assert.equal(readFileSync(s.todo, 'utf8'), MD);
  assert.equal(readFileSync(s.card, 'utf8'), bigCard);
});

test('越界：停发建议，单发变动提醒并保留备份', t => {
  const s = setup(t);
  const r = run(s, undefined, { FAKE_WEEKLY_TOUCH: 'TODO.md' });
  assert.ok(r.first.startsWith('做完了：周报；vault 里有 1 个文件变了'));
  assert.equal(r.body.notice.length, 2);
  assert.equal(r.body.notice[1].title, '每周整理：vault 里有文件变了');
  assert.ok(r.body.notice[1].text.includes('TODO.md'));
  assert.ok(r.body.notice[1].text.includes('.local/weekly/backup/'));
  assert.deepEqual(r.body.ask, []);
  const backups = readdirSync(s.backup);
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(path.join(s.backup, backups[0], 'TODO.md'), 'utf8'), MD);
  assert.equal(readFileSync(path.join(s.backup, backups[0], 'projects', '大卡.md'), 'utf8'), bigCard);
  assert.equal(stateOf(s).lastFingerprint, null);
  assert.equal(readFileSync(s.todo, 'utf8'), MD + '\n越界追加。\n');
});

test('agy 跑着时中控台自己写了 TODO.md（用户在飞书上点了卡片）：记账核对得上，不算越界，照常发建议', t => {
  const s = setup(t);
  const r = run(s, undefined, { FAKE_WEEKLY_SELF: pathToFileURL(path.resolve('server/lib/vault-journal.mjs')).href });
  assert.equal(r.first, '做完了：周报 + 2 条整理建议');
  assert.equal(r.body.notice.length, 1);
  assert.match(r.body.notice[0].text, /中控台自己改了 TODO\.md/);
  assert.equal(r.body.ask.length, 2);
  // 中控台写完之后又被别的程序改了：接不上，照旧算越界
  const s2 = setup(t);
  const r2 = run(s2, undefined, { FAKE_WEEKLY_SELF: pathToFileURL(path.resolve('server/lib/vault-journal.mjs')).href, FAKE_WEEKLY_TOUCH: 'TODO.md' });
  assert.ok(r2.first.startsWith('做完了：周报；vault 里有 1 个文件变了'));
});

test('同意挪小节：把想法甲挪到冻结并清掉待批记录', t => {
  const s = setup(t);
  run(s);
  const { id } = pendingOf(s, 'move');
  const r = run(s, answer(id));
  assert.equal(r.first, '做完了：已改：把「想法甲」挪到「冻结」');
  const todo = readFileSync(s.todo, 'utf8');
  assert.equal(parseTodo(todo).items.find(i => i.title === '想法甲').tier, 'frozen');
  assert.ok(todo.indexOf('**想法甲**') > todo.indexOf('## 冻结'));
  assert.equal(stateOf(s).pending[id], undefined);
});

test('同意挪历史段落：原样挪进历史页，原处留链接', t => {
  const s = setup(t);
  run(s);
  const { id } = pendingOf(s, 'history');
  const r = run(s, answer(id));
  assert.ok(r.first.startsWith('做完了：已改：把《大卡》'));
  const card = readFileSync(s.card, 'utf8');
  assert.ok(!card.includes(historyLines[0]));
  assert.ok(card.includes('已原样挪到 [[archive/project-history/大卡|历史页]]'));
  const history = readFileSync(path.join(s.vault, 'archive', 'project-history', '大卡.md'), 'utf8');
  assert.ok(history.endsWith(historyBlock + '\n'));
  assert.equal(stateOf(s).pending[id], undefined);
});

test('不改：记下拒绝时间，指纹变了再判也不重复提', t => {
  const s = setup(t);
  run(s);
  const { id } = pendingOf(s, 'move');
  const r = run(s, answer(id, 1));
  assert.equal(r.first, '做完了：记下不改：想法甲');
  assert.equal(stateOf(s).declined[id], new Date(NOW).toISOString());
  assert.equal(stateOf(s).pending[id], undefined);
  assert.equal(readFileSync(s.todo, 'utf8'), MD);
  appendFileSync(s.todo, '\n');
  const next = run(s);
  assert.equal(next.body.ask.length, 1);
  assert.ok(next.body.ask[0].title.includes('项目卡《大卡》瘦身'));
  assert.equal(JSON.parse(next.body.ask[0].about).id, pendingOf(s, 'history').id);
  assert.equal(callsOf(s).length, 2);
});

test('被改过：拒绝旧建议，保留改字后的看板', t => {
  const s = setup(t);
  run(s);
  const { id } = pendingOf(s, 'move');
  const changed = MD.replace('一个新点子', '一个旧点子');
  writeFileSync(s.todo, changed);
  const r = run(s, answer(id));
  assert.equal(r.first, '做完了：没改：刚被改过，这条没动（想法甲）');
  assert.equal(readFileSync(s.todo, 'utf8'), changed);
  assert.equal(stateOf(s).pending[id], undefined);
});

test('没事可判：没有收件箱条目和长卡时不叫 agy', t => {
  const s = setup(t);
  writeFileSync(s.todo, '## 主线\n- [ ] **主线一**：下一步：之后再说。\n\n## 收件箱\n\n中控台加进来、还没整理归位的新事。\n');
  writeFileSync(s.card, '# 大卡\n\n## 现状\n- 正在做。\n');
  const r = run(s);
  assert.equal(callsOf(s).length, 0);
  assert.equal(r.body.notice[0].text.split('\n').at(-1), '这次没有整理建议。');
});

test('跟上次一样：第二轮不再叫 agy，周报说明原因', t => {
  const s = setup(t);
  run(s);
  const r = run(s);
  assert.equal(callsOf(s).length, 1);
  assert.ok(r.body.notice[0].text.includes('看板和要看的项目卡跟上次一样，没再叫 agy'));
});

test('看板读不到：只打印没跑成的一行，退出码为零', t => {
  const s = setup(t);
  const r = run(s, undefined, { CC_TODO: path.join(s.vault, '不存在.md') });
  assert.ok(r.first.startsWith('没跑成：读不到看板（'));
  assert.deepEqual(r.out.trimEnd().split('\n'), [r.first]);
  assert.equal(callsOf(s).length, 0);
});
