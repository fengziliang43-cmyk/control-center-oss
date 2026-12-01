// 屏幕使用时间：「中控台数据助手」写的 screentime.json（每天、每类设备、每个分类用了多少秒）→ 昨天、近 7 天 → 总览和给 DeepSeek 的汇总数字。
// 假数据 tests/fixtures/apple/screentime.json，格式照数据助手（mac/AppleData.swift）写的 version 1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCREEN_CATEGORIES, parseScreenTime, screentimeSummary, screentimeView } from '../server/lib/screentime.mjs';
import { checkSummary } from '../server/lib/explain.mjs';

const FIX = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/apple/screentime.json', import.meta.url)), 'utf8'));
const NOW = Date.parse('2026-11-02T03:30:00Z'); // 北京时间 11-02 11:30
const copy = () => structuredClone(FIX);
const view = (raw = FIX, now = NOW) => screentimeView(parseScreenTime(raw), now);

test('分类名：固定这 12 个，顺序不变', () => {
  assert.deepEqual(SCREEN_CATEGORIES, ['社交', '娱乐', '效率与财务', '创意', '信息与阅读', '教育', '游戏', '健康与健身', '购物与美食', '旅游', '实用工具', '其他']);
});

test('总览：昨天合计、分类从多到少、各设备；近 7 天缺的那天是 null；平均和对比基线', () => {
  assert.deepEqual(view(), {
    status: 'ok',
    generatedAt: '2026-11-02T03:25:00.000Z',
    ageMinutes: 5,
    stale: false,
    today: '2026-11-02',
    weekClasses: ['mac', 'iphone'],
    yesterday: {
      date: '2026-11-01',
      seconds: 21600,
      night: 1800,
      categories: [['效率与财务', 7200], ['社交', 6600], ['信息与阅读', 3600], ['娱乐', 2400], ['其他', 1800]],
      devices: [['mac', 14400], ['iphone', 7200]],
    },
    todaySoFar: { date: '2026-11-02', seconds: 3600 },
    week: [
      { date: '2026-10-26', seconds: 14400 }, { date: '2026-10-27', seconds: null }, { date: '2026-10-28', seconds: 12000 },
      { date: '2026-10-29', seconds: 9000 }, { date: '2026-10-30', seconds: 15600 }, { date: '2026-10-31', seconds: 7200 },
      { date: '2026-11-01', seconds: 21600 },
    ],
    avgWeek: 13300,
    baseline: 11100,
    counted: 6,
  });
});

test('总览：数据助手超过 120 分钟没更新就算过时；分类同样多时按分类名在固定表里的顺序排', () => {
  const late = view(FIX, NOW + 116 * 60_000);
  assert.deepEqual([late.ageMinutes, late.stale], [121, true]);
  const tie = copy();
  tie.days.find(d => d.date === '2026-11-01').devices = { mac: { seconds: 3000, night: 0, categories: { 其他: 1000, 娱乐: 1000, 社交: 1000 } } };
  assert.deepEqual(view(tie).yesterday.categories, [['社交', 1000], ['娱乐', 1000], ['其他', 1000]]);
});

test('总览：数据不够的时候——昨天没记录就是 null；近 7 天里有记录的不到 3 天不算平均；基线同理', () => {
  const noYesterday = copy();
  noYesterday.days = noYesterday.days.filter(d => d.date !== '2026-11-01');
  const v = view(noYesterday);
  assert.equal(v.yesterday, null);
  assert.equal(v.week.at(-1).seconds, null);

  const sparse = copy();
  sparse.days = sparse.days.filter(d => ['2026-10-30', '2026-11-01', '2026-11-02'].includes(d.date));
  const s = view(sparse);
  assert.deepEqual([s.counted, s.avgWeek, s.baseline], [2, null, null]);
  assert.equal(s.yesterday.seconds, 21600);
  assert.deepEqual(s.todaySoFar, { date: '2026-11-02', seconds: 3600 });

  const none = copy();
  none.days = [];
  assert.deepEqual([view(none).yesterday, view(none).todaySoFar, view(none).counted], [null, null, 0]);
});

test('助手没读到数据（没权限、文件不在、读出错）：状态原样带上，其他都是空的', () => {
  for (const status of ['denied', 'missing', 'error', 'badSchema']) {
    const raw = { version: 1, generatedAt: '2026-11-02T03:25:00.000Z', status, source: 'knowledgeC', classes: [], days: [] };
    assert.deepEqual(view(raw), {
      status, generatedAt: '2026-11-02T03:25:00.000Z', ageMinutes: 5, stale: false, today: '2026-11-02', weekClasses: [],
      yesterday: null, todaySoFar: null,
      week: ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'].map(date => ({ date, seconds: null })),
      avgWeek: null, baseline: null, counted: 0,
    });
    assert.equal(screentimeSummary(view(raw)), null);
  }
});

test('数据助手写的文件不对就整份不认', () => {
  const bad = mutate => {
    const c = copy();
    mutate(c);
    assert.throws(() => parseScreenTime(c), err => err.code === 'BAD_DATA' && err.message === '数据助手写的屏幕使用时间文件格式不对');
  };
  bad(c => { c.version = 2; });
  bad(c => { c.generatedAt = 'now'; });
  bad(c => { c.status = 'maybe'; });
  bad(c => { c.classes = ['mac', 'toaster']; });
  bad(c => { c.classes = 'mac'; });
  bad(c => { c.days = {}; });
  bad(c => { c.days = Array.from({ length: 32 }, () => c.days[0]); });
  bad(c => { c.days[0].date = '10-19'; });
  bad(c => { c.days[1].date = '2026-10-19'; });
  bad(c => { c.days.reverse(); });
  bad(c => { c.days[0].devices.toaster = c.days[0].devices.mac; });
  bad(c => { c.days[0].devices.mac.seconds = 86401; });
  bad(c => { c.days[0].devices.mac.seconds = 12000.5; });
  bad(c => { c.days[0].devices.mac.seconds = -1; });
  bad(c => { c.days[0].devices.mac.night = 12001; });
  bad(c => { c.days[0].devices.mac.categories['微信'] = 60; });
  bad(c => { c.days[0].devices.mac.categories.其他 = 1799; });
  bad(c => { c.days[0].devices.mac.categories.其他 = '1800'; });
  bad(c => { delete c.days[0].devices.mac.categories; });
  for (const v of [null, [], 'x', 1]) assert.throws(() => parseScreenTime(v), err => err.code === 'BAD_DATA');
});

test('给 DeepSeek 的汇总：只有时长和分类名，不带 app 名字；有手机数据时写「所有设备」', () => {
  const s = screentimeSummary(view());
  assert.deepEqual(s, {
    period: '2026-10-26~2026-11-01',
    metrics: [
      { label: '昨天屏幕时间（所有设备）', value: 6, unit: '小时', compare: 3.1, compareLabel: '之前 7 天平均' },
      { label: '近 7 天每天屏幕时间（所有设备）', series: [4, 3.3, 2.5, 4.3, 2, 6], unit: '小时' },
      { label: '昨天凌晨 0–5 点使用', value: 30, unit: '分钟' },
      { label: '昨天效率与财务', value: 120, unit: '分钟' },
      { label: '昨天社交', value: 110, unit: '分钟' },
      { label: '昨天信息与阅读', value: 60, unit: '分钟' },
    ],
  });
  assert.deepEqual(checkSummary('screentime', s), s);
});

test('给 DeepSeek 的汇总：只有 Mac 的数据就写「仅 Mac」；平均不够 3 天不写对比；不到 5 分钟的分类不写', () => {
  const macOnly = copy();
  macOnly.days = macOnly.days.filter(d => ['2026-10-31', '2026-11-01', '2026-11-02'].includes(d.date));
  const y = macOnly.days.find(d => d.date === '2026-11-01');
  delete y.devices.iphone;
  y.devices.mac.categories = { 效率与财务: 14000, 其他: 400 };
  y.devices.mac.seconds = 14400;
  y.devices.mac.categories['娱乐'] = 0;
  y.devices.mac.categories['教育'] = 299;
  y.devices.mac.categories['其他'] = 101;
  const s = screentimeSummary(view(macOnly));
  assert.deepEqual(s.metrics, [
    { label: '昨天屏幕时间（仅 Mac）', value: 4, unit: '小时' },
    { label: '近 7 天每天屏幕时间（仅 Mac）', series: [2, 4], unit: '小时' },
    { label: '昨天凌晨 0–5 点使用', value: 10, unit: '分钟' },
    { label: '昨天效率与财务', value: 233, unit: '分钟' },
  ]);
  assert.deepEqual(checkSummary('screentime', s), s);
});

test('给 DeepSeek 的汇总：昨天没记录返回 null', () => {
  const raw = copy();
  raw.days = raw.days.filter(d => d.date !== '2026-11-01');
  assert.equal(screentimeSummary(view(raw)), null);
});
