// 提醒事项和日历：「中控台数据助手」（mac/AppleData.swift）写的 calendar.json → 今明两天的日程、到期和过期的提醒 → 总览和给 DeepSeek 的汇总数字。
// 纯函数：不读写文件、不联网。北京时间固定按 UTC+8 算（中国不用夏令时）。

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, BJ = 8 * HOUR;
export const CALENDAR_STATUSES = ['ok', 'denied', 'notDetermined', 'restricted', 'writeOnly', 'error'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

function bad() {
  const err = new Error('数据助手写的日历文件格式不对');
  err.code = 'BAD_DATA';
  return err;
}
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isDay = v => typeof v === 'string' && DAY_RE.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00+08:00`));
const isCount = v => Number.isInteger(v) && v >= 0;
const color = v => (typeof v === 'string' && COLOR_RE.test(v) ? v : null);
function time(v) {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms)) throw bad();
  return ms;
}
// 去掉控制字符和首尾空格，最长 100 字，空的写「（无标题）」
function title(v) {
  if (typeof v !== 'string') throw bad();
  return v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || '（无标题）';
}
const dayKeyBj = ms => new Date(ms + BJ).toISOString().slice(0, 10); // 毫秒 → 北京时间的日期 'YYYY-MM-DD'
const dayStartBj = key => Date.parse(`${key}T00:00:00+08:00`);
const addDaysKey = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const hhmmBj = ms => new Date(ms + BJ).toISOString().slice(11, 16);

function makeTz(timeZone = 'Asia/Shanghai') {
  if (!timeZone || timeZone === 'Asia/Shanghai') {
    return {
      dayKey: dayKeyBj,
      dayStart: dayStartBj,
      addDays: addDaysKey,
      hhmm: hhmmBj,
    };
  }
  const dFmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const pFmt = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const parts = ms => {
    const o = {};
    for (const { type, value } of pFmt.formatToParts(new Date(ms))) if (type !== 'literal') o[type] = Number(value);
    return o;
  };
  const dayKey = ms => dFmt.format(new Date(ms));
  const hhmm = ms => {
    const p = parts(ms);
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  };
  const dayStart = key => {
    const guess = Date.parse(`${key}T00:00:00Z`);
    const offsetAt = t => {
      const p = parts(t);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
    };
    const first = guess - offsetAt(guess);
    return guess - offsetAt(first);
  };
  return { dayKey, dayStart, addDays: addDaysKey, hhmm };
}

const md = key => `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日`;
const round1 = x => Math.round(x * 10) / 10;
const overlaps = (e, from, to) => (e.start < to && e.end > from) || (e.start === e.end && e.start >= from && e.start < to);
// 时间按列表所在那天（key）写：同一天只写时刻，结束在第二天写「次日」，再远或开始在前几天的写日期；中间的连接号是 U+2013「–」
function span(e, key, tz) {
  const s = tz.dayKey(e.start), en = tz.dayKey(e.end);
  const from = s === key ? tz.hhmm(e.start) : `${md(s)} ${tz.hhmm(e.start)}`;
  const to = en === key ? tz.hhmm(e.end) : en === tz.addDays(key, 1) ? `次日 ${tz.hhmm(e.end)}` : `${md(en)} ${tz.hhmm(e.end)}`;
  return `${from}–${to}`;
}

export function parseCalendar(raw) {
  if (!isObj(raw) || raw.version !== 1) throw bad();
  const generatedAt = time(raw.generatedAt);
  const c = raw.calendar;
  const r = raw.reminders;
  if (!isObj(c) || !CALENDAR_STATUSES.includes(c.status)) throw bad();
  if (!isObj(r) || !CALENDAR_STATUSES.includes(r.status)) throw bad();

  const calendar = { status: c.status, events: [], days: [] };
  if (c.status === 'ok') {
    if (!Array.isArray(c.events) || c.events.length > 200) throw bad();
    if (!Array.isArray(c.days) || c.days.length > 31) throw bad();

    for (const e of c.events) {
      if (!isObj(e) || typeof e.allDay !== 'boolean') throw bad();
      if (e.allDay) {
        if (!isDay(e.startDay) || !isDay(e.endDay) || e.endDay < e.startDay) throw bad();
        calendar.events.push({
          title: title(e.title),
          allDay: true,
          startDay: e.startDay,
          endDay: e.endDay,
          color: color(e.color),
        });
      } else {
        const start = time(e.start);
        const end = time(e.end);
        if (end < start) throw bad();
        calendar.events.push({
          title: title(e.title),
          allDay: false,
          start,
          end,
          color: color(e.color),
        });
      }
    }

    for (const d of c.days) {
      if (!isObj(d) || !isDay(d.date) || !isCount(d.timed) || !isCount(d.allDay) || !isCount(d.minutes)) {
        throw bad();
      }
      calendar.days.push({
        date: d.date,
        timed: d.timed,
        allDay: d.allDay,
        minutes: d.minutes,
      });
    }
  }

  const reminders = { status: r.status, items: [], open: 0, doneToday: 0 };
  if (r.status === 'ok') {
    if (!Array.isArray(r.items) || r.items.length > 200) throw bad();
    if (!isCount(r.open) || !isCount(r.doneToday)) throw bad();

    for (const it of r.items) {
      if (!isObj(it)) throw bad();
      const hasDue = it.due !== undefined;
      const hasDueDay = it.dueDay !== undefined;
      if (hasDue === hasDueDay) throw bad();
      if (hasDueDay && !isDay(it.dueDay)) throw bad();

      reminders.items.push({
        title: title(it.title),
        due: hasDue ? time(it.due) : null,
        dueDay: hasDueDay ? it.dueDay : null,
        color: color(it.color),
      });
    }
    reminders.open = r.open;
    reminders.doneToday = r.doneToday;
  }

  return { generatedAt, calendar, reminders };
}

function eventsOn(events, key, now, tz) {
  const from = tz.dayStart(key);
  const to = tz.dayStart(tz.addDays(key, 1));

  const allDays = [];
  const timed = [];

  for (const e of events) {
    if (e.allDay) {
      if (e.startDay <= key && key <= e.endDay) {
        allDays.push(e);
      }
    } else {
      if (overlaps(e, from, to)) {
        timed.push(e);
      }
    }
  }

  allDays.sort((a, b) => (a.startDay < b.startDay ? -1 : a.startDay > b.startDay ? 1 : 0));
  timed.sort((a, b) => a.start - b.start);

  const allDayList = allDays.map(e => ({
    title: e.title,
    time: '全天',
    allDay: true,
    color: e.color,
    state: 'allDay',
  }));

  const timedList = timed.map(e => ({
    title: e.title,
    time: span(e, key, tz),
    allDay: false,
    color: e.color,
    state: e.end <= now ? 'past' : e.start <= now ? 'now' : 'later',
  }));

  return [...allDayList, ...timedList];
}

export function calendarView(cal, now, timeZone = 'Asia/Shanghai') {
  const tz = makeTz(timeZone);
  const today = tz.dayKey(now);
  const tomorrow = tz.addDays(today, 1);
  const ageMinutes = Math.round((now - cal.generatedAt) / MINUTE);

  const c = cal.calendar;
  const calendar = {
    status: c.status,
    today: [],
    tomorrow: [],
    next: null,
    todayMinutes: 0,
    days: [],
  };

  if (c.status === 'ok') {
    calendar.today = eventsOn(c.events, today, now, tz);
    calendar.tomorrow = eventsOn(c.events, tomorrow, now, tz);

    const from = tz.dayStart(today);
    const to = tz.dayStart(tomorrow);
    const timedToday = c.events.filter(e => !e.allDay && overlaps(e, from, to));

    let minutesSum = 0;
    for (const e of timedToday) {
      minutesSum += Math.min(e.end, to) - Math.max(e.start, from);
    }
    calendar.todayMinutes = Math.round(minutesSum / MINUTE);

    const upcoming = timedToday.filter(e => e.start > now).sort((a, b) => a.start - b.start);
    if (upcoming.length > 0) {
      const nextEv = upcoming[0];
      calendar.next = {
        title: nextEv.title,
        time: span(nextEv, today, tz),
        inMinutes: Math.round((nextEv.start - now) / MINUTE),
      };
    }

    calendar.days = c.days.map(d => ({
      date: d.date,
      count: d.timed + d.allDay,
      minutes: d.minutes,
    }));
  }

  const r = cal.reminders;
  // 「今天完成了几条」是数据助手读的那天的数：快照不是今天读的（比如窗口关了一夜），就不知道今天的，等它刷新
  const reminders = {
    status: r.status,
    overdue: [],
    today: [],
    tomorrow: [],
    open: r.open,
    doneToday: tz.dayKey(cal.generatedAt) === today ? r.doneToday : null,
  };

  if (r.status === 'ok') {
    const list = [];
    for (const it of r.items) {
      const hasDue = it.due !== null && it.due !== undefined;
      const key = hasDue ? tz.dayKey(it.due) : it.dueDay;
      const at = hasDue ? it.due : tz.dayStart(it.dueDay);

      let group = null;
      let when = '';

      if (hasDue) {
        if (it.due < now) {
          group = 'overdue';
          when = key === today ? `今天 ${tz.hhmm(it.due)}` : `${md(key)} ${tz.hhmm(it.due)}`;
        } else if (key === today) {
          group = 'today';
          when = tz.hhmm(it.due);
        } else if (key === tomorrow) {
          group = 'tomorrow';
          when = tz.hhmm(it.due);
        }
      } else {
        if (key < today) {
          group = 'overdue';
          when = md(key);
        } else if (key === today) {
          group = 'today';
          when = '今天';
        } else if (key === tomorrow) {
          group = 'tomorrow';
          when = '明天';
        }
      }

      if (group !== null) {
        list.push({
          group,
          at,
          item: {
            title: it.title,
            when,
            color: it.color,
          },
        });
      }
    }

    list.sort((a, b) => a.at - b.at);

    for (const entry of list) {
      reminders[entry.group].push(entry.item);
    }
  }

  return {
    generatedAt: new Date(cal.generatedAt).toISOString(),
    ageMinutes,
    stale: ageMinutes > 30,
    today,
    calendar,
    reminders,
  };
}

export function calendarSummary(view) {
  if (view.calendar.status !== 'ok' && view.reminders.status !== 'ok') return null;

  const metrics = [];

  if (view.calendar.status === 'ok') {
    metrics.push({ label: '今天日程', value: view.calendar.today.length, unit: '个' });
    metrics.push({ label: '今天日程时长', value: round1(view.calendar.todayMinutes / 60), unit: '小时' });
    metrics.push({ label: '明天日程', value: view.calendar.tomorrow.length, unit: '个' });
    // 按日期对齐（快照是昨天读的，第 8 格就不是今天）：凑不齐 7 天的那一段不发
    const byDate = new Map(view.calendar.days.map(d => [d.date, d.count]));
    const week = from => Array.from({ length: 7 }, (_, k) => byDate.get(addDaysKey(view.today, from + k)));
    const past = week(-7), coming = week(0);
    if (past.every(n => n !== undefined)) metrics.push({ label: '过去 7 天每天日程', series: past, unit: '个' });
    if (coming.every(n => n !== undefined)) metrics.push({ label: '未来 7 天每天日程', series: coming, unit: '个' });
  }

  if (view.reminders.status === 'ok') {
    metrics.push({ label: '过期提醒', value: view.reminders.overdue.length, unit: '条' });
    metrics.push({ label: '今天到期提醒', value: view.reminders.today.length, unit: '条' });
    metrics.push({ label: '未完成提醒', value: view.reminders.open, unit: '条' });
    if (view.reminders.doneToday !== null) metrics.push({ label: '今天完成提醒', value: view.reminders.doneToday, unit: '条' });
  }

  const days = view.calendar.days;
  const period = days && days.length > 0 ? `${days[0].date}~${days.at(-1).date}` : view.today;

  return { period, metrics };
}
