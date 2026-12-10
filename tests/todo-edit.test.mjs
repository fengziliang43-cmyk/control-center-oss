// 改 TODO.md 的规格。示例文件是假数据，结构照着真实的行动看板写。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTodo, buildView } from '../server/lib/todo.mjs';
import { removeItem, moveItem, addItem, scheduleItem, recordCompletion, recordIdea, IDEA_RECORD_HEAD, diffLines, EditError } from '../server/lib/todo-edit.mjs';

const md = readFileSync(fileURLToPath(new URL('./fixtures/todo-sample.md', import.meta.url)), 'utf8');
const item = (text, title) => parseTodo(text).items.find(i => i.title === title);
const ref = (text, title) => {
  const i = item(text, title);
  return { line: i.line, raw: i.raw };
};
const linesOf = text => text.split('\n');
const isEdit = code => err => err instanceof EditError && err.code === code;

const AVATAR = '- [ ] **示例头像**：把 10-09 定稿的头像换到两个账号上；出镜图以后再做。[[projects/示例头像]]';

test('removeItem 删掉条目和它的续行，别的行不动', () => {
  const out = removeItem(md, ref(md, '示例头像'));
  assert.equal(out.removed, AVATAR);
  assert.equal(linesOf(out.md).length, linesOf(md).length - 1);
  assert.equal(item(out.md, '示例头像'), undefined);
  assert.equal(parseTodo(out.md).items.length, parseTodo(md).items.length - 1);
  assert.equal(out.md.replace(AVATAR + '\n', ''), out.md);
  assert.equal(md.replace(AVATAR + '\n', ''), out.md);

  const two = removeItem(md, ref(md, '跨行的事'));
  assert.equal(two.removed, '- [ ] **跨行的事**：第一行内容\n  第二行接着写 [[resources/示例资源|示例资源]]');
  assert.equal(linesOf(two.md).length, linesOf(md).length - 2);
  assert.ok(two.md.endsWith('\n'));
});

test('删掉一节里唯一的条目，不留两个连着的空行', () => {
  const out = removeItem(md, ref(md, '示例等待'));
  assert.ok(out.md.includes('由程序或他人推进，有消息再看。\n\n## 冻结'));
  assert.ok(!out.md.includes('\n\n\n'));
});

test('行号和原文对不上就拒绝（文件被别人改过）', () => {
  const r = ref(md, '示例头像');
  assert.throws(() => removeItem(md, { line: r.line, raw: r.raw + '改过' }), isEdit('STALE'));
  assert.throws(() => removeItem(md, { line: 3, raw: r.raw }), isEdit('STALE'));
  assert.throws(() => moveItem(md, { line: r.line + 1, raw: r.raw }, 'frozen'), isEdit('STALE'));
});

test('moveItem 挪到冻结：去掉勾选框，放在冻结最后一条后面', () => {
  const out = moveItem(md, ref(md, '示例头像'), 'frozen');
  const lines = linesOf(out.md);
  const moved = '- **示例头像**：把 10-09 定稿的头像换到两个账号上；出镜图以后再做。[[projects/示例头像]]';
  assert.equal(out.moved, moved);
  const at = lines.indexOf(moved);
  assert.ok(lines[at - 1].startsWith('- **示例冻结二**'));
  assert.equal(item(out.md, '示例头像').tier, 'frozen');
  assert.equal(lines.length, linesOf(md).length);
  assert.ok(!out.md.includes(AVATAR));
});

test('moveItem 挪到顺手：补上勾选框，放在最后一条的续行后面', () => {
  const out = moveItem(md, ref(md, '示例等待'), 'side');
  const lines = linesOf(out.md);
  const at = lines.indexOf('- [ ] **示例等待**：等对方完成验收。[[projects/示例作业]]');
  assert.equal(lines[at - 1], '  第二行接着写 [[resources/示例资源|示例资源]]');
  assert.equal(item(out.md, '示例等待').tier, 'side');
  assert.ok(!out.md.includes('\n\n\n'));
});

test('moveItem 挪到主线：放在最后一条主线后面、尾段文字前面', () => {
  const out = moveItem(md, ref(md, '示例推送'), 'main');
  const lines = linesOf(out.md);
  const at = lines.findIndex(l => l.startsWith('- [ ] **示例推送（交给 Codex）**'));
  assert.ok(lines[at - 1].startsWith('- [ ] **示例主线 B**'));
  assert.equal(lines[at + 1], '');
  assert.equal(lines[at + 2], '第三条长期主线有意空着。');
});

test('moveItem 挪进一个没有条目的小节：接在说明文字后面，中间空一行', () => {
  const empty = removeItem(md, ref(md, '示例等待')).md;
  const out = moveItem(empty, ref(empty, '示例头像'), 'watch');
  assert.ok(out.md.includes('由程序或他人推进，有消息再看。\n\n- **示例头像**：把 10-09 定稿的头像换到两个账号上；出镜图以后再做。[[projects/示例头像]]\n\n## 冻结'));
});

test('moveItem 不能挪到同一节，目标小节不存在要报错', () => {
  assert.throws(() => moveItem(md, ref(md, '示例头像'), 'side'), isEdit('SAME_TIER'));
  assert.throws(() => moveItem(md, ref(md, '示例头像'), 'nowhere'), isEdit('BAD_TIER'));
  const noBackup = md.replace(/## 备选，不默认启动[\s\S]*?(?=## 其他杂项)/, '');
  assert.throws(() => moveItem(noBackup, ref(noBackup, '示例头像'), 'backup'), isEdit('NO_SECTION'));
});

test('addItem 第一次加会在顺手小事后面建「收件箱」，再加就接在后面', () => {
  const out = addItem(md, { title: '新灵感', body: '先列提纲' });
  assert.equal(out.added, '- [ ] **新灵感**：先列提纲');
  assert.ok(out.md.includes('\n- [ ] **跨行的事**：第一行内容\n  第二行接着写 [[resources/示例资源|示例资源]]\n\n## 收件箱\n\n中控台加进来、还没整理归位的新事。\n\n- [ ] **新灵感**：先列提纲\n\n## 不用盯\n'));
  assert.equal(item(out.md, '新灵感').tier, 'inbox');
  const again = addItem(out.md, { title: '第二条', body: '接着记' });
  assert.ok(again.md.includes('- [ ] **新灵感**：先列提纲\n- [ ] **第二条**：接着记\n\n## 不用盯'));
  assert.ok(again.md.endsWith('\n'));
});

test('addItem 清理换行和加粗符号，标题不能空，可以直接加到别的小节', () => {
  const out = addItem(md, { title: ' **带星** 标题\n第二行 ', body: '第一行\n第二行' });
  assert.ok(out.md.includes('\n- [ ] **带星 标题 第二行**：第一行 第二行\n'));
  assert.ok(addItem(md, { title: '只有标题', body: '' }).md.includes('\n- [ ] **只有标题**\n'));
  assert.throws(() => addItem(md, { title: ' ** ', body: 'x' }), isEdit('EMPTY'));
  const side = addItem(md, { title: '放顺手', body: 'x' }, 'side');
  assert.ok(side.md.includes('  第二行接着写 [[resources/示例资源|示例资源]]\n- [ ] **放顺手**：x\n'));
  const frozen = addItem(md, { title: '放冻结', body: 'y' }, 'frozen');
  assert.ok(frozen.md.includes('\n- **放冻结**：y\n'));
});

test('recordCompletion 记在「# 行动记录」下面第一条', () => {
  const rec = '# 行动记录\n\n- 2026-09-05：旧的一条。\n\n这里保存从 [[TODO]] 移出的已完成事项。\n';
  assert.equal(
    recordCompletion(rec, { date: '2026-11-02', title: '示例头像', body: '把 10-09 定稿的头像换到两个账号上；出镜图以后再做。', card: 'projects/示例头像' }),
    '# 行动记录\n\n- 2026-11-02：在中控台勾掉「示例头像」。原文：把 10-09 定稿的头像换到两个账号上；出镜图以后再做。详见 [[projects/示例头像]]。\n\n- 2026-09-05：旧的一条。\n\n这里保存从 [[TODO]] 移出的已完成事项。\n',
  );
  const long = recordCompletion(rec, { date: '2026-11-02', title: 't', body: '字'.repeat(100), card: null });
  assert.ok(long.includes(`- 2026-11-02：在中控台勾掉「t」。原文：${'字'.repeat(80)}…\n\n- 2026-09-05`));
  const plain = recordCompletion(rec, { date: '2026-11-02', title: 't', body: '做完了', card: 'projects/x' });
  assert.ok(plain.includes('原文：做完了。详见 [[projects/x]]。\n'));
  const bare = recordCompletion(rec, { date: '2026-11-02', title: 't', body: '', card: null });
  assert.ok(bare.includes('\n- 2026-11-02：在中控台勾掉「t」。\n\n- 2026-09-05'));
});

test('recordIdea 第一次写先写标题和说明；新的一条放在最上面；汇报行首的 # 去掉、空行压成一个；原话压成一行，太长截断', () => {
  const head = IDEA_RECORD_HEAD.trimEnd();
  assert.ok(head.startsWith('# 灵感记录\n\n'));
  const first = recordIdea('', { date: '2026-11-03', title: '按精力排待办', body: '第一段\n\n## 第二段\n\n\n\n第三段', quote: '看到一个\n说法', card: 'projects/示例项目甲' });
  assert.equal(first, `${head}\n\n## 2026-11-03 按精力排待办\n\n第一段\n\n第二段\n\n第三段\n\n原话：「看到一个 说法」 · [[projects/示例项目甲]]\n`);
  const second = recordIdea(first, { date: '2026-11-04', title: '## 另一条', body: '汇报', quote: '字'.repeat(320), card: null });
  assert.ok(second.startsWith(`${head}\n\n## 2026-11-04 另一条\n\n汇报\n\n原话：「${'字'.repeat(300)}…」\n\n## 2026-11-03 按精力排待办\n`), second);
  assert.equal(recordIdea('', { date: '2026-11-03', title: 't', body: 'b', quote: '', card: null }), `${head}\n\n## 2026-11-03 t\n\nb\n`);
  assert.throws(() => recordIdea('', { date: '2026-11-03', title: '  ', body: 'b' }), isEdit('EMPTY'));
  assert.throws(() => recordIdea('', { date: '2026-11-03', title: 't', body: ' \n ' }), isEdit('EMPTY'));
});

test('diffLines 给出删掉和加上的行，行号分别按改动前后算', () => {
  const r = ref(md, '示例头像');
  const removed = removeItem(md, r).md;
  assert.deepEqual(diffLines(md, removed), [{ type: '-', line: r.line, text: AVATAR }]);
  const moved = moveItem(md, r, 'frozen').md;
  const d = diffLines(md, moved);
  assert.deepEqual(d.map(x => x.type), ['-', '+']);
  assert.deepEqual(d[0], { type: '-', line: r.line, text: AVATAR });
  assert.equal(d[1].text, '- **示例头像**：把 10-09 定稿的头像换到两个账号上；出镜图以后再做。[[projects/示例头像]]');
  assert.equal(linesOf(moved)[d[1].line - 1], d[1].text);
  assert.deepEqual(diffLines(md, md), []);
});

test('scheduleItem 改写或追加下一步日期时间，保留项目链接并校验日期时间格式', () => {
  const sample = [
    '## 主线',
    '- [ ] **有下一步**：背景描述。下一步：11-01 交初稿。[[projects/中控台]]',
    '- [ ] **没下一步**：背景描述 [[projects/中控台]]',
    '- [ ] **有历史**：**下一步：旧材料已于 11-02 送达；继续等回信。**',
  ].join('\n');
  const out1 = scheduleItem(sample, ref(sample, '有下一步'), { date: '12-10', time: '14:30' });
  const v1 = buildView(parseTodo(out1.md), { today: { month: 12, day: 10 } }).find(x => x.title === '有下一步');
  assert.deepEqual([v1.status, v1.time], ['today', '14:30']);
  assert.equal(v1.card, 'projects/中控台');

  const out2 = scheduleItem(sample, ref(sample, '没下一步'), { date: '2026-12-11', time: '' });
  const v2 = buildView(parseTodo(out2.md), { today: { month: 12, day: 11 } }).find(x => x.title === '没下一步');
  assert.deepEqual([v2.status, v2.time], ['today', null]);
  assert.equal(v2.card, 'projects/中控台');

  const history = scheduleItem(sample, ref(sample, '有历史'), { date: '12-10', time: '15:05' });
  const historyView = buildView(parseTodo(history.md), { today: { month: 12, day: 10 } }).find(x => x.title === '有历史');
  assert.deepEqual([historyView.status, historyView.time], ['today', '15:05']);
  assert.match(history.md, /旧材料已于 11-02 送达/);
  const rescheduled = scheduleItem(history.md, ref(history.md, '有历史'), { date: '12-10', time: '16:00' });
  assert.match(rescheduled.md, /下一步：12-10 16:00；旧材料/);

  assert.throws(() => scheduleItem(sample, ref(sample, '有下一步'), { date: '13-40' }), isEdit('BAD_DATE'));
  assert.throws(() => scheduleItem(sample, ref(sample, '有下一步'), { date: '2026-02-29' }), isEdit('BAD_DATE'));
  assert.throws(() => scheduleItem(sample, ref(sample, '有下一步'), { date: '12-10', time: '25:99' }), isEdit('BAD_TIME'));
});
