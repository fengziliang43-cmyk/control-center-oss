// 把 vault 的 TODO.md（行动看板）读成结构化数据，再推断每件事的状态和颜色。
// 行为以 tests/todo.test.mjs 为准。

export const TIDY_LONG = 800;

// 可选项目标签与颜色；无效配置按未配置处理。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';

function readDomains() {
  try {
    const value = JSON.parse(readFileSync(path.join(config.localDir, 'domains.json'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const valid = entry => entry && typeof entry.name === 'string' && entry.name.trim()
      && typeof entry.rgb === 'string' && /^\d{1,3} \d{1,3} \d{1,3}$/.test(entry.rgb)
      && entry.rgb.split(' ').every(n => Number(n) <= 255);
    return Object.values(value).every(valid) ? value : {};
  } catch { return {}; }
}
export const DOMAIN_BY_CARD = readDomains();

// 「## 小节标题」开头 → 分量。按顺序匹配，都不中就是 'other'。
export const TIER_BY_HEADING = [
  ['主线', 'main'],
  ['顺手', 'side'],
  ['不用盯', 'watch'],
  ['冻结', 'frozen'],
  ['备选', 'backup'],
  ['收件箱', 'inbox'], // 中控台加进来、还没整理归位的新事（2026-11-02 起）
];

// 可以用提示覆盖的状态
export const HINT_STATUSES = ['today', 'overdue', 'you', 'assist', 'wait'];

const validMD = (month, day) => month >= 1 && month <= 12 && day >= 1 && day <= 31;

// 「12-01—12-06」这种区间：今天落在两头之间（含两头）也算今天；「12-28~01-03」这种跨年的也认
function inDateRange(text, today) {
  const t = today.month * 100 + today.day;
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})-(\d{1,2})\s*[—–~]\s*(\d{1,2})-(\d{1,2})(?!\d)/g)) {
    const [m1, d1, m2, d2] = m.slice(1, 5).map(Number);
    if (!validMD(m1, d1) || !validMD(m2, d2)) continue;
    const a = m1 * 100 + d1, b = m2 * 100 + d2;
    if (a <= b ? a <= t && t <= b : t >= a || t <= b) return true;
  }
  return false;
}

function isTextToday(text, today) {
  if (!text) return false;
  if (/今天|今晚/.test(text)) return true;
  if (today && typeof today.month === 'number' && typeof today.day === 'number') {
    const dateRegex = /(?<!\d)(\d{1,2})-(\d{1,2})(?!\d)/g;
    let dm;
    while ((dm = dateRegex.exec(text)) !== null) {
      const month = Number(dm[1]);
      const day = Number(dm[2]);
      if (validMD(month, day)) {
        if (month === today.month && day === today.day) {
          return true;
        }
      }
    }
    if (inDateRange(text, today)) return true;
  }
  return false;
}

function extractFirstTime(text) {
  if (!text) return null;
  const tm = text.match(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/);
  if (!tm) return null;
  const hour = tm[1].padStart(2, '0');
  const minute = tm[2];
  return `${hour}:${minute}`;
}

const isPastDateRecord = text => /已于/.test(text);

// 多段并用时优先取标了今天的子句的时刻，避免把昨天复盘时间误算到今天
function extractTodayTime(text, today) {
  if (!text) return null;
  const clauses = text.split(/[；;，,、]/).map(s => s.trim()).filter(Boolean);
  const timedToday = clauses.find(c => isTextToday(c, today) && extractFirstTime(c));
  if (timedToday) return extractFirstTime(timedToday);
  const neutral = clauses.find(c => !/(?<!\d)\d{1,2}-\d{1,2}(?!\d)/.test(c) && extractFirstTime(c));
  return neutral ? extractFirstTime(neutral) : null;
}

export function parseTodo(markdown) {
  const sections = [];
  const items = [];
  if (!markdown) {
    return { sections, items };
  }

  const lines = markdown.split('\n');
  let current = null;
  let last = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');

    if (line.startsWith('## ')) {
      const title = line.slice(3).trim();
      let tier = 'other';
      for (const [prefix, t] of TIER_BY_HEADING) {
        if (title.startsWith(prefix)) {
          tier = t;
          break;
        }
      }
      current = { title, tier, items: [] };
      sections.push(current);
      last = null;
    } else if (current !== null) {
      const itemMatch = line.match(/^- (\[([ xX])\] )?(.*)$/);
      if (itemMatch) {
        const hasCheckbox = itemMatch[1] !== undefined;
        const checked = itemMatch[2] === 'x' || itemMatch[2] === 'X';
        const raw = itemMatch[3];
        const lineNum = i + 1;
        const tier = current.tier;

        const newItem = {
          hasCheckbox,
          checked,
          raw,
          line: lineNum,
          tier,
        };
        current.items.push(newItem);
        items.push(newItem);
        last = newItem;
      } else if (last !== null && /^(\s{2,}|\t)\S/.test(line)) {
        last.raw += ' ' + line.trim();
      } else {
        last = null;
      }
    } else {
      last = null;
    }
  }

  for (const item of items) {
    const raw = item.raw;
    let title = '';
    let rest = '';
    let titleNote = null;

    if (raw.startsWith('**')) {
      const secondStar = raw.indexOf('**', 2);
      if (secondStar !== -1) {
        title = raw.slice(2, secondStar);
        rest = raw.slice(secondStar + 2);
      } else {
        title = raw.slice(2);
        rest = '';
      }
      const noteMatch = title.match(/^(.*?)\s*[（(]([^（）()]*)[）)]\s*$/);
      if (noteMatch) {
        title = noteMatch[1].trim();
        titleNote = noteMatch[2].trim();
      } else {
        title = title.trim();
      }
    } else {
      const colonMatch = raw.match(/[：:]/);
      if (colonMatch) {
        title = raw.slice(0, colonMatch.index).trim();
        rest = raw.slice(colonMatch.index);
      } else {
        title = raw.trim();
        rest = '';
      }
    }

    if (titleNote === null) {
      const restNoteMatch = rest.match(/^\s*[（(]([^（）()]*)[）)]/);
      if (restNoteMatch) {
        titleNote = restNoteMatch[1].trim();
        rest = rest.slice(restNoteMatch[0].length);
      }
    }

    rest = rest.replace(/^\s*[：:]\s*/, '');

    let who = null;
    if (titleNote !== null) {
      const whoMatch = titleNote.match(/^交给\s*(.+)$/);
      if (whoMatch) {
        who = whoMatch[1].trim();
      }
    }

    const links = [];
    const linkRegex = /\[\[([^\]]+)\]\]/g;
    let lm;
    while ((lm = linkRegex.exec(raw)) !== null) {
      const content = lm[1];
      const pipeIdx = content.indexOf('|');
      if (pipeIdx !== -1) {
        links.push({
          target: content.slice(0, pipeIdx).trim(),
          alias: content.slice(pipeIdx + 1).trim(),
        });
      } else {
        links.push({
          target: content.trim(),
          alias: null,
        });
      }
    }

    let card = null;
    const cardMatch = rest.match(/(?:\s*(?:·\s*)?\[\[[^\]]+\]\])+\s*[。.]?\s*$/);
    if (cardMatch) {
      const matchedStr = cardMatch[0];
      const firstInner = matchedStr.match(/\[\[([^\]]+)\]\]/);
      if (firstInner) {
        const rawCard = firstInner[1];
        const pipeIdx = rawCard.indexOf('|');
        const firstPart = (pipeIdx !== -1 ? rawCard.slice(0, pipeIdx) : rawCard).trim();
        const hashIdx = firstPart.indexOf('#');
        card = hashIdx !== -1 ? firstPart.slice(0, hashIdx) : firstPart;
      }
      rest = rest.slice(0, cardMatch.index);
    }

    let body = rest.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
      const pipeIdx = inner.indexOf('|');
      if (pipeIdx !== -1) {
        return inner.slice(pipeIdx + 1).trim();
      }
      const target = inner.split('#')[0].trim();
      const slashParts = target.split('/');
      return slashParts[slashParts.length - 1].trim();
    });
    body = body.replace(/\*\*/g, '');
    body = body.replace(/`/g, '');
    body = body.replace(/\s+/g, ' ').trim();

    const dates = [];
    const dateRegex = /(?<!\d)(\d{1,2})-(\d{1,2})(?!\d)/g;
    let dm;
    while ((dm = dateRegex.exec(raw)) !== null) {
      const month = Number(dm[1]);
      const day = Number(dm[2]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        dates.push({ month, day });
      }
    }

    const times = [];
    const timeRegex = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g;
    let tm;
    while ((tm = timeRegex.exec(raw)) !== null) {
      const hour = tm[1].padStart(2, '0');
      const minute = tm[2];
      times.push(`${hour}:${minute}`);
    }

    item.title = title;
    item.titleNote = titleNote;
    item.who = who;
    item.body = body;
    item.links = links;
    item.card = card;
    item.dates = dates;
    item.times = times;
  }

  return { sections, items };
}

function hintDateInZone(iso, timeZone) {
  if (typeof iso !== 'string' || !iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms));
  } catch {
    return null;
  }
}

export function buildView(parsed, { today, hints = {}, timeZone = 'Asia/Shanghai' } = {}) {
  const items = (parsed && parsed.items) || [];
  // 网页按 key 找条目、存提示：标题只出现一次时 key 就是标题（以前存的提示照旧认）；
  // 同名的（两个项目各有一条「交初稿」）带上行号区分，不然点第二条会打开、改到第一条
  const titleCount = new Map();
  for (const it of items) titleCount.set(it.title, (titleCount.get(it.title) ?? 0) + 1);
  return items.map(item => {
    const key = titleCount.get(item.title) > 1 ? `${item.title}#L${item.line}` : item.title;
    let next = null;
    let nextAfter = '';
    const nextMatch = item.body.match(/下一步[：:]/);
    if (nextMatch) {
      const after = item.body.slice(nextMatch.index + nextMatch[0].length);
      const periodIdx = after.indexOf('。');
      const cut = periodIdx !== -1 ? after.slice(0, periodIdx) : after;
      nextAfter = cut;
      const parts = cut.split('；').map(s => s.trim()).filter(Boolean);
      if (parts.length > 0) {
        // 下一步里有标着今天且非「已于」历史记录的分句时优先露出，避免被排在末尾的旧事或远期计划遮住
        const todayParts = parts.filter(part => isTextToday(part, today) && !isPastDateRecord(part));
        next = todayParts.length > 0 ? todayParts.join('；') : parts[parts.length - 1];
      }
    }

    // 「该整理了」：一条里写了不止一个「下一步」（卡片只显示第一个带冒号的，可能不是最新的），或者正文太长（过程该挪进项目卡）。
    // 带书名号的「下一步」是在说项目卡里那一节，不算。
    const nextCount = (item.body.match(/(?<!「)下一步(?!」)/g) || []).length;
    const why = [...(nextCount > 1 ? ['multi-next'] : []), ...(item.body.length > TIDY_LONG ? ['long'] : [])];
    const tidy = why.length ? { why, nextCount, chars: item.body.length } : null;

    let statusAuto = 'you';
    let time = null;

    if (item.checked) {
      statusAuto = 'done';
    } else if (item.tier === 'frozen' || item.tier === 'backup') {
      statusAuto = 'frozen';
    } else if (item.tier === 'watch') {
      statusAuto = 'wait';
    } else if (item.who !== null) {
      statusAuto = 'assist';
    } else if (next !== null && isTextToday(next, today)) {
      statusAuto = 'today';
      time = extractTodayTime(next, today);
    } else {
      const segments = item.body.split('。');
      const todaySeg = segments.find(seg => isTextToday(seg, today) && (!isPastDateRecord(seg) || (nextAfter && seg.includes(nextAfter))));
      if (todaySeg) {
        statusAuto = 'today';
        time = isPastDateRecord(todaySeg) ? null : extractTodayTime(todaySeg, today);
      } else {
        statusAuto = 'you';
      }
    }

    let status = statusAuto;
    const hint = hints && Object.hasOwn(hints, key) ? hints[key] : null;
    const todayIso = today?.year && today?.month && today?.day
      ? `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`
      : null;
    const todayHintExpired = hint?.status === 'today'
      && todayIso
      && typeof hint.at === 'string'
      && hintDateInZone(hint.at, timeZone) !== todayIso;
    if (
      hint &&
      !todayHintExpired &&
      HINT_STATUSES.includes(hint.status) &&
      statusAuto !== 'done' &&
      statusAuto !== 'frozen'
    ) {
      status = hint.status;
    }

    const domain = item.card && Object.hasOwn(DOMAIN_BY_CARD, item.card)
      ? DOMAIN_BY_CARD[item.card]
      : item.card && item.card.startsWith('research/')
        ? 'res'
        : 'other';

    return {
      key,
      title: item.title,
      titleNote: item.titleNote,
      who: item.who,
      tier: item.tier,
      status,
      statusAuto,
      time,
      domain,
      next,
      tidy,
      body: item.body,
      card: item.card,
      line: item.line,
      raw: item.raw, // 改 TODO.md 时用来核对这一行没被别人改过
      checked: item.checked,
    };
  });
}
