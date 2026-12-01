import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickToday, todayHeadline, projectCounts } from '../web/today-page.js';

test('pickToday: 今天和过期待核按时间、无时间在后，再排主线、顺手、助手和完成', () => {
  const items = [
    { key: 'done', tier: 'main', status: 'done' },
    { key: 'assist', tier: 'main', status: 'assist' },
    { key: 'side', tier: 'side', status: 'you' },
    { key: 'main', tier: 'main', status: 'you' },
    { key: 'overdue', tier: 'side', status: 'overdue' },
    { key: 'late', tier: 'side', status: 'today', time: '15:00' },
    { key: 'early', tier: 'side', status: 'today', time: '09:30' },
    { key: 'timed-overdue', tier: 'main', status: 'overdue', time: '10:00' },
  ];
  const before = structuredClone(items);
  assert.deepEqual(pickToday(items, 20).map(t => t.key), ['early', 'timed-overdue', 'late', 'overdue', 'main', 'side', 'assist', 'done']);
  assert.deepEqual(pickToday(items).map(t => t.key), ['early', 'timed-overdue', 'late', 'overdue', 'main']);
  assert.deepEqual(items, before);
});

test('pickToday: 排除冻结、备选、不用盯；按 key 去重，最多五件和空数组', () => {
  const main = { key: 'main', tier: 'main', status: 'you' };
  const items = [
    ...['frozen', 'backup', 'watch'].map(tier => ({ key: tier, tier, status: 'today' })),
    main, { ...main },
    ...Array.from({ length: 8 }, (_, i) => ({ key: `side-${i}`, tier: 'side', status: 'you' })),
    { key: 'wait', tier: 'side', status: 'wait' },
  ];
  assert.deepEqual(pickToday(items).map(t => t.key), ['main', 'side-0', 'side-1', 'side-2', 'side-3']);
  assert.equal(pickToday(items, 20).length, 9);
  assert.deepEqual(pickToday([]), []);
  assert.deepEqual(pickToday(items, 0), []);
});

test('todayHeadline: 今天与过期待核合计，其他状态不计入', () => {
  assert.deepEqual(todayHeadline(['today', 'overdue', 'you', 'done'].map(status => ({ status })), { hour: 10 }), {
    title: '今天有 2 件要你动手', brief: '',
  });
});

test('todayHeadline: 没有今天事项时按北京时间小时问候，覆盖全部时间边界', () => {
  for (const [hour, greeting] of [[0, '夜深了'], [4, '夜深了'], [5, '早上好'], [10, '早上好'], [11, '中午好'], [12, '中午好'], [13, '下午好'], [17, '下午好'], [18, '晚上好'], [23, '晚上好']]) {
    assert.equal(todayHeadline([], { hour }).title, greeting, `hour=${hour}`);
  }
});

test('projectCounts: 原样统计三组和 total，latest 跨组三组取 daysIdle 最小', () => {
  const view = { groups: {
    active: [{ title: '推进', daysIdle: 4 }, { title: '另一个', daysIdle: 9 }],
    waiting: [{ title: '等待', daysIdle: 1 }],
    none: [{ title: '没有入口', daysIdle: 3 }],
  } };
  const before = structuredClone(view);
  assert.deepEqual(projectCounts(view), {
    active: 2, waiting: 1, none: 1, total: 4, latest: { name: '等待', line: '1 天前动过' },
  });
  assert.deepEqual(view, before);
});

test('projectCounts: 缺组算零，今天动过、name 回退及全空 latest 为 null', () => {
  assert.deepEqual(projectCounts({ groups: { none: [{ name: '备用名称', daysIdle: 0 }] } }), {
    active: 0, waiting: 0, none: 1, total: 1, latest: { name: '备用名称', line: '今天动过' },
  });
  for (const view of [null, {}, { groups: {} }, { groups: { active: [], waiting: [], none: [] } }]) {
    assert.deepEqual(projectCounts(view), { active: 0, waiting: 0, none: 0, total: 0, latest: null });
  }
});

test('todayHeadline: 配了称呼时追加称呼', () => {
  assert.equal(todayHeadline([], { hour: 8 }, '示例用户').title, '早上好，示例用户');
});
