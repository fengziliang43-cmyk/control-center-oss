// 本机页的假数据（二期第 6 件）：按给定的「现在」生成一整套——引擎的 /v1/state。
// 测试用固定时间 FIXTURE_NOW（北京 11-14 22:10），npm run demo 用当前时间。不放任何真实记录。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tz } from '../../server/lib/local.mjs';

const SLOT = 30 * 60_000;

export const FIXTURE_NOW = Date.parse('2026-11-14T22:10:00+08:00');
export const CARD_TEXT_MARK = '这是卡片正文，不该出现在接口回应里';
export const OWNER_KEY = 'owner-test-key';

export function localScenario(now = FIXTURE_NOW) {
  const slotNow = Math.floor(now / SLOT) * SLOT, A = slotNow - 35 * SLOT;
  const iso = x => new Date(x).toISOString();
  const MIN = 60_000, DAY = 86400_000;
  const files = {};
  const defaults = { notBefore: null, error: '', link: '', session: null, usage: null, stopping: false };
  const runs = [];
  for (let k = 0; k < 48; k++) {
    const t = slotNow - k * SLOT, c = t === A - 6 * SLOT ? t + 10 * MIN : t;
    runs.push({
      ...defaults, rule: '引擎自检', agent: 'selftest', state: t >= A ? 'done' : 'nothing', attempts: 0,
      createdAt: iso(c), claimedAt: iso(c + 1000), finishedAt: iso(c + 2000),
      summary: t >= A ? '自检通过' : '没有待处理的任务',
      events: [{ source: 'cc', type: 'cc.selftest', subject: '', summary: '自检', link: '' }],
    });
  }
  for (const [rule, agent, at, summary, type, subject] of [
    ['引擎自检', 'selftest', now - 2 * DAY, '自检通过', 'cc.selftest', '#selftest'],
  ]) {
    runs.push({
      ...defaults, rule, agent, state: 'done', attempts: 0, createdAt: iso(at), claimedAt: iso(at + 1000), finishedAt: iso(at + MIN), summary,
      events: [{ source: 'cc', type, subject, summary: '', link: '' }],
    });
  }
  runs.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  runs.forEach((r, i) => { r.id = i + 1; });
  runs.reverse();
  const today = ms => tz(ms).slice(0, 10) === tz(now).slice(0, 10);
  const tally = list => ({
    running: 0, queued: 0, retrying: 0, unknown: 0,
    done: list.filter(r => r.state === 'done').length,
    doneToday: list.filter(r => r.state === 'done' && today(Date.parse(r.finishedAt))).length,
    nothing: list.filter(r => r.state === 'nothing').length,
    usage: { input: 0, output: 0, cost: 0 },
  });
  const lines = [
    ['引擎自检', 'selftest', ['cc.selftest']],
  ].map(([name, agent, types]) => ({
    id: name, name, group: name, agent, types,
    source: 'cc',
    every: null,
    next: null,
    totals: tally(runs.filter(r => r.rule === name)),
  }));
  const todayRounds = runs.filter(r => today(Date.parse(r.finishedAt))).length;
  const weekRounds = runs.filter(r => Date.parse(r.finishedAt) > now - 7 * DAY).length;
  const spending = rounds => ({ rounds, tokens: 0, cost: 0, missingTokens: rounds, missingCost: rounds });
  const state = {
    runs, hasMore: false, nextBefore: null, lines, totals: { ...tally(runs), attention: 0 },
    spending: { today: spending(todayRounds), week: spending(weekRounds) },
    agents: [{ id: 'selftest', name: '引擎自检', use: 'command', worker: 'demo-mac', seenAt: iso(now - 60_000), online: true, totals: tally(runs) }],
    channels: [{ id: 'feishu', name: '飞书', seenAt: iso(now - 30_000), online: true }],
    sources: [{ id: 'cc', name: '中控台', events: 4 }, { id: 'schedule', name: '定时', events: 48 }],
    cards: [],
    recentCards: [{ id: 9, version: 2, ref: 'om_fake', kind: 'notice', state: 'closed', title: '引擎自检通过', text: CARD_TEXT_MARK, options: [], recommend: null, choice: null, answer: null, by: null, result: null, link: null, rule: '引擎自检', createdAt: iso(A + 22 * MIN), decidedAt: null, closedAt: iso(A + 22 * MIN) }],
    elsewhere: [], unrouted: [], now: iso(now), timezone: 'Asia/Shanghai',
  };
  return { state, files };
}

export function writeScenario(dir, now = FIXTURE_NOW) {
  const { state, files } = localScenario(now);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(path.join(dir, 'local'), { recursive: true });
  const stateFile = path.join(dir, 'autoloop-state.json');
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  return { localDir: path.join(dir, 'local'), stateFile };
}
