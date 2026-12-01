// 天气纯函数单测（server/lib/weather.mjs）：解析早/午/晚气温、体感、降雨时间与风力风向；缺段或长度对不上抛错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { weatherView } from '../server/lib/weather.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'weather-sample.json'), 'utf8'));

test('weatherView：算出每日最值、早午晚气温、体感、降水时段和风力风向', () => {
  const v = weatherView(sample);
  assert.equal(v.date, '2026-11-18');
  assert.equal(v.min, 9);
  assert.equal(v.max, 17);
  assert.equal(v.morning, 9);
  assert.equal(v.afternoon, 17);
  assert.equal(v.evening, 11);
  assert.equal(v.morningFeel, 9);
  assert.equal(v.dayFeel, 14);
  assert.equal(v.rainMax, 60);
  assert.equal(v.rainWhen, '下午');
  assert.equal(v.windLevel, 3);
  assert.equal(v.windDir, '北风');

  // 各小时风向不同时，windDir 应取白天最大风速那一小时的风向（不是第 0 小时）
  const varied = structuredClone(sample);
  varied.hourly.wind_speed_10m = Array.from({ length: 24 }, (_, h) => (h === 15 ? 22 : 5));
  varied.hourly.wind_direction_10m = Array.from({ length: 24 }, (_, h) => (h === 15 ? 180 : 90));
  const v2 = weatherView(varied);
  assert.equal(v2.windDir, '南风');
});

test('weatherView：数组长度不对或缺字段直接抛错', () => {
  const broken = structuredClone(sample);
  broken.hourly.temperature_2m.pop();
  assert.throws(() => weatherView(broken), /bad weather/);

  const missingDaily = structuredClone(sample);
  delete missingDaily.daily;
  assert.throws(() => weatherView(missingDaily), /bad weather/);

  assert.throws(() => weatherView(null), /bad weather/);
});
