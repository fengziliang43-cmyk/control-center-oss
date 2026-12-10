// 回顾页（三期第 3 件）：把已有的几样数据按一段时间（这周、上周、这个月、上个月）算成回顾页要的数。时间一律按北京时间。
import { createHash } from 'node:crypto';
import { sleepNights } from './health.mjs';

export const RANGES = ['this-week', 'last-week', 'this-month', 'last-month'];
const DAY = 86_400_000;

export const bjDate = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
export const bjStart = dateStr => Date.parse(`${dateStr}T00:00:00+08:00`);
export const inRange = (ms, { from, to }) => Number.isFinite(ms) && from <= ms && ms < to;

function bjMonthStart(year, month) {
  return Date.UTC(year, month - 1, 1) - 8 * 3600_000;
}

export function rangeOf(range, now) {
  if (!RANGES.includes(range)) throw new Error('bad range');
  const d = new Date(now + 8 * 3600_000);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const todayStart = bjStart(bjDate(now));

  if (range === 'this-week' || range === 'last-week') {
    const thisMon = todayStart - (dow - 1) * DAY;
    const from = range === 'this-week' ? thisMon : thisMon - 7 * DAY;
    const end = from + 7 * DAY;
    const closed = range === 'last-week';
    const to = closed ? end : Math.min(now, end);
    const days = closed ? 7 : dow;
    const sunStr = bjDate(end - DAY).slice(5);
    const monStr = bjDate(from).slice(5);
    return {
      range,
      key: `week:${bjDate(from)}`,
      label: `${range === 'this-week' ? '这周' : '上周'} ${monStr} – ${sunStr}`,
      from,
      to,
      end,
      closed,
      days,
      prev: { from: from - 7 * DAY, to: from, days: 7 },
    };
  }

  const thisMonStart = bjMonthStart(year, month);
  const from = range === 'this-month' ? thisMonStart : bjMonthStart(year, month - 1);
  const end = range === 'this-month' ? bjMonthStart(year, month + 1) : thisMonStart;
  const closed = range === 'last-month';
  const to = closed ? end : Math.min(now, end);
  const days = closed ? Math.round((end - from) / DAY) : day;
  const prevFrom = range === 'this-month' ? bjMonthStart(year, month - 1) : bjMonthStart(year, month - 2);
  const mNum = new Date(from + 8 * 3600_000).getUTCMonth() + 1;
  return {
    range,
    key: `month:${bjDate(from).slice(0, 7)}`,
    label: `${range === 'this-month' ? '这个月' : '上个月'} ${mNum} 月`,
    from,
    to,
    end,
    closed,
    days,
    prev: { from: prevFrom, to: from, days: Math.round((from - prevFrom) / DAY) },
  };
}

function groupDone(text, rng) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^- (\d{4}-\d{2}-\d{2})：.*?勾掉「(.+?)」/.exec(line);
    if (!m) continue;
    const ms = bjStart(m[1]);
    if (!inRange(ms, rng)) continue;
    const cm = /详见 \[\[([^\]|#]+)/.exec(line);
    const rawCard = cm ? cm[1].trim() : '';
    const name = rawCard ? (rawCard.startsWith('projects/') ? rawCard.slice('projects/'.length) : rawCard) : '没挂项目';
    rows.push({ ms, title: m[2], name });
  }
  return rows;
}

export function doneOf(text, r) {
  const curRows = groupDone(text, r);
  const prevRows = groupDone(text, r.prev);
  const map = new Map();
  curRows.forEach((row, idx) => {
    let g = map.get(row.name);
    if (!g) {
      g = { name: row.name, count: 0, entries: [], firstIdx: idx };
      map.set(row.name, g);
    }
    g.count += 1;
    g.entries.push({ ms: row.ms, idx, title: row.title });
  });

  const groups = [...map.values()]
    .sort((a, b) => {
      if (a.name === '没挂项目' && b.name !== '没挂项目') return 1;
      if (b.name === '没挂项目' && a.name !== '没挂项目') return -1;
      return b.count - a.count || a.firstIdx - b.firstIdx;
    })
    .map(g => ({
      name: g.name,
      count: g.count,
      titles: g.entries.sort((a, b) => b.ms - a.ms || a.idx - b.idx).slice(0, 3).map(e => e.title),
    }));

  return { total: curRows.length, prevTotal: prevRows.length, groups };
}

export function ideasOf({ inbox = [], autoLog = [], keptText = '' }, r) {
  const createdKeys = new Set();
  for (const x of [...(Array.isArray(inbox) ? inbox : []), ...(Array.isArray(autoLog) ? autoLog : [])]) {
    if (!x || typeof x.createdAt !== 'string') continue;
    const ms = Date.parse(x.createdAt);
    if (!inRange(ms, r)) continue;
    createdKeys.add(`${x.createdAt}\0${x.text ?? ''}`);
  }
  const logList = Array.isArray(autoLog) ? autoLog : [];
  const auto = logList.filter(x => x && !x.by && (x.action === 'added' || x.action === 'dropped') && inRange(Date.parse(x.at), r)).length;
  let kept = 0;
  for (const line of String(keptText ?? '').split(/\r?\n/)) {
    const m = /^## (\d{4}-\d{2}-\d{2}) /.exec(line);
    if (m && inRange(bjStart(m[1]), r)) kept += 1;
  }
  const waiting = (Array.isArray(inbox) ? inbox : []).filter(i => i?.auto?.state === 'ask').length;
  return { created: createdKeys.size, auto, kept, waiting, logCapped: logList.length >= 50 };
}

function datesInHealthRange(rng, closed) {
  const endMs = closed ? bjStart(bjDate(rng.to - 1)) : bjStart(bjDate(rng.to)) - DAY;
  const out = [];
  for (let t = rng.from; t <= endMs; t += DAY) out.push(bjDate(t));
  return out;
}

const avgInt = vals => (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null);

export function healthOf(history, r) {
  if (!history) return null;
  const stepMap = new Map((history.steps ?? []).map(s => [s.date, s.steps]));
  const hrMap = new Map((history.restingHeartRate ?? []).map(h => [h.date, h.value]));
  const sleepRaw = Array.isArray(history.sleep) ? history.sleep : [];

  const curDates = datesInHealthRange(r, r.closed);
  const prevDates = datesInHealthRange(r.prev, true);

  const stepsDaily = curDates.map(date => ({ date, value: stepMap.get(date) ?? null }));
  const prevStepsVals = prevDates.map(d => stepMap.get(d)).filter(v => v != null);

  const sleepDaily = curDates.length
    ? sleepNights(sleepRaw, curDates[curDates.length - 1], curDates.length).map(n => ({ date: n.night, value: n.asleep }))
    : [];
  const prevSleepVals = prevDates.length
    ? sleepNights(sleepRaw, prevDates[prevDates.length - 1], prevDates.length).map(n => n.asleep).filter(v => v != null)
    : [];

  const curHrVals = curDates.map(d => hrMap.get(d)).filter(v => v != null);
  const prevHrVals = prevDates.map(d => hrMap.get(d)).filter(v => v != null);

  return {
    steps: {
      avg: avgInt(stepsDaily.map(d => d.value).filter(v => v != null)),
      prevAvg: avgInt(prevStepsVals),
      daily: stepsDaily,
    },
    sleep: {
      avg: avgInt(sleepDaily.map(d => d.value).filter(v => v != null)),
      prevAvg: avgInt(prevSleepVals),
      daily: sleepDaily,
      missing: sleepDaily.filter(d => d.value === null).length,
    },
    restingHR: {
      avg: avgInt(curHrVals),
      prevAvg: avgInt(prevHrVals),
    },
  };
}

const daySec = day => Object.values(day.devices ?? {}).reduce((a, d) => a + (d?.seconds ?? 0), 0);

export function screenOf(parsed, r) {
  if (!parsed || !Array.isArray(parsed.days)) return null;
  // 和 healthOf 保持一致：未结束时段（这周/这个月）不算今天还没过完的半天
  const todayStr = r.closed ? null : bjDate(r.to);
  const curDays = parsed.days.filter(d => inRange(bjStart(d.date), r) && (r.closed || d.date !== todayStr));
  if (!curDays.length) return null;
  const prevDays = parsed.days.filter(d => inRange(bjStart(d.date), r.prev));

  const avg = Math.round(curDays.reduce((s, d) => s + daySec(d), 0) / curDays.length);
  const prevAvg = prevDays.length ? Math.round(prevDays.reduce((s, d) => s + daySec(d), 0) / prevDays.length) : null;

  const catTotals = new Map();
  for (const day of curDays) {
    for (const dev of Object.values(day.devices ?? {})) {
      for (const [cat, sec] of Object.entries(dev.categories ?? {})) {
        catTotals.set(cat, (catTotals.get(cat) ?? 0) + sec);
      }
    }
  }
  const top = [...catTotals.entries()]
    .map(([cat, total]) => ({ cat, sec: Math.round(total / curDays.length) }))
    .filter(x => x.sec >= 3600)
    .sort((a, b) => b.sec - a.sec)
    .slice(0, 3);

  return { avg, prevAvg, top };
}

export function recapSummary(view) {
  const closed = Boolean(view.range.closed);
  return {
    period: String(view.range.label ?? '').split(' ')[0],
    days: view.range.days ?? null,
    closed,
    done: {
      total: view.done.total,
      prevTotal: view.done.prevTotal,
      projects: view.done.groups.length,
    },
    ideas: {
      created: view.ideas.created,
      auto: view.ideas.auto,
      kept: view.ideas.kept,
      waiting: closed ? null : view.ideas.waiting,
      logCapped: Boolean(view.ideas.logCapped),
    },
    health: view.health ? {
      stepsAvg: view.health.steps.avg,
      stepsPrevAvg: view.health.steps.prevAvg,
      sleepAvgMin: view.health.sleep.avg,
      sleepPrevAvgMin: view.health.sleep.prevAvg,
      sleepMissing: view.health.sleep.missing,
      restingHR: view.health.restingHR.avg,
      restingHRPrev: view.health.restingHR.prevAvg,
    } : null,
    screen: view.screen ? {
      avgSec: view.screen.avg,
      prevAvgSec: view.screen.prevAvg,
      top: view.screen.top.map(t => [t.cat, t.sec]),
    } : null,
    auto: (view.auto?.rules ?? []).map(({ rule, ran, missed, late }) => ({ rule, ran, missed, late })),
  };
}

export const recapHash = summary => createHash('sha256').update(JSON.stringify(summary)).digest('hex').slice(0, 16);

const SYSTEM = '你是中控台的回顾助手。用户给你的是你这段时间的汇总数字（JSON），单位：睡眠是分钟，屏幕使用时间是秒。用 2 到 3 句中文白话总结这段时间：先说做成了什么，再说身体和作息的变化，最后可以点出一个值得注意的地方。只根据给的数字说，不编数字；不做医学判断，不给诊断和治疗建议；不给投资建议。closed 是 false 表示这段时间还没过完（days 为已过去天数），不要下结论式的评价，也不要把前几天拿去和整段上一周期硬比。只回一个 JSON 对象：{"say": "……"}，say 不超过 120 个字。';

export function buildRecapMessages(summary) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: JSON.stringify(summary) },
  ];
}

export function parseRecapReply(content) {
  const data = JSON.parse(content);
  if (typeof data?.say !== 'string') throw new Error('bad reply');
  const say = data.say.trim();
  const len = Array.from(say).length;
  if (len < 1 || len > 200) throw new Error('bad reply length');
  return { say };
}
