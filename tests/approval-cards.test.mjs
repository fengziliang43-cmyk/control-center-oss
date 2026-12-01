// 飞书上批灵感和待办的卡片（纯函数）：卡片上要看得到要改什么；按钮里只有编号和固定选项；待办不带正文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildView, parseTodo } from '../server/lib/todo.mjs';
import {
  IDEA_CHOICES, ideaCard, ideaChoices, ideaPlan, ideaResultCard, todoConfirmCard, todoItemCard, todoListCard, todoSessionItems,
} from '../server/lib/approval-cards.mjs';

const blocks = c => c.body.elements.filter(e => e.tag === 'interactive_container');
const labels = c => blocks(c).map(b => b.elements[0].text.content);
const values = c => blocks(c).map(b => b.behaviors[0].value);
const words = c => JSON.stringify(c);

const idea = (s = {}, o = {}) => ({
  id: 'idea-1', text: '要不要把量化转实盘', source: 'feishu', auto: { state: 'ask', askWhy: '涉及真钱，要你定' },
  suggestion: { kind: 'todo', title: '量化转实盘', body: '先算清风险', reason: '要做的事', project: '示例研究', report: '', at: '2026-11-05T01:00:00.000Z', ...s }, ...o,
});

test('灵感要办什么，卡片发出去之前就算好存起来：之后写的就是用户看到的', () => {
  const plan = ideaPlan(idea());
  assert.deepEqual(plan.add, { title: '量化转实盘', body: '先算清风险 [[projects/示例研究]]' });
  assert.equal(plan.note, null, '建议要做的、没有汇报的写不了灵感记录');
  assert.equal(plan.suggestionAt, '2026-11-05T01:00:00.000Z');
  const note = ideaPlan(idea({ kind: 'note', body: '', report: '一段汇报', project: '' }));
  assert.deepEqual(note.note, { title: '量化转实盘', body: '一段汇报', quote: '要不要把量化转实盘' });
  assert.deepEqual(ideaPlan(idea({ kind: 'note', project: '中控台', report: '汇报' })).note.project, '中控台');
  assert.deepEqual(ideaPlan(idea({ project: '' })).add, { title: '量化转实盘', body: '先算清风险' });
});

test('灵感卡片：建议要做的先给「加入待办」，建议写汇报的先给「写进灵感记录」；都能留着、能删', () => {
  assert.deepEqual(ideaChoices(ideaPlan(idea())), ['add', 'keep', 'drop']);
  assert.deepEqual(ideaChoices(ideaPlan(idea({ kind: 'note', report: '汇报' }))), ['note', 'add', 'keep', 'drop']);
  const c = ideaCard(idea(), 'ap-1', ideaPlan(idea()));
  assert.equal(c.schema, '2.0');
  assert.equal(c.config.update_multi, true);
  assert.deepEqual(labels(c), ['加入待办', '留着，回 Mac 再看', '删掉（能放回）']);
  assert.deepEqual(values(c), [{ cc: 'idea', id: 'ap-1', c: 'add' }, { cc: 'idea', id: 'ap-1', c: 'keep' }, { cc: 'idea', id: 'ap-1', c: 'drop' }]);
  assert.equal(blocks(c)[0].border_color, 'blue');
  for (const shown of ['要不要把量化转实盘', '涉及真钱，要你定', '量化转实盘', '先算清风险', '示例研究']) assert.ok(words(c).includes(shown), shown);
  const n = ideaCard(idea({ kind: 'note', report: '一段汇报' }), 'ap-2', ideaPlan(idea({ kind: 'note', report: '一段汇报' })));
  assert.equal(labels(n)[0], '写进灵感记录');
  assert.ok(words(n).includes('一段汇报'));
});

test('灵感卡片：不把用户和模型写的字当 markdown，太长的截断；按钮里没有要写的内容', () => {
  const nasty = idea({ title: '**标题**', body: '[点我](https://evil.example)', report: '' }, { text: '长'.repeat(2000) });
  const c = ideaCard(nasty, 'ap-1', ideaPlan(nasty));
  const markdown = c.body.elements.filter(e => e.tag === 'markdown').map(e => e.content).join('');
  assert.ok(!markdown.includes('evil.example') && !markdown.includes('长长'), '只有固定文字走 markdown');
  assert.ok(JSON.stringify(c).length < 8000);
  for (const b of blocks(c)) assert.deepEqual(Object.keys(b.behaviors[0].value).sort(), ['c', 'cc', 'id']);
  assert.deepEqual(Object.keys(IDEA_CHOICES).sort(), ['add', 'drop', 'keep', 'note']);
});

test('灵感办完的卡片：没有按钮，说清结果', () => {
  for (const [c, want] of [['add', /已加入待办/], ['note', /已写进灵感记录/], ['keep', /留着了/], ['drop', /删掉了.*放回/s]]) {
    const r = ideaResultCard({ title: '量化转实盘', choice: c });
    assert.equal(blocks(r).length, 0);
    assert.match(words(r), want, c);
  }
  assert.match(words(ideaResultCard({ title: '量化转实盘', choice: 'moved' })), /Mac 上处理或改过/);
  assert.equal(ideaResultCard({ title: '量化转实盘', choice: 'keep' }).header.template, 'grey');
  assert.equal(ideaResultCard({ title: '量化转实盘', choice: 'add' }).header.template, 'green');
});

const md = readFileSync(fileURLToPath(new URL('./fixtures/todo-sample.md', import.meta.url)), 'utf8');
const view = buildView(parseTodo(md), { today: { month: 11, day: 2 } });
const NOW = { month: 11, day: 2, weekday: '星期一' };

test('待办卡片：只有今天、主线、顺手、收件箱；只带标题、时间、下一步，不带正文', () => {
  const items = todoSessionItems(view);
  const titles = items.map(i => i.title);
  assert.ok(titles.includes('示例主线 A') && titles.includes('示例头像'));
  for (const hidden of ['示例冻结一', '示例备选', '示例等待', '已勾选的事']) assert.ok(!titles.includes(hidden), hidden);
  for (const i of items) assert.deepEqual(Object.keys(i).sort(), ['hash', 'next', 'tier', 'time', 'title'], '存下来的也只有这些');
  assert.equal(new Set(items.map(i => i.hash)).size, items.length);

  const c = todoListCard(NOW, items, 'tl-1', 2);
  assert.match(c.header.title.content, /11月2日 星期一/);
  assert.equal(blocks(c).length, items.length);
  assert.deepEqual(values(c)[0], { cc: 'todo', id: 'tl-1', i: 0 });
  assert.match(labels(c)[0], /下一步/);
  const text = words(c);
  assert.ok(!text.includes('其余背景见'), '正文不进卡片');
  assert.ok(!text.includes('applications/'), '正文不进卡片');
  assert.match(text, /灵感收件箱里还有 2 条/);
  const none = todoListCard(NOW, [], 'tl-2', 0);
  assert.equal(blocks(none).length, 0);
  assert.match(words(none), /没有要做的事/);
});

test('待办卡片：点一条能勾掉或挪到别的小节（不含现在这一节）；再看一屏要改什么，点确认才写', () => {
  const items = todoSessionItems(view);
  const main = items.find(i => i.tier === 'main');
  const idx = items.indexOf(main);
  const c = todoItemCard(main, 'tl-1', idx);
  assert.equal(labels(c)[0], '做完了，勾掉');
  assert.ok(!labels(c).includes('挪到主线'));
  assert.ok(labels(c).includes('挪到顺手小事') && labels(c).includes('挪到不用盯') && labels(c).includes('挪到冻结') && labels(c).includes('挪到备选'));
  assert.equal(labels(c).at(-1), '返回');
  assert.deepEqual(values(c)[0], { cc: 'todo', id: 'tl-1', i: idx, a: 'done' });
  assert.deepEqual(values(c).at(-1), { cc: 'todo', id: 'tl-1', a: 'list' });
  assert.ok(words(c).includes(main.title));

  const done = todoConfirmCard(main, 'tl-1', idx, 'done');
  assert.match(words(done), /移出看板/);
  assert.match(words(done), /行动记录/);
  assert.deepEqual(labels(done), ['确认', '算了']);
  assert.deepEqual(values(done)[0], { cc: 'todo', id: 'tl-1', i: idx, a: 'done', ok: 1 });
  assert.deepEqual(values(done)[1], { cc: 'todo', id: 'tl-1', i: idx }, '算了就回到这一条');
  const move = todoConfirmCard(main, 'tl-1', idx, 'watch');
  assert.match(words(move), /从「主线」挪到「不用盯」/);
  assert.deepEqual(values(move)[0], { cc: 'todo', id: 'tl-1', i: idx, a: 'watch', ok: 1 });
});
