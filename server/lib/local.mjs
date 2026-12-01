// 本机页的纯函数（二期第 6 件，方案见 docs/本机页方案-2026-11-14.md）：引擎的 /v1/state → GET /api/local 的回应。
import { buildFlows } from './flows.mjs';
import {
  bjDate, bjFull, bjHM, bjShort, clean, coveredFrom, cronSlots,
  scheduleFrom, scheduleLog, scheduleSlots, scheduleStats,
} from './schedule.mjs';

export {
  bjFull, bjHM, bjShort, clean, coveredFrom, cronSlots,
  scheduleFrom, scheduleLog, scheduleStats,
};
const ACTIVE = new Set(['queued', 'claimed', 'unknown']);
const STATE_TEXT = { done: '做完了', nothing: '没事可做', cancelled: '没跑成', queued: '排队中', claimed: '正在跑', unknown: '说不准' };
const TYPE_TEXT = { 'cc.selftest': '手机发「引擎测试」' };

export const tz = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19) + '+08:00';

export function durText(ms) {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时`;
  const d = Math.floor(h / 24), r = h % 24;
  return r ? `${d} 天 ${r} 小时` : `${d} 天`;
}

export function agoText(ms, now) {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} 小时前`;
  return bjFull(ms);
}

const newest = runs => [...runs].sort((a, b) => b.id - a.id);

function runResult(c) {
  if (c.state === 'nothing') return { kind: 'nothing' };
  if (c.state === 'cancelled' || (c.state === 'queued' && c.attempts > 0)) return { kind: 'failed' };
  if (ACTIVE.has(c.state)) return null;
  return c.state === 'done' ? { kind: 'found' } : null;
}

export function engineView(hub, now) {
  if (hub.status !== 'ok') {
    const view = hub.status === 'off' ? { state: 'off', stateText: '没开', note: '预览和测试时不连引擎', rows: [], rules: [] }
      : hub.status === 'not-installed' ? { state: 'not-installed', stateText: '没装', note: '引擎还没装', rows: [], rules: [] }
        : { state: 'down', stateText: '没回应', note: hub.error || '连不上', rows: [], rules: [] };
    return { view, facts: { failed: 0, attention: 0, workerOnline: true, channelOnline: true } };
  }
  const st = hub.state, runs = st.runs ?? [], agents = st.agents ?? [];
  const online = agents.some(a => a.online);
  const seenTimes = agents.map(a => Date.parse(a.seenAt)).filter(Number.isFinite);
  const seen = seenTimes.length ? Math.max(...seenTimes) : null;
  const ch = (st.channels ?? []).find(c => c.id === 'feishu') ?? (st.channels ?? [])[0];
  const n = st.totals?.attention ?? 0, rounds = st.spending?.today?.rounds ?? 0, done = st.totals?.doneToday ?? 0;
  const failed = runs.filter(r => (r.state === 'cancelled' && Number.isFinite(Date.parse(r.finishedAt)) && bjDate(Date.parse(r.finishedAt)) === bjDate(now)) || (r.state === 'queued' && r.attempts > 0)).length;
  const nothing = Math.max(0, rounds - done - failed);
  const line = (st.lines ?? []).filter(l => l.every && Number.isFinite(Date.parse(l.next))).sort((a, b) => Date.parse(a.next) - Date.parse(b.next))[0], next = Date.parse(line?.next);
  const rows = [
    { label: '接单程序', value: online ? '在线' : '不在线', note: seen ? `${agoText(seen, now)}报到` : '还没报到过', warn: !online },
    { label: '飞书通道', value: ch?.online ? '在线' : '不在线', note: ch?.online ? '卡片能发到手机' : (ch?.seenAt ? `最后一次 ${agoText(Date.parse(ch.seenAt), now)}` : '还没连上过'), warn: !ch?.online },
    { label: '等你回答', value: `${n} 张卡片`, note: (st.cards ?? []).slice(0, 3).map(c => clean(c.title, 20)).join('、'), warn: n > 0 },
    { label: '今天', value: `${rounds} 轮`, note: `做了 ${done} · 没事 ${nothing} · 没跑成 ${failed}`, warn: failed > 0 },
    { label: '下一次定时', value: Number.isFinite(next) ? bjShort(next, now) : '—', note: line?.name ?? '', warn: false },
  ];
  const rules = (st.lines ?? []).map(l => {
    const r = newest(runs.filter(r => r.rule === l.name))[0];
    const trigger = l.every ? (l.every === '*/30 * * * *' ? '每 30 分钟' : l.every) : (l.types ?? []).map(t => TYPE_TEXT[t] ?? t).join('、') || '事件';
    const last = r ? `${bjFull(Number.isFinite(Date.parse(r.finishedAt)) ? Date.parse(r.finishedAt) : Date.parse(r.createdAt))} ${STATE_TEXT[r.state] ?? r.state}：${clean(String(r.summary || r.error || '').replace(/^(做完了|没事可做)：/, ''), 40)}` : '最近的记录里没有';
    return { name: l.name, trigger, counts: `做了 ${l.totals?.done ?? 0} · 没事 ${l.totals?.nothing ?? 0}`, last };
  });
  return {
    view: { state: 'running', stateText: '在跑', note: null, rows, rules },
    facts: { failed, attention: n, workerOnline: online, channelOnline: Boolean(ch?.online) },
  };
}

export function buildLocalView({ hub, schedules = [], since = null, coverFrom = null, now }) {
  const { view: engine, facts } = engineView(hub, now);
  const runs = hub.status === 'ok' ? (hub.runs ?? hub.state?.runs ?? []) : [];
  const schedulesView = hub.status === 'ok' ? scheduleLog({ schedules, runs, since, now, coverFrom }) : [];
  const recent = runs.filter(r => Date.parse(r.createdAt) >= now - 24 * 3600_000 && Date.parse(r.createdAt) <= now).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const timeline = recent.flatMap(r => {
    const result = runResult(r);
    return result ? [{ at: r.createdAt, kind: result.kind, rule: r.rule }] : [];
  });
  if (hub.status === 'ok') timeline.push(...scheduleSlots({ schedules, runs, since, now, coverFrom })
    .filter(s => s.kind !== 'ok' && s.slot >= now - 24 * 3600_000 && s.slot <= now)
    .map(s => ({ at: new Date(s.slot).toISOString(), kind: s.kind, rule: s.rule })));
  timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const flows = hub.status === 'ok' ? buildFlows({ state: hub.state, runs, schedules, since, coverFrom, now }) : [];
  const items = [];
  if (engine.state === 'down') items.push('引擎没回应');
  if (engine.state === 'running' && !facts.workerOnline) items.push('接单程序不在线');
  if (engine.state === 'running' && !facts.channelOnline) items.push('飞书通道不在线');
  if (facts.attention > 0) items.push(`等你回答 ${facts.attention} 张卡片`);
  if (facts.failed > 0) items.push(`今天有 ${facts.failed} 轮没跑成`);
  let engineBrief;
  if (engine.state === 'running') engineBrief = '引擎在跑';
  else if (engine.state === 'down') engineBrief = '引擎没回应';
  else if (engine.state === 'not-installed') engineBrief = '引擎还没装';
  else engineBrief = '引擎没开（预览或测试）';
  const brief = engineBrief + '。';
  const entry = items.length ? items[0] : '后台一切正常';
  return {
    generatedAt: new Date(now).toISOString(),
    summary: { attention: items.length, label: items.length ? `${items.length} 处要看` : '一切正常', items, brief, entry },
    engine, schedules: schedulesView, flows, timeline,
  };
}
