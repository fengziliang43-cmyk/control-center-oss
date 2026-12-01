import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shiftDates } from '../scripts/demo-dates.mjs';

test('ISO 日期时间挪 3 天，时刻和时区写法不变', () => {
  const text = '导出于\n2026-11-02T08:15:00+08:00\n2026-11-02T08:15:00.000Z\n2026-11-02T00:00:00+0800\n';
  assert.equal(shiftDates(text, 3), '导出于\n2026-11-05T08:15:00+08:00\n2026-11-05T08:15:00.000Z\n2026-11-05T00:00:00+0800\n');
});

test('纯日期跨月和跨年', () => {
  assert.equal(shiftDates('2026-10-30', 5), '2026-11-04');
  assert.equal(shiftDates('2026-12-30', 5), '2027-01-04');
  assert.equal(shiftDates('2028-02-28', 2), '2028-03-01');
});

test('负数天向前平移，保留其他字符', () => {
  assert.equal(shiftDates('{"date":"2027-01-02","at":"2026-11-02T08:15:00+08:00"}\n', -3), '{"date":"2026-12-30","at":"2026-10-30T08:15:00+08:00"}\n');
});

test('不是日期的数字和无效日期不动', () => {
  const text = '20261102 10-30 3.0cm 12026-11-02 2026-11-020 2026-02-30 2026-13-01';
  assert.equal(shiftDates(text, 5), text);
});

test('健康 fixture 全文挪 0 天与原文完全相同', () => {
  const text = readFileSync(new URL('./fixtures/apple/health-export.txt', import.meta.url), 'utf8');
  assert.equal(shiftDates(text, 0), text);
});
