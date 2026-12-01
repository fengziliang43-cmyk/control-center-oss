// 白话解读的纯函数：检查汇总数字、拼提示词、检查回答、算指纹；汇总登记处。不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPLAIN_KINDS, EXPLAIN_MAX_TOKENS, REFS, checkSummary, buildExplainMessages, parseExplainReply, summaryHash,
} from '../server/lib/explain.mjs';
import { provideSummary, getSummary } from '../server/lib/summaries.mjs';

const GOOD = {
  period: '2026-10-27~2026-11-02',
  metrics: [
    { label: '平均睡眠', value: 6.8, unit: '小时', compare: 7.1, compareLabel: '前 7 天' },
    { label: '每晚睡眠', series: [7.1, 6.8, 7.4], unit: '小时' },
    { label: '日均步数', value: 4820 },
  ],
};

test('类别和依据表：三类数据；五条依据，每条都有名字和要点', () => {
  assert.deepEqual(Object.keys(EXPLAIN_KINDS), ['health', 'calendar', 'screentime']);
  assert.deepEqual(Object.values(EXPLAIN_KINDS), ['健康', '提醒事项和日历', '屏幕使用时间']);
  assert.ok(EXPLAIN_MAX_TOKENS > 0 && EXPLAIN_MAX_TOKENS <= 8192);
  assert.deepEqual(Object.keys(REFS), ['who-2020', 'cn-pa-2021', 'aasm-2015', 'zdx-9', 'steps-2022']);
  for (const r of Object.values(REFS)) {
    assert.deepEqual(Object.keys(r), ['name', 'point']);
    assert.ok(typeof r.name === 'string' && r.name.length > 4);
    assert.ok(typeof r.point === 'string' && r.point.length > 4);
  }
});

test('检查汇总：合格的整理出来（去掉首尾空格，键按固定顺序）', () => {
  const messy = {
    metrics: [
      { unit: '小时', compareLabel: ' 前 7 天 ', compare: 7.1, value: 6.8, label: ' 平均睡眠 ' },
      { label: '每晚睡眠', series: [7.1, 6.8, 7.4], unit: '小时' },
      { label: '日均步数', value: 4820 },
    ],
    period: ' 2026-10-27~2026-11-02 ',
  };
  const s = checkSummary('health', messy);
  assert.deepEqual(s, GOOD);
  assert.deepEqual(Object.keys(s), ['period', 'metrics']);
  assert.deepEqual(Object.keys(s.metrics[0]), ['label', 'value', 'unit', 'compare', 'compareLabel']);
  assert.deepEqual(Object.keys(s.metrics[1]), ['label', 'series', 'unit']);
  assert.notEqual(s.metrics[1].series, messy.metrics[1].series, 'series 要复制一份');
});

test('检查汇总：边界值都放行', () => {
  const s = checkSummary('screentime', {
    period: 'x'.repeat(40),
    metrics: [
      { label: '长'.repeat(20), series: Array(31).fill(0), unit: '单'.repeat(8), compare: -1.5, compareLabel: '比'.repeat(12) },
      ...Array.from({ length: 19 }, (_, i) => ({ label: `第${i}项`, value: i })),
    ],
  });
  assert.equal(s.metrics.length, 20);
});

test('检查汇总：不合格的一律抛错，错误带 code BAD_SUMMARY', () => {
  const m = extra => ({ period: 'p', metrics: [{ label: '步数', value: 1, ...extra }] });
  const bads = [
    ['health', null],
    ['health', []],
    ['health', 'x'],
    ['nope', GOOD],
    ['health', { ...GOOD, raw: [] }],
    ['health', { metrics: GOOD.metrics }],
    ['health', { period: '  ', metrics: GOOD.metrics }],
    ['health', { period: 'x'.repeat(41), metrics: GOOD.metrics }],
    ['health', { period: 'p', metrics: [] }],
    ['health', { period: 'p', metrics: Array.from({ length: 21 }, () => ({ label: 'a', value: 1 })) }],
    ['health', { period: 'p', metrics: [null] }],
    ['health', { period: 'p', metrics: [[1]] }],
    ['health', m({ title: '会议' })],
    ['health', { period: 'p', metrics: [{ label: '', value: 1 }] }],
    ['health', { period: 'p', metrics: [{ label: '长'.repeat(21), value: 1 }] }],
    ['health', m({ value: NaN })],
    ['health', m({ value: Infinity })],
    ['health', m({ value: '1' })],
    ['health', m({ series: [1] })],
    ['health', { period: 'p', metrics: [{ label: '步数' }] }],
    ['health', { period: 'p', metrics: [{ label: '步数', series: [] }] }],
    ['health', { period: 'p', metrics: [{ label: '步数', series: Array(32).fill(1) }] }],
    ['health', { period: 'p', metrics: [{ label: '步数', series: [1, NaN] }] }],
    ['health', { period: 'p', metrics: [{ label: '步数', series: 'x' }] }],
    ['health', m({ unit: '' })],
    ['health', m({ unit: '单'.repeat(9) })],
    ['health', m({ compare: '7' })],
    ['health', m({ compareLabel: '' })],
    ['health', m({ compareLabel: '比'.repeat(13) })],
  ];
  for (const [kind, s] of bads) {
    assert.throws(() => checkSummary(kind, s), err => err.code === 'BAD_SUMMARY', JSON.stringify([kind, s]));
  }
});

test('解读提示词：系统提示讲规则、列全部依据和 json 格式；用户消息只有类别、时间段和每项数字', () => {
  const msgs = buildExplainMessages('health', GOOD);
  assert.equal(msgs.length, 2);
  const [sys, user] = msgs;
  assert.equal(sys.role, 'system');
  assert.equal(user.role, 'user');
  assert.match(sys.content, /json/i);
  assert.ok(sys.content.includes('「健康」'));
  assert.ok(sys.content.includes('不做诊断'));
  assert.ok(sys.content.includes('"headline"') && sys.content.includes('"points"') && sys.content.includes('"caveat"'));
  for (const [id, r] of Object.entries(REFS)) assert.ok(sys.content.includes(`${id}：${r.name}——${r.point}`), id);
  assert.equal(user.content, [
    '健康，2026-10-27~2026-11-02：',
    '- 平均睡眠：6.8小时（前 7 天：7.1小时）',
    '- 每晚睡眠：7.1、6.8、7.4小时',
    '- 日均步数：4820',
  ].join('\n'));
});

test('解读提示词：给了对比数没给说明时写「对比」', () => {
  const [, user] = buildExplainMessages('screentime', { period: '今天', metrics: [{ label: '总时长', value: 400, unit: '分钟', compare: 350 }] });
  assert.equal(user.content, '屏幕使用时间，今天：\n- 总时长：400分钟（对比：350分钟）');
});

test('检查解读：合格的整理出来；依据编号不在表里就当没写；带上依据全名', () => {
  const r = parseExplainReply(JSON.stringify({
    headline: ' 这周睡得偏少 ',
    points: [
      { text: ' 平均 6.8 小时，低于成人建议的 7 小时 ', ref: 'aasm-2015' },
      { text: '步数偏少', ref: 'made-up-2024' },
      { text: '周末补觉', ref: 5 },
      { text: '没给编号' },
    ],
    caveat: ' 只是手表估计 ',
    extra: 1,
  }));
  assert.deepEqual(r, {
    headline: '这周睡得偏少',
    points: [
      { text: '平均 6.8 小时，低于成人建议的 7 小时', ref: 'aasm-2015', refName: REFS['aasm-2015'].name },
      { text: '步数偏少', ref: '', refName: '' },
      { text: '周末补觉', ref: '', refName: '' },
      { text: '没给编号', ref: '', refName: '' },
    ],
    caveat: '只是手表估计',
  });
});

test('检查解读：最多 4 条，空的和坏的跳过；太长的截断（结论 60、每条 120、提醒 120）；提醒缺了或不是字符串当空串', () => {
  const r = parseExplainReply(JSON.stringify({
    headline: '结'.repeat(80),
    points: [null, 'x', { text: '  ' }, { text: 5 }, { text: '一'.repeat(150) }, { text: '二' }, { text: '三' }, { text: '四' }, { text: '五' }],
  }));
  assert.equal(r.headline.length, 60);
  assert.deepEqual(r.points.map(p => p.text), ['一'.repeat(120), '二', '三', '四']);
  assert.equal(r.caveat, '');
  assert.equal(parseExplainReply(JSON.stringify({ headline: 'x', points: [{ text: 'y' }], caveat: '提'.repeat(200) })).caveat.length, 120);
  assert.equal(parseExplainReply(JSON.stringify({ headline: 'x', points: [{ text: 'y' }], caveat: 5 })).caveat, '');
});

test('检查解读：不合格的一律抛错，错误带 code BAD_REPLY', () => {
  for (const bad of ['', '  ', 'not json', '[]', 'null', '{"points":[{"text":"x"}]}', '{"headline":"  ","points":[{"text":"x"}]}', '{"headline":"x"}', '{"headline":"x","points":"y"}', '{"headline":"x","points":[]}', '{"headline":"x","points":[{"text":""}]}', '{"headline":5,"points":[{"text":"x"}]}']) {
    assert.throws(() => parseExplainReply(bad), err => err.code === 'BAD_REPLY', bad);
  }
});

test('指纹：同一份汇总（键顺序不同也算同一份）指纹相同；数字或类别变了就不同', () => {
  const a = checkSummary('health', GOOD);
  const b = checkSummary('health', { metrics: GOOD.metrics.map(x => Object.fromEntries(Object.entries(x).reverse())), period: GOOD.period });
  assert.match(summaryHash('health', a), /^[0-9a-f]{64}$/);
  assert.equal(summaryHash('health', a), summaryHash('health', b));
  assert.notEqual(summaryHash('health', a), summaryHash('screentime', a));
  const c = checkSummary('health', { ...GOOD, metrics: [{ ...GOOD.metrics[0], value: 6.9 }, ...GOOD.metrics.slice(1)] });
  assert.notEqual(summaryHash('health', a), summaryHash('health', c));
});

test('汇总登记处：各模块登记取数函数，没登记或取不到的给 null', async () => {
  assert.equal(await getSummary('health'), null);
  provideSummary('health', async () => ({ period: 'p', metrics: [] }));
  assert.deepEqual(await getSummary('health'), { period: 'p', metrics: [] });
  provideSummary('calendar', () => undefined);
  assert.equal(await getSummary('calendar'), null);
});
