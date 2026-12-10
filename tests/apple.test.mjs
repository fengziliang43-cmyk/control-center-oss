// Apple 数据：服务读数据助手写的文件（这里用临时目录里的假数据），整理给总览，并登记给白话解读的汇总数字。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(path.join(tmpdir(), 'cc-apple-'));
process.env.CC_APPLE = dir;
delete process.env.CC_SUMMARY_FIXTURE;
const fixture = name => fileURLToPath(new URL(`./fixtures/apple/${name}`, import.meta.url));
const { appleOverview, readScreenTime } = await import('../server/apple.mjs');
const { getSummary } = await import('../server/lib/summaries.mjs');
const { checkSummary } = await import('../server/lib/explain.mjs');
const { screentimeSummary } = await import('../server/lib/screentime.mjs');
const NOW = Date.parse('2026-11-02T03:30:00Z');
const clear = () => { for (const f of ['health.txt', 'health-icloud.txt', 'health-history.json', 'calendar.json', 'screentime.json', 'status.json']) rmSync(path.join(dir, f), { force: true }); };

test.after(() => rmSync(dir, { recursive: true, force: true }));

test('助手还没写过文件：两类都是 none；跑过但没找到 iPhone 的导出时说清楚', async () => {
  clear();
  assert.deepEqual(await appleOverview(NOW), {
    health: { status: 'none', helperRanAt: null, source: null },
    calendar: { status: 'none' },
    screentime: { status: 'none' },
  });
  writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ version: 1, generatedAt: '2026-11-02T03:20:00.000Z', health: 'missing', healthModifiedAt: null }));
  assert.deepEqual((await appleOverview(NOW)).health, { status: 'none', helperRanAt: '2026-11-02T03:20:00.000Z', source: 'missing' });
  assert.equal(await getSummary('health'), null);
  assert.equal(await getSummary('calendar'), null);
  assert.equal(await getSummary('screentime'), null);
});

test('有数据：总览拿到整理好的样子，白话解读拿到只含数字的汇总', async () => {
  clear();
  copyFileSync(fixture('health-export.txt'), path.join(dir, 'health.txt'));
  copyFileSync(fixture('calendar.json'), path.join(dir, 'calendar.json'));
  copyFileSync(fixture('screentime.json'), path.join(dir, 'screentime.json'));
  const o = await appleOverview(NOW);
  assert.equal(o.health.status, 'ok');
  assert.equal(o.health.sleep.avg, 401);
  assert.equal(o.calendar.status, 'ok');
  assert.equal(o.calendar.calendar.today.length, 5);
  const health = await getSummary('health');
  assert.deepEqual(checkSummary('health', health), health);
  const calendar = await getSummary('calendar');
  assert.deepEqual(checkSummary('calendar', calendar), calendar);
  assert.ok(!JSON.stringify([health, calendar]).includes('组会'));

  assert.equal(o.screentime.status, 'ok');
  assert.equal(o.screentime.yesterday.seconds, 21600);
  // 登记给白话解读的汇总用的是真实的「现在」，昨天有没有记录取决于哪天跑测试，所以这里只查「有就合格」；固定时间的汇总在下面
  const live = await getSummary('screentime');
  assert.ok(live === null || JSON.stringify(checkSummary('screentime', live)) === JSON.stringify(live));
  const screen = screentimeSummary(await readScreenTime(NOW));
  assert.deepEqual(checkSummary('screentime', screen), screen);
  assert.equal(screen.metrics.length, 6);
});

test('屏幕使用时间助手没读到：状态带上，别的都不带；文件坏了说是哪类', async () => {
  clear();
  const raw = JSON.parse(readFileSync(fixture('screentime.json'), 'utf8'));
  writeFileSync(path.join(dir, 'screentime.json'), JSON.stringify({ ...raw, status: 'denied', classes: [], days: [] }));
  assert.deepEqual(await readScreenTime(NOW), { status: 'denied', generatedAt: '2026-11-02T03:25:00.000Z', ageMinutes: 5 });
  assert.equal(await getSummary('screentime'), null);
  writeFileSync(path.join(dir, 'screentime.json'), '{"version":1');
  assert.deepEqual(await readScreenTime(NOW), { status: 'bad', message: '数据助手写的屏幕使用时间文件格式不对' });
  writeFileSync(path.join(dir, 'screentime.json'), JSON.stringify({ ...raw, days: [{ date: '2026-11-01', devices: { mac: { seconds: 60, night: 0, categories: { 微信: 60 } } } }] }));
  assert.equal((await readScreenTime(NOW)).status, 'bad');
});

test('文件坏了：只说是哪一类、哪里不对，不带文件路径', async () => {
  clear();
  writeFileSync(path.join(dir, 'health.txt'), '中控台健康导出 v1\n导出于\n2026-11-02\n步数日期\n步数\n睡眠开始\n睡眠结束\n睡眠类型\n完\n');
  writeFileSync(path.join(dir, 'calendar.json'), '{"version":1');
  const o = await appleOverview(NOW);
  assert.equal(o.health.status, 'bad');
  assert.equal(o.health.code, 'BAD_DATE');
  assert.match(o.health.message, /「导出于」第 1 行/);
  assert.deepEqual(o.calendar, { status: 'bad', message: '数据助手写的日历文件格式不对' });
  assert.ok(!JSON.stringify(o).includes(dir));
  assert.equal(await getSummary('health'), null);

  writeFileSync(path.join(dir, 'health.txt'), Buffer.alloc(4 * 1024 * 1024 + 1, 'a'));
  assert.deepEqual((await appleOverview(NOW)).health, { status: 'error', message: '读不到健康导出' });
});

test('快捷指令每天只发最近几天：Mac 上把每份并起来，页面上的睡眠和趋势不会只剩几天；历史只有自己能读', async () => {
  clear();
  const sleepOf = (start, end) => ['睡眠开始', start, '睡眠结束', end, '睡眠类型', '核心睡眠'];
  const exportOf = (at, stepDate, steps, sleep) => ['中控台健康导出 v2', '导出于', at, '步数日期', stepDate, '步数', steps, ...sleep, '完'].join('\n');
  writeFileSync(path.join(dir, 'health.txt'), exportOf('2026-10-31T08:00:00+08:00', '2026-10-30', '5000', sleepOf('2026-10-30T23:00:00+08:00', '2026-10-31T07:00:00+08:00')));
  assert.equal((await appleOverview(NOW)).health.steps.yesterday, 5000);
  writeFileSync(path.join(dir, 'health.txt'), exportOf('2026-11-02T08:15:00+08:00', '2026-11-01', '8000', sleepOf('2026-11-01T23:00:00+08:00', '2026-11-02T07:00:00+08:00')));
  const h = (await appleOverview(NOW)).health;
  assert.equal(h.status, 'ok');
  assert.equal(h.exportedAt, '2026-11-02T00:15:00.000Z');
  assert.deepEqual(h.steps.week.slice(-3).map(d => d.steps), [5000, null, 8000], '前一份的步数还在');
  assert.deepEqual(h.sleep.nights.filter(n => n.asleep !== null).map(n => n.night), ['2026-10-31', '2026-11-02'], '前一份的睡眠还在');
  assert.equal(statSync(path.join(dir, 'health-history.json')).mode & 0o777, 0o600);
  const before = readFileSync(path.join(dir, 'health-history.json'), 'utf8');
  await appleOverview(NOW);
  assert.equal(readFileSync(path.join(dir, 'health-history.json'), 'utf8'), before, '同一份导出再读一次，什么都不变');
});

test('历史文件写坏了也不影响看最新这份', async () => {
  clear();
  copyFileSync(fixture('health-export.txt'), path.join(dir, 'health.txt'));
  writeFileSync(path.join(dir, 'health-history.json'), '{写坏了');
  assert.equal((await appleOverview(NOW)).health.status, 'ok');
});

test('双通道与坏文件容错：旧 iCloud 不倒灌最新飞书，坏导出不遮蔽已有 30 天历史', async () => {
  clear();
  const exportOf = (at, stepDate, steps) => ['中控台健康导出 v2', '导出于', at, '步数日期', stepDate, '步数', steps, '完'].join('\n');
  // 先有飞书最新导出（11-02，8000 步），又有旧 iCloud 导出（11-01，4000 步）
  writeFileSync(path.join(dir, 'health.txt'), exportOf('2026-11-02T08:15:00+08:00', '2026-11-02', '8000'));
  writeFileSync(path.join(dir, 'health-icloud.txt'), exportOf('2026-11-01T08:15:00+08:00', '2026-11-01', '4000'));
  let h = (await appleOverview(NOW)).health;
  assert.equal(h.status, 'ok');
  assert.equal(h.exportedAt, '2026-11-02T00:15:00.000Z');
  assert.equal(h.steps.today, 8000);
  assert.equal(h.steps.yesterday, 4000);
  assert.equal(h.warning, undefined);

  // 最新导出损坏时：只要 health-history.json 完好，仍返回 ok 保留历史，并带不含路径的 warning
  writeFileSync(path.join(dir, 'health.txt'), '中控台健康导出 v2\n导出于\n2026-11-02T08:15:00+08:00\n步数日期\n2026-11-02\n步数\n8000\n');
  writeFileSync(path.join(dir, 'health-icloud.txt'), '坏掉的截断导出');
  h = (await appleOverview(NOW)).health;
  assert.equal(h.status, 'ok');
  assert.equal(h.steps.today, 8000);
  assert.ok(typeof h.warning === 'string' && h.warning.length > 0);
  assert.ok(!h.warning.includes(dir));
});
