// 飞书上批灵感和待办（2026-11-05，二期 P3）：本地的固定操作，不经过引擎，也不用 Agent。规则见 操作边界约定。
// · 飞书上记的灵感判成「等你定」：推一张卡片，点了就办（加入待办、写进灵感记录、删掉能放回、留着）。Mac 上记的原话不发到飞书。
// · 发「待办」：回一张卡片，只带标题、时间、下一步。点一条 → 选勾掉或换小节 → 看要改什么 → 确认才写。
// · 一张灵感卡片只办一次：先把它从 pending 改成 running 再动手，办完记 done。重推、连点拿到同一个结果；running 时断电的不再办。
// · 按钮里只有随机编号和固定选项，要写什么存在 .local/approvals.json（0600）。谁点的在 feishu-bot.mjs 核对过了（clickAllowed）。
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from './config.mjs';
import { readJson, updateJson } from './lib/store.mjs';
import {
  IDEA_CHOICES, TODO_MOVES, ideaCard, ideaChoices, ideaPlan, ideaResultCard, todoConfirmCard, todoItemCard, todoListCard, todoSessionItems,
} from './lib/approval-cards.mjs';
import { applyCardEdit } from './todo-routes.mjs';
import { dropIdea, noteAdded } from './idea-auto.mjs';

const FILE = path.join(config.localDir, 'approvals.json');
const IDEAS = path.join(config.localDir, 'ideas.json');
const IDEA_TTL = 7 * 86_400_000, TODO_TTL = 86_400_000, KEEP = 14 * 86_400_000;
const EXPIRED = { toast: { type: 'warning', content: '这张卡片过期了，回到中控台看看' } };
const MAX_CARDS = 5;

let channel = null, readTodo = null;
const log = (...parts) => console.log(new Date().toISOString(), ...parts);
const update = change => updateJson(FILE, [], change, { mode: 0o600 });
const age = a => Date.now() - Date.parse(a.createdAt);

// 处理中断电的：不知道办没办成，不再办；太旧的清掉
export async function startApprovals(opts) {
  channel = opts.channel;
  readTodo = opts.readTodo;
  await update(list => {
    const kept = list.filter(a => age(a) < KEEP && !(a.kind === 'todo' && age(a) > TODO_TTL));
    let changed = kept.length !== list.length;
    for (const a of kept) {
      if (a.state === 'running') {
        a.state = 'unknown';
        changed = true;
      }
    }
    return changed ? kept : undefined;
  });
}

/* ---------- 灵感 ---------- */
const askable = i => i.source === 'feishu' && i.auto?.state === 'ask' && i.suggestion;

// 只发飞书上记的：Mac 上记的被判「等你定」的可能正好提到账号密码，原话不能因此出现在飞书上
export async function sendIdeaCard(ideaId) {
  if (!channel || !(await channel.ready())) return false;
  const idea = (await readJson(IDEAS, [])).find(i => i.id === ideaId);
  if (!idea || !askable(idea)) return false;
  const plan = ideaPlan(idea);
  const id = randomUUID();
  const entry = { id, kind: 'idea', ideaId, title: idea.suggestion.title, choices: ideaChoices(plan), plan, state: 'pending', createdAt: new Date().toISOString() };
  const messageId = await channel.pushCard(ideaCard(idea, id, plan), `idea-${id}`);
  // 同一条灵感的旧卡片作废：看到的以最新这张为准
  await update(list => {
    for (const a of list) if (a.kind === 'idea' && a.ideaId === ideaId && a.state === 'pending') a.state = 'replaced';
    return [{ ...entry, messageId }, ...list];
  });
  return true;
}

// 发「灵感」：把飞书上记的、等你定的再发一遍；Mac 上记的只报条数
export async function listIdeasOnFeishu() {
  const ideas = await readJson(IDEAS, []);
  const mine = ideas.filter(askable), onMac = ideas.filter(i => i.source !== 'feishu' && i.auto?.state === 'ask');
  const blocked = ideas.filter(i => i.source === 'feishu' && i.auto?.state === 'ask' && !i.suggestion).length;
  const failed = ideas.filter(i => i.source === 'feishu' && i.auto?.state === 'failed').length;
  let sent = 0;
  for (const i of mine.slice(0, MAX_CARDS)) if (await sendIdeaCard(i.id).catch(() => false)) sent += 1;
  const parts = [];
  if (mine.length) parts.push(sent === mine.length ? `有 ${sent} 条等你定，卡片发在下面了。` : `有 ${mine.length} 条等你定，这次发了 ${sent} 条，点完再发一次「灵感」。`);
  else if (!failed && !blocked) parts.push('飞书上记的灵感都处理完了。');
  if (blocked) parts.push(`另有 ${blocked} 条涉及敏感内容未发给 DeepSeek，留在 Mac 收件箱等你定。`);
  if (failed) parts.push(`另有 ${failed} 条自动分拣没成功，留在 Mac 收件箱里。`);
  if (onMac.length) parts.push(`Mac 上记的还有 ${onMac.length} 条等你定，回 Mac 看。`);
  return parts.join('\n');
}

async function carryOut(a, choice) {
  const idea = (await readJson(IDEAS, [])).find(i => i.id === a.ideaId);
  if (!idea || idea.auto?.state !== 'ask' || idea.suggestion?.at !== a.plan.suggestionAt) return 'moved';
  if (choice === 'add') {
    await applyCardEdit({ op: 'add', ...a.plan.add, ideaId: a.ideaId });
  } else if (choice === 'note') {
    await applyCardEdit({ op: 'note', ...a.plan.note, ideaId: a.ideaId });
  } else if (choice === 'drop') {
    await dropIdea(idea);
  }
  return choice;
}

const settled = a => {
  if (a.state === 'done') return { toast: { type: 'info', content: '这张卡片已经处理过了' }, card: { type: 'raw', data: ideaResultCard({ title: a.title, choice: a.outcome }) } };
  if (a.state === 'running') return { toast: { type: 'info', content: '正在处理' } };
  if (a.state === 'unknown') return { toast: { type: 'warning', content: '上次处理到一半断了，回 Mac 看一眼' } };
  return EXPIRED;
};

async function ideaClick(click, v) {
  if (typeof v.id !== 'string' || !Object.hasOwn(IDEA_CHOICES, v.c)) return EXPIRED;
  let claimed = null, prior = null, late = false;
  await update(list => {
    const a = list.find(x => x.kind === 'idea' && x.id === v.id);
    if (!a || a.messageId !== click.messageId) return undefined;
    if (a.state !== 'pending') {
      prior = { ...a };
      return undefined;
    }
    if (age(a) > IDEA_TTL) {
      a.state = 'expired';
      late = true;
      return list;
    }
    if (!a.choices.includes(v.c)) return undefined;
    a.state = 'running';
    a.choice = v.c;
    claimed = { ...a };
    return list;
  });
  if (late) return { toast: { type: 'warning', content: '这张卡片过期了，发「灵感」重新看' } };
  if (prior) return settled(prior);
  if (!claimed) return EXPIRED;

  let outcome;
  try {
    outcome = await carryOut(claimed, v.c);
  } catch (err) {
    // 没办成：放回 pending，用户还能再点；写到一半的（比如行动记录没写上）错误里会说
    log('飞书卡片没办成：', err.code ?? 'ERROR');
    await update(list => {
      const a = list.find(x => x.id === v.id);
      if (a) a.state = 'pending';
      return list;
    });
    return { toast: { type: 'error', content: String(err.message ?? '没办成').slice(0, 60) } };
  }
  await update(list => {
    const a = list.find(x => x.id === v.id);
    if (a) Object.assign(a, { state: 'done', outcome, doneAt: new Date().toISOString() });
    return list;
  });
  const data = ideaResultCard({ title: claimed.title, choice: outcome });
  return { toast: { type: outcome === 'moved' ? 'info' : 'success', content: outcome === 'moved' ? '这条已经在 Mac 上处理或改过了' : `${IDEA_CHOICES[outcome].replace(/[（，].*$/, '')}：好了` }, card: { type: 'raw', data } };
}

/* ---------- 待办 ---------- */
async function todoList(messageId) {
  const view = await readTodo();
  if (!view.ok) return null;
  const items = todoSessionItems(view.items);
  const id = randomUUID();
  await update(list => [{ id, kind: 'todo', items, messageId: messageId ?? null, createdAt: new Date().toISOString() }, ...list.filter(a => a.kind !== 'todo' || age(a) < TODO_TTL)]);
  return { id, view, card: todoListCard(view.now, items, id, view.ideas) };
}

// 发「待办」：回一张卡片。发不出去返回 false，机器人退回文字
export async function sendTodoCard(sourceMessageId) {
  if (!channel || !(await channel.ready())) return false;
  const built = await todoList();
  if (!built) return false;
  const messageId = await channel.pushCard(built.card, `todo-${sourceMessageId}`);
  await update(list => {
    const a = list.find(x => x.id === built.id);
    if (!a) return undefined;
    a.messageId = messageId;
    return list;
  });
  return true;
}

const fresh = async (click, toast) => {
  const built = await todoList(click.messageId);
  return { ...(toast ? { toast } : {}), ...(built ? { card: { type: 'raw', data: built.card } } : {}) };
};

async function todoClick(click, v) {
  if (typeof v.id !== 'string') return EXPIRED;
  const s = (await readJson(FILE, [])).find(a => a.kind === 'todo' && a.id === v.id);
  if (!s || s.messageId !== click.messageId) return EXPIRED;
  if (age(s) > TODO_TTL) return { toast: { type: 'warning', content: '这张卡片过期了，再发一次「待办」' } };
  if (v.a === 'list') return fresh(click);
  const t = Number.isInteger(v.i) ? s.items[v.i] : null;
  if (!t) return EXPIRED;
  if (v.a === undefined) return { card: { type: 'raw', data: todoItemCard(t, v.id, v.i) } };
  if (v.a !== 'done' && !TODO_MOVES.includes(v.a)) return EXPIRED;
  if (v.ok !== 1) return { card: { type: 'raw', data: todoConfirmCard(t, v.id, v.i, v.a) } };
  // 同一张卡上的同一个确认只办一次：飞书重发的点击、隔了一会儿又点到旧按钮，都不再改（比如用户在 Mac 上又挪回去了，旧确认不该再挪一次）
  const op = `${v.i}:${v.a}`;
  if (s.applied?.[op]) return fresh(click, { type: 'info', content: '这一步刚才已经做过了' });
  try {
    await applyCardEdit(v.a === 'done' ? { op: 'complete', rawHash: t.hash } : { op: 'move', rawHash: t.hash, toTier: v.a });
    await update(list => {
      const a = list.find(x => x.kind === 'todo' && x.id === s.id);
      if (!a) return undefined;
      a.applied = { ...(a.applied ?? {}), [op]: new Date().toISOString() };
      return list;
    });
  } catch (err) {
    // 这一条改过、已经在那一节：提示一下，刷新列表。别的错误（比如行动记录没写上）把原话告诉用户，飞书那边也要看得到
    if (err.code === 'SAME_TIER') return fresh(click, { type: 'warning', content: '已经在这一节里了' });
    if (err.code === 'STALE') return fresh(click, { type: 'warning', content: '这一条刚被改过，已经刷新，再看一眼' });
    log('待办卡片没改成：', err.code ?? 'ERROR');
    return fresh(click, { type: 'error', content: String(err.message ?? '没改成').slice(0, 60) });
  }
  return fresh(click, { type: 'success', content: v.a === 'done' ? `勾掉了：${t.title}` : `挪好了：${t.title}` });
}

/* ---------- 对外 ---------- */
// 不是这里管的卡片返回 null
export async function approvalClick(click) {
  const v = click.value;
  if (v?.cc === 'idea') return ideaClick(click, v);
  if (v?.cc === 'todo') return todoClick(click, v);
  return null;
}
