import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agendaFrom } from '../server/lib/agenda.mjs';

const now = { year: 2026, month: 11, day: 21, hour: 10, minute: 0 };
const item = (body, extra = {}) => ({ title: '甲', body, tier: 'side', checked: false, ...extra });

test('agendaFrom: 只认两位数月日，不把编号、完整年份或路径当日期', () => {
  const result = agendaFrom([item('1-3；R1-2；2026-11-25；a/11-25；x11-25；.11-25；-11-25；111-25；11-25/file；11-25 核验')], now);
  assert.deepEqual(result.map(x => x.text), ['11-25 核验']);
});

test('agendaFrom: 明天和第 30 天包含，今天和第 31 天排除', () => {
  const result = agendaFrom([item('11-21 今天；11-22 明天；12-21 第三十天；12-22 第三十一天')], now);
  assert.deepEqual(result.map(x => [x.md, x.inDays]), [['11-22', 1], ['12-21', 30]]);
  assert.deepEqual(agendaFrom([item('11-23')], now, { days: 1 }), []);
});

test('agendaFrom: 跨年按北京日期计算，并跳过不存在的月日', () => {
  const result = agendaFrom([item('01-05 新年；12-21 明天；02-30；13-01；00-10；12-00；11-31')], { ...now, month: 12, day: 20 });
  assert.deepEqual(result.map(x => [x.date, x.inDays]), [['2026-12-21', 1], ['2027-01-05', 16]]);
  assert.deepEqual(agendaFrom([item('02-30；02-29')], { ...now, month: 2, day: 1 }), []);
  assert.equal(agendaFrom([item('02-29')], { ...now, year: 2028, month: 2, day: 1 })[0].inDays, 28);
});

test('agendaFrom: 勾掉、冻结、备选不算，watch 和标题字段保留', () => {
  const items = [item('11-25', { checked: true }), item('11-25', { tier: 'frozen' }), item('11-25', { tier: 'backup' }), item('11-25 核验', { tier: 'watch' })];
  assert.deepEqual(agendaFrom(items, now), [{ date: '2026-11-25', md: '11-25', weekday: '周三', inDays: 4, time: null, until: null, key: '甲', title: '甲', text: '11-25 核验', tier: 'watch', watch: true }]);
});

test('agendaFrom: 三种范围只记开始，结束不单列，独立提到结束日仍保留', () => {
  for (const dash of ['—', '–', '~']) {
    const result = agendaFrom([item(`12-01${dash}12-06 打印；12-06 笔试`)], now);
    assert.deepEqual(result.map(x => [x.md, x.until, x.text]), [['12-01', '12-06', `12-01${dash}12-06 打印`], ['12-06', null, '12-06 笔试']]);
    assert.deepEqual(agendaFrom([item(`11-21${dash}11-25 范围`)], now), []);
  }
});

test('agendaFrom: 取日期所在小句、第一处合法时刻，去掉不成对括号并截短', () => {
  const result = agendaFrom([item('别的事。前言；（11-25 9:05 核验 22:00，后续）\n11-26 「保留」')], now);
  assert.equal(result[0].text, '11-25 9:05 核验 22:00');
  assert.equal(result[0].time, '09:05');
  assert.equal(result[1].text, '11-26 「保留」');
  assert.equal(result[1].time, null);
  const long = agendaFrom([item(`11-25 ${'字'.repeat(70)}`)], now)[0];
  assert.equal(long.text, `11-25 ${'字'.repeat(54)}…`);
});

test('agendaFrom: 同条同日保留第一次，日期、时刻、看板顺序排序，max 截断且不改输入', () => {
  const items = [item('11-25 22:00 第一；11-25 08:00 第二'), item('11-25 无时刻', { title: '乙' }), item('11-25 09:00', { title: '丙' }), item('11-25 09:00', { title: '丁' }), item('11-22 明天', { title: '戊' })];
  const before = structuredClone(items);
  const result = agendaFrom(items, now);
  assert.deepEqual(result.map(x => x.title), ['戊', '乙', '丙', '丁', '甲']);
  assert.equal(result.at(-1).text, '11-25 22:00 第一');
  assert.equal(result[1].watch, false);
  assert.deepEqual(agendaFrom(items, now, { max: 2 }), result.slice(0, 2));
  assert.deepEqual(agendaFrom(items, now, { max: 0 }), []);
  assert.deepEqual(agendaFrom([], now), []);
  assert.deepEqual(items, before);
});

test('agendaFrom: 顿号分开的两件事各带各的时刻，时刻取紧跟在日子后面的', () => {
  const result = agendaFrom([item('11-21 14:58 示例账号自动复盘、11-25 22:00 第一次核验；12-01 北京 09:30 前交表、12-03 下午再看')], now);
  assert.deepEqual(result.map(x => [x.md, x.time, x.text]), [
    ['11-25', '22:00', '11-25 22:00 第一次核验'],
    ['12-01', '09:30', '12-01 北京 09:30 前交表'],
    ['12-03', null, '12-03 下午再看'],
  ]);
  // 同一小句里两个日子：前一个的时刻不会拿到后一个日子后面的
  const two = agendaFrom([item('11-24 开会 11-26 10:00 复查')], now);
  assert.deepEqual(two.map(x => [x.md, x.time]), [['11-24', null], ['11-26', '10:00']]);
});

test('agendaFrom: 「已于」的历史记录不进日程（年底不把今年 1 月做过的事当成明年的日子）', () => {
  const result = agendaFrom([item('已于 01-05 提交初稿；01-06 复查')], { ...now, month: 12, day: 20 });
  assert.deepEqual(result.map(x => [x.date, x.text]), [['2027-01-06', '01-06 复查']]);
});

test('agendaFrom: 句首的「下一步：」不进日程那一小句', () => {
  const [entry] = agendaFrom([item('现状。下一步：11-22（明天）做线上面试')], now);
  assert.equal(entry.text, '11-22（明天）做线上面试');
});
