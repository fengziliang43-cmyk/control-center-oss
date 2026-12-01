// 定时规则与时间/文案纯函数（被 local.mjs 与 flows.mjs 共用，避免两模块循环引用）。

export const bjFull = ms => new Date(ms + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ');
export const bjHM = ms => new Date(ms + 8 * 3600_000).toISOString().slice(11, 16);
export const bjDate = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
export const bjShort = (ms, now) => (bjDate(ms) === bjDate(now) ? bjHM(ms) : bjFull(ms));

export function clean(text, max = 80) {
  const s = String(text ?? '').split(/\r?\n/)[0].replace(/(?:\/[^\s/'"「」（）()，。；]+){2,}\/?/g, '…').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

const CRON_LOW = [0, 0, 1, 1, 0];
const CRON_HIGH = [59, 23, 31, 12, 7];
const DAY = 24 * 3600_000;

function cronField(text, min, max) {
  const values = new Set();
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const [, all, from, to, step] = m;
    const start = all === '*' ? min : Number(from);
    const end = all === '*' ? max : to !== undefined ? Number(to) : step !== undefined ? max : start;
    const by = step === undefined ? 1 : Number(step);
    if (start < min || end > max || start > end || by < 1) return null;
    for (let v = start; v <= end; v += by) values.add(v);
  }
  return values;
}

function parseCron(expr) {
  if (typeof expr !== 'string') return null;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => cronField(p, CRON_LOW[i], CRON_HIGH[i]));
  if (sets.some(s => s === null)) return null;
  const [minutes, hours, days, months, weekdays] = sets;
  if (weekdays.delete(7)) weekdays.add(0);
  return { minutes, hours, days, months, weekdays, anyDay: parts[2].startsWith('*'), anyWeekday: parts[4].startsWith('*') };
}

function cronMatches(spec, ms) {
  const d = new Date(ms + 8 * 3600_000);
  if (!spec.minutes.has(d.getUTCMinutes()) || !spec.hours.has(d.getUTCHours()) || !spec.months.has(d.getUTCMonth() + 1)) return false;
  const onDay = spec.days.has(d.getUTCDate()), onWeekday = spec.weekdays.has(d.getUTCDay());
  return spec.anyDay || spec.anyWeekday ? onDay && onWeekday : onDay || onWeekday;
}

// 五段式 cron 按北京时间（UTC+8）展开 (fromMs, toMs] 内的整分钟落点；格式不对返回 []
export function cronSlots(expr, fromMs, toMs) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];
  const spec = parseCron(expr);
  if (!spec) return [];
  const out = [];
  for (let t = Math.floor(fromMs / 60_000) * 60_000 + 60_000; t <= toMs; t += 60_000) {
    if (cronMatches(spec, t)) out.push(t);
  }
  return out;
}

function nextCronSlot(expr, afterMs, limitMs) {
  const spec = parseCron(expr);
  if (!spec || !Number.isFinite(afterMs) || !Number.isFinite(limitMs) || limitMs <= afterMs) return null;
  const cap = Math.min(limitMs, afterMs + 32 * DAY);
  for (let t = Math.floor(afterMs / 60_000) * 60_000 + 60_000; t <= cap; t += 60_000) {
    if (cronMatches(spec, t)) return t;
  }
  return null;
}

// 每条定时规则看多远（docs/无人值守方案-2026-11-17.md「二」）：一天至少跑一次的（量化收盘核验）看近 1 天；
// 更稀的（每周整理）看近 8 天，不然周日 20:00 没跑，过一天就看不到了。只算规则文件改动（since）以后、10 分钟以前的落点。
function scheduleWindow(cron, since, now) {
  const all = cronSlots(cron, now - 8 * DAY, now - 10 * 60_000);
  const days = all.length >= 7 ? 1 : 8;
  const start = Math.max(since ?? 0, now - days * DAY);
  return { days, slots: all.filter(s => s > start) };
}

// 要判断的最早落点（没有就是 null）：本机页往前翻引擎记录时，翻到比它早就够了
export function scheduleFrom(schedules, since, now) {
  let from = null;
  for (const { name, cron } of schedules ?? []) {
    const first = scheduleWindow(cron, since, now).slots[0];
    if (first !== undefined && (from === null || first < from)) from = first;
  }
  return from;
}

// coverFrom：手里的引擎记录最早到哪。引擎一页只给 60 轮（约一天），没翻到底时传手里最早一轮的时间，翻到底了传 null；
// 比它早的落点不判断，免得把跑过、只是没翻到的说成「没跑」。
export function scheduleSlots({ schedules = [], runs = [], since = null, now, coverFrom = null }) {
  const out = [];
  for (const { name, cron } of schedules ?? []) {
    const win = scheduleWindow(cron, since, now);
    const slots = coverFrom === null ? win.slots : win.slots.filter(s => s >= coverFrom);
    if (!slots.length) continue;
    const mine = runs
      .filter(r => r.rule === name)
      .map(r => Date.parse(r.createdAt))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const s2 = i + 1 < slots.length ? slots[i + 1] : (nextCronSlot(cron, s, now) ?? now);
      const at = mine.find(t => t >= s && t < s2);
      out.push({ rule: name, slot: s, at: at ?? null, kind: at === undefined ? 'missed' : at - s >= 10 * 60_000 ? 'late' : 'ok' });
    }
  }
  return out;
}

export function scheduleLog({ schedules = [], runs = [], since = null, now, coverFrom = null }) {
  const out = [];
  const all = scheduleSlots({ schedules, runs, since, now, coverFrom });
  for (const { name, cron } of schedules ?? []) {
    const slots = all.filter(s => s.rule === name);
    if (!slots.length) continue;
    const win = scheduleWindow(cron, since, now);
    const hm = win.days > 1 ? ms => bjShort(ms, now) : bjHM; // 看近 8 天的带上日期
    const items = [];
    let open = null; // 正在合并的一段「连着没跑」：中间只要跑了一次（按时或晚跑）就断开，不把隔开的两次没跑拼成一段
    for (const { slot: s, at, kind } of slots) {
      if (kind === 'missed') {
        if (open) {
          open.to = s;
          open.count += 1;
        } else {
          open = { kind: 'missed', from: s, to: s, count: 1 };
          items.push(open);
        }
        continue;
      }
      open = null;
      if (kind === 'late') items.push({ kind: 'late', s, at });
    }
    const rows = items.reverse().map(x => (x.kind === 'missed'
      ? (x.count === 1
        ? { kind: 'missed', when: hm(x.from), text: '没跑：Mac 睡着或中控台没开' }
        : { kind: 'missed', when: `${hm(x.from)}–${hm(x.to)}`, text: `没跑：Mac 睡着或中控台没开（${x.count} 次）` })
      : { kind: 'late', when: hm(x.s), text: `没按时跑：Mac 睡着或中控台没开，${hm(x.at)} 补了一次` }));
    out.push({ rule: name, days: win.days, slots: slots.length, rows });
  }
  return out;
}

export function scheduleStats({ schedules = [], runs = [], from, to, since = null, coverFrom = null, now }) {
  const lo = since !== null && since >= from ? since : from - 1;
  const hi = Math.min(to - 1, now - 10 * 60_000);
  const out = [];
  for (const { name, cron } of schedules ?? []) {
    let slots = cronSlots(cron, lo, hi);
    if (coverFrom !== null) slots = slots.filter(s => s >= coverFrom);
    if (!slots.length) continue;
    const mine = runs
      .filter(r => r.rule === name)
      .map(r => Date.parse(r.createdAt))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    let ran = 0, missed = 0, late = 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const s2 = i + 1 < slots.length ? slots[i + 1] : (nextCronSlot(cron, s, now) ?? now);
      const at = mine.find(t => t >= s && t < s2);
      if (at === undefined) {
        missed += 1;
      } else {
        ran += 1;
        if (at - s >= 10 * 60_000) late += 1;
      }
    }
    out.push({ rule: name, slots: slots.length, ran, missed, late });
  }
  return out;
}

// 引擎一页只给 60 轮，手里的记录从哪一刻起是全的
export function coveredFrom(runs, nextBefore) {
  return Math.min(...runs.filter(r => r.id >= nextBefore).map(r => Date.parse(r.createdAt)).filter(Number.isFinite));
}
