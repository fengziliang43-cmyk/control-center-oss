// 灵感自动分拣：新记的灵感（Mac 上或飞书来的）不用用户点按钮，后台交给 DeepSeek 分拣，并判断要不要用户拍板。
// - 不用问用户的 todo：追加到 TODO.md「## 收件箱」末尾，删掉这条灵感；
// - 不用问用户的 note：直接删掉这条灵感；
// - 要决定的：建议存在灵感上，留在收件箱等用户选。
// 自动处理过的都记在 .local/idea-auto.json（最近 50 条，note 的汇报也在），删掉的能在界面上放回。
// 只处理功能上线之后记的灵感（since），旧灵感照旧手动。规则见 项目操作边界约定。
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from './config.mjs';
import { inVaultQueue, readJson, updateJson } from './lib/store.mjs';
import { writeVault } from './lib/vault-journal.mjs';
import { SORT_MAX_TOKENS, buildSortMessages, parseDecision, parseSortReply, preSendSensitiveWhy, privateWhy, sensitiveWhy } from './lib/deepseek.mjs';
import { addItem, removeItem } from './lib/todo-edit.mjs';
import { parseTodo } from './lib/todo.mjs';
import { listProjectNames } from './lib/projects.mjs';
import { DeepseekError, callDeepseek } from './deepseek-call.mjs';

const IDEAS = path.join(config.localDir, 'ideas.json');
const STATE = path.join(config.localDir, 'idea-auto.json');
const TIERS = ['主线', '顺手小事', '不用盯', '冻结', '备选'];
const LOG_MAX = 50;

let running = false, again = false, timer = null, onAsk = null, onNotify = null;

async function state() {
  const s = await readJson(STATE, null);
  if (s && typeof s.since === 'string') return { since: s.since, log: Array.isArray(s.log) ? s.log : [] };
  const fresh = { since: new Date().toISOString(), log: [] };
  await updateJson(STATE, null, cur => (cur && typeof cur.since === 'string' ? undefined : fresh));
  return (await readJson(STATE, fresh));
}

export async function autoStatus() {
  const s = await state();
  const hasKey = config.autoSort ? Boolean(await config.readDeepseekKey()) : false;
  return {
    enabled: Boolean(config.autoSort && hasKey),
    configured: config.autoSort,
    keyConfigured: hasKey,
    since: config.autoSort ? s.since : null,
    busy: running,
    recent: s.log,
  };
}

// 记一条灵感后调一下；正在跑就等这一轮跑完再看一遍
export function kickAutoSort() {
  if (!config.autoSort) return;
  if (running) { again = true; return; }
  running = true;
  drain().catch(err => console.error('自动分拣出错：', err.message)).finally(() => {
    running = false;
    if (again) { again = false; kickAutoSort(); }
  });
}

// 灵感记下就调 kickAutoSort；定时再看一眼兜底（比如上一轮 DeepSeek 正忙）。opts.onAsk：判成「等你定」时调一下（发飞书卡片）
export function startAutoSort(opts = {}) {
  if (!config.autoSort) return;
  onAsk = opts.onAsk ?? null;
  onNotify = opts.onNotify ?? null;
  recoverHalfDone().catch(err => console.error('整理上次没做完的自动分拣出错：', err.message)).finally(() => kickAutoSort());
  timer = setInterval(kickAutoSort, 30_000);
  timer.unref?.();
}

// 上次写 TODO.md 或删灵感写到一半服务断了：不知道做没做成，不能再做一遍，留给用户看一眼
async function recoverHalfDone() {
  await updateJson(IDEAS, [], ideas => {
    const half = ideas.filter(i => i.auto?.state === 'adding' || i.auto?.state === 'dropping');
    if (!half.length) return undefined;
    const at = new Date().toISOString();
    for (const t of half) {
      const askWhy = t.auto.state === 'adding'
        ? '上次处理到一半断了：这条可能已经加进待办了，看一眼 TODO.md 收件箱再定'
        : '上次处理到一半断了：这条本来判定不用留，再看一眼';
      t.auto = { state: 'ask', askWhy, at };
    }
    return ideas;
  });
}

// 按收到的时间算：飞书补拉来的灵感，发送时间可能比 since 早
function waiting(i, since) {
  if (i.suggestion || i.auto) return false;
  const at = typeof i.receivedAt === 'string' ? i.receivedAt : i.createdAt;
  return typeof at === 'string' && at >= since;
}

async function drain() {
  const { since } = await state();
  for (let n = 0; n < 20; n++) {
    const ideas = await readJson(IDEAS, []);
    const next = ideas.filter(i => waiting(i, since)).at(-1); // 最早记的先分
    if (!next) return;
    if (!(await sortOne(next, since))) return; // DeepSeek 忙（用户正在手动分拣），等下一轮
  }
}

// 等 DeepSeek 的时候用户可能已经手动删掉或处理了这条：还在等分拣才改，返回改了没有
async function settle(id, since, change) {
  let done = false;
  await updateJson(IDEAS, [], ideas => {
    const t = ideas.find(i => i.id === id);
    if (!t || !waiting(t, since)) return undefined;
    change(t);
    done = true;
    return ideas;
  });
  return done;
}

async function setIdea(id, change) {
  await updateJson(IDEAS, [], ideas => {
    const t = ideas.find(i => i.id === id);
    if (!t) return undefined;
    change(t);
    return ideas;
  });
}

async function removeIdea(id) {
  await updateJson(IDEAS, [], ideas => {
    const left = ideas.filter(i => i.id !== id);
    return left.length === ideas.length ? undefined : left;
  });
}

async function log(entry) {
  await updateJson(STATE, null, s => {
    const cur = s && typeof s.since === 'string' ? s : { since: new Date().toISOString(), log: [] };
    cur.log = [{ logId: randomUUID(), at: new Date().toISOString(), ...entry }, ...(cur.log || [])].slice(0, LOG_MAX);
    return cur;
  });
}

// 只往「## 收件箱」末尾加一行，不动别的行。和手动确认排同一队；写前再核一次文件没被别的程序改过，改过就重算（最多 3 次）
function appendInbox(title, body) {
  return inVaultQueue(async () => {
    for (let n = 0; n < 3; n++) {
      const before = await readFile(config.todoPath, 'utf8');
      const { md, added } = addItem(before, { title, body }, 'inbox');
      try {
        await writeVault(config.todoPath, md, { expect: before });
        return added;
      } catch (err) {
        if (err.code !== 'CHANGED') throw err;
      }
    }
    throw new Error('TODO.md 一直在被别处改');
  });
}

function notifyFeishu(idea, info) {
  if (idea?.source !== 'feishu' || !onNotify) return;
  Promise.resolve().then(() => onNotify({ idea, ...info })).catch(err => console.error('飞书自动处理回执没发出去：', err.message));
}

// 返回 false 表示这次没轮上（DeepSeek 忙或还没配 key），其余情况都处理完了这条
async function sortOne(idea, since) {
  // 像是有身份证号、病历编号或钥匙的不发给 DeepSeek（新记的在收件那一步就拦了，这里兜住以前存下的和放回来的）
  const blocked = privateWhy(idea.text);
  if (blocked) {
    await settle(idea.id, since, t => { t.auto = { state: 'ask', askWhy: `${blocked}，没交给 DeepSeek，你自己定（删掉敏感内容后可以重新记一条）`, at: new Date().toISOString() }; });
    return true;
  }
  const preSens = preSendSensitiveWhy(idea.text);
  if (preSens) {
    const asked = await settle(idea.id, since, t => { t.auto = { state: 'ask', askWhy: preSens, at: new Date().toISOString() }; });
    if (asked) notifyFeishu(idea, { kind: 'pre-sensitive' });
    return true;
  }
  if (!(await config.readDeepseekKey())) return false;
  const projects = await listProjectNames(config.vaultDir);
  let reply;
  try {
    reply = await callDeepseek(buildSortMessages(idea.text, TIERS, projects), { maxTokens: SORT_MAX_TOKENS });
  } catch (err) {
    if (err instanceof DeepseekError && err.code === 'BUSY') return false;
    const code = err instanceof DeepseekError ? err.code : 'ERROR';
    await setIdea(idea.id, t => { t.auto = { state: 'failed', code, at: new Date().toISOString() }; });
    notifyFeishu(idea, { kind: 'failed', code });
    return true;
  }

  let s;
  try {
    s = parseSortReply(reply.content, projects);
  } catch {
    await setIdea(idea.id, t => { t.auto = { state: 'failed', code: 'BAD_REPLY', at: new Date().toISOString() }; });
    notifyFeishu(idea, { kind: 'failed', code: 'BAD_REPLY' });
    return true;
  }
  const decision = parseDecision(reply.content);
  const why = decision.auto ? sensitiveWhy(idea.text, s.title, s.body, s.report) : null;
  const noteGuard = decision.auto && !why && s.kind === 'note' && ([...idea.text.trim()].length > 20 || Boolean(s.project) || Boolean(s.report))
    ? '这条想法内容较长或关联了项目，留给你确认是否写进灵感记录'
    : null;
  const auto = decision.auto && !why && !noteGuard;
  const at = new Date().toISOString();
  const suggestion = { ...s, at };
  const chat = [{ role: 'assistant', content: JSON.stringify(s) }];
  const keep = (t, state) => { t.suggestion = suggestion; t.chat = chat; t.auto = state; };
  const base = { text: idea.text, createdAt: idea.createdAt, source: idea.source, title: s.title, project: s.project, reason: s.reason };

  if (auto && s.kind === 'todo') {
    // 先记一笔「正在加」：万一写完 TODO.md 还没删灵感就断了，重启后不会再加一遍（recoverHalfDone）
    if (!(await settle(idea.id, since, t => keep(t, { state: 'adding', at })))) return true;
    const body = [s.body, s.project ? `[[projects/${s.project}]]` : ''].filter(Boolean).join(' ');
    let addedRaw;
    try {
      addedRaw = await appendInbox(s.title, body);
    } catch (err) {
      await setIdea(idea.id, t => { t.auto = { state: 'ask', askWhy: `本想直接加入待办，但写 TODO.md 没成功（${err.message}），请你手动加`, at }; });
      return true;
    }
    await log({ ...base, action: 'added', addedRaw });
    await removeIdea(idea.id);
    notifyFeishu(idea, { kind: 'added', title: s.title });
    return true;
  }
  if (auto && s.kind === 'note') {
    if (!(await settle(idea.id, since, t => keep(t, { state: 'dropping', at })))) return true;
    await log({ ...base, action: 'dropped', report: s.report }); // 先把原文记下来再删：记不上就不删
    await removeIdea(idea.id);
    notifyFeishu(idea, { kind: 'dropped', title: s.title });
    return true;
  }
  const asked = await settle(idea.id, since, t => keep(t, { state: 'ask', askWhy: why || noteGuard || decision.askWhy, at }));
  if (asked && onAsk) Promise.resolve().then(() => onAsk(idea.id)).catch(err => console.error('飞书卡片没发出去：', err.message));
  return true;
}

const baseOf = (idea, by = 'feishu') => ({ text: idea.text, createdAt: idea.createdAt, source: idea.source, title: idea.suggestion?.title, project: idea.suggestion?.project, reason: idea.suggestion?.reason, by });

// 飞书卡片上点了「删掉」、Mac 上点了删除：和自动删一样，先把原文记下来再删，界面上能放回
export async function dropIdea(idea, by = 'feishu') {
  await log({ ...baseOf(idea, by), action: 'dropped', report: idea.suggestion?.report });
  await removeIdea(idea.id);
}

// 飞书卡片上点了「加入待办」：记一笔，和自动加入的放在一起看
export const noteAdded = idea => log({ ...baseOf(idea), action: 'added' });

// 手动把灵感转进待办或写进灵感记录：同样留一笔汇总日志，供回顾页统计「新记灵感」
export const noteManualIdea = (idea, action, by = 'mac', extra = {}) => log({
  ...baseOf(idea, by),
  action: action === 'noted' ? 'noted' : 'added',
  ...(extra.title && !idea?.suggestion?.title ? { title: extra.title } : {}),
  ...(extra.project && !idea?.suggestion?.project ? { project: extra.project } : {}),
});

// 把自动删掉的灵感放回收件箱（放回的不再自动分拣，等用户手动处理）。
// 编号用这条记录的编号，先放回再标记：放回到一半断了，再点一次也不会多出一条
export async function restoreDropped(logId) {
  const s = await readJson(STATE, null);
  const entry = s?.log?.find(x => x.logId === logId && x.action === 'dropped' && !x.restored);
  if (!entry) return null;
  const at = new Date().toISOString();
  const idea = { id: logId, text: entry.text, createdAt: entry.createdAt, source: entry.source || 'mac', status: 'pending', auto: { state: 'restored', at } };
  await updateJson(IDEAS, [], ideas => (ideas.some(i => i.id === logId) ? undefined : [idea, ...ideas]));
  await updateJson(STATE, null, cur => {
    const e = cur?.log?.find(x => x.logId === logId);
    if (!e) return undefined;
    e.restored = at;
    return cur;
  });
  return idea;
}

// 撤回自动加进 TODO.md 收件箱的条目（不记行动记录，退回灵感收件箱）
export async function undoAutoAdded(logId) {
  return inVaultQueue(async () => {
    const s = await readJson(STATE, null);
    const entry = s?.log?.find(x => x.logId === logId && x.action === 'added' && !x.by && x.addedRaw && !x.undone);
    if (!entry) return null;
    const before = await readFile(config.todoPath, 'utf8');
    const raw = entry.addedRaw.replace(/^- (\[[ xX]\] )?/, '');
    const matches = parseTodo(before).items.filter(it => it.tier === 'inbox' && !it.checked && it.raw === raw);
    if (matches.length !== 1) throw Object.assign(new Error('TODO.md 里这一条已改动、移走或有重复，没法自动撤回'), { status: 409 });

    const at = new Date().toISOString();
    const idea = { id: logId, text: entry.text, createdAt: entry.createdAt, source: entry.source || 'mac', status: 'pending', auto: { state: 'restored', at } };
    const { md } = removeItem(before, { line: matches[0].line, raw });
    // 先恢复原话，再改看板。中途存盘失败时，原话仍可找回。
    await updateJson(IDEAS, [], ideas => (ideas.some(i => i.id === logId) ? undefined : [idea, ...ideas]));
    try {
      await writeVault(config.todoPath, md, { expect: before });
    } catch (err) {
      if (err.code === 'CHANGED') throw Object.assign(new Error('TODO.md 刚被别处改过，灵感已放回，待办请核对后手工处理'), { status: 409 });
      throw err;
    }
    await updateJson(STATE, null, cur => {
      const e = cur?.log?.find(x => x.logId === logId);
      if (!e) return undefined;
      e.undone = at;
      return cur;
    });
    return idea;
  });
}
