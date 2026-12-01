// 身体页拼出来的内容（web/body.js 是纯字符串）。数据走真实的解析和汇总，只有文字小工具是假的。
// 外观在浏览器里看；这里只守「什么情况显示什么」和「图里的字不跟着窗口缩放」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthView, parseHealthExport } from '../server/lib/health.mjs';
import { BODY_METRICS, bodyPage, metricSheet } from '../web/body.js';

const NOW = Date.parse('2026-11-02T03:30:00Z'); // 北京时间 11-02 11:30
const realEsc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const t = {
  esc: realEsc, ago: () => '2 小时前', keyMD: d => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`, keyWeek: () => '日',
  hmText: m => `${Math.floor(m / 60)} 小时 ${m % 60} 分`, todayKey: () => '2026-11-02', yesterdayText: () => '昨天', sleepNote: () => '比平均少一点',
  IC: { sleep: '', move: '' }, chartSize: { W: 453, H: 250 }, explain: '',
};
const exported = sections => parseHealthExport([
  '中控台健康导出 v2', '导出于', '2026-11-02T08:15:00+08:00', '步数日期', '2026-11-01', '步数', '8000',
  ...Object.entries(sections).flatMap(([name, lines]) => [name, ...lines]), '完',
].join('\n'));
const page = sections => bodyPage(healthView(exported(sections), NOW), null, t);
const SLEEP = { 睡眠开始: ['2026-11-01T23:30:00+08:00'], 睡眠结束: ['2026-11-02T07:00:00+08:00'], 睡眠类型: ['核心睡眠'] };

test('还没收到数据：只有一张说明卡，点开是设置步骤', () => {
  const p = bodyPage(null, null, t);
  assert.match(p.brief, /还没收到 iPhone 的健康数据/);
  assert.match(p.board, /data-act="health-setup"/);
  assert.ok(!p.board.includes('data-act="body-metric"'));
  assert.match(bodyPage(null, { status: 'bad', message: '格式不对的原因' }, t).board, /格式不对的原因/);
});

test('导出了但读不到的指标说「这次没读到」，点开看设置；没导出的不占地方', () => {
  const p = page({ 睡眠开始: [], 睡眠结束: [], 睡眠类型: [], 静息心率日期: [], 静息心率: [], 活动能量日期: ['2026-11-01'], 活动能量: ['300'] });
  assert.match(p.brief, /这次没读到/);
  assert.match(p.board, /静息心率，这次没读到/);
  assert.match(p.board, /data-key="activeEnergy"/);
  assert.ok(!p.board.includes('心率变异性'), '没导出这一项');
  assert.match(p.board, /这次导出没读到睡眠/);
  assert.match(page({}).board, /最近 7 晚没有睡眠记录/, '没导出睡眠这一节，就只说没有记录');
});

test('有睡眠和步数：大卡片画得出来，图的尺寸就是量到的卡片宽度，字不会被缩放', () => {
  const p = page(SLEEP);
  assert.match(p.board, /id="body-sleep"[^>]*data-act="health-detail"/);
  assert.match(p.board, /id="body-steps"[^>]*data-key="steps"/);
  assert.match(p.board, /viewBox="0 0 453 250"/);
  assert.equal(p.board.match(/viewBox="0 0 453 250"/g).length, 2);
});

test('悬停提示带日期和读数，没记录的那天说没有记录；依据写在脚注里', () => {
  const p = page({ 活动能量日期: ['2026-10-31', '2026-11-01'], 活动能量: ['280', '300'] });
  assert.match(p.board, /data-tip="11月1日 · 300 千卡"/);
  assert.match(p.board, /data-tip="10月30日 · 没有记录"/);
  assert.match(p.notes, /AASM/);
  assert.match(p.notes, /诊断学》第 9 版/);
  assert.match(p.notes, /不做诊断/);
});

test('点开指标：新的在上面，30 天每天一行；不认识的指标不开', () => {
  const h = healthView(exported({ 活动能量日期: ['2026-11-01'], 活动能量: ['300'] }), NOW);
  const html = metricSheet('activeEnergy', h, t);
  assert.equal(html.match(/<li/g).length, 30);
  assert.ok(html.indexOf('11月1日') < html.indexOf('10月31日'));
  assert.match(html, /300 千卡/);
  assert.equal(metricSheet('nope', h, t), null);
  assert.equal(metricSheet('hrv', h, t), null, '没导出的没有列表');
  assert.equal(new Set(BODY_METRICS.map(m => m.hex)).size, BODY_METRICS.length, '每个指标一个颜色');
});
