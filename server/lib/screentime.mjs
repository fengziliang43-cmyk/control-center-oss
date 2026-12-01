// 屏幕使用时间：「中控台数据助手」（mac/AppleData.swift）写的 screentime.json → 昨天、近 7 天的用时和分类 → 总览和给 DeepSeek 的汇总数字。
// 纯函数：不读写文件、不联网。北京时间固定按 UTC+8 算（中国不用夏令时）。

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, BJ = 8 * HOUR;
export const SCREEN_CATEGORIES = ['社交', '娱乐', '效率与财务', '创意', '信息与阅读', '教育', '游戏', '健康与健身', '购物与美食', '旅游', '实用工具', '其他'];
const STATUSES = ['ok', 'denied', 'missing', 'error', 'badSchema'];
const CLASSES = ['mac', 'iphone', 'ipad', 'other'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function bad() {
  const err = new Error('数据助手写的屏幕使用时间文件格式不对');
  err.code = 'BAD_DATA';
  return err;
}
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isDay = v => typeof v === 'string' && DAY_RE.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00+08:00`));
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const dayKey = ms => new Date(ms + BJ).toISOString().slice(0, 10); // 毫秒 → 北京时间的日期 'YYYY-MM-DD'
const dayStart = key => Date.parse(`${key}T00:00:00+08:00`);
const addDays = (key, n) => dayKey(dayStart(key) + n * DAY);
const round1 = x => Math.round(x * 10) / 10;
const sum = xs => xs.reduce((a, b) => a + b, 0);
const mean = xs => Math.round(sum(xs) / xs.length);
const total = day => sum(Object.values(day.devices).map(d => d.seconds)); // 一天各设备加起来的秒数

export function parseScreenTime(raw) {
  if (!isObj(raw) || raw.version !== 1) throw bad();
  if (typeof raw.generatedAt !== 'string') throw bad();
  const generatedAt = Date.parse(raw.generatedAt);
  if (!Number.isFinite(generatedAt)) throw bad();

  if (!STATUSES.includes(raw.status)) throw bad();
  if (!Array.isArray(raw.classes) || raw.classes.length > 4 || !raw.classes.every(c => CLASSES.includes(c))) throw bad();
  if (!Array.isArray(raw.days) || raw.days.length > 31) throw bad();

  let prev = null;
  const days = [];
  for (const d of raw.days) {
    if (!isObj(d) || !isDay(d.date)) throw bad();
    if (prev !== null && d.date <= prev) throw bad();
    prev = d.date;

    if (!isObj(d.devices)) throw bad();
    const devices = {};
    for (const [dev, v] of Object.entries(d.devices)) {
      if (!CLASSES.includes(dev)) throw bad();
      if (!isObj(v)) throw bad();
      if (!isInt(v.seconds, 0, 86400)) throw bad();
      if (!isInt(v.night, 0, Math.min(v.seconds, 18000))) throw bad();
      if (!isObj(v.categories)) throw bad();

      const categories = {};
      let catSum = 0;
      for (const [cat, x] of Object.entries(v.categories)) {
        if (!SCREEN_CATEGORIES.includes(cat)) throw bad();
        if (!isInt(x, 0, 86400)) throw bad();
        catSum += x;
        categories[cat] = x;
      }
      if (catSum !== v.seconds) throw bad();

      devices[dev] = {
        seconds: v.seconds,
        night: v.night,
        categories,
      };
    }

    days.push({
      date: d.date,
      devices,
    });
  }

  return {
    generatedAt,
    status: raw.status,
    classes: [...raw.classes],
    days,
  };
}

export function screentimeView(parsed, now) {
  const today = dayKey(now);
  const byDate = new Map(parsed.days.map(d => [d.date, d]));
  const ageMinutes = Math.round((now - parsed.generatedAt) / MINUTE);

  const weekDeviceSet = new Set();
  for (let i = -7; i <= -1; i++) {
    const d = byDate.get(addDays(today, i));
    if (d) {
      for (const dev of Object.keys(d.devices)) {
        weekDeviceSet.add(dev);
      }
    }
  }
  const weekClasses = CLASSES.filter(c => weekDeviceSet.has(c));

  const yKey = addDays(today, -1);
  const yDay = byDate.get(yKey);
  let yesterday = null;
  if (yDay) {
    const catMap = new Map();
    let night = 0;
    for (const dev of Object.values(yDay.devices)) {
      night += dev.night;
      for (const [cat, sec] of Object.entries(dev.categories)) {
        catMap.set(cat, (catMap.get(cat) || 0) + sec);
      }
    }
    const categories = Array.from(catMap.entries())
      .filter(([_, sec]) => sec > 0)
      .sort((a, b) => b[1] - a[1] || SCREEN_CATEGORIES.indexOf(a[0]) - SCREEN_CATEGORIES.indexOf(b[0]));

    const devices = Object.entries(yDay.devices)
      .map(([dev, d]) => [dev, d.seconds])
      .sort((a, b) => b[1] - a[1] || CLASSES.indexOf(a[0]) - CLASSES.indexOf(b[0]));

    yesterday = {
      date: yKey,
      seconds: total(yDay),
      night,
      categories,
      devices,
    };
  }

  const todayDay = byDate.get(today);
  const todaySoFar = todayDay ? { date: today, seconds: total(todayDay) } : null;

  const week = [];
  for (let i = -7; i <= -1; i++) {
    const date = addDays(today, i);
    const day = byDate.get(date);
    week.push({ date, seconds: day ? total(day) : null });
  }

  const weekSeconds = week.filter(w => w.seconds !== null).map(w => w.seconds);
  const counted = weekSeconds.length;
  const avgWeek = counted >= 3 ? mean(weekSeconds) : null;

  const baselineDays = [];
  for (let i = -8; i <= -2; i++) {
    const day = byDate.get(addDays(today, i));
    if (day) baselineDays.push(total(day));
  }
  const baseline = baselineDays.length >= 3 ? mean(baselineDays) : null;

  return {
    status: parsed.status,
    generatedAt: new Date(parsed.generatedAt).toISOString(),
    ageMinutes,
    stale: ageMinutes > 120,
    today,
    weekClasses,
    yesterday,
    todaySoFar,
    week,
    counted,
    avgWeek,
    baseline,
  };
}

export function screentimeSummary(view) {
  if (view.status !== 'ok' || view.yesterday === null) return null;

  const suffix = view.weekClasses.every(c => c === 'mac') ? '（仅 Mac）' : '（所有设备）';
  const metrics = [];

  const m1 = {
    label: `昨天屏幕时间${suffix}`,
    value: round1(view.yesterday.seconds / 3600),
    unit: '小时',
  };
  if (view.baseline !== null) {
    m1.compare = round1(view.baseline / 3600);
    m1.compareLabel = '之前 7 天平均';
  }
  metrics.push(m1);

  const weekSeries = view.week
    .filter(w => w.seconds !== null)
    .map(w => round1(w.seconds / 3600));
  if (weekSeries.length > 0) {
    metrics.push({
      label: `近 7 天每天屏幕时间${suffix}`,
      series: weekSeries,
      unit: '小时',
    });
  }

  metrics.push({
    label: '昨天凌晨 0–5 点使用',
    value: Math.round(view.yesterday.night / 60),
    unit: '分钟',
  });

  for (const [cat, sec] of view.yesterday.categories.filter(([_, s]) => s >= 300).slice(0, 3)) {
    metrics.push({
      label: `昨天${cat}`,
      value: Math.round(sec / 60),
      unit: '分钟',
    });
  }

  return {
    period: `${addDays(view.today, -7)}~${addDays(view.today, -1)}`,
    metrics,
  };
}
