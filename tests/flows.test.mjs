// 自动化总图纯函数测试（server/lib/flows.mjs）：覆盖每周整理的所有状态、统计与卡正文隔离。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFlows } from '../server/lib/flows.mjs';
import { CARD_TEXT_MARK, FIXTURE_NOW, localScenario } from './fixtures/local-fixture.mjs';

const iso = ms => new Date(ms).toISOString();

test('buildFlows：每周整理基本结构及不带卡片正文', () => {
  const { state } = localScenario(FIXTURE_NOW);
  state.lines.push(
    { id: 'weekly-tidy', name: '每周整理', group: '每周整理', agent: 'weekly-tidy', every: '每周日 20:00', next: iso(FIXTURE_NOW + 86_400_000) },
  );
  const flows = buildFlows({ state, runs: state.runs, schedules: [], now: FIXTURE_NOW });
  assert.deepEqual(flows.map(f => [f.id, f.name, f.when]), [
    ['weekly', '每周整理', '周日 20:00'],
  ]);
  assert.match(flows[0].next, /^\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.ok(!JSON.stringify(flows).includes(CARD_TEXT_MARK));
});

test('buildFlows：每周整理真实引擎形态（排除 card.answered 与 fyi 通知卡，支持 run / queued重试 / 8天边界 / 不漏正文）', () => {
  const { state } = localScenario(FIXTURE_NOW);
  const nextSun = iso(Date.parse('2026-11-15T20:00:00+08:00'));
  state.lines.push({ id: 'weekly-tidy', name: '每周整理', agent: 'weekly-tidy', next: nextSun });

  // 1) 从没跑过
  const empty = buildFlows({ state, runs: [], schedules: [], now: FIXTURE_NOW })[0];
  assert.deepEqual(empty.steps.map(s => s.state), ['off', 'off', 'off', 'off']);
  assert.match(empty.foot[0].text, /^还没跑过；第一次是 11-15 20:00$/);

  // 2) 真实周日定时 + 周报 fyi + 回答后 card.answered 轮次 + ask 卡片已回
  const runAt = Date.parse('2026-11-08T20:00:00+08:00');
  const tickRun = {
    id: 100, rule: '每周整理', state: 'done', attempts: 1, createdAt: iso(runAt),
    summary: '做完了：周报 + 6 条整理建议',
    events: [{ source: 'schedule', type: 'schedule.tick', subject: '', summary: '定时', link: '' }],
  };
  const answerRun = {
    id: 105, rule: '每周整理', state: 'done', attempts: 1, createdAt: iso(runAt + 3600_000),
    summary: '做完了：已改：勾掉 1 条',
    events: [{ source: 'feishu', type: 'card.answered', subject: 'card:61', summary: '', link: '' }],
  };
  // 若本周只有 fyi 周报卡（无 ask 卡），第 3/4 步不能误报「你回过了」
  const sFyiOnly = structuredClone(state);
  sFyiOnly.recentCards.push({
    id: 60, rule: '每周整理', kind: 'fyi', state: 'closed', choice: null,
    createdAt: iso(runAt + 600_000), decidedAt: null, closedAt: iso(runAt + 600_000),
  });
  const fyiOnlyView = buildFlows({
    state: sFyiOnly, runs: [tickRun, answerRun], latest: null,
    schedules: [{ name: '每周整理', cron: '0 20 * * 0' }], since: runAt - 86_400_000, now: FIXTURE_NOW,
  })[0];
  assert.equal(fyiOnlyView.steps[0].text, '11-08 20:00 跑了');
  assert.equal(fyiOnlyView.steps[1].text, '周报 + 6 条整理建议');
  assert.deepEqual(fyiOnlyView.steps.slice(2).map(s => [s.state, s.text]), [['off', '—'], ['off', '—']]);

  // 补上 ask 卡片已回（同时还有更晚的 fyi 处理结果通知卡）→ 认 ask 卡片，不被 fyi 顶掉
  const s2 = structuredClone(sFyiOnly);
  s2.recentCards.push(
    {
      id: 61, rule: '每周整理', kind: 'ask', state: 'closed', choice: 0,
      createdAt: iso(runAt + 600_000), decidedAt: iso(runAt + 1_200_000), closedAt: iso(runAt + 1_200_000),
    },
    {
      id: 63, rule: '每周整理', kind: 'fyi', state: 'closed', choice: null,
      createdAt: iso(runAt + 1_800_000), decidedAt: null, closedAt: iso(runAt + 1_800_000),
    },
  );
  const doneView = buildFlows({
    state: s2, runs: [tickRun, answerRun], latest: null,
    schedules: [{ name: '每周整理', cron: '0 20 * * 0' }], since: runAt - 86_400_000, now: FIXTURE_NOW,
  })[0];
  assert.deepEqual(doneView.steps.map(s => s.state), ['ok', 'ok', 'ok', 'ok']);
  assert.equal(doneView.steps[3].text, '照你点的办了');
  assert.equal(doneView.foot[0].text, '近 8 天按时跑了');

  // 超过 8 天的 ask 卡片不算本周
  const sOld = structuredClone(state);
  sOld.recentCards.push({
    id: 64, rule: '每周整理', kind: 'ask', state: 'closed', choice: 0,
    createdAt: iso(FIXTURE_NOW - 10 * 86_400_000), decidedAt: iso(FIXTURE_NOW - 9 * 86_400_000), closedAt: iso(FIXTURE_NOW - 9 * 86_400_000),
  });
  const oldCardView = buildFlows({ state: sOld, runs: [tickRun], schedules: [], now: FIXTURE_NOW })[0];
  assert.equal(oldCardView.steps[2].state, 'off');

  // 3) 有开着的 ask 卡片且不泄露正文
  const s3 = structuredClone(state);
  s3.cards.push({ id: 62, rule: '每周整理', kind: 'ask', state: 'open', title: '本周整理', text: CARD_TEXT_MARK, createdAt: iso(FIXTURE_NOW - 7 * 60_000) });
  const waitView = buildFlows({ state: s3, runs: [tickRun], schedules: [{ name: '每周整理', cron: '0 20 * * 0' }], since: runAt - 86_400_000, now: FIXTURE_NOW })[0];
  assert.equal(waitView.steps[2].wait, true);
  assert.equal(waitView.steps[3].text, '等你点了再写');
  assert.ok(waitView.foot.some(f => f.text === '卡片发出 7 分钟'));
  assert.ok(waitView.foot.some(f => f.bold && f.text === '等你回答'));
  assert.ok(!JSON.stringify(waitView).includes(CARD_TEXT_MARK));

  // 4) 正在跑 / queued 重试失败
  const runningView = buildFlows({
    state, runs: [{ id: 101, rule: '每周整理', state: 'claimed', attempts: 0, createdAt: iso(FIXTURE_NOW - 60_000), events: [{ type: 'schedule.tick' }] }],
    schedules: [], now: FIXTURE_NOW,
  })[0];
  assert.equal(runningView.steps[1].state, 'run');

  const retryFail = buildFlows({
    state, runs: [{ id: 102, rule: '每周整理', state: 'queued', attempts: 2, createdAt: iso(FIXTURE_NOW - 60_000), error: '超时了', events: [{ type: 'schedule.tick' }] }],
    schedules: [], now: FIXTURE_NOW,
  })[0];
  assert.equal(retryFail.steps[1].state, 'bad');
  assert.match(retryFail.steps[1].text, /^没跑成：超时了/);
});
