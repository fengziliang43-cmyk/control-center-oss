// 本机页的纯函数测试（server/lib/local.mjs）：用 fixtures/local-fixture.mjs 的固定场景，不起服务、不碰真实引擎。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { clean, durText, cronSlots, scheduleFrom, scheduleLog, scheduleStats, engineView, buildLocalView } from '../server/lib/local.mjs';
import { FIXTURE_NOW, CARD_TEXT_MARK, localScenario, writeScenario } from './fixtures/local-fixture.mjs';
import { scheduleSlots } from '../server/lib/schedule.mjs';

const now = FIXTURE_NOW;
const { state } = localScenario();
const dir = mkdtempSync(path.join(tmpdir(), 'cc-local-'));
const scenario = writeScenario(dir);
after(() => rmSync(dir, { recursive: true, force: true }));

test('文案：路径打码、只留第一行、截长字，时长向下取整', () => {
  assert.equal(clean('读不到 /Users/demo/Desktop/a.json 了'), '读不到 … 了');
  assert.equal(clean('a\nb'), 'a');
  assert.equal(clean('x'.repeat(100)).length, 81);
  assert.equal(clean('04:30 发现到期'), '04:30 发现到期');
  assert.equal(durText(23 * 3600_000 + 10 * 60_000), '23 小时');
  assert.equal(durText(27 * 3600_000), '1 天 3 小时');
  assert.equal(durText(40 * 60_000), '40 分钟');
});

test('引擎：没开、没装、无回应分开显示，正常时给五行和通用规则', () => {
  assert.deepEqual(engineView({ status: 'off' }, now).view, { state: 'off', stateText: '没开', note: '预览和测试时不连引擎', rows: [], rules: [] });
  const down = engineView({ status: 'down', error: '连不上（超时）' }, now).view;
  assert.equal(down.stateText, '没回应');
  assert.equal(down.note, '连不上（超时）');
  assert.equal(engineView({ status: 'not-installed' }, now).view.stateText, '没装');
  const { view } = engineView({ status: 'ok', state }, now);
  assert.deepEqual(view.rows, [
    { label: '接单程序', value: '在线', note: '1 分钟前报到', warn: false },
    { label: '飞书通道', value: '在线', note: '卡片能发到手机', warn: false },
    { label: '等你回答', value: '0 张卡片', note: '', warn: false },
    { label: '今天', value: '45 轮', note: '做了 36 · 没事 9 · 没跑成 0', warn: false },
    { label: '下一次定时', value: '—', note: '', warn: false },
  ]);
  assert.equal(view.rules.length, 1);
  assert.deepEqual(view.rules[0], { name: '引擎自检', trigger: '手机发「引擎测试」', counts: '做了 37 · 没事 12', last: '11-14 22:00 做完了：自检通过' });
  const scheduled = structuredClone(state);
  scheduled.lines.push(
    { name: '每周整理', every: '0 20 * * 0', next: '2026-11-15T20:00:00+08:00' },
    { name: '定时自检', every: '0 * * * *', next: '2026-11-14T23:00:00+08:00' },
  );
  assert.deepEqual(engineView({ status: 'ok', state: scheduled }, now).view.rows.at(-1), { label: '下一次定时', value: '23:00', note: '定时自检', warn: false });
});

test('整份回应：摘要准确，不转出卡片正文和路径', () => {
  const input = { hub: { status: 'ok', state, runs: state.runs }, now };
  const result = buildLocalView(input);
  assert.deepEqual(result.summary, {
    attention: 0, label: '一切正常', items: [],
    brief: '引擎在跑。',
    entry: '后台一切正常',
  });
  assert.ok(!JSON.stringify(result).includes(CARD_TEXT_MARK));
  assert.ok(!JSON.stringify(result).includes('/Users' + '/'));
  assert.deepEqual(result.schedules, []);
});

test('cronSlots 与 scheduleLog：按北京时间展开并识别错过、连续错过、晚跑和按时', () => {
  const NOW = Date.parse('2026-11-17T14:05:00+08:00');
  const dayStart = Date.parse('2026-11-17T00:00:00+08:00');
  const dayEnd = Date.parse('2026-11-17T23:59:00+08:00');
  const scheduled = cronSlots('0 8-22/2 * * *', dayStart, dayEnd);
  assert.equal(scheduled.length, 8);
  assert.equal(scheduled[0], Date.parse('2026-11-17T08:00:00+08:00'));
  assert.equal(scheduled.at(-1), Date.parse('2026-11-17T22:00:00+08:00'));

  const halfHour = cronSlots('*/30 * * * *', Date.parse('2026-11-17T10:00:00+08:00'), Date.parse('2026-11-17T12:00:00+08:00'));
  assert.deepEqual(halfHour, ['10:30', '11:00', '11:30', '12:00'].map(hm => Date.parse(`2026-11-17T${hm}:00+08:00`)));

  const sunFrom = Date.parse('2026-11-15T00:00:00+08:00');
  const sunTo = Date.parse('2026-11-23T00:00:00+08:00');
  const sun0 = cronSlots('0 20 * * 0', sunFrom, sunTo);
  assert.deepEqual(sun0, [Date.parse('2026-11-15T20:00:00+08:00'), Date.parse('2026-11-22T20:00:00+08:00')]);
  assert.deepEqual(cronSlots('0 20 * * 7', sunFrom, sunTo), sun0);

  for (const bad of ['0 25 * * *', '坏的', '0 8 * *']) {
    assert.deepEqual(cronSlots(bad, dayStart, dayEnd), []);
  }

  const schedules = [
    { name: '示例定时检查', cron: '0 8-22/2 * * *' },
    { name: '每周整理', cron: '0 20 * * 0' },
  ];
  const since = Date.parse('2026-11-16T22:08:00+08:00');
  const mkRuns = hms => hms.map(hm => ({ rule: '示例定时检查', createdAt: `2026-11-17T${hm}:00+08:00` }));
  assert.deepEqual(scheduleLog({ schedules, runs: mkRuns(['08:09', '10:15']), since, now: NOW }), [{
    rule: '示例定时检查',
    days: 1,
    slots: 3,
    rows: [
      { kind: 'missed', when: '12:00', text: '没跑：Mac 睡着或中控台没开' },
      { kind: 'late', when: '10:00', text: '没按时跑：Mac 睡着或中控台没开，10:15 补了一次' },
    ],
  }]);

  const night = Date.parse('2026-11-17T20:30:00+08:00');
  assert.deepEqual(scheduleLog({ schedules, runs: mkRuns(['08:09', '10:05']), since, now: night }), [{
    rule: '示例定时检查',
    days: 1,
    slots: 7,
    rows: [{ kind: 'missed', when: '12:00–20:00', text: '没跑：Mac 睡着或中控台没开（5 次）' }],
  }]);

  assert.deepEqual(scheduleLog({ schedules, runs: mkRuns(['08:00', '10:00', '12:00']), since, now: NOW }), [{
    rule: '示例定时检查',
    days: 1,
    slots: 3,
    rows: [],
  }]);

  // 中间按时跑过一次：两次没跑各列一行，不拼成「08:00–12:00（2 次）」
  assert.deepEqual(scheduleLog({ schedules, runs: mkRuns(['10:00']), since, now: NOW })[0].rows, [
    { kind: 'missed', when: '12:00', text: '没跑：Mac 睡着或中控台没开' },
    { kind: 'missed', when: '08:00', text: '没跑：Mac 睡着或中控台没开' },
  ]);

  // 往前翻引擎记录要翻到的最早落点：每周整理在规则改动之前，所以是示例规则的 08:00
  assert.equal(scheduleFrom(schedules, since, NOW), Date.parse('2026-11-17T08:00:00+08:00'));
  assert.equal(scheduleFrom([], null, NOW), null);
});

test('scheduleLog：一天跑不到一次的规则（每周整理）看近 8 天，时间带日期', () => {
  const weekly = [{ name: '每周整理', cron: '0 20 * * 0' }];
  const since = Date.parse('2026-11-16T08:08:00+08:00');
  const tue = Date.parse('2026-11-24T10:00:00+08:00');
  const run = createdAt => ({ rule: '每周整理', createdAt });
  assert.deepEqual(scheduleLog({ schedules: weekly, runs: [], since, now: tue }), [{
    rule: '每周整理', days: 8, slots: 1,
    rows: [{ kind: 'missed', when: '11-22 20:00', text: '没跑：Mac 睡着或中控台没开' }],
  }]);
  assert.deepEqual(scheduleLog({ schedules: weekly, runs: [run('2026-11-23T09:05:00+08:00')], since, now: tue })[0].rows, [
    { kind: 'late', when: '11-22 20:00', text: '没按时跑：Mac 睡着或中控台没开，11-23 09:05 补了一次' },
  ]);
  assert.deepEqual(scheduleLog({ schedules: weekly, runs: [run('2026-11-22T20:00:00.002+08:00')], since, now: tue }), [{ rule: '每周整理', days: 8, slots: 1, rows: [] }]);
  // 当天的不带日期
  assert.equal(scheduleLog({ schedules: weekly, runs: [], since, now: Date.parse('2026-11-22T21:00:00+08:00') })[0].rows[0].when, '20:00');
  // 规则文件在那个周日之后改过：不算
  assert.deepEqual(scheduleLog({ schedules: weekly, runs: [], since: Date.parse('2026-11-23T00:00:00+08:00'), now: tue }), []);
  assert.equal(scheduleFrom(weekly, since, tue), Date.parse('2026-11-22T20:00:00+08:00'));
});

test('scheduleLog：引擎记录没翻到那么早时，更早的落点不判断', () => {
  const scheduled = [{ name: '示例定时检查', cron: '0 8-22/2 * * *' }];
  const NOW = Date.parse('2026-11-17T14:05:00+08:00');
  const since = Date.parse('2026-11-16T22:08:00+08:00');
  const runs = [{ rule: '示例定时检查', createdAt: '2026-11-17T12:00:00+08:00' }];
  // 手里的记录只到 11:30：08:00、10:00 说不准，不判断
  assert.deepEqual(scheduleLog({ schedules: scheduled, runs, since, now: NOW, coverFrom: Date.parse('2026-11-17T11:30:00+08:00') }), [{ rule: '示例定时检查', days: 1, slots: 1, rows: [] }]);
  // 翻到底了：08:00、10:00 确实没跑
  assert.deepEqual(scheduleLog({ schedules: scheduled, runs, since, now: NOW })[0].rows, [{ kind: 'missed', when: '08:00–10:00', text: '没跑：Mac 睡着或中控台没开（2 次）' }]);
  // 一个落点都不在手里的记录范围内：这条规则不交回
  assert.deepEqual(scheduleLog({ schedules: scheduled, runs, since, now: NOW, coverFrom: Date.parse('2026-11-17T13:00:00+08:00') }), []);
});

test('scheduleStats：按指定时间段统计各规则的 slots / ran / missed / late（含半小时规则）', () => {
  const schedules = [
    { name: '示例定时检查', cron: '0 8-22/2 * * *' },
    { name: '引擎自检', cron: '*/30 * * * *' },
    { name: '引擎自检', cron: '*/30 * * * *' },
  ];
  const from = Date.parse('2026-11-17T00:00:00+08:00');
  const to = Date.parse('2026-11-18T00:00:00+08:00');
  const now = Date.parse('2026-11-17T23:00:00+08:00');
  const runs = [
    { rule: '示例定时检查', createdAt: '2026-11-17T08:01:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-17T10:12:00+08:00' }, // 迟到 12 分钟
    { rule: '示例定时检查', createdAt: '2026-11-17T12:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-17T14:02:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-17T16:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-17T18:01:00+08:00' },
    // 20:00 漏掉
    { rule: '示例定时检查', createdAt: '2026-11-17T22:00:00+08:00' },
  ];
  const stats = scheduleStats({ schedules, runs, from, to, now });
  assert.deepEqual(stats[0], { rule: '示例定时检查', slots: 8, ran: 7, missed: 1, late: 1 });
  // '引擎自检' 不被跳过；闭区间边界 [from, to) 包含 00:00，不含次日 00:00
  assert.equal(stats[1].rule, '引擎自检');
  assert.equal(stats[1].slots, 46); // 00:00..22:30 共 46 个落点（now=23:00 扣掉 10 分钟到 22:50）
  // since 在当天中午 12:00 后改过规则：只算 > since 的落点（14, 16, 18, 20, 22 -> 5 个，其中 20 漏跑）
  const afterEdit = scheduleStats({ schedules: [schedules[0]], runs, from, to, since: Date.parse('2026-11-17T12:00:00+08:00'), now });
  assert.deepEqual(afterEdit, [{ rule: '示例定时检查', slots: 5, ran: 4, missed: 1, late: 0 }]);
  // coverFrom 排除更早的落点（只从 16:00 起有记录：16, 18, 20, 22 -> 4 个，其中 20 漏跑）
  const partial = scheduleStats({ schedules: [schedules[0]], runs, from, to, coverFrom: Date.parse('2026-11-17T16:00:00+08:00'), now });
  assert.deepEqual(partial, [{ rule: '示例定时检查', slots: 4, ran: 3, missed: 1, late: 0 }]);

  // 闭区间最后一次落点没跑，不能把下一周期（周一 08:00）的运行算给上周日 22:00
  const sunFrom = Date.parse('2026-11-15T00:00:00+08:00');
  const sunTo = Date.parse('2026-11-16T00:00:00+08:00');
  const wedNow = Date.parse('2026-11-18T10:00:00+08:00');
  const sunRuns = [
    { rule: '示例定时检查', createdAt: '2026-11-15T08:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T10:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T12:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T14:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T16:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T18:00:00+08:00' },
    { rule: '示例定时检查', createdAt: '2026-11-15T20:00:00+08:00' },
    // 22:00 没跑，周一 08:00 正常跑了
    { rule: '示例定时检查', createdAt: '2026-11-16T08:00:00+08:00' },
  ];
  const closedStat = scheduleStats({ schedules: [schedules[0]], runs: sunRuns, from: sunFrom, to: sunTo, now: wedNow });
  assert.deepEqual(closedStat, [{ rule: '示例定时检查', slots: 8, ran: 7, missed: 1, late: 0 }]);
});

test('buildLocalView：引擎在跑时带每周整理 flows，引擎没开时 flows 为空数组', () => {
  const { state } = localScenario(FIXTURE_NOW);
  const okView = buildLocalView({ hub: { status: 'ok', state }, now: FIXTURE_NOW });
  assert.equal(okView.flows.length, 1);
  const offView = buildLocalView({ hub: { status: 'off' }, now: FIXTURE_NOW });
  assert.deepEqual(offView.flows, []);
});

test('scheduleSlots：逐个判断按时、晚跑、没跑，保留规则改动和记录覆盖边界', () => {
  const { state } = localScenario(FIXTURE_NOW);
  const rule = '示例定时检查';
  const since = Date.parse('2026-11-14T00:00:00+08:00');
  const runs = [...state.runs, ...['08:00', '10:12'].map(hm => ({ rule, createdAt: `2026-11-14T${hm}:00+08:00` }))];
  const schedules = [{ name: rule, cron: '0 8-22/2 * * *' }];
  const slots = scheduleSlots({ schedules, runs, since, now });
  assert.equal(slots.length, 8);
  assert.deepEqual(slots.slice(0, 3), [
    { rule, slot: Date.parse('2026-11-14T08:00:00+08:00'), at: Date.parse('2026-11-14T08:00:00+08:00'), kind: 'ok' },
    { rule, slot: Date.parse('2026-11-14T10:00:00+08:00'), at: Date.parse('2026-11-14T10:12:00+08:00'), kind: 'late' },
    { rule, slot: Date.parse('2026-11-14T12:00:00+08:00'), at: null, kind: 'missed' },
  ]);
  assert.deepEqual(scheduleSlots({ schedules, runs, since, now, coverFrom: slots[2].slot }), slots.slice(2));
  assert.deepEqual(scheduleSlots({ schedules, runs, since: slots[1].slot, now }), slots.slice(2));
});

test('timeline：近 24 小时各轮及未跑时间点，按时间升序，不转出旧记录或未有结果的轮次', () => {
  const { state } = localScenario(FIXTURE_NOW);
  const schedules = [{ name: '每天检查', cron: '0 20 * * *' }];
  const view = buildLocalView({ hub: { status: 'ok', state }, schedules, now });
  assert.equal(view.timeline.length, 49); // 48 轮自检、一个没跑的落点
  assert.deepEqual(view.timeline.find(x => x.kind === 'found'), { at: '2026-11-13T20:30:00.000Z', kind: 'found', rule: '引擎自检' });
  assert.deepEqual(view.timeline.find(x => x.kind === 'nothing'), { at: '2026-11-13T14:30:00.000Z', kind: 'nothing', rule: '引擎自检' });
  assert.deepEqual(view.timeline.find(x => x.kind === 'missed'), { at: '2026-11-14T12:00:00.000Z', kind: 'missed', rule: '每天检查' });
  assert.ok(view.timeline.every((x, i, all) => Date.parse(x.at) >= now - 86_400_000 && Date.parse(x.at) <= now && (!i || Date.parse(x.at) >= Date.parse(all[i - 1].at))));
  const iso = new Date(now).toISOString();
  state.runs.push(...['queued', 'claimed', 'unknown', 'cancelled'].map((state, i) => ({ id: 100 + i, rule: '测试规则', state, attempts: 0, createdAt: iso })));
  state.runs.push({ id: 104, rule: '重试规则', state: 'queued', attempts: 1, createdAt: iso });
  state.runs.push({ id: 105, rule: '将来的轮次', state: 'done', createdAt: new Date(now + 1).toISOString() });
  const updated = buildLocalView({ hub: { status: 'ok', state }, schedules, now });
  assert.equal(updated.timeline.length, 51);
  assert.equal(updated.timeline.filter(x => x.kind === 'failed').length, 2);
  assert.deepEqual(buildLocalView({ hub: { status: 'off' }, now }).timeline, []);
});
