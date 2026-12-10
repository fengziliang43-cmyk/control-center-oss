// 改 vault 的 TODO.md（和灵感记录）：先算出改动给用户看（preview），用户点确认后才写（apply）。
// 写之前核对文件和预览时一模一样，被别人（Codex、Muse、Obsidian 同步）改过就拒绝，让用户重新看。
// 同时来的确认和自动分拣排同一队（inVaultQueue），不会拿旧内容把新内容盖掉。
// 规则见 看板写入约定。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { config } from './config.mjs';
import { nowIn } from './lib/clock.mjs';
import { listProjectNames } from './lib/projects.mjs';
import { inVaultQueue, updateJson } from './lib/store.mjs';
import { prependRecord, writeVault } from './lib/vault-journal.mjs';
import { parseTodo } from './lib/todo.mjs';
import { rawHash } from './lib/approval-cards.mjs';
import { addItem, diffLines, EditError, moveItem, recordCompletion, recordIdea, removeItem, scheduleItem } from './lib/todo-edit.mjs';
import { noteManualIdea } from './idea-auto.mjs';

const RECORD_PATH = path.join(config.vaultDir, 'archive', '行动记录.md');
const NOTE_PATH = path.join(config.vaultDir, 'archive', '灵感记录.md');
const IDEAS = path.join(config.localDir, 'ideas.json');
const MOVE_TIERS = { main: '主线', side: '顺手小事', watch: '不用盯', frozen: '冻结', backup: '备选' };
const STARTER_TODO = '# 待办\n\n## 主线\n\n## 顺手小事\n\n## 收件箱\n\n中控台加进来、还没整理归位的新事。\n';
const FIELDS = ['op', 'line', 'raw', 'toTier', 'date', 'time', 'title', 'body', 'project', 'quote', 'ideaId', 'baseHash', 'recordHash'];
const sha = text => createHash('sha256').update(text).digest('hex');
const pad = n => String(n).padStart(2, '0');

class RouteError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// 只认固定的几种操作和字段，别的一律拒绝
function validate(p, { apply }) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new RouteError(400, '请求格式错误');
  if (Object.keys(p).some(k => !FIELDS.includes(k))) throw new RouteError(400, '请求包含未授权字段');
  if (!['complete', 'move', 'schedule', 'add', 'note', 'init'].includes(p.op)) throw new RouteError(400, '只支持勾掉、改分量、改期、加入收件箱、写进灵感记录、新建空白看板');
  if (p.op === 'note') {
    if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200) throw new RouteError(400, '标题不对');
    if (typeof p.body !== 'string' || !p.body.trim() || p.body.length > 2000) throw new RouteError(400, '汇报不能空着，也不能太长');
    if (p.quote !== undefined && (typeof p.quote !== 'string' || p.quote.length > 2000)) throw new RouteError(400, '原话太长');
    if (p.project !== undefined && (typeof p.project !== 'string' || p.project.length > 40)) throw new RouteError(400, '项目卡不对');
  } else if (!['add', 'init'].includes(p.op)) {
    if (!Number.isInteger(p.line) || p.line < 1 || p.line > 10000) throw new RouteError(400, '行号不对');
    if (typeof p.raw !== 'string' || !p.raw || p.raw.length > 20000) throw new RouteError(400, '原文不对');
  }
  if (p.op === 'move' && !Object.hasOwn(MOVE_TIERS, p.toTier)) throw new RouteError(400, '没有这个分量');
  if (p.op === 'schedule') {
    if (typeof p.date !== 'string' || !p.date.trim()) throw new RouteError(400, '日期格式不对');
    if (p.time !== undefined && typeof p.time !== 'string') throw new RouteError(400, '时间格式不对');
  }
  if (p.op === 'add') {
    if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200) throw new RouteError(400, '标题不对');
    if (p.body !== undefined && (typeof p.body !== 'string' || p.body.length > 2000)) throw new RouteError(400, '内容太长');
  }
  // 这次写的内容来自哪条灵感：写好后服务端顺手删掉它，不靠浏览器再发一次请求（关窗、断网都不会留下能再写一遍的灵感）
  if (p.ideaId !== undefined && (!['add', 'note'].includes(p.op) || typeof p.ideaId !== 'string' || !/^[\w-]{1,64}$/.test(p.ideaId))) throw new RouteError(400, '灵感编号不对');
  if (apply) {
    if (typeof p.baseHash !== 'string' || !/^[0-9a-f]{64}$/.test(p.baseHash)) throw new RouteError(400, '缺少预览时的文件指纹');
    if (p.op === 'complete' && (typeof p.recordHash !== 'string' || !/^[0-9a-f]{64}$/.test(p.recordHash))) throw new RouteError(400, '缺少行动记录的文件指纹');
  }
}

function findItem(text, p) {
  const item = parseTodo(text).items.find(i => i.line === p.line && i.raw === p.raw);
  if (!item) throw new EditError('STALE', 'TODO.md 刚被改过，请重新看一遍改动');
  return item;
}

// 行动记录第一次用时还没有这个文件：当空的算，写的时候自动建（别的读不了的错误照旧报出来）
async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

// 算出改完以后的样子；不写文件
function compute(todo, record, p) {
  if (p.op === 'complete') {
    const item = findItem(todo, p);
    const now = nowIn(config.timeZone);
    const entry = { date: `${now.year}-${pad(now.month)}-${pad(now.day)}`, title: item.title, body: item.body, card: item.card };
    return {
      summary: `勾掉「${item.title}」`,
      todo: removeItem(todo, p).md,
      record: recordCompletion(record, entry),
      entry,
    };
  }
  if (p.op === 'move') {
    const item = findItem(todo, p);
    return { summary: `把「${item.title}」挪到「${MOVE_TIERS[p.toTier]}」`, todo: moveItem(todo, p, p.toTier).md };
  }
  if (p.op === 'schedule') {
    const item = findItem(todo, p);
    const res = scheduleItem(todo, p, { date: p.date, time: p.time ?? '' });
    return { summary: `把「${item.title}」排到 ${res.scheduled}`, todo: res.md };
  }
  const { md, added } = addItem(todo, { title: p.title, body: p.body ?? '' }, 'inbox');
  return { summary: `往收件箱加「${added.match(/\*\*(.+?)\*\*/)[1]}」`, todo: md };
}

// 写之前最后再核一次：从读到写这几毫秒里被别的程序改过，也当成「被改过了」
async function writeChecked(file, text, before, what) {
  try {
    await writeVault(file, text, { expect: before });
  } catch (err) {
    if (err.code === 'CHANGED') throw new RouteError(409, `预览之后${what}被改过了，请重新看一遍改动`, 'STALE');
    throw err;
  }
}

// 写成了才走到这里；灵感没删掉也不算失败（要写的已经写好了），告诉用户手动删一下
async function finish(p, summary, by = 'mac') {
  if (p.ideaId === undefined) return { ok: true, summary };
  let removed = null;
  try {
    await updateJson(IDEAS, [], ideas => {
      removed = ideas.find(i => i.id === p.ideaId) || null;
      if (!removed) return undefined;
      return ideas.filter(i => i.id !== p.ideaId);
    });
    if (removed) {
      await noteManualIdea(removed, p.op === 'note' ? 'noted' : 'added', by, { title: p.title, project: p.project }).catch(() => {});
    }
    return { ok: true, summary };
  } catch (err) {
    console.error('写好了，但灵感没删掉：', err.message);
    return { ok: true, summary, ideaLeft: true };
  }
}

// 写进灵感记录：不碰 TODO.md，指纹只核对灵感记录这一个文件；第一次写时文件还没有，当空的算
async function handleNote(p, apply, checkHash, by = 'mac') {
  if (p.project && !(await listProjectNames(config.vaultDir)).includes(p.project)) throw new RouteError(400, '没有这张项目卡');
  const before = await readOptional(NOTE_PATH);
  if (apply && checkHash && sha(before) !== p.baseHash) throw new RouteError(409, '预览之后灵感记录被改过了，请重新看一遍改动', 'STALE');
  const now = nowIn(config.timeZone);
  const after = recordIdea(before, {
    date: `${now.year}-${pad(now.month)}-${pad(now.day)}`, title: p.title, body: p.body, quote: p.quote, card: p.project ? `projects/${p.project}` : null,
  });
  const summary = `把「${p.title.replace(/\s+/g, ' ').trim()}」写进灵感记录`;
  if (!apply) return { summary, file: 'archive/灵感记录.md', baseHash: sha(before), recordHash: null, diff: diffLines(before, after), recordDiff: null };
  await writeChecked(NOTE_PATH, after, before, '灵感记录');
  return finish(p, summary, by);
}

function handle(p, apply) {
  validate(p, { apply });
  return apply ? inVaultQueue(() => run(p, true)) : run(p, false);
}

async function handleInit(p, apply) {
  let exists = true;
  try {
    await readFile(config.todoPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') exists = false;
    else throw err;
  }
  if (exists) throw new RouteError(409, 'TODO.md 已经存在了，不能覆盖', 'EXISTS');
  const emptyHash = sha('');
  if (apply && p.baseHash !== emptyHash) throw new RouteError(409, '预览之后状态变了，请重新看一遍改动', 'STALE');
  const summary = '新建空白 TODO.md';
  if (!apply) return { summary, baseHash: emptyHash, recordHash: null, diff: diffLines('', STARTER_TODO), recordDiff: null };
  try {
    await writeVault(config.todoPath, STARTER_TODO, { createOnly: true });
  } catch (err) {
    if (err.code === 'EEXIST') throw new RouteError(409, 'TODO.md 已经存在了，不能覆盖', 'EXISTS');
    throw err;
  }
  return { ok: true, summary };
}

async function run(p, apply, { checkHash = true, by = 'mac' } = {}) {
  if (p.op === 'init') return handleInit(p, apply);
  if (p.op === 'note') return handleNote(p, apply, checkHash, by);
  const todo = await readFile(config.todoPath, 'utf8');
  const record = p.op === 'complete' ? await readOptional(RECORD_PATH) : null;
  if (apply && checkHash && (sha(todo) !== p.baseHash || (record !== null && sha(record) !== p.recordHash))) {
    throw new RouteError(409, '预览之后 TODO.md 或行动记录被改过了，请重新看一遍改动', 'STALE');
  }
  const next = compute(todo, record, p);
  if (!apply) {
    return {
      summary: next.summary,
      baseHash: sha(todo),
      recordHash: record === null ? null : sha(record),
      diff: diffLines(todo, next.todo),
      recordDiff: record === null ? null : diffLines(record, next.record),
    };
  }
  await writeChecked(config.todoPath, next.todo, todo, 'TODO.md');
  if (record !== null) {
    try {
      await prependRecord(RECORD_PATH, next.record, record, next.entry);
    } catch (err) {
      throw new RouteError(500, `TODO.md 已经改好，但行动记录没写上：${err.message}`);
    }
  }
  return finish(p, next.summary, by);
}

// 飞书卡片上确认的改动：和手动确认排同一队。卡片隔得久，不核对整份文件的指纹；勾掉和挪小节核对这一条原文没变（rawHash），
// 加进收件箱和写灵感记录是追加，内容是用户在卡片上看到的。这里只有服务端自己调，不经过接口
export function applyCardEdit(edit) {
  return inVaultQueue(async () => {
    if (!edit.rawHash) return run(edit, true, { checkHash: false, by: 'feishu' });
    const { rawHash: wanted, ...rest } = edit;
    const hits = parseTodo(await readFile(config.todoPath, 'utf8')).items.filter(i => rawHash(i.raw) === wanted);
    if (hits.length !== 1) throw new EditError('STALE', '这一条刚被改过');
    return run({ ...rest, line: hits[0].line, raw: hits[0].raw }, true, { checkHash: false, by: 'feishu' });
  });
}

// 处理了就返回 true
export async function handleTodo(req, res, p, { send, readBody }) {
  if (p !== '/api/todo/preview' && p !== '/api/todo/apply') return false;
  if (req.method !== 'POST') {
    send(res, 405, { error: 'method not allowed' });
    return true;
  }
  try {
    send(res, 200, await handle(await readBody(req, 32 * 1024), p === '/api/todo/apply'));
  } catch (err) {
    if (err instanceof EditError) send(res, err.code === 'STALE' ? 409 : 400, { error: err.message, code: err.code });
    else if (err instanceof RouteError) send(res, err.status, { error: err.message, code: err.code });
    else {
      console.error(err);
      send(res, 500, { error: err.code === 'ENOENT' ? '找不到 TODO.md 或行动记录' : '没改成，服务出错了' });
    }
  }
  return true;
}
