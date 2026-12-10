// 改 TODO.md 的纯函数：勾掉（移出看板）、换小节、加进收件箱、记完成记录、记灵感、算改动预览。
// 只处理文字，不读写文件；写文件和确认在 server.mjs。行为以 tests/todo-edit.test.mjs 为准。
import { parseTodo, TIER_BY_HEADING } from './todo.mjs';

export class EditError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// 新建小节时用的标题（目前只会新建收件箱）
export const INBOX_TITLE = '收件箱';
export const INBOX_INTRO = '中控台加进来、还没整理归位的新事。';

const TIERS = ['main', 'side', 'watch', 'frozen', 'backup', 'inbox'];
const CHECKBOX_TIERS = new Set(['main', 'side', 'inbox']);

function isContinuation(line) {
  return typeof line === 'string' && /^(\s{2,}|\t)\S/.test(line);
}

function sectionsOf(lines) {
  const secs = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) {
      const title = lines[i].slice(3).trim();
      let tier = 'other';
      for (const [prefix, t] of TIER_BY_HEADING) {
        if (title.startsWith(prefix)) {
          tier = t;
          break;
        }
      }
      secs.push({ start: i, end: lines.length, tier });
      if (secs.length > 1) {
        secs[secs.length - 2].end = i;
      }
    }
  }
  return secs;
}

function findRef(md, ref) {
  const item = parseTodo(md).items.find(i => i.line === ref.line);
  if (!item || item.raw !== ref.raw) {
    throw new EditError('STALE', 'TODO.md 刚被改过，请重新看一遍改动');
  }
  return item;
}

function insertIntoSection(lines, sec, blockLines) {
  let lastEnd = -1;
  for (let i = sec.start + 1; i < sec.end; i++) {
    if (lines[i].startsWith('- ')) {
      let j = i + 1;
      while (j < sec.end && isContinuation(lines[j])) {
        j++;
      }
      lastEnd = j;
      i = j - 1;
    }
  }

  if (lastEnd !== -1) {
    lines.splice(lastEnd, 0, ...blockLines);
  } else {
    let k = sec.end;
    while (k > sec.start + 1 && lines[k - 1] === '') {
      k--;
    }
    lines.splice(k, 0, '', ...blockLines);
  }
}

function prefixFor(firstLine, tier) {
  const match = firstLine.match(/^- (\[([ xX])\] )?/);
  const text = match ? firstLine.slice(match[0].length) : firstLine;
  const originalCheck = match ? match[2] : undefined;

  let prefix = '- ';
  if (CHECKBOX_TIERS.has(tier)) {
    if (originalCheck === 'x' || originalCheck === 'X') {
      prefix = '- [x] ';
    } else {
      prefix = '- [ ] ';
    }
  }
  return prefix + text;
}

function createInbox(lines, blockLines) {
  const secs = sectionsOf(lines);
  const side = secs.find(s => s.tier === 'side');
  let at;
  if (side) {
    at = side.end;
  } else {
    const nextSec = secs.find(s => ['watch', 'frozen', 'backup', 'other'].includes(s.tier));
    if (nextSec) {
      at = nextSec.start;
    } else {
      at = lines.length;
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        at = lines.length - 1;
      }
    }
  }

  if (at > 0 && lines[at - 1] !== '') {
    lines.splice(at, 0, '');
    at += 1;
  }

  lines.splice(at, 0, '## ' + INBOX_TITLE, '', INBOX_INTRO, '', ...blockLines, '');
}

export function removeItem(md, ref) {
  findRef(md, ref);
  const lines = md.split('\n');
  const start = ref.line - 1;
  let end = start + 1;
  while (end < lines.length && isContinuation(lines[end])) {
    end++;
  }
  const removed = lines.slice(start, end).join('\n');
  lines.splice(start, end - start);
  if (start > 0 && start < lines.length && lines[start - 1] === '' && lines[start] === '') {
    lines.splice(start, 1);
  }
  return { md: lines.join('\n'), removed };
}

export function moveItem(md, ref, toTier) {
  if (!TIERS.includes(toTier)) {
    throw new EditError('BAD_TIER', '没有这个分量');
  }
  const item = findRef(md, ref);
  if (item.tier === toTier) {
    throw new EditError('SAME_TIER', '已经在这一节里了');
  }
  const originalSecs = sectionsOf(md.split('\n'));
  if (!originalSecs.some(s => s.tier === toTier) && toTier !== 'inbox') {
    throw new EditError('NO_SECTION', '看板里没有这一节');
  }

  const { md: without, removed } = removeItem(md, ref);
  const blockLines = removed.split('\n');
  blockLines[0] = prefixFor(blockLines[0], toTier);

  const lines = without.split('\n');
  const targetSec = sectionsOf(lines).find(s => s.tier === toTier);
  if (targetSec) {
    insertIntoSection(lines, targetSec, blockLines);
  } else if (toTier === 'inbox') {
    createInbox(lines, blockLines);
  }

  return { md: lines.join('\n'), moved: blockLines.join('\n') };
}

export function addItem(md, entry, toTier = 'inbox') {
  if (!TIERS.includes(toTier)) {
    throw new EditError('BAD_TIER', '没有这个分量');
  }
  const clean = s => String(s ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const title = clean(entry?.title);
  const body = clean(entry?.body);
  if (!title) {
    throw new EditError('EMPTY', '标题不能为空');
  }

  const content = body ? '**' + title + '**：' + body : '**' + title + '**';
  const added = (CHECKBOX_TIERS.has(toTier) ? '- [ ] ' : '- ') + content;

  const lines = md.split('\n');
  const sec = sectionsOf(lines).find(s => s.tier === toTier);
  if (sec) {
    insertIntoSection(lines, sec, [added]);
  } else if (toTier === 'inbox') {
    createInbox(lines, [added]);
  } else {
    throw new EditError('NO_SECTION', '看板里没有这一节');
  }

  return { md: lines.join('\n'), added };
}

export function scheduleItem(md, ref, { date, time = '' } = {}) {
  findRef(md, ref);
  const dm = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(String(date ?? '').trim());
  const calendarDate = dm && `${dm[1] || '2000'}-${dm[2]}-${dm[3]}`;
  const dateMs = calendarDate ? Date.parse(`${calendarDate}T00:00:00Z`) : NaN;
  if (!Number.isFinite(dateMs) || new Date(dateMs).toISOString().slice(0, 10) !== calendarDate) {
    throw new EditError('BAD_DATE', '日期要写有效的 MM-DD 或 YYYY-MM-DD');
  }
  const cleanTime = String(time ?? '').trim();
  if (cleanTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
    throw new EditError('BAD_TIME', '时间格式要写 HH:MM（24 小时制）');
  }
  const stamp = cleanTime ? `${dm[2]}-${dm[3]} ${cleanTime}` : `${dm[2]}-${dm[3]}`;

  const lines = md.split('\n');
  const start = ref.line - 1;
  let end = start + 1;
  while (end < lines.length && isContinuation(lines[end])) {
    end++;
  }
  const block = lines.slice(start, end);
  const joined = block.join('\n');
  const nextRe = /(下一步[：:])/;
  if (nextRe.test(joined)) {
    const idx = block.findIndex(l => nextRe.test(l));
    block[idx] = block[idx].replace(
      /(下一步[：:])\s*(?:(?:\d{4}-)?\d{2}-\d{2}(?:\s*[—~–-]\s*(?:\d{4}-)?\d{2}-\d{2})?(?:\s+\d{2}:\d{2})?[；]?\s*)?/,
      (match, pfx, offset, line) => {
        const rest = line.slice(offset + match.length);
        // 历史记录不会被解析成日程，把排定时间放在独立分句里。
        const historical = /^[^。；]*已于/.test(rest);
        return `${pfx}${stamp}${historical ? '；' : ' '}`;
      },
    ).replace(/\s+([。，；])/g, '$1');
  } else {
    const lastIdx = block.length - 1;
    const linkM = /\s*(\[\[[^\]]+\]\](?:\s*\[\[[^\]]+\]\])*)\s*$/.exec(block[lastIdx]);
    const head = linkM ? block[lastIdx].slice(0, linkM.index).trimEnd() : block[lastIdx].trimEnd();
    const tail = linkM ? linkM[1] : '';
    const sep = head && !/[。！？：:]$/.test(head) ? '。' : '';
    block[lastIdx] = `${head}${sep}下一步：${stamp}。${tail}`;
  }
  lines.splice(start, end - start, ...block);
  return { md: lines.join('\n'), scheduled: stamp };
}

export function recordCompletion(recordMd, entry) {
  let b = String(entry?.body ?? '').replace(/\s+/g, ' ').trim();
  if (b.length > 80) {
    b = b.slice(0, 80) + '…';
  }
  if (b && !/[。！？…]$/.test(b)) {
    b += '。';
  }

  const line = '- ' + entry.date + '：在中控台勾掉「' + entry.title + '」。' + (b ? '原文：' + b : '') + (entry.card ? '详见 [[' + entry.card + ']]。' : '');

  const lines = recordMd.split('\n');
  const h = lines.findIndex(l => l.startsWith('# '));
  if (h === -1) {
    lines.splice(0, 0, line, '');
  } else if (lines[h + 1] === '') {
    lines.splice(h + 2, 0, line, '');
  } else {
    lines.splice(h + 1, 0, '', line, '');
  }
  return lines.join('\n');
}

// vault 的 archive/灵感记录.md：文件还没有时，先写这个标题和说明
export const IDEA_RECORD_HEAD = '# 灵感记录\n\n中控台记下、判为「不用做」的想法，用户确认后写进来，新的在最上面。要做的事进 [[TODO]]，不放这里。\n';

// 记一条「不用做」的灵感：放在说明文字后面、旧记录前面。recordMd 是文件现在的内容，文件不存在传空串。
export function recordIdea(recordMd, entry) {
  const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const title = one(entry?.title).replace(/^#+\s*/, '');
  if (!title) {
    throw new EditError('EMPTY', '标题不能为空');
  }
  // 汇报保留分段；行首的 # 去掉，免得被当成新的一条
  const body = String(entry?.body ?? '').replace(/\r\n?/g, '\n').split('\n')
    .map(l => l.replace(/^\s*#+\s*/, '').trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!body) {
    throw new EditError('EMPTY', '汇报不能为空');
  }
  let quote = one(entry?.quote);
  if (quote.length > 300) {
    quote = quote.slice(0, 300) + '…';
  }
  const meta = [quote ? '原话：「' + quote + '」' : '', entry?.card ? '[[' + entry.card + ']]' : ''].filter(Boolean).join(' · ');
  const block = ['## ' + entry.date + ' ' + title, '', body, ...(meta ? ['', meta] : []), ''];

  const lines = (String(recordMd ?? '').trim() ? recordMd : IDEA_RECORD_HEAD).split('\n');
  const first = lines.findIndex(l => l.startsWith('## '));
  if (first !== -1) {
    lines.splice(first, 0, ...block);
    return lines.join('\n');
  }
  // 还没有记录：接在说明文字后面
  while (lines.length && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return [...lines, '', ...block].join('\n');
}

export function diffLines(before, after) {
  if (before === after) {
    return [];
  }
  const a = before.split('\n');
  const b = after.split('\n');
  const m = a.length;
  const n = b.length;

  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diffs = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diffs.push({ type: '-', line: i + 1, text: a[i] });
      i++;
    } else {
      diffs.push({ type: '+', line: j + 1, text: b[j] });
      j++;
    }
  }
  while (i < m) {
    diffs.push({ type: '-', line: i + 1, text: a[i] });
    i++;
  }
  while (j < n) {
    diffs.push({ type: '+', line: j + 1, text: b[j] });
    j++;
  }
  return diffs;
}
