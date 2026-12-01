// 二期第 7 件「每周整理」的纯函数（方案见 docs/每周整理方案-2026-11-15.md）：查看板和项目卡 → 核对 agy 交回的清单 → 拼周报和「同意 / 不改」卡片 → 四种改法。不读文件、不联网、不取当前时间。
import { createHash } from 'node:crypto';
import { parseTodo, buildView } from './todo.mjs';
import { EditError, moveItem, removeItem, recordCompletion } from './todo-edit.mjs';

export const LIMITS = { main: 3, side: 5 };
export const LONG_ITEM = 400;
export const CARD_LONG = 10000;
export const STALE_DAYS = 56;
// 一轮最多发几张「同意 / 不改」：引擎一份回执里 ask 最多 5 项（每项 2–5 个选项），超了整份回执作废、周报也发不出去
// （11-22 第一次正式跑出 7 条，就这样全没发出去）。多出来的照旧在周报里写「还有 N 条留到下周」。
export const MAX_ASKS = 5;
export const DECLINE_DAYS = 56;
export const MOVE_TIERS = ['main', 'side', 'watch', 'frozen', 'backup'];
export const TIER_NAME = { main: '主线', side: '顺手', inbox: '收件箱', watch: '不用盯', frozen: '冻结', backup: '备选', other: '其他' };
const DAY = 86400_000;

export const bjDate = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
export const bjMD = ms => new Date(ms + 8 * 3600_000).toISOString().slice(5, 10);

// 只写了月日：取前一年、今年、明年里离今天最近的那天（12 月底写的「01-02」是明年，6 月写的「12-20」是去年）；
// 不存在的日子（02-30、平年的 02-29）不算，不让它滚到下个月
function dateOf(month, day, now) {
  const today = bjDate(now), year = Number(today.slice(0, 4));
  const midnight = Date.parse(today + 'T00:00:00+08:00');
  const candidates = [year - 1, year, year + 1].flatMap(y => {
    const d = new Date(Date.UTC(y, month - 1, day));
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? [d.getTime() - 8 * 3600_000] : [];
  });
  if (!candidates.length) return null;
  return candidates.reduce((best, d) => (Math.abs(d - midnight) < Math.abs(best - midnight) ? d : best));
}

function cleanText(s, max) {
  const text = String(s ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function boardItems(md, now) {
  const date = bjDate(now);
  return buildView(parseTodo(md), { today: { month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) }, hints: {} });
}

function datesIn(text, now) {
  return [...text.matchAll(/(?<!\d)(\d{1,2})-(\d{1,2})(?!\d)/g)]
    .map(m => ({ month: Number(m[1]), day: Number(m[2]) }))
    .filter(d => d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= 31)
    .map(d => dateOf(d.month, d.day, now))
    .filter(d => d !== null);
}

export function boardFindings({ md, now, lineTimes = new Map() }) {
  const items = boardItems(md, now);
  const today = Date.parse(bjDate(now) + 'T00:00:00+08:00');
  const inbox = items.filter(i => i.tier === 'inbox').map(({ line, raw, title, card }) => ({ line, raw, title, card }));
  const long = items.filter(i => i.raw.length > LONG_ITEM).map(i => ({ title: i.title, chars: i.raw.length })).sort((a, b) => b.chars - a.chars);
  const overdue = items.filter(i => {
    if (['frozen', 'backup'].includes(i.tier) || i.checked || i.next === null) return false;
    const dates = datesIn(i.next, now);
    return dates.length > 0 && dates.every(d => d < today);
  }).map(({ title, next }) => ({ title, next }));
  const overLimit = Object.entries(LIMITS).map(([tier, limit]) => ({ tier, count: items.filter(i => i.tier === tier && !i.checked).length, limit })).filter(i => i.count > i.limit);
  const stale = items.filter(i => ['frozen', 'backup'].includes(i.tier) && lineTimes.has(i.line) && now - lineTimes.get(i.line) > STALE_DAYS * DAY)
    .map(i => ({ title: i.title, tier: i.tier, days: Math.floor((now - lineTimes.get(i.line)) / DAY) }));
  return { inbox, long, overdue, overLimit, stale };
}

export function cardFindings(cards) {
  return cards.filter(c => c.text.length > CARD_LONG).map(c => ({ name: c.name, chars: c.text.length })).sort((a, b) => b.chars - a.chars);
}

export function agyPrompt({ todoFile, cardFiles, outFile, inbox }) {
  return `你在帮用户做「每周整理」：只读、只出建议，不改任何文件。

要读的文件：
- 看板：${todoFile}
- 项目卡：
${cardFiles.length ? cardFiles.map(f => `  - ${f}`).join('\n') : '- （这次没有要看的项目卡）'}

看板「## 收件箱」现在的条目（行号：「- [ ] 」后面的原文）：
${inbox.length ? inbox.map(i => `- 第 ${i.line} 行：${i.raw}`).join('\n') : '- （收件箱是空的）'}

照下面几件事出一份清单，写成 JSON 存到这个文件（只写这一个文件；别的文件一个字都不要改，也不要运行会改文件的命令）：
${outFile}

1. 收件箱里的每一条：该挪到哪个小节（main 主线、side 顺手、watch 不用盯、frozen 冻结、backup 备选），或者该勾掉（已经做完、不用做了），或者只是该挂上一张项目卡（末尾加 [[projects/卡名]]）。拿不准就写 unsure，不要硬给。line 和 raw 照上面列的原样抄。
2. 上面这些项目卡里，写了「等某个条件再做」「改天继续」「等别人回复」这类话、而这个项目在看板上一条条目都没有的，摘出那句原话。看板的规矩是一个项目最多一条汇总入口：项目在看板上已经有条目（末尾挂着 [[projects/这张卡]]）的，卡里其他等待事项不用单列。
3. 超过 1 万字的项目卡里，哪几段明显是历史：已经完成的过程、被后来取代的状态、一步步的流水账。只挑整段（从某个标题行到这一段的最后一行），现状、已定的决定、下一步一律不挑。
4. 不改写、不总结任何原文；引用原文时一字不差地抄。

JSON 的样子（没有的给空数组）：
{"inbox":[{"line":行号,"raw":"原文","action":"move|complete|link|unsure","toTier":"move 时写 main|side|watch|frozen|backup","card":"link 时写 projects/卡名","why":"一句话理由"}],
 "missing":[{"card":"projects/卡名","quote":"项目卡里那句原话（80 字以内）","why":"为什么看板上该有入口"}],
 "history":[{"card":"projects/卡名","start":"这段第一行原文","end":"这段最后一行原文","why":"为什么是历史"}]}

不要用 find ~ 或跨目录慢扫描，也不要把命令或子任务留在后台运行；结束汇报前确认所有命令都已执行完成。

写完文件后回复一句「清单写好了」就停下。`;
}

export function parseAgyOutput({ fileText = null, answer = '' }) {
  const parse = text => {
    try {
      const value = JSON.parse(text);
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  };
  let out = parse(fileText);
  if (!out) {
    const blocks = [...answer.matchAll(/```json\s*([\s\S]*?)```/g)];
    out = blocks.length ? parse(blocks.at(-1)[1]) : null;
  }
  if (!out) throw new Error('agy 没交回清单');
  return Object.fromEntries(['inbox', 'missing', 'history'].map(k => [k, Array.isArray(out[k]) ? out[k] : []]));
}

export function suggestionId(s) {
  return createHash('sha256').update([s.type, s.card ?? '', s.raw ?? '', s.start ?? '', s.end ?? '', s.toTier ?? ''].join('|')).digest('hex').slice(0, 12);
}

export function declineActive(declined, id, now) {
  return declined[id] ? now - Date.parse(declined[id]) < DECLINE_DAYS * DAY : false;
}

export function validate({ out, md, cards, declined = {}, now }) {
  const items = parseTodo(md).items;
  const cardTexts = new Map(cards.map(c => [c.name, c.text]));
  const cardRef = x => String(x ?? '').replace(/^projects\//, '').replace(/\.md$/, '').trim();
  const whyOf = x => cleanText(x.why, 120) || '（agy 没写理由）';
  const suggestions = [], unsure = [], missing = [];
  let dropped = 0;
  // agy 交回来的东西不一定规整：不是对象的条目直接丢；行号写成字符串也认
  const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  for (const x of out.inbox) {
    if (!isObj(x)) { dropped++; continue; }
    const item = items.find(i => i.tier === 'inbox' && i.line === Number(x.line) && i.raw === x.raw);
    if (!item) { dropped++; continue; }
    const { line, raw, title } = item, why = whyOf(x);
    if (x.action === 'unsure') unsure.push({ title });
    else if (x.action === 'move' && MOVE_TIERS.includes(x.toTier)) suggestions.push({ type: 'move', line, raw, title, toTier: x.toTier, why });
    else if (x.action === 'complete') suggestions.push({ type: 'complete', line, raw, title, why });
    else if (x.action === 'link' && cardTexts.has(cardRef(x.card)) && item.card === null) suggestions.push({ type: 'link', line, raw, title, card: 'projects/' + cardRef(x.card), why });
    else dropped++;
  }
  for (const x of out.history) {
    if (!isObj(x)) { dropped++; continue; }
    const name = cardRef(x.card);
    if (!cardTexts.has(name)) { dropped++; continue; }
    const text = cardTexts.get(name), lines = text.split('\n');
    const starts = lines.flatMap((l, k) => l.trim() === String(x.start ?? '').trim() ? [k] : []);
    const ends = lines.flatMap((l, k) => l.trim() === String(x.end ?? '').trim() ? [k] : []);
    if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) { dropped++; continue; }
    const i = starts[0], j = ends[0];
    const frontmatterEnd = text.startsWith('---\n') ? lines.indexOf('---', 1) : -1;
    const block = lines.slice(i, j + 1).join('\n');
    if (lines[i].startsWith('# ') || (text.startsWith('---\n') && i <= frontmatterEnd) || block.length < 300 || block.length > text.length * 0.7) { dropped++; continue; }
    // hash：整段的指纹。出卡后、用户点同意前这一段中间被改过，就不挪（只核首尾行会把改过的新内容挪走）
    suggestions.push({ type: 'history', card: 'projects/' + name, cardName: name, start: lines[i], end: lines[j], chars: block.length, hash: blockHash(block), why: whyOf(x) });
  }
  // 看板的规矩是一个项目最多一条汇总入口：项目在看板上已经有条目挂着这张卡的，卡里别的等待事项不算「没入口」（11-15 演练时 agy 把这类列了 10 条）
  const onBoard = new Set(items.map(i => i.card).filter(Boolean));
  for (const x of out.missing) {
    if (!isObj(x)) { dropped++; continue; }
    const name = cardRef(x.card), quote = cleanText(x.quote, 80);
    if (cardTexts.has(name) && !onBoard.has('projects/' + name) && quote && cardTexts.get(name).includes(String(x.quote).trim())) missing.push({ card: name, quote, why: whyOf(x) });
    else dropped++;
  }
  const seen = new Set(), accepted = [];
  for (const s of suggestions) {
    const id = suggestionId(s);
    if (declineActive(declined, id, now)) { dropped++; continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    accepted.push({ ...s, id });
  }
  accepted.sort((a, b) => a.type === 'history' && b.type === 'history' ? b.chars - a.chars : a.type === 'history' ? 1 : b.type === 'history' ? -1 : a.line - b.line);
  return { asks: accepted.slice(0, MAX_ASKS), more: Math.max(0, accepted.length - MAX_ASKS), unsure, missing, dropped };
}

export function actionsThisWeek(recordMd, now) {
  const from = bjDate(now - 7 * DAY), to = bjDate(now);
  return recordMd.split('\n').flatMap(line => {
    const m = line.match(/^- (\d{4}-\d{2}-\d{2})：(.*)$/);
    return m && m[1] >= from && m[1] <= to ? [{ date: m[1], text: cleanText(m[2], 60) }] : [];
  });
}

export function upcoming(md, now) {
  const today = Date.parse(bjDate(now) + 'T00:00:00+08:00');
  return boardItems(md, now).flatMap(i => {
    if (['frozen', 'backup'].includes(i.tier) || i.checked || i.next === null) return [];
    const date = datesIn(i.next, now).find(d => d >= today && d <= today + 7 * DAY);
    return date === undefined ? [] : [{ title: i.title, at: date }];
  }).sort((a, b) => a.at - b.at).map(i => ({ title: i.title, date: bjMD(i.at) }));
}

export function weekRuns(runs, now) {
  const recent = runs.filter(r => Date.parse(r.createdAt) > now - 7 * DAY);
  return {
    total: recent.length,
    failed: recent.filter(r => r.state === 'cancelled' || (r.state === 'queued' && r.attempts > 0)).length,
  };
}

export function reportText({ now, done, automation, upcoming, findings, cardLong, missing, unsure, asks, more, violation = null, agyNote = null, selfChanged = [] }) {
  const lines = [`**每周整理 · ${bjMD(now)} 周报**`, ''];
  if (done.length) {
    lines.push(`这周做完了 ${done.length} 件：`, ...done.slice(0, 8).map(d => `- ${d.text}`));
    if (done.length > 8) lines.push(`- ……还有 ${done.length - 8} 件`);
  } else lines.push('这周行动记录里没有新完成的事。');
  lines.push('');
  const a = automation;
  lines.push(a ? `自动化（近 7 天）：引擎跑了 ${a.total} 轮${a.failed ? `，没跑成 ${a.failed} 轮` : ''}。` : '自动化：这次读不到引擎的记录。');
  if (upcoming.length) lines.push('', '下周到期：', ...upcoming.map(i => `- 「${i.title}」${i.date}`));
  if (findings.long.length || findings.overLimit.length || findings.stale.length || findings.overdue.length) {
    lines.push('', '看板提醒：',
      ...findings.long.map(i => `- 「${i.title}」写了 ${i.chars} 字，该精简了（看板只留下一步，过程挪进项目卡）`),
      ...findings.overLimit.map(i => `- ${TIER_NAME[i.tier]} ${i.count} 条，超过 ${i.limit} 条`),
      ...findings.stale.map(i => `- 「${i.title}」在${TIER_NAME[i.tier]}里 ${i.days} 天没动了`),
      ...findings.overdue.map(i => `- 「${i.title}」的下一步日期已过：${i.next}`));
  }
  if (cardLong.length) lines.push('', '项目卡：', ...cardLong.map(c => `- 《${c.name}》${c.chars} 字`));
  if (missing.length) lines.push('', '项目卡里写了要等、看板上没入口的（只提醒，不自动加）：', ...missing.map(m => `- 《${m.card}》：「${m.quote}」`));
  if (unsure.length) lines.push('', `收件箱里 agy 拿不准的：${unsure.map(u => `「${u.title}」`).join('、')}`);
  lines.push('');
  if (selfChanged.length) lines.push(`（agy 跑的时候中控台自己改了 ${selfChanged.slice(0, 3).join('、')}${selfChanged.length > 3 ? ` 等 ${selfChanged.length} 个文件` : ''}，多半是你在飞书或 Mac 上点的，核对过不是 agy 改的。）`);
  if (violation) lines.push(`这次没发整理建议：agy 跑的时候 vault 里有 ${violation.count} 个文件变了（见另一张卡片）。`);
  else if (agyNote) lines.push(`这次没发整理建议：${agyNote}`);
  else if (asks.length) lines.push(`这次整理建议 ${asks.length} 条${more ? `（还有 ${more} 条留到下周）` : ''}，在下面的卡片里点「同意」才改。`);
  else lines.push('这次没有整理建议。');
  return lines.join('\n');
}

export function violationText({ files, backupDir }) {
  const lines = [`agy 跑的时候，vault 里这 ${files.length} 个文件变了（可能是 agy，也可能是你同时在改）：`, ...files.slice(0, 8).map(f => `- ${f}`)];
  if (files.length > 8) lines.push(`- ……还有 ${files.length - 8} 个`);
  lines.push('', `没自动还原。改之前的备份在 ${backupDir}。这一轮没发整理建议。`);
  return lines.join('\n');
}

export function askCard(s) {
  const short = cleanText(s.title ?? s.cardName, 14);
  const tail = '\n\n理由：' + s.why + '\n\n点「同意」才改；点「不改」，8 周内不再提。';
  let title, text;
  if (s.type === 'move') {
    title = `每周整理：挪「${short}」`;
    text = `把看板里「${s.title}」从「收件箱」挪到「${TIER_NAME[s.toTier]}」。` + tail;
  } else if (s.type === 'complete') {
    title = `每周整理：勾掉「${short}」`;
    text = `把「${s.title}」从看板勾掉，记进 archive/行动记录.md。` + tail;
  } else if (s.type === 'link') {
    title = `每周整理：给「${short}」挂项目卡`;
    text = `在「${s.title}」末尾加上 [[${s.card}]]，别的字不动。` + tail;
  } else if (s.type === 'history') {
    title = `每周整理：项目卡《${s.cardName}》瘦身`;
    text = `把《${s.cardName}》里这一段（约 ${s.chars} 字）原样挪到 archive/project-history/${s.cardName}.md，卡片原处留一行链接，不改写任何字。\n\n第一行：${cleanText(s.start, 60)}\n最后一行：${cleanText(s.end, 60)}` + tail;
  }
  return { title, text, options: ['同意', '不改'], recommend: 0, about: JSON.stringify({ id: s.id }), key: `weekly-${s.id}` };
}

export function addCardLink(md, ref, card) {
  const item = parseTodo(md).items.find(i => i.line === ref.line && i.raw === ref.raw);
  if (!item) throw new EditError('STALE', 'TODO.md 刚被改过，这条没动');
  if (item.card !== null) throw new EditError('LINKED', '这条已经挂了项目卡');
  const lines = md.split('\n');
  let end = ref.line - 1;
  while (end + 1 < lines.length && /^(\s{2,}|\t)\S/.test(lines[end + 1])) end++;
  lines[end] = lines[end].trimEnd() + ` [[${card}]]`;
  return { md: lines.join('\n') };
}

const blockHash = text => createHash('sha256').update(text).digest('hex');

export function moveHistory(cardText, historyText, { start, end, cardName, date, hash }) {
  const lines = cardText.split('\n');
  const starts = lines.flatMap((l, k) => l === start ? [k] : []);
  const ends = lines.flatMap((l, k) => l === end ? [k] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) throw new EditError('STALE', '项目卡刚被改过，这条没动');
  const i = starts[0], j = ends[0];
  const moved = lines.slice(i, j + 1).join('\n');
  // 以前出的卡没有 hash，照旧只核首尾行
  if (hash && blockHash(moved) !== hash) throw new EditError('STALE', '项目卡这一段出卡后被改过，这条没动');
  const card = [...lines.slice(0, i), `（${date} 每周整理：这一段已原样挪到 [[archive/project-history/${cardName}|历史页]]。）`, ...lines.slice(j + 1)].join('\n');
  const head = historyText ?? `# ${cardName}（历史）\n\n从项目卡 [[projects/${cardName}]] 挪来的历史段落，新的在最后。\n`;
  const history = head.replace(/\n*$/, '\n') + `\n## ${date} 从项目卡挪来\n\n${moved}\n`;
  return { card, history, moved };
}

export function applySuggestion(s, { todo = '', record = '', card = null, history = null }, now) {
  const ref = { line: s.line, raw: s.raw }, date = bjDate(now);
  if (s.type === 'move') return { todo: moveItem(todo, ref, s.toTier).md, summary: `把「${s.title}」挪到「${TIER_NAME[s.toTier]}」` };
  if (s.type === 'complete') {
    const item = parseTodo(todo).items.find(i => i.line === ref.line && i.raw === ref.raw);
    if (!item) throw new EditError('STALE', 'TODO.md 刚被改过，这条没动');
    const entry = { date, title: item.title, body: item.body, card: item.card };
    return { todo: removeItem(todo, ref).md, record: recordCompletion(record, entry), entry, summary: `勾掉「${s.title}」，记进行动记录` };
  }
  if (s.type === 'link') return { todo: addCardLink(todo, ref, s.card).md, summary: `给「${s.title}」挂上 [[${s.card}]]` };
  if (s.type === 'history') {
    const r = moveHistory(card, history, { start: s.start, end: s.end, cardName: s.cardName, date, hash: s.hash });
    return { card: r.card, history: r.history, summary: `把《${s.cardName}》约 ${s.chars} 字的历史段落挪进历史页` };
  }
  throw new EditError('BAD_TYPE', '不认识的整理建议');
}

export function fingerprint(texts) {
  return createHash('sha256').update(texts.join('\u0000')).digest('hex');
}
