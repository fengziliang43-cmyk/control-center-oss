import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spanOf, dayPlan, dayLabel, planHtml, upcomingHtml, unscheduledHtml } from '../web/agenda.js';

test('spanOf: 当天、跨到次日、前一天开始和全天', () => {
  assert.deepEqual(spanOf({ time: '09:30–10:30' }), { start: 570, end: 630 });
  assert.deepEqual(spanOf({ time: '09:30–次日 01:00' }), { start: 570, end: 1440 });
  assert.deepEqual(spanOf({ time: '11-20 22:00–10:30' }), { start: 0, end: 630 });
  assert.deepEqual(spanOf({ time: '09:30–11-22 01:00' }), { start: 570, end: 1440 });
  assert.equal(spanOf({ time: '全天', allDay: true }), null);
  for (const time of ['全天', '未知', '25:30–26:00', '12:00–11:00', '09:30']) assert.equal(spanOf({ time }), null);
});

test('dayPlan: 两块之间和末尾的空档，过去的事件不挤空档', () => {
  const result = dayPlan({ events: [{ title: '早课', time: '08:00–09:00' }, { title: '会议', time: '11:00–12:00' }, { title: '课程', time: '13:00–14:00' }], todos: [], nowMin: 600, endMin: 900 });
  assert.deepEqual(result.blocks.filter(b => b.kind === 'gap').map(b => [b.start, b.end]), [[600, 660], [720, 780], [840, 900]]);
  assert.equal(result.freeMin, 180);
  assert.equal(result.count, 3);
  assert.equal(result.blocks[0].past, true);
  assert.deepEqual(result.blocks.find(b => b.kind === 'now'), { kind: 'now', start: 600 });
});

test('dayPlan: 合并重叠占用，短于 30 分钟不画也不计入 freeMin', () => {
  const result = dayPlan({ events: [{ title: '甲', time: '10:10–11:00' }, { title: '乙', time: '10:30–11:30' }], todos: [{ title: '丙', time: '11:40' }], nowMin: 600, endMin: 800 });
  assert.deepEqual(result.blocks.filter(b => b.kind === 'gap').map(b => [b.start, b.end]), [[760, 800]]);
  assert.equal(result.freeMin, 40);
  assert.equal(result.count, 3);
  assert.deepEqual(result.blocks.map(b => b.start), [...result.blocks.map(b => b.start)].sort((a, b) => a - b));
});

test('dayPlan: 待办默认占 60 分钟，全天不算，结束等于现在也算过去', () => {
  const result = dayPlan({ events: [{ title: '全天', time: '全天', allDay: true }], todos: [{ title: '刚做完', time: '09:00' }, { title: '下一件', time: '11:00' }], nowMin: 600, endMin: 780 });
  assert.equal(result.count, 2);
  assert.equal(result.freeMin, 120);
  assert.deepEqual(result.blocks.filter(b => b.kind === 'todo'), [
    { kind: 'todo', start: 540, end: 600, title: '刚做完', past: true },
    { kind: 'todo', start: 660, end: 720, title: '下一件', past: false },
  ]);
  assert.equal(dayPlan({ events: [], todos: [], nowMin: 1320 }).freeMin, 60);
});

test('dayPlan: 到达或晚于 endMin 没空档，自定义时长和最短空档，不改输入', () => {
  for (const nowMin of [1380, 1400]) {
    const plan = dayPlan({ events: [], todos: [], nowMin });
    assert.equal(plan.freeMin, 0);
    assert.equal(plan.blocks.filter(b => b.kind === 'gap').length, 0);
  }
  const input = { events: [], todos: [{ title: '短待办', time: '10:00' }], nowMin: 600, endMin: 650, todoMinutes: 40, minGap: 10 };
  const before = structuredClone(input);
  assert.equal(dayPlan(input).freeMin, 10);
  assert.deepEqual(input, before);
});

test('dayLabel: 明天、后天和其余日期', () => {
  assert.equal(dayLabel({ inDays: 1, md: '11-22', weekday: '周日' }), '明天 周日');
  assert.equal(dayLabel({ inDays: 2, md: '11-23', weekday: '周一' }), '后天 周一');
  assert.equal(dayLabel({ inDays: 4, md: '11-25', weekday: '周三' }), '11-25 周三');
});

test('HTML: 标题和原文转义，来源、空档、范围和不用盯标记保留', () => {
  const html = planHtml(dayPlan({ events: [{ title: '<日历>', time: '11:00–12:00' }], todos: [{ title: '<待办>', time: '13:00' }], nowMin: 600, endMin: 900 }));
  assert.ok(html.includes('&lt;日历&gt;'));
  assert.ok(html.includes('&lt;待办&gt;'));
  for (const text of ['日历', '待办', '现在', 'ag-gap', '空 ']) assert.ok(html.includes(text));
  const upcoming = upcomingHtml([{ md: '11-25', weekday: '周三', inDays: 4, time: '22:00', until: '11-26', title: '<甲>', text: '<原文>', watch: true }]);
  for (const text of ['&lt;甲&gt;', '&lt;原文&gt;', '4 天后 · 22:00', '（到 11-26）', '不用盯']) assert.ok(upcoming.includes(text));
  const unscheduled = unscheduledHtml([
    { key: '示例项目', title: '<示例项目>', text: '做完面试后继续推推广', overdue: false },
    { key: '旧事', title: '旧事', text: '', overdue: true },
  ]);
  for (const text of ['data-act="open"', 'data-key="示例项目"', '&lt;示例项目&gt;', '做完面试后继续推推广', '过期待核']) {
    assert.ok(unscheduled.includes(text));
  }
});
