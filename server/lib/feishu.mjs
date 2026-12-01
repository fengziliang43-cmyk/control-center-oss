// 飞书机器人的纯函数：认消息、判断怎么处理、拼回复。
// 只认单聊里用户发的文字（富文本也取出文字）；回「待办」只带标题、时间和下一步，冻结、备选、不用盯的不发。
// 事件和历史消息的字段照飞书官方文档「接收消息 im.message.receive_v1」「获取会话历史消息」（2026-11-02 核实）。
import { exportedMetrics } from './health.mjs';

const TODO_WORDS = new Set(['待办', '看待办', '今天', '今天做什么', '待办事项', 'todo']);
const IDEA_WORDS = new Set(['灵感', '看灵感', '等你定']);
const HELP_WORDS = new Set(['帮助', '怎么用', 'help', '?', '？']);

export const HELP = [
  '发任何文字：记一条灵感，放进中控台的灵感收件箱，DeepSeek 会自动分拣；拿不准的发卡片问你。',
  '发「灵感」：把等你定的灵感再发一遍。',
  '发「待办」：看今天、主线、顺手和收件箱里的事，点一条可以勾掉或换小节。',
  '发快捷指令拷出来的「中控台健康导出」：更新身体数据，不当灵感。',
  'Mac 睡着或中控台没开时，卡片点不了，醒来再点。',
].join('\n');

// 健康导出的回复也经过飞书，只说有哪几类、缺哪几类，不带数值。没读到有两种常见原因，都不报错，只是读出来是空的：没给读取权限，或者快捷指令里这一步接了上一步的结果（11-06 真实遇到的是后者）
const HEALTH_HINT = '多半是快捷指令的设置：先看 iPhone「设置 → 隐私与安全性 → 健康 → 快捷指令」里这几项开了没有；开了就看快捷指令里查这一项的那一步，开头的蓝字不能是上一步的名字（点它选「清除」）。改好再跑一次。';
export function healthReply(parsed) {
  const head = `身体数据已同步（${exportedMetrics(parsed).join('、')}）。`;
  return parsed.empty?.length ? `${head}\n这次没读到：${parsed.empty.join('、')}。${HEALTH_HINT}` : head;
}
export const HEALTH_BLANK = `这份健康导出什么都没读到，没有存，中控台还是上一份。${HEALTH_HINT}`;
export const healthBadReply = message => `这份健康导出格式不对，没有存，中控台还是上一份：${message}。`;

// 文字消息取 text；富文本把每行的文字和链接文字拼起来
function textOf(type, content) {
  let c;
  try {
    c = JSON.parse(content);
  } catch {
    return null;
  }
  if (type === 'text') return String(c?.text ?? '').trim() || null;
  if (type !== 'post') return null;
  const body = Array.isArray(c?.content) ? c : Object.values(c ?? {}).find(v => Array.isArray(v?.content));
  if (!body) return null;
  const lines = body.content.map(row => (Array.isArray(row) ? row : [])
    .map(el => (el?.tag === 'text' || el?.tag === 'a' ? String(el.text ?? '') : '')).join(''));
  return [body.title, ...lines].filter(Boolean).join('\n').trim() || null;
}

// 长连接推来的事件 → 一条消息；不是单聊里用户发的就是 null（不处理）
export function messageFromEvent(ev) {
  if (ev?.header?.event_type !== 'im.message.receive_v1') return null;
  const sender = ev.event?.sender, m = ev.event?.message;
  if (sender?.sender_type !== 'user' || m?.chat_type !== 'p2p' || !m.message_id) return null;
  return {
    messageId: m.message_id, chatId: m.chat_id ?? null, openId: sender.sender_id?.open_id ?? null,
    type: m.message_type, text: textOf(m.message_type, m.content), createTime: Number(m.create_time) || 0,
  };
}

// 补拉回来的历史消息 → 同样的形状；机器人自己发的、撤回的不要
export function messageFromHistory(item, chatId) {
  if (!item?.message_id || item.deleted || item.sender?.sender_type !== 'user') return null;
  return {
    messageId: item.message_id, chatId, openId: item.sender.id_type === 'open_id' ? item.sender.id : null,
    type: item.msg_type, text: textOf(item.msg_type, item.body?.content), createTime: Number(item.create_time) || 0,
  };
}

// 快捷指令经自定义机器人发进群的健康导出。发的是机器人不是人（官方文档：用 sender_type 区分），所以不走上面那两个。
// 只要以「中控台健康导出」开头的文字；人在群里说的话、机器人说的别的话都是 null，不处理也不存
const EXPORT_HEAD = '中控台健康导出';
const isExport = text => Boolean(text?.startsWith(EXPORT_HEAD));
export function groupExportFromEvent(ev) {
  if (ev?.header?.event_type !== 'im.message.receive_v1') return null;
  const sender = ev.event?.sender, m = ev.event?.message;
  if (m?.chat_type !== 'group' || !m.message_id || !m.chat_id || !sender || sender.sender_type === 'user') return null;
  const text = textOf(m.message_type, m.content);
  return isExport(text) ? { messageId: m.message_id, chatId: m.chat_id, text, createTime: Number(m.create_time) || 0 } : null;
}
export function groupExportFromHistory(item, chatId) {
  if (!item?.message_id || item.deleted || !item.sender || item.sender.sender_type === 'user') return null;
  const text = textOf(item.msg_type, item.body?.content);
  return isExport(text) ? { messageId: item.message_id, chatId, text, createTime: Number(item.create_time) || 0 } : null;
}
// 第一份进来时到单聊说一声；以后成功了都不说话
export const HEALTH_GROUP_BOUND = '这个群连上了，以后快捷指令发进群的健康导出中控台会自动收，成功了不再说话，只有出问题才来这里提醒你。';

// 这条消息怎么办：不是主人的不理；「待办」「帮助」回对应内容；健康导出单独处理（不进灵感，所以也不会发给 DeepSeek）；
// 别的文字记成灵感；没有文字就提示只认文字
export function decide(msg, owner) {
  if (!msg?.messageId || !msg.openId) return { kind: 'ignore' };
  if (owner && msg.openId !== owner) return { kind: 'stranger' };
  if (!msg.text) return { kind: 'unsupported' };
  const word = msg.text.replace(/\s+/g, '').toLowerCase();
  if (TODO_WORDS.has(word)) return { kind: 'todo' };
  if (IDEA_WORDS.has(word)) return { kind: 'ideas' };
  if (HELP_WORDS.has(word)) return { kind: 'help' };
  if (word === '卡片测试') return { kind: 'cardtest' };
  if (word === '引擎测试') return { kind: 'hubtest' };
  if (msg.text.trim().startsWith('中控台健康导出')) return { kind: 'health', text: msg.text.trim() };
  return { kind: 'idea', text: msg.text.slice(0, 2000) };
}

// 卡片按钮点击 card.action.trigger：走现有的长连接，事件帧的 type 也是 event。
// 字段照飞书官方文档「卡片回传交互」和官方 Node SDK 的 channel/normalize/card-action.ts（2026-11-05 核实），id 在最外层的老格式也认
export function cardClickFromEvent(ev) {
  if (ev?.header?.event_type !== 'card.action.trigger') return null;
  const e = ev.event ?? {};
  return {
    eventId: ev.header.event_id ?? null,
    openId: e.operator?.open_id ?? null,
    messageId: e.context?.open_message_id ?? e.open_message_id ?? null,
    chatId: e.context?.open_chat_id ?? e.open_chat_id ?? null,
    value: e.action?.value ?? null,
  };
}

// 一个选项一整块，字能换行（飞书的按钮只有一行高，长选项会被截断）。写法照 agent-autoloop 的飞书通道，它在真实飞书上跑通过
export const optionBlock = (label, value, best) => ({
  tag: 'interactive_container', width: 'fill', has_border: true, border_color: best ? 'blue' : 'grey', corner_radius: '8px', padding: '8px 12px 8px 12px',
  behaviors: [{ type: 'callback', value }],
  elements: [{ tag: 'div', text: { tag: 'plain_text', content: label } }],
});

// 测试卡片：只用来验证「发卡片 → 点按钮 → 中控台收到 → 卡片变样」这条路通不通，什么都不改。发「卡片测试」就回这张
const TEST_CHOICES = ['批准', '驳回'];
export function testCard(choice = null) {
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: { title: { tag: 'plain_text', content: '卡片测试' }, template: choice ? 'green' : 'blue' },
    body: {
      elements: choice
        ? [{ tag: 'markdown', content: `**你点了「${choice}」**，中控台收到了。这张卡片只是测试，什么都没改。` }]
        : [
          { tag: 'markdown', content: '点一下，看中控台收不收得到。这张卡片只是测试，什么都不会改。' },
          ...TEST_CHOICES.map((label, i) => optionBlock(label, { cc: 'test', choice: label }, i === 0)),
        ],
    },
  };
}

// 引擎（agent-autoloop）的卡片 → 飞书卡片。开着的提问和通知带选项；定了、做完、结案的只写结果。
// 卡片状态和字段照它的 docs/protocol.md「通道」一节
function hubOutcome(card) {
  const chosen = card.choice === null ? card.answer : card.options[card.choice];
  if (card.state === 'decided') return `你选了「${chosen}」，已记录，等待处理。`;
  if (card.state === 'done') return `你选了「${chosen}」。${card.result ? `已执行：${card.result}` : '已执行。'}`;
  if (card.state === 'closed' && card.kind === 'ask') return `不用决定了：${card.result ?? ''}`;
  return card.state === 'closed' && card.result ? card.result : null;
}
export function hubCardView(card) {
  const open = card.state === 'open', outcome = hubOutcome(card);
  return {
    schema: '2.0',
    config: { update_multi: true, enable_forward: false },
    header: { title: { tag: 'plain_text', content: card.title }, template: open ? 'blue' : card.state === 'closed' ? 'grey' : 'green' },
    body: {
      elements: [
        ...(card.text ? [{ tag: 'markdown', content: card.text }] : []),
        ...(open
          ? card.options.map((label, choice) => optionBlock(label, { cc: 'hub', card: card.id, choice }, choice === card.recommend))
          : outcome ? [{ tag: 'markdown', content: `**${outcome}**` }] : []),
      ],
    },
  };
}
// 点的是引擎的卡片：取出卡片编号和第几个选项，别的一律不认。真正算不算数由引擎再核对一遍（回答的人、原消息、只算第一次）
export function hubAnswerOf(click) {
  const v = click?.value;
  return v?.cc === 'hub' && Number.isInteger(v.card) && v.card > 0 && Number.isInteger(v.choice) && v.choice >= 0 ? { card: v.card, choice: v.choice } : null;
}

// 只认主人在和机器人的单聊里点的；没认过主人时点卡片不能认主人
export function clickAllowed(click, state) {
  return Boolean(click?.openId && state?.owner && click.openId === state.owner && state.chatId && click.chatId === state.chatId);
}

// 点击回什么。回的内容放进长连接的回执，飞书要 3 秒内收到；toast 是手机上弹的提示，card 是改好的卡片（版本要和原卡片一样）
export function cardClickResult(click, state) {
  if (!clickAllowed(click, state)) return { toast: { type: 'error', content: '这张卡片只有中控台的主人能点' } };
  const v = click.value;
  if (v?.cc === 'test' && TEST_CHOICES.includes(v.choice)) {
    return { toast: { type: 'success', content: `中控台收到了：${v.choice}` }, card: { type: 'raw', data: testCard(v.choice) } };
  }
  return { toast: { type: 'warning', content: '这张卡片过期了，回到中控台看看' } };
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

// 看板上要给手机看的：先列今天的，再按主线、顺手、收件箱，每节最多 8 条；冻结、备选、不用盯、已勾选的不发
export function todoGroups(items) {
  const live = items.filter(t => t.status !== 'done' && ['main', 'side', 'inbox'].includes(t.tier));
  const today = live.filter(t => t.status === 'today' || t.status === 'overdue');
  const groups = today.length ? [['今天', today]] : [];
  for (const [tier, name] of [['main', '主线'], ['side', '顺手'], ['inbox', '收件箱 · 待归位']]) {
    const rest = live.filter(t => t.tier === tier && !today.includes(t));
    if (rest.length) groups.push([name, rest.slice(0, 8)]);
  }
  return groups;
}

// 回「待办」的文字版（发不出卡片时用）：每条一行「标题 时间：下一步」
export function todoReply(items, now, ideaCount = 0) {
  const line = t => `· ${t.title}${t.time ? ` ${t.time}` : ''}${t.next ? `：${clip(t.next, 40)}` : ''}`;
  const groups = todoGroups(items);
  const parts = [`${now.month}月${now.day}日 ${now.weekday}`];
  for (const [name, list] of groups) parts.push(`【${name}】`, ...list.map(line));
  if (!groups.length) parts.push('看板上现在没有要做的事。');
  if (ideaCount) parts.push(`灵感收件箱里还有 ${ideaCount} 条，回到 Mac 上的中控台看。`);
  return parts.join('\n');
}

// 能不能连飞书：钥匙串里的正式凭证只给用正式 .local 的那份服务（预览、测试指到临时目录的不连，免得把用户的消息抢去记到临时文件里）；
// 同一个 .local 已经有另一份活着的服务连着（锁文件里的进程号），这份也不连
export function connectBlocker({ fromEnv, localIsDefault, lockPid, ownPid, lockAlive }) {
  if (!fromEnv && !localIsDefault) return '这份服务用的是临时的 .local（预览或测试），不连飞书，免得抢走正式那份的消息';
  if (lockPid && lockPid !== ownPid && lockAlive) return `另一份中控台服务（进程 ${lockPid}）已经连着飞书，这份不连`;
  return null;
}

// 记下处理过的消息：留最近 300 个 message_id，记最晚的发送时间（下次补拉从这里往后拉）。
// clock 是记在哪：单聊和群各记各的，不然群里来一条，单聊里关机时发的灵感就补不回来了
export function remember(state, msg, clock = 'lastTime') {
  const seen = [...(state.seen ?? []).filter(id => id !== msg.messageId), msg.messageId].slice(-300);
  return { ...state, seen, [clock]: Math.max(state[clock] || 0, msg.createTime || 0) };
}
