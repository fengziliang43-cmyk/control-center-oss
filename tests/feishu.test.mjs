// 飞书机器人 v1 的纯函数：认消息、判断怎么处理、拼「待办」回复、记处理过的消息。看板用 tests/fixtures 的假数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTodo, buildView } from '../server/lib/todo.mjs';
import { cardClickFromEvent, cardClickResult, clickAllowed, connectBlocker, decide, healthReply, hubAnswerOf, hubCardView, messageFromEvent, messageFromHistory, remember, testCard, todoReply } from '../server/lib/feishu.mjs';

const event = (message, sender = { sender_type: 'user', sender_id: { open_id: 'ou_a' } }, type = 'im.message.receive_v1') => ({
  schema: '2.0', header: { event_type: type },
  event: { sender, message: { message_id: 'om_1', chat_id: 'oc_1', chat_type: 'p2p', message_type: 'text', content: '{"text":" 买牛奶 "}', create_time: '1730000000000', ...message } },
});

test('只认单聊里用户发的消息；文字去掉首尾空白，富文本把每行文字拼起来', () => {
  assert.deepEqual(messageFromEvent(event({})), {
    messageId: 'om_1', chatId: 'oc_1', openId: 'ou_a', type: 'text', text: '买牛奶', createTime: 1730000000000,
  });
  assert.equal(messageFromEvent(event({ chat_type: 'group' })), null);
  assert.equal(messageFromEvent(event({}, { sender_type: 'bot', sender_id: { open_id: 'ou_b' } })), null);
  assert.equal(messageFromEvent(event({}, undefined, 'im.chat.updated_v1')), null);
  const post = { title: '周末', content: [[{ tag: 'text', text: '去' }, { tag: 'a', text: '书店', href: 'https://x' }], [{ tag: 'img', image_key: 'k' }], [{ tag: 'text', text: '买两本' }]] };
  assert.equal(messageFromEvent(event({ message_type: 'post', content: JSON.stringify(post) })).text, '周末\n去书店\n买两本');
  assert.equal(messageFromEvent(event({ message_type: 'post', content: JSON.stringify({ zh_cn: post }) })).text, '周末\n去书店\n买两本');
  assert.equal(messageFromEvent(event({ message_type: 'image', content: '{"image_key":"k"}' })).text, null);
});

test('补拉的历史消息：机器人自己发的、撤回的不要', () => {
  const item = { message_id: 'om_9', msg_type: 'text', create_time: '1730000001000', sender: { id: 'ou_a', id_type: 'open_id', sender_type: 'user' }, body: { content: '{"text":"关机时发的"}' } };
  assert.deepEqual(messageFromHistory(item, 'oc_1'), { messageId: 'om_9', chatId: 'oc_1', openId: 'ou_a', type: 'text', text: '关机时发的', createTime: 1730000001000 });
  assert.equal(messageFromHistory({ ...item, sender: { id: 'cli_x', id_type: 'app_id', sender_type: 'app' } }, 'oc_1'), null);
  assert.equal(messageFromHistory({ ...item, deleted: true }, 'oc_1'), null);
});

test('怎么处理：别人的不理；「待办」「帮助」回内容；别的文字记灵感；没文字提示只认文字', () => {
  const msg = text => ({ messageId: 'om_1', openId: 'ou_a', type: 'text', text });
  assert.deepEqual(decide(msg('买牛奶'), 'ou_a'), { kind: 'idea', text: '买牛奶' });
  assert.deepEqual(decide(msg('买牛奶'), null), { kind: 'idea', text: '买牛奶' });
  assert.equal(decide(msg('买牛奶'), 'ou_b').kind, 'stranger');
  for (const t of ['待办', ' 看 待办 ', 'TODO', '今天']) assert.equal(decide(msg(t), 'ou_a').kind, 'todo', t);
  for (const t of ['帮助', '？', 'help']) assert.equal(decide(msg(t), 'ou_a').kind, 'help', t);
  assert.equal(decide({ messageId: 'om_1', openId: 'ou_a', type: 'image', text: null }, 'ou_a').kind, 'unsupported');
  assert.equal(decide({ messageId: 'om_1', openId: null, text: 'x' }, 'ou_a').kind, 'ignore');
  assert.deepEqual(decide(msg('中控台健康导出 v2\n导出于\n...'), 'ou_a'), { kind: 'health', text: '中控台健康导出 v2\n导出于\n...' });
  assert.equal(decide(msg('长'.repeat(2500)), 'ou_a').text.length, 2000);
  assert.equal(decide(msg(' 卡片 测试 '), 'ou_a').kind, 'cardtest');
  assert.equal(decide(msg('卡片测试'), 'ou_b').kind, 'stranger');
  assert.equal(decide(msg('引擎测试'), 'ou_a').kind, 'hubtest');
  assert.equal(decide(msg('引擎测试'), 'ou_b').kind, 'stranger');
});

const clickEvent = (over = {}) => ({
  schema: '2.0', header: { event_id: 'ev_1', event_type: 'card.action.trigger' },
  event: { operator: { open_id: 'ou_a' }, token: 'c-x', action: { tag: 'button', value: { cc: 'test', choice: '批准' } }, context: { open_message_id: 'om_card', open_chat_id: 'oc_1' }, ...over },
});
const OWNER_STATE = { owner: 'ou_a', chatId: 'oc_1' };

test('认卡片点击：字段照官方；老格式的 id 在最外层也认；别的事件不算', () => {
  assert.deepEqual(cardClickFromEvent(clickEvent()), { eventId: 'ev_1', openId: 'ou_a', messageId: 'om_card', chatId: 'oc_1', value: { cc: 'test', choice: '批准' } });
  const flat = cardClickFromEvent(clickEvent({ context: undefined, open_message_id: 'om_old', open_chat_id: 'oc_old' }));
  assert.deepEqual([flat.messageId, flat.chatId], ['om_old', 'oc_old']);
  assert.equal(cardClickFromEvent(event({})), null);
  assert.equal(cardClickFromEvent(null), null);
});

test('测试卡片：主人点了回提示和改好的卡片（按钮没了，版本还是 2.0）；什么都不改', () => {
  const open = testCard();
  assert.equal(open.schema, '2.0');
  const buttons = open.body.elements.filter(e => e.tag === 'interactive_container');
  assert.equal(buttons.length, 2);
  const value = buttons[0].behaviors[0].value;
  const r = cardClickResult(cardClickFromEvent(clickEvent({ action: { tag: 'button', value } })), OWNER_STATE);
  assert.equal(r.toast.type, 'success');
  assert.equal(r.card.type, 'raw');
  assert.equal(r.card.data.schema, '2.0');
  assert.ok(!r.card.data.body.elements.some(e => e.tag === 'interactive_container'));
  assert.match(JSON.stringify(r.card.data), /批准/);
});

test('卡片点击不算数的：别人点的、别的会话点的、还没认主人时点的（点卡片不能认主人）、认不出的内容', () => {
  const refused = (click, state = OWNER_STATE) => {
    const r = cardClickResult(cardClickFromEvent(clickEvent(click)), state);
    assert.equal(r.card, undefined, '不该改卡片');
    return r.toast;
  };
  assert.equal(refused({ operator: { open_id: 'ou_b' } }).type, 'error');
  assert.equal(refused({ context: { open_message_id: 'om_card', open_chat_id: 'oc_2' } }).type, 'error');
  assert.equal(refused({}, {}).type, 'error');
  assert.equal(refused({ operator: {} }).type, 'error');
  assert.equal(refused({ action: { tag: 'button', value: { cc: 'rm -rf' } } }).type, 'warning');
  assert.equal(refused({ action: { tag: 'button', value: 'just a string' } }).type, 'warning');
  assert.equal(refused({ action: { tag: 'button', value: { cc: 'test', choice: '随便写' } } }).type, 'warning');
});

test('「待办」回复：今天的先列，再按顺手、收件箱；冻结、备选、不用盯、已勾选的不发', () => {
  const md = readFileSync(fileURLToPath(new URL('./fixtures/todo-sample.md', import.meta.url)), 'utf8');
  const items = buildView(parseTodo(md), { today: { month: 11, day: 2 } });
  const text = todoReply(items, { month: 11, day: 2, weekday: '星期一' }, 2);
  const lines = text.split('\n');
  assert.equal(lines[0], '11月2日 星期一');
  assert.equal(lines[1], '【今天】');
  assert.ok(lines.includes('· 示例主线 A：留意邮件短信，不重复申请'));
  assert.ok(lines.some(l => l.startsWith('· 示例主线 B 20:30：')));
  assert.ok(lines.indexOf('【顺手】') > lines.indexOf('【今天】'));
  assert.ok(lines.includes('· 示例头像'));
  for (const hidden of ['示例冻结一', '示例备选', '示例等待', '已勾选的事', '【主线】']) assert.ok(!text.includes(hidden), hidden);
  assert.equal(lines.at(-1), '灵感收件箱里还有 2 条，回到 Mac 上的中控台看。');
  assert.equal(todoReply([], { month: 1, day: 1, weekday: '星期四' }), '1月1日 星期四\n看板上现在没有要做的事。');
});

test('健康导出的回复：说有哪几类、缺哪几类和怎么办；不带任何数值', () => {
  const parsed = {
    steps: [{ date: '2026-11-01', steps: 4821 }], sleep: [], unknownLabels: [],
    restingHeartRate: [{ date: '2026-11-01', value: 63 }], hrv: [], empty: ['睡眠', '心率变异性'],
  };
  const text = healthReply(parsed);
  assert.match(text, /^身体数据已同步（步数、静息心率）/);
  assert.match(text, /这次没读到：睡眠、心率变异性/);
  assert.match(text, /隐私与安全性/);
  for (const value of ['4821', '63']) assert.ok(!text.includes(value), value);
  assert.equal(healthReply({ steps: [{ date: '2026-11-01', steps: 1 }], sleep: [], unknownLabels: [] }), '身体数据已同步（步数）。');
});

const hubCard = (o = {}) => ({
  id: 7, version: 1, ref: null, kind: 'ask', state: 'open', title: '批不批', text: '**说明**', options: ['批准', '驳回'], recommend: 0,
  choice: null, answer: null, by: null, result: null, link: null, ...o,
});
const blocks = c => c.body.elements.filter(e => e.tag === 'interactive_container');
const words = c => JSON.stringify(c.body.elements);

test('引擎的卡片 → 飞书卡片：开着的提问一个选项一块，推荐的高亮，点了带卡片编号和第几个选项', () => {
  const c = hubCardView(hubCard());
  assert.equal(c.schema, '2.0');
  assert.equal(c.config.update_multi, true);
  assert.equal(c.header.title.content, '批不批');
  assert.equal(c.header.template, 'blue');
  assert.deepEqual(blocks(c).map(b => b.behaviors[0].value), [{ cc: 'hub', card: 7, choice: 0 }, { cc: 'hub', card: 7, choice: 1 }]);
  assert.deepEqual(blocks(c).map(b => b.border_color), ['blue', 'grey']);
  assert.ok(c.body.elements.some(e => e.tag === 'markdown' && e.content === '**说明**'));
  assert.equal(blocks(hubCardView(hubCard({ text: '' }))).length, 2);
  assert.ok(!hubCardView(hubCard({ text: '' })).body.elements.some(e => e.tag === 'markdown'));
});

test('引擎的卡片 → 飞书卡片：定了、做完、不用决定了都没有按钮，写清结果；通知也一样', () => {
  const decided = hubCardView(hubCard({ state: 'decided', choice: 0, version: 2 }));
  assert.equal(blocks(decided).length, 0);
  assert.match(words(decided), /你选了「批准」，已记录/);
  assert.equal(decided.header.template, 'green');
  const typed = hubCardView(hubCard({ state: 'decided', choice: null, answer: '别的想法' }));
  assert.match(words(typed), /你选了「别的想法」/);
  const done = hubCardView(hubCard({ state: 'done', choice: 1, result: '自检通过' }));
  assert.match(words(done), /你选了「驳回」。已执行：自检通过/);
  const moot = hubCardView(hubCard({ state: 'closed', result: '问题自己好了' }));
  assert.match(words(moot), /不用决定了：问题自己好了/);
  assert.equal(moot.header.template, 'grey');
  const fyi = hubCardView(hubCard({ kind: 'notice', state: 'closed', options: [], text: '只是告诉你一声', result: null }));
  assert.equal(blocks(fyi).length, 0);
  assert.match(words(fyi), /只是告诉你一声/);
  assert.equal(blocks(hubCardView(hubCard({ kind: 'notice', options: ['已处理'] }))).length, 1);
});

test('点击的内容：只认编号和选项都是自然数的引擎卡片；谁点的另外核对', () => {
  const click = value => ({ openId: 'ou_a', chatId: 'oc_1', messageId: 'om_1', value });
  assert.deepEqual(hubAnswerOf(click({ cc: 'hub', card: 7, choice: 0 })), { card: 7, choice: 0 });
  for (const bad of [{ cc: 'test', choice: '批准' }, { cc: 'hub', card: '7', choice: 0 }, { cc: 'hub', card: 7, choice: -1 }, { cc: 'hub', card: 0, choice: 0 }, { cc: 'hub', card: 7 }, null, 'hub']) {
    assert.equal(hubAnswerOf(click(bad)), null, JSON.stringify(bad));
  }
  assert.equal(clickAllowed(click(null), { owner: 'ou_a', chatId: 'oc_1' }), true);
  assert.equal(clickAllowed(click(null), { owner: 'ou_b', chatId: 'oc_1' }), false);
  assert.equal(clickAllowed(click(null), { owner: 'ou_a', chatId: 'oc_2' }), false);
  assert.equal(clickAllowed(click(null), {}), false);
  assert.equal(clickAllowed({ ...click(null), openId: null }, { owner: 'ou_a', chatId: 'oc_1' }), false);
});

test('记下处理过的消息：去重、只留最近 300 条、时间取最晚的', () => {
  let state = { seen: Array.from({ length: 300 }, (_, i) => `om_${i}`), lastTime: 50 };
  state = remember(state, { messageId: 'om_new', createTime: 40 });
  assert.equal(state.seen.length, 300);
  assert.deepEqual([state.seen[0], state.seen.at(-1), state.lastTime], ['om_1', 'om_new', 50]);
  state = remember(state, { messageId: 'om_new', createTime: 90 });
  assert.equal(state.seen.filter(id => id === 'om_new').length, 1);
  assert.equal(state.lastTime, 90);
});

test('能不能连飞书：正式凭证只给正式 .local；另一份活着的服务拿着锁就不连', () => {
  const base = { fromEnv: false, localIsDefault: true, lockPid: 0, ownPid: 10, lockAlive: false };
  assert.equal(connectBlocker(base), null);
  assert.match(connectBlocker({ ...base, localIsDefault: false }), /临时的 \.local/);
  assert.equal(connectBlocker({ ...base, fromEnv: true, localIsDefault: false }), null);
  assert.match(connectBlocker({ ...base, lockPid: 20, lockAlive: true }), /另一份中控台服务（进程 20）/);
  assert.equal(connectBlocker({ ...base, lockPid: 20, lockAlive: false }), null);
  assert.equal(connectBlocker({ ...base, lockPid: 10, lockAlive: true }), null);
});
