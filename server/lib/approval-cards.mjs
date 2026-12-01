// 飞书上批灵感和待办的卡片（纯函数）。
// 按钮里只有随机编号和固定选项，没有路径、命令和要写的内容；要写什么存在服务端（approvals.mjs）。
// 用户和模型写的字一律走 plain_text，不当 markdown；固定的说明文字才走 markdown。
// 待办只带标题、时间、下一步，不带正文（见 操作边界约定）。
import { createHash } from 'node:crypto';
import { optionBlock, todoGroups } from './feishu.mjs';

const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const plain = content => ({ tag: 'div', text: { tag: 'plain_text', content } });
const bold = content => ({ tag: 'markdown', content: `**${content}**` });
const card = (title, template, elements) => ({
  schema: '2.0',
  config: { update_multi: true, enable_forward: false },
  header: { title: { tag: 'plain_text', content: clip(title, 60) }, template },
  body: { elements },
});

/* ---------- 灵感 ---------- */
export const IDEA_CHOICES = { add: '加入待办', note: '写进灵感记录', keep: '留着，回 Mac 再看', drop: '删掉（能放回）' };

// 卡片发出去之前就把要办的内容算好存起来：之后写的就是用户看到的，不会重新算
export function ideaPlan(idea) {
  const s = idea.suggestion;
  const report = s.report || s.body;
  return {
    add: { title: s.title, body: [s.body, s.project ? `[[projects/${s.project}]]` : ''].filter(Boolean).join(' ') },
    note: s.kind === 'note' && report ? { title: s.title, body: report, quote: idea.text, ...(s.project ? { project: s.project } : {}) } : null,
    suggestionAt: s.at,
  };
}

// 能选什么：建议写汇报的先给「写进灵感记录」，建议要做的先给「加入待办」
export const ideaChoices = plan => (plan.note ? ['note', 'add', 'keep', 'drop'] : ['add', 'keep', 'drop']);

export function ideaCard(idea, id, plan) {
  const s = idea.suggestion;
  const what = plan.note
    ? [bold('DeepSeek 建议写成汇报，不用做：'), plain(clip(plan.note.body, 600))]
    : [bold('DeepSeek 建议加入待办：'), plain(clip(s.body ? `${s.title}：${s.body}` : s.title, 400))];
  return card(`等你定：${s.title}`, 'orange', [
    bold('要你定：'), plain(clip(idea.auto?.askWhy || '要你定', 200)),
    bold('你记的：'), plain(clip(idea.text, 500)),
    ...what,
    ...(s.project ? [plain(`项目：${clip(s.project, 40)}`)] : []),
    ...ideaChoices(plan).map((c, i) => optionBlock(IDEA_CHOICES[c], { cc: 'idea', id, c }, i === 0)),
  ]);
}

const IDEA_RESULTS = {
  add: ['已加入待办', 'green', '写进了 TODO.md 的收件箱，这条灵感从收件箱删掉了。'],
  note: ['已写进灵感记录', 'green', '写进了 archive/灵感记录.md，这条灵感从收件箱删掉了。'],
  keep: ['留着了', 'grey', '这条灵感还在收件箱里，回 Mac 再看。'],
  drop: ['删掉了', 'grey', '这条灵感从收件箱删掉了；想要回来，在中控台的自动处理记录里放回。'],
  moved: ['这张卡片不用了', 'grey', '这条灵感已经在 Mac 上处理或改过了，什么都没动。'],
};
export function ideaResultCard({ title, choice }) {
  const [head, template, line] = IDEA_RESULTS[choice] ?? IDEA_RESULTS.moved;
  return card(`${head}：${title}`, template, [plain(line)]);
}

/* ---------- 待办 ---------- */
const TIER_NAMES = { main: '主线', side: '顺手小事', watch: '不用盯', frozen: '冻结', backup: '备选', inbox: '收件箱' };
export const TODO_MOVES = ['main', 'side', 'watch', 'frozen', 'backup'];
export const rawHash = raw => createHash('sha256').update(raw).digest('hex');

// 一张待办卡片要存的：只有标题、时间、下一步、在哪一节，加上原文的指纹（用来核对这一条没被改过）
export function todoSessionItems(view) {
  return todoGroups(view).flatMap(([, list]) => list).map(t => ({
    title: clip(t.title, 80), time: t.time ?? null, next: t.next ? clip(t.next, 60) : null, tier: t.tier, hash: rawHash(t.raw),
  }));
}

const itemLabel = t => `${t.title}${t.time ? ` ${t.time}` : ''}${t.next ? `\n下一步：${t.next}` : ''}`;

export function todoListCard(now, items, id, ideaCount = 0) {
  const blocks = items.map((t, i) => optionBlock(itemLabel(t), { cc: 'todo', id, i }, false));
  return card(`${now.month}月${now.day}日 ${now.weekday} · 待办`, 'blue', [
    ...(items.length ? [plain('点一条可以勾掉或换小节。')] : [plain('看板上现在没有要做的事。')]),
    ...blocks,
    ...(ideaCount ? [plain(`灵感收件箱里还有 ${ideaCount} 条，回到 Mac 上的中控台看。`)] : []),
  ]);
}

export function todoItemCard(t, id, i) {
  return card(t.title, 'blue', [
    plain(`现在在：${TIER_NAMES[t.tier] ?? t.tier}${t.time ? ` · ${t.time}` : ''}`),
    ...(t.next ? [plain(`下一步：${t.next}`)] : []),
    optionBlock('做完了，勾掉', { cc: 'todo', id, i, a: 'done' }, true),
    ...TODO_MOVES.filter(m => m !== t.tier).map(m => optionBlock(`挪到${TIER_NAMES[m]}`, { cc: 'todo', id, i, a: m }, false)),
    optionBlock('返回', { cc: 'todo', id, a: 'list' }, false),
  ]);
}

// 用户看到要改什么、点确认才写。写的时候核对这一条原文没变
export function todoConfirmCard(t, id, i, action) {
  const change = action === 'done'
    ? `把「${t.title}」移出看板，并在行动记录顶部记一行。`
    : `把「${t.title}」从「${TIER_NAMES[t.tier] ?? t.tier}」挪到「${TIER_NAMES[action]}」。`;
  return card(`确认改动：${t.title}`, 'orange', [
    bold('点确认才会写进 TODO.md：'), plain(change),
    optionBlock('确认', { cc: 'todo', id, i, a: action, ok: 1 }, true),
    optionBlock('算了', { cc: 'todo', id, i }, false),
  ]);
}
