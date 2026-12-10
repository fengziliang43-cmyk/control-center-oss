// Apple 健康：iPhone 快捷指令导出的文本 → 每晚睡眠、每天步数 → 总览卡片和给 DeepSeek 的汇总数字。
// 假数据 tests/fixtures/apple/health-export.txt，格式照快捷指令「中控台健康导出 v1」：
// 一行一个值，按「导出于 / 步数日期 / 步数 / 睡眠开始 / 睡眠结束 / 睡眠类型 / 完」分节，同一节的列表一行一个。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportedMetrics, healthSummary, healthView, mergeHealth, parseHealthExport, sleepNights, stageOf } from '../server/lib/health.mjs';
import { checkSummary } from '../server/lib/explain.mjs';

const TEXT = readFileSync(fileURLToPath(new URL('./fixtures/apple/health-export.txt', import.meta.url)), 'utf8');
const NOW = Date.parse('2026-11-02T03:30:00Z'); // 北京时间 11-02 11:30
const bj = s => Date.parse(`${s}:00+08:00`); // '2026-11-02T06:00' → 毫秒

// 只有几行的导出，用来测各种出错的情况
const mini = (o = {}) => [
  '中控台健康导出 v1',
  '导出于', ...(o.at ?? ['2026-11-02T08:15:00+08:00']),
  '步数日期', ...(o.stepDates ?? ['2026-11-01T00:00:00+08:00', '2026-11-02T00:00:00+08:00']),
  '步数', ...(o.steps ?? ['4,820', '1200']),
  '睡眠开始', ...(o.starts ?? ['2026-11-01T23:48:00+08:00']),
  '睡眠结束', ...(o.ends ?? ['2026-11-02T06:00:00+08:00']),
  '睡眠类型', ...(o.types ?? ['核心睡眠']),
  '完',
].join('\n');

const fails = (text, code, message) => assert.throws(() => parseHealthExport(text), err => {
  assert.equal(err.code, code);
  assert.equal(err.message, message);
  return true;
});
const NOT_EXPORT = '不是中控台健康导出的格式，或者文件没写完整（缺开头、缺「完」或几节的顺序不对）';
const badDate = (part, n) => `「${part}」第 ${n} 行不是带时间的 ISO 8601 日期：在快捷指令里把这个变量的日期格式选成 ISO 8601，并打开「包括时间」`;

test('睡眠类型：中英文名字和 0–5 的编号都认得，认不出的给 null', () => {
  const cases = {
    卧床: 'inBed', 'In Bed': 'inBed', 清醒: 'awake', Awake: 'awake',
    核心睡眠: 'core', Core: 'core', 'Asleep (Core)': 'core', 深度睡眠: 'deep', Deep: 'deep',
    快速动眼睡眠: 'rem', 快速眼动睡眠: 'rem', REM: 'rem',
    睡眠: 'asleep', 未指定睡眠: 'asleep', Asleep: 'asleep',
    0: 'inBed', 1: 'asleep', 2: 'awake', 3: 'core', 4: 'deep', 5: 'rem',
    未知类型: null, '': null, 6: null, Remaining: null,
  };
  for (const [label, want] of Object.entries(cases)) assert.equal(stageOf(label), want, label);
});

test('解析导出：导出时间；步数按北京时间的日期归日，逗号、小数、+0800 都认；睡眠片段按开始时间排好', () => {
  const p = parseHealthExport(TEXT);
  assert.equal(p.exportedAt, bj('2026-11-02T08:15'));
  assert.equal(p.steps.length, 30);
  assert.deepEqual(p.steps[0], { date: '2026-10-03', steps: 7000 });
  assert.deepEqual(p.steps.at(-1), { date: '2026-11-02', steps: 1200 });
  assert.deepEqual(p.steps.find(s => s.date === '2026-10-20'), { date: '2026-10-20', steps: 7000 });
  assert.deepEqual(p.steps.find(s => s.date === '2026-10-25'), { date: '2026-10-25', steps: 12345 });
  assert.deepEqual(p.steps.find(s => s.date === '2026-10-27'), { date: '2026-10-27', steps: 8000 });
  assert.equal(p.steps.some(s => s.date === '2026-10-10'), false);
  for (let i = 1; i < p.steps.length; i++) assert.ok(p.steps[i - 1].date < p.steps[i].date);

  assert.equal(p.sleep.length, 30); // 31 段里有 1 段类型认不出，不算
  for (let i = 1; i < p.sleep.length; i++) assert.ok(p.sleep[i - 1].start <= p.sleep[i].start);
  assert.deepEqual(p.sleep[0], { start: bj('2026-10-18T23:00'), end: bj('2026-10-19T05:40'), stage: 'asleep' });
  assert.deepEqual(p.sleep.find(s => s.start === bj('2026-10-29T02:00')), { start: bj('2026-10-29T02:00'), end: bj('2026-10-29T03:10'), stage: 'deep' });
  assert.deepEqual(p.sleep.find(s => s.start === bj('2026-10-28T03:42')), { start: bj('2026-10-28T03:42'), end: bj('2026-10-28T04:42'), stage: 'rem' });
  assert.deepEqual(p.unknownLabels, ['未知类型']);
});

test('解析导出：BOM、Windows 换行、空行都不影响；各节可以是空的；日期可以只写到天；同一天的步数合在一起', () => {
  const plain = parseHealthExport(mini());
  assert.deepEqual(plain, {
    exportedAt: bj('2026-11-02T08:15'),
    steps: [{ date: '2026-11-01', steps: 4820 }, { date: '2026-11-02', steps: 1200 }],
    sleep: [{ start: bj('2026-11-01T23:48'), end: bj('2026-11-02T06:00'), stage: 'core' }],
    unknownLabels: [],
  });
  assert.deepEqual(parseHealthExport(`﻿${mini().replaceAll('\n', '\r\n\r\n')}\r\n`), plain);
  assert.deepEqual(parseHealthExport(mini({ stepDates: ['2026-11-01', '2026-11-02'] })).steps, plain.steps);
  assert.deepEqual(parseHealthExport(mini({ stepDates: [], steps: [], starts: [], ends: [], types: [] })), {
    exportedAt: bj('2026-11-02T08:15'), steps: [], sleep: [], unknownLabels: [], empty: ['步数', '睡眠'],
  });
  // iPhone 在别的时区导出：按北京时间归日；归到同一天的加起来
  assert.deepEqual(parseHealthExport(mini({
    stepDates: ['2026-11-01T12:00:00-05:00', '2026-11-02T01:00:00+08:00', '2026-11-02T00:30:00.000+08:00'],
    steps: ['7 300', '1000步', '200'],
  })).steps, [{ date: '2026-11-02', steps: 8500 }]);
  // 结束不晚于开始的片段不要
  assert.deepEqual(parseHealthExport(mini({ ends: ['2026-11-01T23:48:00+08:00'] })).sleep, []);
});

test('导出文件不对：说清是哪一节第几行，不带具体数值', () => {
  fails('随便什么', 'NOT_EXPORT', NOT_EXPORT);
  fails(mini().replace(/\n完$/, ''), 'NOT_EXPORT', NOT_EXPORT);
  fails(mini().replace('步数日期', '睡眠类型'), 'NOT_EXPORT', NOT_EXPORT);
  fails(mini({ at: [] }), 'NOT_EXPORT', NOT_EXPORT);
  fails(mini({ at: ['2026-11-02T08:15:00+08:00', '2026-11-02T08:16:00+08:00'] }), 'NOT_EXPORT', NOT_EXPORT);
  fails(mini({ at: ['2026-11-02'] }), 'BAD_DATE', badDate('导出于', 1));
  fails(mini({ stepDates: ['2026-11-01T00:00:00+08:00', '2026-11-02T00:00:00'] }), 'BAD_DATE', badDate('步数日期', 2));
  fails(mini({ starts: ['2026年11月1日 下午11:48'] }), 'BAD_DATE', badDate('睡眠开始', 1));
  fails(mini({ ends: ['2026-11-02'] }), 'BAD_DATE', badDate('睡眠结束', 1));
  fails(mini({ steps: ['4820', '四千'] }), 'BAD_NUMBER', '「步数」第 2 行不是数字');
  fails(mini({ steps: ['4820'] }), 'BAD_LENGTH', '「步数日期」有 2 行，「步数」有 1 行，对不上');
  fails(mini({ ends: [] }), 'BAD_LENGTH', '「睡眠开始」有 1 行，「睡眠结束」有 0 行，对不上');
  fails(mini({ types: ['核心睡眠', '深度睡眠'] }), 'BAD_LENGTH', '「睡眠开始」有 1 行，「睡眠类型」有 2 行，对不上');
});

test('每晚睡眠：北京时间前一天 18 点到当天 18 点算一晚；几个来源重叠只算一次；清醒和卧床不算睡着', () => {
  const p = parseHealthExport(TEXT);
  const nights = sleepNights(p.sleep, '2026-11-02', 7);
  assert.deepEqual(nights.map(n => n.night), ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);
  assert.deepEqual(nights.map(n => n.asleep), [420, 408, 444, 390, 420, 354, 372]);
  assert.deepEqual(nights.map(n => n.core), [300, 288, 374, 0, 240, 354, 252]);
  assert.deepEqual(nights.map(n => n.deep), [60, 60, 70, 0, 60, 0, 60]);
  assert.deepEqual(nights.map(n => n.rem), [60, 60, 0, 0, 120, 0, 60]);
  assert.deepEqual(nights.map(n => n.awake), [0, 12, 0, 0, 0, 0, 0]);
  assert.deepEqual(nights.map(n => n.inBed), [0, 0, 0, 0, 0, 400, 0]);
  assert.deepEqual(nights[6], {
    night: '2026-11-02', asleep: 372, core: 252, deep: 60, rem: 60, awake: 0, inBed: 0,
    start: bj('2026-11-01T23:48'), end: bj('2026-11-02T06:00'),
  });
  const prev = sleepNights(p.sleep, '2026-10-26', 7);
  assert.deepEqual(prev.map(n => n.asleep), [450, 450, 420, 420, 480, null, 450]);
  assert.deepEqual(prev[5], { night: '2026-10-25', asleep: null, core: 0, deep: 0, rem: 0, awake: 0, inBed: 0, start: null, end: null });
});

test('每晚睡眠：跨过 18 点的片段在 18 点切开分到两晚；只有卧床没有睡着的那晚，睡着记 null', () => {
  const seg = (a, b, stage) => ({ start: bj(a), end: bj(b), stage });
  const nights = sleepNights([
    seg('2026-11-01T17:00', '2026-11-01T19:00', 'asleep'),
    seg('2026-11-01T23:00', '2026-11-02T07:00', 'asleep'),
    seg('2026-11-02T01:00', '2026-11-02T02:00', 'deep'),
    seg('2026-11-02T22:00', '2026-11-03T06:00', 'inBed'),
  ], '2026-11-03', 3);
  assert.deepEqual(nights.map(n => [n.night, n.asleep, n.deep, n.inBed]), [
    ['2026-11-01', 60, 0, 0], ['2026-11-02', 540, 60, 0], ['2026-11-03', null, 0, 480],
  ]);
  assert.deepEqual([nights[1].start, nights[1].end], [bj('2026-11-01T18:00'), bj('2026-11-02T07:00')]);
  assert.deepEqual([nights[2].start, nights[2].end], [null, null]);
});

test('总览：以导出那天为准；7 晚平均、前 7 晚平均、深睡和快速动眼平均；步数昨天、今天到导出为止、30 天平均', () => {
  const p = parseHealthExport(TEXT);
  const v = healthView(p, NOW);
  assert.equal(v.exportedAt, '2026-11-02T00:15:00.000Z');
  assert.equal(v.anchor, '2026-11-02');
  assert.equal(v.ageHours, 3.3);
  assert.equal(v.stale, false);
  assert.deepEqual(v.sleep, {
    nights: sleepNights(p.sleep, '2026-11-02', 7),
    avg: 401, prevAvg: 445, counted: 7, avgDeep: 52, avgRem: 50,
  });
  assert.deepEqual(v.steps, {
    week: [
      { date: '2026-10-26', steps: 9000 }, { date: '2026-10-27', steps: 8000 }, { date: '2026-10-28', steps: 6000 },
      { date: '2026-10-29', steps: 10000 }, { date: '2026-10-30', steps: 5500 }, { date: '2026-10-31', steps: 7300 },
      { date: '2026-11-01', steps: 4820 },
    ],
    yesterday: 4820, today: 1200, avg30: 7240, counted30: 29,
  });
  assert.deepEqual(v.unknownLabels, ['未知类型']);
  assert.deepEqual(Object.keys(v), ['exportedAt', 'anchor', 'ageHours', 'stale', 'sleep', 'steps', 'unknownLabels', 'trends']);
  // 超过 36 小时没导出就算过时
  const late = healthView(p, NOW + 34 * 3600e3);
  assert.deepEqual([late.ageHours, late.stale], [37.3, true]);
});

test('总览：数据少的时候——缺的天记 null；30 天里不到 7 天有步数不算平均；前 7 晚不到 3 晚有记录不算平均', () => {
  const v = healthView(parseHealthExport(mini()), NOW);
  assert.deepEqual(v.steps.week.map(d => d.steps), [null, null, null, null, null, null, 4820]);
  assert.deepEqual([v.steps.yesterday, v.steps.today, v.steps.avg30, v.steps.counted30], [4820, 1200, null, 1]);
  assert.deepEqual([v.sleep.avg, v.sleep.prevAvg, v.sleep.counted, v.sleep.avgDeep, v.sleep.avgRem], [372, null, 1, 0, 0]);
  const empty = healthView(parseHealthExport(mini({ stepDates: [], steps: [], starts: [], ends: [], types: [] })), NOW);
  assert.deepEqual([empty.sleep.avg, empty.sleep.counted, empty.sleep.avgDeep, empty.sleep.avgRem], [null, 0, null, null]);
  assert.deepEqual([empty.steps.yesterday, empty.steps.today, empty.steps.avg30, empty.steps.counted30], [null, null, null, 0]);
});

test('给 DeepSeek 的汇总：只有数字和指标名，过得了 checkSummary', () => {
  const s = healthSummary(healthView(parseHealthExport(TEXT), NOW));
  assert.deepEqual(s, {
    period: '2026-10-27~2026-11-02',
    metrics: [
      { label: '平均睡眠', value: 6.7, unit: '小时', compare: 7.4, compareLabel: '前 7 晚' },
      { label: '每晚睡眠', series: [7, 6.8, 7.4, 6.5, 7, 5.9, 6.2], unit: '小时' },
      { label: '有睡眠记录', value: 7, unit: '晚' },
      { label: '平均深睡', value: 52, unit: '分钟' },
      { label: '平均快速动眼睡眠', value: 50, unit: '分钟' },
      { label: '昨天步数', value: 4820, unit: '步', compare: 7240, compareLabel: '30 天平均' },
      { label: '近 7 天每天步数', series: [9000, 8000, 6000, 10000, 5500, 7300, 4820], unit: '步' },
    ],
  });
  assert.deepEqual(checkSummary('health', s), s);
});

test('给 DeepSeek 的汇总：数据过时附导出距今、步数不足 7 天附天数、次要指标昨天缺值回退 lastKnown', () => {
  const staleView = {
    anchor: '2026-11-02',
    ageHours: 48.6,
    stale: true,
    sleep: { avg: 400, prevAvg: null, nights: [{ asleep: 400 }], counted: 1, avgDeep: null, avgRem: null },
    steps: {
      week: [{ date: '2026-11-01', steps: 4820 }, { date: '2026-11-02', steps: null }],
      yesterday: 4820,
      avg30: null,
    },
    hrv: { yesterday: null, lastKnown: { value: 44, date: '2026-10-31' }, avg30: 42 },
  };
  const s = healthSummary(staleView);
  assert.ok(s.metrics.some(m => m.label === '导出距今' && m.value === 49 && m.unit === '小时'));
  assert.ok(s.metrics.some(m => m.label === '有步数记录' && m.value === 1 && m.unit === '天'));
  assert.ok(s.metrics.some(m => m.label === '心率变异性' && m.value === 44 && m.unit === '毫秒' && m.compare === 42));
  assert.deepEqual(checkSummary('health', s), s);
});

test('给 DeepSeek 的汇总：缺哪项就不报哪项；什么都没有返回 null', () => {
  const stepsOnly = healthSummary(healthView(parseHealthExport(mini({ starts: [], ends: [], types: [] })), NOW));
  assert.deepEqual(stepsOnly, {
    period: '2026-10-27~2026-11-02',
    metrics: [
      { label: '昨天步数', value: 4820, unit: '步' },
      { label: '有步数记录', value: 1, unit: '天' },
      { label: '近 7 天每天步数', series: [4820], unit: '步' },
    ],
  });
  assert.deepEqual(checkSummary('health', stepsOnly), stepsOnly);
  const sleepOnly = healthSummary(healthView(parseHealthExport(mini({ stepDates: [], steps: [], types: ['睡眠'] })), NOW));
  assert.deepEqual(sleepOnly.metrics, [
    { label: '平均睡眠', value: 6.2, unit: '小时' },
    { label: '每晚睡眠', series: [6.2], unit: '小时' },
    { label: '有睡眠记录', value: 1, unit: '晚' },
  ]);
  assert.equal(healthSummary(healthView(parseHealthExport(mini({ stepDates: [], steps: [], starts: [], ends: [], types: [] })), NOW)), null);
});

test('健康导出 v2：支持静息心率、心率变异性、活动能量、站立小时、距离与呼吸率', () => {
  const v2Text = [
    '中控台健康导出 v2',
    '导出于', '2026-11-02T08:15:00+08:00',
    '步数日期', '2026-11-01', '2026-11-02',
    '步数', '8000', '1500',
    '睡眠开始', '2026-11-01T23:30:00+08:00',
    '睡眠结束', '2026-11-02T07:00:00+08:00',
    '睡眠类型', '核心睡眠',
    '静息心率日期', '2026-11-01', '2026-11-02',
    '静息心率', '62', '60',
    '心率变异性日期', '2026-11-01',
    '心率变异性', '55',
    '活动能量日期', '2026-11-01',
    '活动能量', '450',
    '步行跑步距离日期', '2026-11-01',
    '步行跑步距离', '5.2',
    '站立小时日期', '2026-11-01',
    '站立小时', '12',
    '睡眠呼吸率日期', '2026-11-01',
    '睡眠呼吸率', '14.5',
    '完',
  ].join('\n');

  const parsed = parseHealthExport(v2Text);
  assert.equal(parsed.restingHeartRate.length, 2);
  assert.equal(parsed.restingHeartRate[0].value, 62);
  assert.equal(parsed.hrv[0].value, 55);
  assert.equal(parsed.activeEnergy[0].value, 450);
  assert.equal(parsed.distance[0].value, 5.2);
  assert.equal(parsed.standHours[0].value, 12);
  assert.equal(parsed.respiratoryRate[0].value, 14.5);

  const view = healthView(parsed, NOW);
  assert.equal(view.restingHeartRate.yesterday, 62);
  assert.equal(view.hrv.yesterday, 55);
  assert.equal(view.activeEnergy.yesterday, 450);
  assert.equal(view.distance.yesterday, 5.2);
  assert.equal(view.standHours.yesterday, 12);
  assert.equal(view.respiratoryRate.yesterday, 14.5);

  const summary = healthSummary(view);
  assert.ok(summary.metrics.some(m => m.label === '静息心率' && m.value === 62 && m.unit === '次/分'));
  assert.ok(summary.metrics.some(m => m.label === '心率变异性' && m.value === 55 && m.unit === '毫秒'));
  assert.ok(summary.metrics.some(m => m.label === '活动能量' && m.value === 450 && m.unit === '千卡'));
  assert.ok(summary.metrics.some(m => m.label === '步行跑步距离' && m.value === 5.2 && m.unit === '公里'));
  assert.ok(summary.metrics.some(m => m.label === '站立时长' && m.value === 12 && m.unit === '小时'));
  assert.ok(summary.metrics.some(m => m.label === '睡眠呼吸率' && m.value === 14.5 && m.unit === '次/分'));
  assert.deepEqual(checkSummary('health', summary), summary);
});

test('健康导出：不带睡眠类型时，默认作为 asleep 阶段解析并正常汇总', () => {
  const text = [
    '中控台健康导出 v2',
    '导出于', '2026-11-02T08:15:00+08:00',
    '步数日期', '2026-11-01T00:00:00+08:00', '2026-11-02T00:00:00+08:00',
    '步数', '4,820', '1200',
    '睡眠开始', '2026-11-01T23:48:00+08:00',
    '睡眠结束', '2026-11-02T06:00:00+08:00',
    '静息心率日期', '2026-11-01',
    '静息心率', '62',
    '完',
  ].join('\n');

  const parsed = parseHealthExport(text);
  assert.equal(parsed.sleep.length, 1);
  assert.deepEqual(parsed.sleep[0], {
    start: bj('2026-11-01T23:48'),
    end: bj('2026-11-02T06:00'),
    stage: 'asleep',
  });
  assert.equal(parsed.restingHeartRate[0].value, 62);
  assert.equal(parsed.hrv, undefined);

  const view = healthView(parsed, NOW);
  assert.equal(view.sleep.avg, 372);
  assert.equal(view.sleep.avgDeep, null);
  assert.equal(view.sleep.avgRem, null);
  assert.equal(view.restingHeartRate.yesterday, 62);

  const summary = healthSummary(view);
  assert.ok(summary.metrics.some(m => m.label === '平均睡眠' && m.value === 6.2 && m.unit === '小时'));
  assert.ok(summary.metrics.some(m => m.label === '静息心率' && m.value === 62 && m.unit === '次/分'));
  assert.ok(!summary.metrics.some(m => m.label === '心率变异性'));
  assert.ok(!summary.metrics.some(m => m.label === '平均深睡'));
});

test('健康导出：支持 RFC 2822 日期与「心脏变异性」别名', () => {
  const text = [
    '中控台健康导出 v2',
    '导出于', '2026-11-04T00:32:10+08:00',
    '步数日期', '2026-11-01T00:00:00+08:00',
    '步数', '4,820',
    '睡眠开始',
    '睡眠结束',
    '心率变异性日期',
    '心脏变异性',
    '站立小时日期', 'Sun, 04 Oct 2026 11:30:00 +0800',
    '站立小时', '12',
    '完',
  ].join('\n');

  const parsed = parseHealthExport(text);
  assert.equal(parsed.standHours.length, 1);
  assert.equal(parsed.standHours[0].date, '2026-10-04');
  assert.equal(parsed.standHours[0].value, 12);
  assert.deepEqual(parsed.hrv, []);
});

// 只写要测的那几节，其余用最简单的步数占位
const v2 = sections => [
  '中控台健康导出 v2', '导出于', '2026-11-02T08:15:00+08:00', '步数日期', '2026-11-01', '步数', '8000',
  ...Object.entries(sections).flatMap(([name, lines]) => [name, ...lines]), '完',
].join('\n');

test('健康导出 v2：同一天有多条时，累计的相加（能量、距离、站立），体征取平均（静息心率、HRV、呼吸率）', () => {
  const day = ['2026-11-01T08:00:00+08:00', '2026-11-01T20:00:00+08:00'];
  const p = parseHealthExport(v2({
    静息心率日期: day, 静息心率: ['60', '65'],
    心率变异性日期: day, 心率变异性: ['40', '51'],
    活动能量日期: day, 活动能量: ['100.4', '200.4'],
    步行跑步距离日期: day, 步行跑步距离: ['1.24', '2.04'],
    站立小时日期: day, 站立小时: ['3', '4'],
    睡眠呼吸率日期: day, 睡眠呼吸率: ['14', '15'],
  }));
  const one = value => [{ date: '2026-11-01', value }];
  assert.deepEqual(p.restingHeartRate, one(63));
  assert.deepEqual(p.hrv, one(46));
  assert.deepEqual(p.activeEnergy, one(301));
  assert.deepEqual(p.distance, one(3.3));
  assert.deepEqual(p.standHours, one(7));
  assert.deepEqual(p.respiratoryRate, one(14.5));
});

test('站立：有一天超过 24 就说明快捷指令给的是分钟（iOS 的「站立时间」），全部换算成小时；都不超过 24 才当小时', () => {
  const dates = ['2026-10-30', '2026-10-31', '2026-11-01'];
  const minutes = parseHealthExport(v2({ 站立小时日期: dates, 站立小时: ['90', '12', '150'] }));
  assert.deepEqual(minutes.standHours.map(d => d.value), [1.5, 0.2, 2.5]);
  const view = healthView(minutes, NOW);
  assert.deepEqual([view.standHours.yesterday, view.standHours.avg7], [2.5, 1.4]);
  assert.ok(healthSummary(view).metrics.some(m => m.label === '站立时长' && m.value === 2.5 && m.unit === '小时'));
  const hours = parseHealthExport(v2({ 站立小时日期: dates, 站立小时: ['9', '12', '11'] }));
  assert.deepEqual(hours.standHours.map(d => d.value), [9, 12, 11]);
});

test('静息心率、HRV、呼吸率是 0 表示那天没数据：不记，也不把平均拉低；活动量的 0 照常保留', () => {
  const p = parseHealthExport(v2({ 静息心率日期: ['2026-10-31', '2026-11-01'], 静息心率: ['60', '0'] }));
  assert.deepEqual(p.restingHeartRate, [{ date: '2026-10-31', value: 60 }]);
  assert.equal(healthView(p, NOW).restingHeartRate.yesterday, null);
  const q = parseHealthExport(v2({ 活动能量日期: ['2026-11-01'], 活动能量: ['0'] }));
  assert.deepEqual(q.activeEnergy, [{ date: '2026-11-01', value: 0 }]);
});

test('节写了但内容是空的：记进 empty，界面和飞书回复才能说清楚没读到；根本没写这一节的不算', () => {
  const p = parseHealthExport(v2({
    睡眠开始: [], 睡眠结束: [], 睡眠类型: [], // 11-03 真实导出就是这个形状
    心率变异性日期: [], 心脏变异性: [],
    静息心率日期: ['2026-11-01'], 静息心率: ['0'],
    活动能量日期: ['2026-11-01'], 活动能量: ['300'],
  }));
  assert.deepEqual(p.empty, ['睡眠', '静息心率', '心率变异性']);
  assert.deepEqual(healthView(p, NOW).empty, ['睡眠', '静息心率', '心率变异性']);
  assert.deepEqual(exportedMetrics(p), ['步数', '活动能量']);
  const full = parseHealthExport(v2({ 活动能量日期: ['2026-11-01'], 活动能量: ['300'] }));
  assert.equal(full.empty, undefined);
  assert.equal(healthView(full, NOW).empty, undefined);
});

test('身体页的趋势：截至导出前一天的 30 天，每天一个数；没记录是 null；没导出的指标没有这一项', () => {
  const p = parseHealthExport(v2({ 静息心率日期: ['2026-10-31', '2026-11-01'], 静息心率: ['60', '62'], 活动能量日期: ['2026-11-01'], 活动能量: ['300'] }));
  const t = healthView(p, NOW).trends;
  assert.equal(t.steps.length, 30);
  assert.deepEqual(t.steps.at(-1), { date: '2026-11-01', value: 8000 });
  assert.deepEqual(t.steps[0], { date: '2026-10-03', value: null });
  assert.deepEqual(t.restingHeartRate.slice(-2), [{ date: '2026-10-31', value: 60 }, { date: '2026-11-01', value: 62 }]);
  assert.deepEqual(t.activeEnergy.at(-1), { date: '2026-11-01', value: 300 });
  assert.equal(t.hrv, undefined);
  assert.equal(healthSummary(healthView(p, NOW)).trends, undefined, '趋势不进给 DeepSeek 的汇总');
});

// 快捷指令每天只发最近几天（飞书自定义机器人一条最多 20 KB），Mac 上把每份并起来
const exportAt = (at, sections) => parseHealthExport(['中控台健康导出 v2', '导出于', `${at}:00+08:00`,
  ...Object.entries({ 步数日期: [], 步数: [], ...sections }).flatMap(([name, lines]) => [name, ...lines]), '完'].join('\n'));
const nightOf = (day, next) => ({ 睡眠开始: [`${day}T23:00:00+08:00`], 睡眠结束: [`${next}T07:00:00+08:00`], 睡眠类型: ['核心睡眠'] });

test('并历史：每天的数新的覆盖旧的（当天的数会越走越多），新导出没有的日子留着', () => {
  const old = exportAt('2026-11-01T08:00', { 步数日期: ['2026-10-31', '2026-11-01'], 步数: ['8000', '500'], 活动能量日期: ['2026-10-31'], 活动能量: ['300'] });
  const fresh = exportAt('2026-11-02T08:00', { 步数日期: ['2026-11-01', '2026-11-02'], 步数: ['9000', '700'] });
  const m = mergeHealth(mergeHealth(null, old), fresh);
  assert.deepEqual(m.steps, [{ date: '2026-10-31', steps: 8000 }, { date: '2026-11-01', steps: 9000 }, { date: '2026-11-02', steps: 700 }]);
  assert.deepEqual(m.activeEnergy, [{ date: '2026-10-31', value: 300 }], '这次没导出这一项，以前的还在');
  assert.equal(m.exportedAt, fresh.exportedAt);
  assert.deepEqual(mergeHealth(m, fresh), m, '同一份并两次，结果一样');
});

test('并历史：新导出覆盖到的时间段，睡眠以新的为准（手表会重新算阶段）；更早的夜晚留着', () => {
  const a = exportAt('2026-11-01T08:00', { 睡眠开始: ['2026-10-30T23:00:00+08:00', '2026-10-31T23:00:00+08:00'], 睡眠结束: ['2026-10-31T07:00:00+08:00', '2026-11-01T07:00:00+08:00'], 睡眠类型: ['核心睡眠', '核心睡眠'] });
  const b = exportAt('2026-11-02T08:00', { 睡眠开始: ['2026-10-31T23:30:00+08:00', '2026-11-01T23:00:00+08:00'], 睡眠结束: ['2026-11-01T06:30:00+08:00', '2026-11-02T07:00:00+08:00'], 睡眠类型: ['深度睡眠', '核心睡眠'] });
  const m = mergeHealth(mergeHealth(null, a), b);
  assert.deepEqual(m.sleep.map(s => [new Date(s.start + 8 * 3600_000).toISOString().slice(5, 16), s.stage]), [
    ['10-30T23:00', 'core'],
    ['10-31T23:30', 'deep'],
    ['11-01T23:00', 'core'],
  ], '10-31 那晚被新导出换掉了');
  const blank = exportAt('2026-11-03T08:00', { 睡眠开始: [], 睡眠结束: [], 睡眠类型: [] });
  assert.equal(mergeHealth(m, blank).sleep.length, m.sleep.length, '这次一条睡眠都没有：不算把以前的改掉');
});

test('并历史：晚到的旧导出（Mac 醒来补拉时可能先收到新的）只补空缺，不改已有的', () => {
  const fresh = exportAt('2026-11-05T08:00', { 步数日期: ['2026-11-04'], 步数: ['9000'], ...nightOf('2026-11-04', '2026-11-05'), 活动能量日期: ['2026-11-04'], 活动能量: ['300'] });
  const late = exportAt('2026-11-02T08:00', {
    步数日期: ['2026-11-01', '2026-11-04'], 步数: ['8000', '1'],
    睡眠开始: ['2026-11-01T23:00:00+08:00', '2026-11-04T23:30:00+08:00'], 睡眠结束: ['2026-11-02T07:00:00+08:00', '2026-11-05T01:00:00+08:00'], 睡眠类型: ['核心睡眠', '深度睡眠'],
    活动能量日期: ['2026-11-01'], 活动能量: ['200'],
  });
  const m = mergeHealth(mergeHealth(null, fresh), late);
  assert.equal(m.exportedAt, fresh.exportedAt);
  assert.deepEqual(m.steps, [{ date: '2026-11-01', steps: 8000 }, { date: '2026-11-04', steps: 9000 }]);
  assert.deepEqual(m.activeEnergy.map(r => r.date), ['2026-11-01', '2026-11-04']);
  assert.equal(m.sleep.length, 2, '和已有夜晚重叠的那段不要');
  assert.deepEqual(m.sleep.map(s => s.stage), ['core', 'core']);
});

test('并历史：「这次没读到」只说以前也没有的；以前读到过的还有数可看', () => {
  const had = exportAt('2026-11-01T08:00', { 步数日期: ['2026-10-31'], 步数: ['8000'], 静息心率日期: ['2026-10-31'], 静息心率: ['60'] });
  const now = exportAt('2026-11-02T08:00', { 步数日期: ['2026-11-01'], 步数: ['9000'], 静息心率日期: [], 静息心率: [], 心率变异性日期: [], 心率变异性: [] });
  assert.deepEqual(now.empty, ['静息心率', '心率变异性']);
  const m = mergeHealth(mergeHealth(null, had), now);
  assert.deepEqual(m.empty, ['心率变异性']);
  assert.deepEqual(m.restingHeartRate, [{ date: '2026-10-31', value: 60 }]);
  assert.deepEqual(mergeHealth(m, exportAt('2026-11-03T08:00', { 步数日期: ['2026-11-02'], 步数: ['1'], 心率变异性日期: ['2026-11-02'], 心率变异性: ['50'] })).empty, undefined);
});

test('并历史：只留要用的：每天的数 90 天，睡眠 30 晚；并出来的能照常算页面', () => {
  const old = exportAt('2026-07-01T08:00', { 步数日期: ['2026-06-30'], 步数: ['1000'], ...nightOf('2026-09-01', '2026-09-02') });
  const fresh = exportAt('2026-11-02T08:00', { 步数日期: ['2026-08-10', '2026-11-01'], 步数: ['2000', '3000'], ...nightOf('2026-11-01', '2026-11-02') });
  const m = mergeHealth(mergeHealth(null, old), fresh);
  assert.deepEqual(m.steps.map(s => s.date), ['2026-08-10', '2026-11-01'], '6 月 30 日超过 90 天了');
  assert.equal(m.sleep.length, 1, '9 月初那晚超过 30 晚了');
  const v = healthView(m, Date.parse('2026-11-02T03:30:00Z'));
  assert.equal(v.steps.yesterday, 3000);
  assert.equal(v.sleep.nights.at(-1).asleep, 480);
});
