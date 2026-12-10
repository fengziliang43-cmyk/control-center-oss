// 回顾页纯函数测试（server/lib/recap.mjs）：不读写文件、不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bjStart, buildRecapMessages, doneOf, healthOf, ideasOf, parseRecapReply,
  rangeOf, recapHash, recapSummary, screenOf,
} from '../server/lib/recap.mjs';

test('rangeOf: 周/月边界、跨年、周日与北京时间周一凌晨', () => {
  const now = Date.parse('2026-11-18T10:00:00+08:00');
  const tw = rangeOf('this-week', now);
  assert.equal(tw.from, Date.parse('2026-11-16T00:00:00+08:00'));
  assert.equal(tw.to, now);
  assert.equal(tw.days, 3);
  assert.equal(tw.label, '这周 11-16 – 11-22');
  assert.equal(tw.key, 'week:2026-11-16');
  assert.equal(tw.closed, false);
  assert.equal(tw.prev.from, Date.parse('2026-11-09T00:00:00+08:00'));
  assert.equal(tw.prev.days, 7);

  const lw = rangeOf('last-week', now);
  assert.equal(lw.from, Date.parse('2026-11-09T00:00:00+08:00'));
  assert.equal(lw.to, Date.parse('2026-11-16T00:00:00+08:00'));
  assert.equal(lw.label, '上周 11-09 – 11-15');
  assert.equal(lw.closed, true);
  assert.equal(lw.prev.from, Date.parse('2026-11-02T00:00:00+08:00'));
  assert.equal(lw.prev.to, Date.parse('2026-11-09T00:00:00+08:00'));
  assert.equal(lw.prev.days, 7);

  const tm = rangeOf('this-month', now);
  assert.equal(tm.from, Date.parse('2026-11-01T00:00:00+08:00'));
  assert.equal(tm.days, 18);
  assert.equal(tm.label, '这个月 11 月');
  assert.equal(tm.prev.days, 31);

  const lm = rangeOf('last-month', now);
  assert.equal(lm.from, Date.parse('2026-10-01T00:00:00+08:00'));
  assert.equal(lm.to, Date.parse('2026-11-01T00:00:00+08:00'));
  assert.equal(lm.key, 'month:2026-10');
  assert.equal(lm.label, '上个月 10 月');
  assert.equal(lm.closed, true);
  assert.equal(lm.days, 31);

  const jan = rangeOf('last-month', Date.parse('2027-01-05T09:00:00+08:00'));
  assert.equal(jan.key, 'month:2026-12');
  assert.equal(jan.label, '上个月 12 月');

  const sun = rangeOf('this-week', Date.parse('2026-11-22T23:30:00+08:00'));
  assert.equal(sun.key, 'week:2026-11-16');
  assert.equal(sun.days, 7);

  const mon = rangeOf('this-week', Date.parse('2026-11-16T00:30:00+08:00'));
  assert.equal(mon.key, 'week:2026-11-16');
  assert.equal(mon.days, 1);

  assert.throws(() => rangeOf('bad', now), /bad range/);
});

test('doneOf: 按项目分组排序，「没挂项目」永远在最后', () => {
  const r = rangeOf('this-week', Date.parse('2026-11-18T10:00:00+08:00'));
  const text = [
    '# 行动记录',
    '- 2026-11-18：在中控台勾掉「任务三」。详见 [[projects/示例项目甲]]。',
    '- 2026-11-17：在中控台勾掉「杂事一」。',
    '- 2026-11-16：在中控台勾掉「任务一」。详见 [[projects/示例项目甲]]。',
    '- 2026-11-14：在中控台勾掉「上周一」。详见 [[projects/示例求职]]。',
    '- 2026-11-12：在中控台勾掉「上周二」。',
    '- 2026-11-10：在中控台勾掉「上周三」。',
    '- 格式不对的一行',
  ].join('\n');
  const d = doneOf(text, r);
  assert.equal(d.total, 3);
  assert.equal(d.prevTotal, 3);
  assert.equal(d.groups[0].name, '示例项目甲');
  assert.equal(d.groups[0].count, 2);
  assert.deepEqual(d.groups[0].titles, ['任务三', '任务一']);
  assert.equal(d.groups.at(-1).name, '没挂项目');
});

test('ideasOf: 去重、排除手动删除、计入手动写进记录与 50 条封顶标记', () => {
  const r = rangeOf('this-week', Date.parse('2026-11-18T10:00:00+08:00'));
  const inbox = [
    { id: '1', createdAt: '2026-11-17T02:00:00.000Z', text: '重复那条', auto: { state: 'ask' } },
  ];
  const autoLog = [
    { at: '2026-11-17T02:01:00.000Z', createdAt: '2026-11-17T02:00:00.000Z', text: '重复那条', action: 'added' },
    { at: '2026-11-17T02:30:00.000Z', createdAt: '2026-11-17T02:20:00.000Z', text: '手动记灵感', action: 'noted', by: 'mac' },
    { at: '2026-11-17T03:00:00.000Z', createdAt: '2026-11-17T02:50:00.000Z', text: '手动删', action: 'dropped', by: 'mac' },
    ...Array.from({ length: 48 }, (_, i) => ({
      at: '2026-11-01T00:00:00.000Z', createdAt: `2026-11-01T00:${String(i).padStart(2, '0')}:00.000Z`, text: `旧${i}`, action: 'dropped',
    })),
  ];
  const keptText = '## 2026-11-17 保留一条\n\n内容\n## 2026-11-10 上周一条\n';
  const res = ideasOf({ inbox, autoLog, keptText }, r);
  assert.equal(res.created, 3);
  assert.equal(res.auto, 1);
  assert.equal(res.kept, 1);
  assert.equal(res.waiting, 1);
  assert.equal(res.logCapped, true);
});

test('healthOf: 步数平均不算 null、this-week 不算今天、睡眠算 missing', () => {
  const r = rangeOf('this-week', Date.parse('2026-11-18T10:00:00+08:00'));
  assert.equal(healthOf(null, r), null);

  const sleepStart = Date.parse('2026-11-16T01:00:00+08:00');
  const prevSleepStart = Date.parse('2026-11-10T01:00:00+08:00');
  const history = {
    steps: [
      { date: '2026-11-10', steps: 8000 },
      { date: '2026-11-16', steps: 6000 },
      { date: '2026-11-18', steps: 99999 }, // 今天还没过完，不算进去
    ],
    sleep: [
      { start: prevSleepStart, end: prevSleepStart + 450 * 60_000, stage: 'asleep' },
      { start: sleepStart, end: sleepStart + 420 * 60_000, stage: 'asleep' },
    ],
    restingHeartRate: [
      { date: '2026-11-10', value: 62 },
      { date: '2026-11-17', value: 60 },
    ],
  };
  const h = healthOf(history, r);
  assert.equal(h.steps.avg, 6000);
  assert.equal(h.steps.prevAvg, 8000);
  assert.equal(h.steps.daily.length, 2);
  assert.equal(h.sleep.avg, 420);
  assert.equal(h.sleep.prevAvg, 450);
  assert.equal(h.sleep.missing, 1);
  assert.equal(h.restingHR.avg, 60);
  assert.equal(h.restingHR.prevAvg, 62);
});

test('screenOf: 多设备合并、低于 3600 秒不进 top、开放时段排除今天、无数据回 null', () => {
  const r = rangeOf('last-week', Date.parse('2026-11-18T10:00:00+08:00'));
  assert.equal(screenOf({ days: [] }, r), null);
  const s = screenOf({
    days: [{
      date: '2026-11-10',
      devices: {
        mac: { seconds: 5000, categories: { 效率与财务: 4000, 社交: 1000 } },
        iphone: { seconds: 2000, categories: { 社交: 2000 } },
      },
    }],
  }, r);
  assert.equal(s.avg, 7000);
  assert.deepEqual(s.top, [{ cat: '效率与财务', sec: 4000 }]);

  // this-week 排除今天未过完的半天
  const tw = rangeOf('this-week', Date.parse('2026-11-18T10:00:00+08:00'));
  const openScreen = screenOf({
    days: [
      { date: '2026-11-16', devices: { mac: { seconds: 7200, categories: { 效率与财务: 7200 } } } },
      { date: '2026-11-18', devices: { mac: { seconds: 600, categories: { 效率与财务: 600 } } } },
    ],
  }, tw);
  assert.equal(openScreen.avg, 7200);
});

test('recapSummary / recapHash / parseRecapReply: 脱敏、指纹稳定与回答校验', () => {
  const view = {
    range: rangeOf('last-week', Date.parse('2026-11-18T10:00:00+08:00')),
    done: { total: 2, prevTotal: 1, groups: [{ name: '机密项目乙', count: 2, titles: ['机密标题甲'] }] },
    ideas: { created: 3, auto: 1, kept: 1, waiting: 1 },
    health: null,
    screen: null,
    auto: { rules: [{ rule: '示例定时检查', ran: 8, missed: 0, late: 0 }] },
  };
  const s1 = recapSummary(view);
  const raw = JSON.stringify(s1);
  assert.ok(!raw.includes('机密标题甲'));
  assert.ok(!raw.includes('机密项目乙'));
  assert.equal(s1.days, 7);
  assert.equal(s1.ideas.waiting, null);
  assert.equal(s1.ideas.logCapped, false);
  const openView = { ...view, range: rangeOf('this-week', Date.parse('2026-11-18T10:00:00+08:00')), ideas: { ...view.ideas, logCapped: true } };
  const sOpen = recapSummary(openView);
  assert.equal(sOpen.days, 3);
  assert.equal(sOpen.ideas.waiting, 1);
  assert.equal(sOpen.ideas.logCapped, true);
  assert.equal(recapHash(s1), recapHash(recapSummary(view)));
  assert.notEqual(recapHash(s1), recapHash({ ...s1, done: { ...s1.done, total: 9 } }));

  const msgs = buildRecapMessages(s1);
  assert.equal(msgs.length, 2);
  assert.deepEqual(parseRecapReply('{"say":"上周不错。"}'), { say: '上周不错。' });
  assert.throws(() => parseRecapReply('{"say":""}'));
  assert.throws(() => parseRecapReply('不是 JSON'));
  assert.throws(() => parseRecapReply(JSON.stringify({ say: '字'.repeat(201) })));
});
