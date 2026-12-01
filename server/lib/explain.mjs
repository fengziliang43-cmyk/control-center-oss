// 白话解读的纯函数：检查汇总数字、拼提示词、检查回答、算指纹。不联网、不读写文件。
import { createHash } from 'node:crypto';

export const EXPLAIN_KINDS = { health: '健康', calendar: '提醒事项和日历', screentime: '屏幕使用时间' };
export const EXPLAIN_MAX_TOKENS = 4096;

// 涉及医学或健康标准的判断只能引用这里的依据；DeepSeek 写的编号不在表里就当没写
export const REFS = {
  'who-2020': { name: 'WHO《身体活动和久坐行为指南》（2020）', point: '成人每周 150–300 分钟中等强度或 75–150 分钟高强度有氧活动，并减少久坐' },
  'cn-pa-2021': { name: '《中国人群身体活动指南（2021）》', point: '成年人每周 150–300 分钟中等强度或 75–150 分钟高强度有氧活动，减少静态行为' },
  'aasm-2015': { name: 'AASM/SRS 成人睡眠时长共识声明（2015）', point: '成人应规律地每晚睡 7 小时或以上' },
  'zdx-9': { name: '《诊断学》第 9 版（人民卫生出版社）', point: '正常成人安静时心率 60–100 次/分' },
  'steps-2022': { name: 'Paluch 等，Lancet Public Health（2022）每日步数与全因死亡荟萃分析', point: '步数越多全因死亡风险越低；60 岁以下约在每天 8000–10000 步趋于平稳，60 岁及以上约 6000–8000 步' },
};

function badSummary() {
  const err = new Error('汇总数字的格式不对');
  err.code = 'BAD_SUMMARY';
  return err;
}

function badReply() {
  const err = new Error('DeepSeek 返回的格式不对');
  err.code = 'BAD_REPLY';
  return err;
}

const ALLOWED_METRIC_KEYS = new Set(['label', 'value', 'series', 'unit', 'compare', 'compareLabel']);

export function checkSummary(kind, s) {
  if (!Object.hasOwn(EXPLAIN_KINDS, kind)) throw badSummary();
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw badSummary();

  const keys = Object.keys(s);
  if (keys.length !== 2 || !keys.includes('period') || !keys.includes('metrics')) throw badSummary();

  if (typeof s.period !== 'string') throw badSummary();
  const period = s.period.trim();
  if (period.length < 1 || period.length > 40) throw badSummary();

  if (!Array.isArray(s.metrics) || s.metrics.length < 1 || s.metrics.length > 20) throw badSummary();

  const metrics = [];
  for (const m of s.metrics) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw badSummary();
    for (const k of Object.keys(m)) {
      if (!ALLOWED_METRIC_KEYS.has(k)) throw badSummary();
    }

    if (typeof m.label !== 'string') throw badSummary();
    const label = m.label.trim();
    if (label.length < 1 || label.length > 20) throw badSummary();

    const hasValue = m.value !== undefined;
    const hasSeries = m.series !== undefined;
    if (hasValue === hasSeries) throw badSummary();

    let value;
    let series;
    if (hasValue) {
      if (typeof m.value !== 'number' || !Number.isFinite(m.value)) throw badSummary();
      value = m.value;
    } else {
      if (!Array.isArray(m.series) || m.series.length < 1 || m.series.length > 31) throw badSummary();
      for (const v of m.series) {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw badSummary();
      }
      series = [...m.series];
    }

    let unit;
    if (m.unit !== undefined) {
      if (typeof m.unit !== 'string') throw badSummary();
      unit = m.unit.trim();
      if (unit.length < 1 || unit.length > 8) throw badSummary();
    }

    let compare;
    if (m.compare !== undefined) {
      if (typeof m.compare !== 'number' || !Number.isFinite(m.compare)) throw badSummary();
      compare = m.compare;
    }

    let compareLabel;
    if (m.compareLabel !== undefined) {
      if (typeof m.compareLabel !== 'string') throw badSummary();
      compareLabel = m.compareLabel.trim();
      if (compareLabel.length < 1 || compareLabel.length > 12) throw badSummary();
    }

    const item = { label };
    if (hasValue) {
      item.value = value;
    } else {
      item.series = series;
    }
    if (unit !== undefined) item.unit = unit;
    if (compare !== undefined) item.compare = compare;
    if (compareLabel !== undefined) item.compareLabel = compareLabel;

    metrics.push(item);
  }

  return { period, metrics };
}

export function buildExplainMessages(kind, summary) {
  const name = EXPLAIN_KINDS[kind];
  const refLines = Object.entries(REFS).map(([id, r]) => `${id}：${r.name}——${r.point}`).join('\n');
  const sysContent = [
    `你帮用户把他自己的「${name}」汇总数字翻译成白话。先给结论，说话直接。`,
    '规则：',
    '1. 只根据下面给的数字说话；不猜原始记录，不编没给的数据。',
    '2. 不做诊断，不给治疗或用药建议；数字明显偏离时，只建议留意或找医生看看。',
    '3. 涉及医学或健康标准的判断，只能引用下面列出的依据，ref 填依据编号；没有合适依据的只描述变化，ref 填空串。',
    '可引用的依据：',
    refLines,
    '只输出 json 对象，格式如下：',
    '{"headline":"一句话结论","points":[{"text":"一条解读","ref":"依据编号或空串"}],"caveat":"一句提醒，没有就空串"}',
    'points 最多 4 条，每条不超过 80 字。',
  ].join('\n');

  const metricLines = summary.metrics.map(m => {
    const val = m.series ? m.series.join('、') : String(m.value);
    const u = m.unit ?? '';
    let comp = '';
    if (m.compare !== undefined) {
      const lbl = m.compareLabel || '对比';
      comp = `（${lbl}：${m.compare}${u}）`;
    }
    return `- ${m.label}：${val}${u}${comp}`;
  });

  const userContent = [`${name}，${summary.period}：`, ...metricLines].join('\n');

  return [
    { role: 'system', content: sysContent },
    { role: 'user', content: userContent },
  ];
}

export function parseExplainReply(content) {
  if (typeof content !== 'string' || !content.trim()) throw badReply();
  let obj;
  try {
    obj = JSON.parse(content);
  } catch {
    throw badReply();
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw badReply();

  if (typeof obj.headline !== 'string' || !obj.headline.trim()) throw badReply();
  const headline = obj.headline.trim().slice(0, 60);

  if (!Array.isArray(obj.points)) throw badReply();
  const points = [];
  for (const item of obj.points) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item.text !== 'string' || !item.text.trim()) continue;
    const text = item.text.trim().slice(0, 120);
    let ref = '';
    let refName = '';
    if (typeof item.ref === 'string' && Object.hasOwn(REFS, item.ref)) {
      ref = item.ref;
      refName = REFS[ref].name;
    }
    points.push({ text, ref, refName });
    if (points.length === 4) break;
  }
  if (points.length === 0) throw badReply();

  let caveat = '';
  if (typeof obj.caveat === 'string') {
    caveat = obj.caveat.trim().slice(0, 120);
  }

  return { headline, points, caveat };
}

export function summaryHash(kind, summary) {
  return createHash('sha256').update(JSON.stringify([kind, summary])).digest('hex');
}
