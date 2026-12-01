// Apple 健康：iPhone 快捷指令导出的「中控台健康导出」文本（v1 只有步数和睡眠，v2 多了下面 OPT_METRICS 这几项）
// → 每晚睡眠、每天步数和其他指标 → 总览和给 DeepSeek 的汇总数字。
// 纯函数：不读写文件、不联网。北京时间固定按 UTC+8 算（中国不用夏令时）。

const HOUR = 3600_000, DAY = 24 * HOUR, BJ = 8 * HOUR;
const HEADER_RE = /^中控台健康导出\s+v[12]$/;
const REQUIRED_BASE_SECTIONS = ['导出于', '步数日期', '步数'];
const SLEEP_SECTIONS = ['睡眠开始', '睡眠结束', '睡眠类型'];
// 可选指标。merge：同一天有多条时怎么合——sum 是累计量（相加），mean 是体征（取平均，0 表示那天没数据）；digits：保留几位小数。
// 快捷指令没按天分组时一天会有好多条，这样分没分组结果都对。
const OPT_METRICS = [
  { date: '静息心率日期', value: '静息心率', key: 'restingHeartRate', name: '静息心率', merge: 'mean', digits: 0 },
  { date: '心率变异性日期', value: '心率变异性', key: 'hrv', name: '心率变异性', merge: 'mean', digits: 0 },
  { date: '活动能量日期', value: '活动能量', key: 'activeEnergy', name: '活动能量', merge: 'sum', digits: 0 },
  { date: '步行跑步距离日期', value: '步行跑步距离', key: 'distance', name: '步行跑步距离', merge: 'sum', digits: 1 },
  { date: '站立小时日期', value: '站立小时', key: 'standHours', name: '站立时长', merge: 'sum', digits: 1 },
  { date: '睡眠呼吸率日期', value: '睡眠呼吸率', key: 'respiratoryRate', name: '睡眠呼吸率', merge: 'mean', digits: 1 },
];
const SECTION_ALIASES = {
  '心脏变异性': '心率变异性',
  '心脏变异性日期': '心率变异性日期',
};
const ALL_SECTION_NAMES = new Set([
  ...REQUIRED_BASE_SECTIONS,
  ...SLEEP_SECTIONS,
  ...OPT_METRICS.flatMap(m => [m.date, m.value]),
  ...Object.keys(SECTION_ALIASES),
  '完',
]);

const HK = ['inBed', 'asleep', 'awake', 'core', 'deep', 'rem']; // HealthKit 睡眠分析的 0–5 编号
const NOT_EXPORT = '不是中控台健康导出的格式，或者文件没写完整（缺开头、缺「完」或几节的顺序不对）';
// 带时间和时区的 ISO 8601：2026-11-02T08:15:00+08:00、+0800、Z 都认，秒和小数秒可有可无
const ISO = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})$/;
// 快捷指令有时默认格式化的 RFC 2822 日期：Sun, 04 Oct 2026 11:30:00 +0800
const RFC2822 = /^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+[+-]\d{4}$/;

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}
const dayKey = ms => new Date(ms + BJ).toISOString().slice(0, 10); // 毫秒 → 北京时间的日期 'YYYY-MM-DD'
const dayStart = key => Date.parse(`${key}T00:00:00+08:00`); // 'YYYY-MM-DD' → 北京时间 0 点的毫秒
const addDays = (key, n) => dayKey(dayStart(key) + n * DAY);
const round1 = x => Math.round(x * 10) / 10;
const minutes = ms => Math.round(ms / 60_000);
const mean = xs => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

function parseIso(s) {
  const m = ISO.exec(s);
  if (m) {
    const zone = m[3] === 'Z' ? 'Z' : `${m[3].slice(0, 3)}:${m[3].slice(-2)}`;
    const ms = Date.parse(`${m[1]}T${m[2]}${zone}`);
    return Number.isFinite(ms) ? ms : null;
  }
  if (RFC2822.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}
// '4,820'、'7 300'、'8000.0'、'1000步' 都认得；认不出返回 null
function parseDecimal(s) {
  const t = s.replace(/[\s,]/g, '').replace(/[^\d.]+$/, '');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
function parseNumber(s) {
  const n = parseDecimal(s);
  return n === null ? null : Math.round(n);
}
// 一组 [开始, 结束] 合并掉重叠部分后的总毫秒数
function unionMs(spans) {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, from = null, to = null;
  for (const [a, b] of sorted) {
    if (to === null || a > to) {
      if (to !== null) total += to - from;
      from = a;
      to = b;
    } else if (b > to) to = b;
  }
  if (to !== null) total += to - from;
  return total;
}

export function stageOf(label) {
  const s = String(label ?? '').trim();
  if (/^[0-5]$/.test(s)) return HK[Number(s)];
  const low = s.toLowerCase();
  if (s.includes('卧床') || /in ?bed/.test(low)) return 'inBed';
  if (s.includes('清醒') || /awake/.test(low)) return 'awake';
  if (s.includes('深') || /deep/.test(low)) return 'deep';
  if (s.includes('快速') || s.includes('动眼') || s.includes('眼动') || /\brem\b/.test(low)) return 'rem';
  if (s.includes('核心') || /core/.test(low)) return 'core';
  if (s.includes('睡') || /asleep|sleep/.test(low)) return 'asleep';
  return null;
}

export function parseHealthExport(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length || !HEADER_RE.test(lines[0])) {
    throw fail('NOT_EXPORT', NOT_EXPORT);
  }

  let cur = null;
  const parts = {};
  const seenSections = [];
  for (let idx = 1; idx < lines.length; idx++) {
    const line = lines[idx];
    if (ALL_SECTION_NAMES.has(line)) {
      if (cur === '完') throw fail('NOT_EXPORT', NOT_EXPORT);
      cur = SECTION_ALIASES[line] || line;
      if (parts[cur]) throw fail('NOT_EXPORT', NOT_EXPORT);
      parts[cur] = [];
      seenSections.push(cur);
      continue;
    }
    if (cur === null || cur === '完') {
      throw fail('NOT_EXPORT', NOT_EXPORT);
    }
    parts[cur].push(line);
  }

  if (cur !== '完' || !seenSections.includes('完')) {
    throw fail('NOT_EXPORT', NOT_EXPORT);
  }

  // 基础节必须齐备，且开头必须是 REQUIRED_BASE_SECTIONS
  for (let i = 0; i < REQUIRED_BASE_SECTIONS.length; i++) {
    if (seenSections[i] !== REQUIRED_BASE_SECTIONS[i]) {
      throw fail('NOT_EXPORT', NOT_EXPORT);
    }
  }

  // 睡眠节（睡眠开始、睡眠结束、睡眠类型）是成组可选的；若出现必须在步数之后紧跟
  const hasSleepStart = seenSections.includes('睡眠开始');
  const hasSleepEnd = seenSections.includes('睡眠结束');
  const hasSleepType = seenSections.includes('睡眠类型');

  if (hasSleepStart || hasSleepEnd || hasSleepType) {
    if (!hasSleepStart || !hasSleepEnd) throw fail('NOT_EXPORT', NOT_EXPORT);
    const startIdx = seenSections.indexOf('睡眠开始');
    const endIdx = seenSections.indexOf('睡眠结束');
    if (startIdx !== REQUIRED_BASE_SECTIONS.length || endIdx !== startIdx + 1) {
      throw fail('NOT_EXPORT', NOT_EXPORT);
    }
    if (hasSleepType) {
      const typeIdx = seenSections.indexOf('睡眠类型');
      if (typeIdx !== endIdx + 1) throw fail('NOT_EXPORT', NOT_EXPORT);
    }
  }

  if (parts['导出于']?.length !== 1) {
    throw fail('NOT_EXPORT', NOT_EXPORT);
  }

  if (parts['步数日期'].length !== parts['步数'].length) {
    throw fail('BAD_LENGTH', `「步数日期」有 ${parts['步数日期'].length} 行，「步数」有 ${parts['步数'].length} 行，对不上`);
  }
  if (parts['睡眠开始'] && parts['睡眠结束']) {
    if (parts['睡眠开始'].length !== parts['睡眠结束'].length) {
      throw fail('BAD_LENGTH', `「睡眠开始」有 ${parts['睡眠开始'].length} 行，「睡眠结束」有 ${parts['睡眠结束'].length} 行，对不上`);
    }
    if (parts['睡眠类型'] && parts['睡眠开始'].length !== parts['睡眠类型'].length) {
      throw fail('BAD_LENGTH', `「睡眠开始」有 ${parts['睡眠开始'].length} 行，「睡眠类型」有 ${parts['睡眠类型'].length} 行，对不上`);
    }
  }

  for (const { date: dKey, value: vKey } of OPT_METRICS) {
    const dArr = parts[dKey], vArr = parts[vKey];
    if ((dArr && !vArr) || (!dArr && vArr)) {
      throw fail('NOT_EXPORT', NOT_EXPORT);
    }
    if (dArr && vArr && dArr.length !== vArr.length) {
      throw fail('BAD_LENGTH', `「${dKey}」有 ${dArr.length} 行，「${vKey}」有 ${vArr.length} 行，对不上`);
    }
  }

  function dates(name, allowDay = false) {
    return (parts[name] ?? []).map((s, i) => {
      if (allowDay && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const ms = dayStart(s);
        if (Number.isFinite(ms)) return ms;
      }
      const ms = parseIso(s);
      if (ms === null) {
        throw fail('BAD_DATE', `「${name}」第 ${i + 1} 行不是带时间的 ISO 8601 日期：在快捷指令里把这个变量的日期格式选成 ISO 8601，并打开「包括时间」`);
      }
      return ms;
    });
  }

  const exportedAt = dates('导出于')[0];
  const stepDates = dates('步数日期', true);

  const stepCounts = parts['步数'].map((s, i) => {
    const n = parseNumber(s);
    if (n === null) {
      throw fail('BAD_NUMBER', `「步数」第 ${i + 1} 行不是数字`);
    }
    return n;
  });
  const stepMap = new Map();
  for (let i = 0; i < stepCounts.length; i++) {
    const date = dayKey(stepDates[i]);
    stepMap.set(date, (stepMap.get(date) ?? 0) + stepCounts[i]);
  }
  const steps = Array.from(stepMap.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)))
    .map(([date, steps]) => ({ date, steps }));

  const starts = dates('睡眠开始');
  const ends = dates('睡眠结束');

  const unknown = [];
  const sleep = [];
  if (parts['睡眠类型']) {
    for (let i = 0; i < parts['睡眠类型'].length; i++) {
      const label = parts['睡眠类型'][i];
      const stage = stageOf(label);
      if (stage === null) {
        if (!unknown.includes(label) && unknown.length < 5) {
          unknown.push(label);
        }
        continue;
      }
      if (ends[i] > starts[i]) {
        sleep.push({ start: starts[i], end: ends[i], stage });
      }
    }
  } else {
    for (let i = 0; i < starts.length; i++) {
      if (ends[i] > starts[i]) {
        sleep.push({ start: starts[i], end: ends[i], stage: 'asleep' });
      }
    }
  }
  sleep.sort((a, b) => a.start - b.start);

  function parseMetric(m) {
    const dList = dates(m.date, true);
    const byDay = new Map();
    parts[m.value].forEach((text, i) => {
      const n = parseDecimal(text);
      if (n === null) throw fail('BAD_NUMBER', `「${m.value}」第 ${i + 1} 行不是数字`);
      if (m.merge === 'mean' && n === 0) return;
      const day = dayKey(dList[i]);
      byDay.set(day, [...(byDay.get(day) ?? []), n]);
    });
    const round = m.digits ? round1 : Math.round;
    const rows = Array.from(byDay.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, xs]) => {
      const total = xs.reduce((a, b) => a + b, 0);
      return { date, value: round(m.merge === 'sum' ? total : total / xs.length) };
    });
    // iOS 的「站立时间」单位是分钟：一天不可能站超过 24 小时，有一天超过就说明这一列都是分钟
    if (m.key === 'standHours' && rows.some(r => r.value > 24)) {
      for (const r of rows) r.value = round1(r.value / 60);
    }
    return rows;
  }

  const result = { exportedAt, steps, sleep, unknownLabels: unknown };
  for (const m of OPT_METRICS) if (parts[m.date]) result[m.key] = parseMetric(m);

  // 节写了但一条都没有：多半是快捷指令没读到（没给读取权限，或者这一步接了上一步的结果），要说清楚，不能和「没导出这一项」混在一起
  const empty = [];
  if (parts['步数'].length === 0) empty.push('步数');
  if (parts['睡眠开始']?.length === 0) empty.push('睡眠');
  for (const m of OPT_METRICS) if (result[m.key]?.length === 0) empty.push(m.name);
  if (empty.length) result.empty = empty;

  return result;
}

// 这份导出里真有数据的几项（给人看的名字），不带数值
export function exportedMetrics(parsed) {
  return [
    ...(parsed.steps?.length ? ['步数'] : []),
    ...(parsed.sleep?.length ? ['睡眠'] : []),
    ...OPT_METRICS.filter(m => parsed[m.key]?.length).map(m => m.name),
  ];
}

// 快捷指令每天只发最近几天（飞书自定义机器人一条最多 20 KB），Mac 上把每份并起来，页面才有 30 天的趋势和 14 晚的睡眠。
// 每天的数留 90 天，睡眠留 30 晚：页面现在用不满，留一点余量；更多的也不攒。
const KEEP_DAYS = 90, KEEP_SLEEP_DAYS = 30;

// 同一天两份都有：新导出的算数（当天的数会越走越多）；晚到的旧导出只补空缺
function mergeByDate(kept = [], fresh = [], freshWins) {
  const rows = new Map([...(freshWins ? kept : fresh), ...(freshWins ? fresh : kept)].map(r => [r.date, r]));
  return [...rows.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// 新导出覆盖到的时间段以新的为准（手表会重新算睡眠阶段）；这次一条都没有就不动；晚到的旧导出只补和已有的不重叠的
function mergeSleep(kept, fresh, freshWins) {
  if (!fresh.length) return kept;
  const merged = freshWins
    ? [...kept.filter(s => s.end <= fresh[0].start), ...fresh]
    : [...kept, ...fresh.filter(s => !kept.some(k => s.start < k.end && k.start < s.end))];
  return merged.sort((a, b) => a.start - b.start);
}

const rowsNamed = (parsed, name) => (name === '步数' ? parsed.steps : name === '睡眠' ? parsed.sleep : parsed[OPT_METRICS.find(m => m.name === name)?.key]);

// history 是上次并好的（第一次是 null），parsed 是 parseHealthExport 的结果；返回同样形状的东西，可以直接给 healthView。
export function mergeHealth(history, parsed) {
  const base = history ?? { exportedAt: parsed.exportedAt, steps: [], sleep: [] };
  const freshWins = parsed.exportedAt >= base.exportedAt;
  const latest = freshWins ? parsed : history;
  const dayFrom = dayKey(latest.exportedAt - KEEP_DAYS * DAY), sleepFrom = latest.exportedAt - KEEP_SLEEP_DAYS * DAY;
  const days = rows => mergeByDate(rows[0], rows[1], freshWins).filter(r => r.date >= dayFrom);

  const merged = {
    exportedAt: latest.exportedAt,
    steps: days([base.steps, parsed.steps]),
    sleep: mergeSleep(base.sleep, parsed.sleep, freshWins).filter(s => s.end >= sleepFrom),
    unknownLabels: latest.unknownLabels ?? [],
  };
  for (const m of OPT_METRICS) if (base[m.key] || parsed[m.key]) merged[m.key] = days([base[m.key], parsed[m.key]]);
  // 「这次没读到」说的是最新这份导出；以前读到过的还有数可看，就不算没读到
  const empty = (latest.empty ?? []).filter(name => !rowsNamed(merged, name)?.length);
  if (empty.length) merged.empty = empty;
  return merged;
}

export function sleepNights(sleep, lastNight, count = 7) {
  const result = [];
  for (let k = 0; k < count; k++) {
    const night = addDays(lastNight, k - (count - 1));
    const to = dayStart(night) + 18 * HOUR;
    const from = to - DAY;

    function clip(stages) {
      const spans = [];
      for (const s of sleep) {
        if (stages.includes(s.stage) && s.end > from && s.start < to) {
          spans.push([Math.max(s.start, from), Math.min(s.end, to)]);
        }
      }
      return spans;
    }

    const asleepSpans = clip(['asleep', 'core', 'deep', 'rem']);
    const asleepMin = minutes(unionMs(asleepSpans));
    const asleep = asleepMin > 0 ? asleepMin : null;
    const core = minutes(unionMs(clip(['core'])));
    const deep = minutes(unionMs(clip(['deep'])));
    const rem = minutes(unionMs(clip(['rem'])));
    const awake = minutes(unionMs(clip(['awake'])));
    const inBed = minutes(unionMs(clip(['inBed'])));
    const start = asleep !== null ? Math.min(...asleepSpans.map(sp => sp[0])) : null;
    const end = asleep !== null ? Math.max(...asleepSpans.map(sp => sp[1])) : null;

    result.push({
      night,
      asleep,
      core,
      deep,
      rem,
      awake,
      inBed,
      start,
      end,
    });
  }
  return result;
}

// 身体页的趋势：截至导出前一天的 30 天，每天一个数，没记录是 null
function trend30(valueOf, anchor) {
  const out = [];
  for (let i = 30; i >= 1; i--) {
    const date = addDays(anchor, -i);
    const v = valueOf.get(date);
    out.push({ date, value: typeof v === 'number' ? v : null });
  }
  return out;
}

function calcMetricStats(records, anchor, isFloat = false) {
  const map = new Map(records.map(r => [r.date, r.value]));
  const week = [];
  for (let i = 7; i >= 1; i--) {
    const d = addDays(anchor, -i);
    const v = map.get(d);
    week.push({ date: d, value: typeof v === 'number' ? v : null });
  }
  const validWeek = week.map(w => w.value).filter(v => v !== null);
  const avg7 = validWeek.length >= 3 ? (isFloat ? round1(validWeek.reduce((a, b) => a + b, 0) / validWeek.length) : Math.round(validWeek.reduce((a, b) => a + b, 0) / validWeek.length)) : null;

  const month = [];
  for (let i = 30; i >= 1; i--) {
    const v = map.get(addDays(anchor, -i));
    if (typeof v === 'number') month.push(v);
  }
  const avg30 = month.length >= 7 ? (isFloat ? round1(month.reduce((a, b) => a + b, 0) / month.length) : Math.round(month.reduce((a, b) => a + b, 0) / month.length)) : null;

  return {
    week,
    yesterday: map.get(addDays(anchor, -1)) ?? null,
    today: map.get(anchor) ?? null,
    avg7,
    avg30,
    counted30: month.length,
  };
}

export function healthView(parsed, now) {
  const anchor = dayKey(parsed.exportedAt);
  const ageHours = round1((now - parsed.exportedAt) / HOUR);
  const stale = ageHours > 36;
  const exportedAt = new Date(parsed.exportedAt).toISOString();
  const unknownLabels = parsed.unknownLabels;

  const nights = sleepNights(parsed.sleep, anchor, 7);
  const prev = sleepNights(parsed.sleep, addDays(anchor, -7), 7);
  const slept = nights.filter(n => n.asleep !== null);
  const prevSlept = prev.filter(n => n.asleep !== null);
  const staged = nights.filter(n => (n.core + n.deep + n.rem) > 0);

  const sleep = {
    nights,
    avg: mean(slept.map(n => n.asleep)),
    prevAvg: prevSlept.length >= 3 ? mean(prevSlept.map(n => n.asleep)) : null,
    counted: slept.length,
    avgDeep: mean(staged.map(n => n.deep)),
    avgRem: mean(staged.map(n => n.rem)),
  };

  const stepsOf = new Map(parsed.steps.map(s => [s.date, s.steps]));
  const month = [];
  for (let i = 30; i >= 1; i--) {
    const val = stepsOf.get(addDays(anchor, -i));
    if (typeof val === 'number') {
      month.push(val);
    }
  }

  const week = [];
  for (let i = 7; i >= 1; i--) {
    const d = addDays(anchor, -i);
    week.push({ date: d, steps: stepsOf.get(d) ?? null });
  }

  const steps = {
    week,
    yesterday: stepsOf.get(addDays(anchor, -1)) ?? null,
    today: stepsOf.get(anchor) ?? null,
    avg30: month.length >= 7 ? mean(month) : null,
    counted30: month.length,
  };

  const trends = { steps: trend30(stepsOf, anchor) };
  for (const m of OPT_METRICS) {
    if (parsed[m.key]?.length) trends[m.key] = trend30(new Map(parsed[m.key].map(r => [r.date, r.value])), anchor);
  }

  const result = {
    exportedAt,
    anchor,
    ageHours,
    stale,
    sleep,
    steps,
    unknownLabels,
    trends,
  };

  if (parsed.restingHeartRate?.length) result.restingHeartRate = calcMetricStats(parsed.restingHeartRate, anchor);
  if (parsed.hrv?.length) result.hrv = calcMetricStats(parsed.hrv, anchor);
  if (parsed.activeEnergy?.length) result.activeEnergy = calcMetricStats(parsed.activeEnergy, anchor);
  if (parsed.distance?.length) result.distance = calcMetricStats(parsed.distance, anchor, true);
  if (parsed.standHours?.length) result.standHours = calcMetricStats(parsed.standHours, anchor, true);
  if (parsed.respiratoryRate?.length) result.respiratoryRate = calcMetricStats(parsed.respiratoryRate, anchor, true);
  if (parsed.empty?.length) result.empty = parsed.empty;

  return result;
}

export function healthSummary(view) {
  const metrics = [];

  if (view.sleep.avg !== null) {
    const avgMetric = {
      label: '平均睡眠',
      value: round1(view.sleep.avg / 60),
      unit: '小时',
    };
    if (view.sleep.prevAvg !== null) {
      avgMetric.compare = round1(view.sleep.prevAvg / 60);
      avgMetric.compareLabel = '前 7 晚';
    }
    metrics.push(avgMetric);

    metrics.push({
      label: '每晚睡眠',
      series: view.sleep.nights.filter(n => n.asleep !== null).map(n => round1(n.asleep / 60)),
      unit: '小时',
    });

    metrics.push({
      label: '有睡眠记录',
      value: view.sleep.counted,
      unit: '晚',
    });
  }

  if (view.sleep.avgDeep !== null) {
    metrics.push({
      label: '平均深睡',
      value: view.sleep.avgDeep,
      unit: '分钟',
    });
  }

  if (view.sleep.avgRem !== null) {
    metrics.push({
      label: '平均快速动眼睡眠',
      value: view.sleep.avgRem,
      unit: '分钟',
    });
  }

  if (view.steps.yesterday !== null) {
    const yesterdayMetric = {
      label: '昨天步数',
      value: view.steps.yesterday,
      unit: '步',
    };
    if (view.steps.avg30 !== null) {
      yesterdayMetric.compare = view.steps.avg30;
      yesterdayMetric.compareLabel = '30 天平均';
    }
    metrics.push(yesterdayMetric);
  }

  const weekSteps = view.steps.week.map(w => w.steps).filter(s => s !== null);
  if (weekSteps.length > 0) {
    metrics.push({
      label: '近 7 天每天步数',
      series: weekSteps,
      unit: '步',
    });
  }

  if (view.restingHeartRate && view.restingHeartRate.yesterday !== null) {
    const m = {
      label: '静息心率',
      value: view.restingHeartRate.yesterday,
      unit: '次/分',
    };
    if (view.restingHeartRate.avg30 !== null) {
      m.compare = view.restingHeartRate.avg30;
      m.compareLabel = '30 天平均';
    }
    metrics.push(m);
  }

  if (view.hrv && view.hrv.yesterday !== null) {
    const m = {
      label: '心率变异性',
      value: view.hrv.yesterday,
      unit: '毫秒',
    };
    if (view.hrv.avg30 !== null) {
      m.compare = view.hrv.avg30;
      m.compareLabel = '30 天平均';
    }
    metrics.push(m);
  }

  if (view.activeEnergy && view.activeEnergy.yesterday !== null) {
    const m = {
      label: '活动能量',
      value: view.activeEnergy.yesterday,
      unit: '千卡',
    };
    if (view.activeEnergy.avg30 !== null) {
      m.compare = view.activeEnergy.avg30;
      m.compareLabel = '30 天平均';
    }
    metrics.push(m);
  }

  if (view.standHours && view.standHours.yesterday !== null) {
    metrics.push({
      label: '站立时长',
      value: view.standHours.yesterday,
      unit: '小时',
    });
  }

  if (view.distance && view.distance.yesterday !== null) {
    metrics.push({
      label: '步行跑步距离',
      value: view.distance.yesterday,
      unit: '公里',
    });
  }

  if (view.respiratoryRate && view.respiratoryRate.yesterday !== null) {
    metrics.push({
      label: '睡眠呼吸率',
      value: view.respiratoryRate.yesterday,
      unit: '次/分',
    });
  }

  if (metrics.length === 0) return null;

  return {
    period: `${addDays(view.anchor, -6)}~${view.anchor}`,
    metrics,
  };
}
