// 提醒事项和日历：「中控台数据助手」写的 calendar.json → 今明两天的日程、到期的提醒 → 总览卡片和给 DeepSeek 的汇总数字。
// 假数据 tests/fixtures/apple/calendar.json，格式照数据助手（mac/AppleData.swift）写的 version 1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { calendarSummary, calendarView, parseCalendar } from '../server/lib/calendar.mjs';
import { checkSummary } from '../server/lib/explain.mjs';

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/apple/calendar.json', import.meta.url)), 'utf8'));
const NOW = Date.parse('2026-11-02T03:30:00Z'); // 北京时间 11-02 11:30
const copy = () => structuredClone(FIX);

const TODAY = [
  { title: '考试周', time: '全天', allDay: true, color: '#FF2D55', state: 'allDay' },
  { title: '早会', time: '07:30–08:00', allDay: false, color: '#1BADF8', state: 'past' },
  { title: '组会', time: '11:00–12:30', allDay: false, color: '#1BADF8', state: 'now' },
  { title: '项目评审', time: '14:00–17:00', allDay: false, color: '#34C759', state: 'later' },
  { title: '夜车', time: '22:00–次日 08:00', allDay: false, color: null, state: 'later' },
];
const TOMORROW = [
  { title: '考试周', time: '全天', allDay: true, color: '#FF2D55', state: 'allDay' },
  { title: '交材料截止', time: '全天', allDay: true, color: '#FF9500', state: 'allDay' },
  { title: '夜车', time: '11月2日 22:00–08:00', allDay: false, color: null, state: 'later' },
  { title: '讲座', time: '09:00–10:00', allDay: false, color: '#1BADF8', state: 'later' },
];
const DAYS = [
  ['2026-10-26', 2, 120], ['2026-10-27', 3, 200], ['2026-10-28', 2, 60], ['2026-10-29', 0, 0], ['2026-10-30', 4, 300],
  ['2026-10-31', 1, 0], ['2026-11-01', 2, 90], ['2026-11-02', 5, 420], ['2026-11-03', 4, 540], ['2026-11-04', 1, 0],
  ['2026-11-05', 1, 60], ['2026-11-06', 0, 0], ['2026-11-07', 2, 150], ['2026-11-08', 0, 0],
].map(([date, count, minutes]) => ({ date, count, minutes }));

test('总览：今明两天的日程按北京时间分天，全天的排前面；正在进行、已经过去、还没开始分开标；时间按所在那天写，跨午夜的写「次日」，前一天开始的写日期', () => {
  const v = calendarView(parseCalendar(FIX), NOW);
  assert.deepEqual(v, {
    generatedAt: '2026-11-02T03:25:00.000Z',
    ageMinutes: 5,
    stale: false,
    today: '2026-11-02',
    calendar: {
      status: 'ok',
      today: TODAY,
      tomorrow: TOMORROW,
      next: { title: '项目评审', time: '14:00–17:00', inMinutes: 150 },
      todayMinutes: 420,
      days: DAYS,
    },
    reminders: {
      status: 'ok',
      overdue: [
        { title: '缴费', when: '10月30日', color: '#FF9500' },
        { title: '交周报', when: '11月1日 18:00', color: '#FF9500' },
        { title: '早上打卡', when: '今天 09:00', color: '#007AFF' },
      ],
      today: [
        { title: '取快递', when: '今天', color: '#007AFF' },
        { title: '复习笔记', when: '20:00', color: '#007AFF' },
      ],
      tomorrow: [
        { title: '交报销单', when: '明天', color: '#FF9500' },
        { title: '带充电器', when: '08:30', color: '#007AFF' },
      ],
      open: 12,
      doneToday: 2,
    },
  });
});

test('总览：数据助手超过 30 分钟没更新就算过时；今天没有还没开始的日程时 next 是 null', () => {
  const late = calendarView(parseCalendar(FIX), NOW + 26 * 60_000);
  assert.deepEqual([late.ageMinutes, late.stale], [31, true]);
  const evening = calendarView(parseCalendar(FIX), Date.parse('2026-11-02T14:30:00Z')); // 北京时间 22:30
  assert.equal(evening.calendar.next, null);
  assert.deepEqual(evening.calendar.today.map(e => e.state), ['allDay', 'past', 'past', 'past', 'now']);
});

test('标题去掉控制字符和首尾空格、最长 100 字、空的写「（无标题）」；颜色不是 #RRGGBB 就给 null；地点、备注等多余字段不往外带', () => {
  const cal = {
    version: 1,
    generatedAt: '2026-11-02T03:25:00.000Z',
    calendar: {
      status: 'ok',
      days: [],
      events: [
        { title: '  组会\u0007 ', allDay: false, start: '2026-11-02T03:00:00.000Z', end: '2026-11-02T04:30:00.000Z', color: '#1badf8', location: '示教室', notes: '带充电器' },
        { title: ' \n ', allDay: false, start: '2026-11-02T05:00:00.000Z', end: '2026-11-02T05:30:00.000Z' },
        { title: '长'.repeat(150), allDay: true, startDay: '2026-11-02', endDay: '2026-11-02', color: 'red' },
      ],
    },
    reminders: { status: 'ok', items: [{ title: '\t买牛奶\u0000', dueDay: '2026-11-02', notes: '两盒' }], open: 1, doneToday: 0 },
  };
  const v = calendarView(parseCalendar(cal), NOW);
  assert.deepEqual(v.calendar.today, [
    { title: '长'.repeat(100), time: '全天', allDay: true, color: null, state: 'allDay' },
    { title: '组会', time: '11:00–12:30', allDay: false, color: '#1badf8', state: 'now' },
    { title: '（无标题）', time: '13:00–13:30', allDay: false, color: null, state: 'later' },
  ]);
  assert.deepEqual(v.calendar.days, []);
  assert.deepEqual(v.reminders.today, [{ title: '买牛奶', when: '今天', color: null }]);
});

test('没给权限：那一项是空的并带上状态，另一项照常', () => {
  const cal = copy();
  cal.calendar = { status: 'denied' };
  const v = calendarView(parseCalendar(cal), NOW);
  assert.deepEqual(v.calendar, { status: 'denied', today: [], tomorrow: [], next: null, todayMinutes: 0, days: [] });
  assert.equal(v.reminders.status, 'ok');
  assert.equal(v.reminders.overdue.length, 3);

  const r = copy();
  r.reminders = { status: 'notDetermined' };
  assert.deepEqual(calendarView(parseCalendar(r), NOW).reminders, { status: 'notDetermined', overdue: [], today: [], tomorrow: [], open: 0, doneToday: 0 });
});

test('数据助手写的文件不对就整份不认', () => {
  const bad = mutate => {
    const c = copy();
    mutate(c);
    assert.throws(() => parseCalendar(c), err => err.code === 'BAD_DATA' && err.message === '数据助手写的日历文件格式不对');
  };
  bad(c => { c.version = 2; });
  bad(c => { c.generatedAt = 'yesterday'; });
  bad(c => { delete c.calendar; });
  bad(c => { c.calendar.status = 'maybe'; });
  bad(c => { c.calendar.events = 'x'; });
  bad(c => { c.calendar.events[1].end = '2026-11-01T00:00:00.000Z'; });
  bad(c => { c.calendar.events[0].title = 42; });
  bad(c => { c.calendar.events[3].allDay = 'yes'; });
  bad(c => { c.calendar.events[3].startDay = '11-02'; });
  bad(c => { c.calendar.events[3].endDay = '2026-11-01'; });
  bad(c => { c.calendar.days[0].minutes = -1; });
  bad(c => { c.calendar.days[0].timed = 1.5; });
  bad(c => { c.calendar.days[0].date = '2026/10/26'; });
  bad(c => { c.reminders.items[0].due = 'soon'; });
  bad(c => { c.reminders.items[0].dueDay = '2026-11-02'; });
  bad(c => { delete c.reminders.items[1].dueDay; });
  bad(c => { c.reminders.open = '12'; });
  bad(c => { c.reminders.doneToday = -1; });
  for (const v of [null, [], 'x', 1]) assert.throws(() => parseCalendar(v), err => err.code === 'BAD_DATA');
});

test('给 DeepSeek 的汇总：只有条数、时长和每天的日程数，不带标题', () => {
  const s = calendarSummary(calendarView(parseCalendar(FIX), NOW));
  assert.deepEqual(s, {
    period: '2026-10-26~2026-11-08',
    metrics: [
      { label: '今天日程', value: 5, unit: '个' },
      { label: '今天日程时长', value: 7, unit: '小时' },
      { label: '明天日程', value: 4, unit: '个' },
      { label: '过去 7 天每天日程', series: [2, 3, 2, 0, 4, 1, 2], unit: '个' },
      { label: '未来 7 天每天日程', series: [5, 4, 1, 1, 0, 2, 0], unit: '个' },
      { label: '过期提醒', value: 3, unit: '条' },
      { label: '今天到期提醒', value: 2, unit: '条' },
      { label: '未完成提醒', value: 12, unit: '条' },
      { label: '今天完成提醒', value: 2, unit: '条' },
    ],
  });
  assert.deepEqual(checkSummary('calendar', s), s);
  assert.ok(!JSON.stringify(s).includes('组会'));
});

test('给 DeepSeek 的汇总：只有一项有权限就只报那一项；每天的日程数按日期对齐，凑不齐 7 天的那一段不报；两项都没有返回 null', () => {
  const noCal = copy();
  noCal.calendar = { status: 'denied' };
  const s = calendarSummary(calendarView(parseCalendar(noCal), NOW));
  assert.deepEqual(s, {
    period: '2026-11-02',
    metrics: [
      { label: '过期提醒', value: 3, unit: '条' },
      { label: '今天到期提醒', value: 2, unit: '条' },
      { label: '未完成提醒', value: 12, unit: '条' },
      { label: '今天完成提醒', value: 2, unit: '条' },
    ],
  });
  assert.deepEqual(checkSummary('calendar', s), s);

  const shortDays = copy();
  shortDays.calendar.days = shortDays.calendar.days.slice(0, 10);
  shortDays.reminders = { status: 'denied' };
  assert.deepEqual(calendarSummary(calendarView(parseCalendar(shortDays), NOW)), {
    period: '2026-10-26~2026-11-04',
    metrics: [
      { label: '今天日程', value: 5, unit: '个' },
      { label: '今天日程时长', value: 7, unit: '小时' },
      { label: '明天日程', value: 4, unit: '个' },
      { label: '过去 7 天每天日程', series: [2, 3, 2, 0, 4, 1, 2], unit: '个' },
    ],
  });

  const none = copy();
  none.calendar = { status: 'restricted' };
  none.reminders = { status: 'error' };
  assert.equal(calendarSummary(calendarView(parseCalendar(none), NOW)), null);
});

test('数据助手的快照是昨天读的（窗口关了一夜）：「今天完成了几条」当不知道，日程序列按日期对齐，不把昨天的数说成今天的', () => {
  const view = calendarView(parseCalendar(FIX), NOW + 86_400_000);
  assert.equal(view.reminders.doneToday, null);
  const s = calendarSummary(view);
  assert.ok(!s.metrics.some(m => m.label === '今天完成提醒'));
  // 快照的 14 天是 10-26～11-08；现在是 11-03：过去 7 天是 10-27～11-02，未来 7 天缺 11-09，不报
  assert.deepEqual(s.metrics.find(m => m.label === '过去 7 天每天日程').series, [3, 2, 0, 4, 1, 2, 5]);
  assert.ok(!s.metrics.some(m => m.label === '未来 7 天每天日程'));
});

test('calendarView 支持传入指定 IANA 时区按该时区分天与格式化时间', () => {
  const cal = parseCalendar({
    version: 1,
    generatedAt: '2026-11-02T03:25:00.000Z',
    calendar: {
      status: 'ok',
      days: [],
      events: [{ title: '晚间会议', allDay: false, start: '2026-11-02T03:00:00.000Z', end: '2026-11-02T04:00:00.000Z' }],
    },
    reminders: { status: 'ok', items: [], open: 0, doneToday: 0 },
  });
  const chicago = calendarView(cal, Date.parse('2026-11-02T03:30:00.000Z'), 'America/Chicago');
  assert.equal(chicago.today, '2026-11-01');
  assert.equal(chicago.calendar.today[0].title, '晚间会议');
  assert.equal(chicago.calendar.today[0].time, '21:00–22:00');
});
