// 飞书机器人：起一个假飞书（令牌、长连接地址、长连接、回复、历史消息），再起中控台服务连它，
// 走一遍补拉、记灵感、回执、去重、看待办、陌生人、只认文字、分片和状态接口。全是假数据，不碰钥匙串和真飞书。
// 引擎那几条默认用这里的假引擎（照 agent-autoloop 的 /v1 协议写）；设了 CC_TEST_AUTOLOOP_HOME 就让服务连那个目录里装好的真引擎，
// 用来核对假引擎没写错协议（手动跑，不在日常测试里，见 AGENTS.md）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRAME_CONTROL, FRAME_DATA, headerOf } from '../server/lib/feishu-frame.mjs';
import { createFakeFeishu } from './fixtures/fake-feishu.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14895; // 别和其他测试撞端口：14896–14899 已经有人用
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-feishu-'));
const LOCAL = path.join(dir, '.local');
const APP = { id: 'cli_test_app', secret: 'test-secret-value' };
const OWNER = 'ou_owner', CHAT = 'oc_chat';
const HEALTH_FILE = path.join(dir, 'apple', 'health.txt');
const HEALTH_EXPORT = [
  '中控台健康导出 v1',
  '导出于', '2026-11-02T08:15:00+08:00',
  '步数日期', '2026-11-01',
  '步数', '4820',
  '睡眠开始', '2026-11-01T23:48:00+08:00',
  '睡眠结束', '2026-11-02T06:00:00+08:00',
  '睡眠类型', '核心睡眠',
  '完',
].join('\n');
const REAL_HUB = process.env.CC_TEST_AUTOLOOP_HOME || null;
let hub, server, second;
const serverLogs = [];
function collectLogs(child, tag) {
  const push = chunk => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim()) {
        serverLogs.push(`[${tag}] ${line}`);
        if (serverLogs.length > 30) serverLogs.shift();
      }
    }
  };
  child.stdout?.on('data', push);
  child.stderr?.on('data', push);
  child.on('exit', (code, sig) => serverLogs.push(`[${tag}] exited code=${code} sig=${sig}`));
  return child;
}

// 假引擎：收事件、给卡片、收回答，状态变化照 docs/protocol.md「通道」一节
const HUB_KEYS = { channel: 'k-channel', source: 'k-source' };
const hubState = { cards: [], outbox: [], events: new Map(), answers: [], delivered: [] };
function hubOffer(card) {
  card.version += 1;
  hubState.outbox.push(structuredClone(card));
}
function fakeHub(req, res, body) {
  const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  const url = new URL(req.url, 'http://hub.test');
  const key = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (req.method === 'POST' && url.pathname === '/v1/events') {
    if (key !== HUB_KEYS.source) return json(401, { error: '钥匙不对' });
    const b = JSON.parse(body);
    if (hubState.events.has(b.id)) return json(200, { event: hubState.events.get(b.id), duplicate: true, routed: ['引擎自检'] });
    hubState.events.set(b.id, hubState.events.size + 1);
    hubOffer({ id: hubState.cards.length + 1, version: 0, ref: null, kind: 'ask', state: 'open', title: '引擎自检：点一个', text: '假引擎的卡片', options: ['正常', '不对劲'], recommend: 0, choice: null, answer: null, by: null, result: null, link: null });
    hubState.cards.push(hubState.outbox.at(-1));
    return json(200, { event: hubState.events.get(b.id), duplicate: false, routed: ['引擎自检'] });
  }
  if (key !== HUB_KEYS.channel) return json(401, { error: '钥匙不对' });
  if (req.method === 'GET' && url.pathname === '/v1/cards/next') {
    if (hubState.down) return json(500, { error: '假引擎断了' });
    const started = Date.now();
    const poll = () => {
      if (hubState.outbox.length) return json(200, { card: hubState.outbox.shift() });
      if (Date.now() - started > 300 || res.destroyed) return json(200, { card: null });
      setTimeout(poll, 20);
    };
    return poll();
  }
  const m = url.pathname.match(/^\/v1\/cards\/(\d+)\/(delivered|failed|answer)$/);
  const card = m && hubState.cards.find(c => c.id === Number(m[1]));
  if (!card) return json(404, { error: '没有这张卡片' });
  const b = JSON.parse(body);
  if (m[2] === 'delivered') { card.ref = b.ref; hubState.delivered.push(b); return json(200, {}); }
  if (m[2] === 'failed') return json(200, {});
  if (b.by !== OWNER) return json(401, { error: '这个人不能回答这张卡片' });
  if (b.ref !== card.ref) return json(401, { error: '不是发出去的那条消息' });
  hubState.answers.push({ id: card.id, ...b });
  if (card.state !== 'open') return json(200, { changed: false, state: card.state });
  card.state = 'decided';
  card.choice = b.choice;
  hubOffer(card);
  setTimeout(() => { card.state = 'done'; card.result = '自检通过'; hubOffer(card); }, 50);
  return json(200, { changed: true, state: 'decided' });
}

const history = [
  { message_id: 'om_offline', msg_type: 'text', create_time: String(Date.now() - 3_600_000), sender: { id: OWNER, id_type: 'open_id', sender_type: 'user' }, body: { content: JSON.stringify({ text: '关机时记的灵感' }) } },
  { message_id: 'om_bot', msg_type: 'text', create_time: String(Date.now() - 3_500_000), sender: { id: APP.id, id_type: 'app_id', sender_type: 'app' }, body: { content: JSON.stringify({ text: '机器人自己说的' }) } },
];

const feishu = createFakeFeishu({ app: APP, owner: OWNER, chat: CHAT, history });
const { replies, pushed, patches, frames, historyQueries, event, push, acksFor, ackBody } = feishu;
const clickEvent = (id, o = {}) => feishu.clickEvent({ ...o, eventId: `ev_${id}` });

const ideas = () => (existsSync(path.join(LOCAL, 'ideas.json')) ? JSON.parse(readFileSync(path.join(LOCAL, 'ideas.json'), 'utf8')) : []);
const repliesTo = id => replies.filter(r => r.messageId === id);
const pause = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(check, what, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await check();
    if (v) return v;
    await pause(50);
  }
  const tail = serverLogs.length ? `\n子进程日志：\n${serverLogs.join('\n')}` : '';
  throw new Error(`等不到：${what}${tail}`);
}

before(async () => {
  await feishu.listen();
  hub = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => fakeHub(req, res, body));
  });
  await new Promise(r => hub.listen(0, '127.0.0.1', r));

  // 之前已经和主人聊过：知道单聊在哪、上次处理到两小时前，所以连上后会补拉
  mkdirSync(LOCAL, { recursive: true });
  writeFileSync(path.join(LOCAL, 'feishu.json'), JSON.stringify({ owner: OWNER, chatId: CHAT, lastTime: Date.now() - 7_200_000, seen: [] }));
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), path.join(dir, 'TODO.md'));
  server = collectLogs(spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(PORT), CC_LOCAL: LOCAL, CC_TODO: path.join(dir, 'TODO.md'), CC_VAULT: dir, CC_DEEPSEEK_KEY: '',
      CC_APPLE: path.join(dir, 'apple'),
      CC_FEISHU_BASE: feishu.url, CC_FEISHU_APP_ID: APP.id, CC_FEISHU_APP_SECRET: APP.secret, CC_AUTO_SORT: '0',
      ...(REAL_HUB
        ? { CC_AUTOLOOP_HOME: REAL_HUB }
        : { CC_AUTOLOOP_URL: `http://127.0.0.1:${hub.address().port}`, CC_AUTOLOOP_CHANNEL_KEY: HUB_KEYS.channel, CC_AUTOLOOP_SOURCE_KEY: HUB_KEYS.source }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }), 'main');
  await waitFor(() => feishu.connected, '中控台连上假飞书的长连接');
});

after(() => {
  server?.kill();
  second?.kill();
  feishu.close();
  hub?.closeAllConnections();
  hub?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('连上就发心跳；关机时发的灵感补拉进收件箱并回复，机器人自己的话不算', async () => {
  const ping = await waitFor(() => frames.find(f => f.method === FRAME_CONTROL && headerOf(f, 'type') === 'ping'), '心跳');
  assert.equal(ping.service, 42);
  await waitFor(() => repliesTo('om_offline').length, '补拉那条的回复');
  assert.equal(historyQueries[0].container_id, CHAT);
  const offline = ideas().filter(i => i.text === '关机时记的灵感');
  assert.equal(offline.length, 1);
  assert.deepEqual([offline[0].source, offline[0].feishuMessageId], ['feishu', 'om_offline']);
  assert.ok(!ideas().some(i => i.text === '机器人自己说的'));
  assert.match(repliesTo('om_offline')[0].text, /^记下了/);
});

test('手机发一句话：记成灵感、发回执、回复；同一条推两次只记一次', async () => {
  const first = push(event('om_1', { text: '买牛奶' }));
  const ack = await waitFor(() => acksFor(first)[0], '回执');
  assert.deepEqual(JSON.parse(Buffer.from(ack.payload).toString()), { code: 200 });
  assert.equal(headerOf(ack, 'message_id'), `msg-${first}`);
  await waitFor(() => repliesTo('om_1').length, '回复');
  assert.match(repliesTo('om_1')[0].text, /记下了.*灵感收件箱/);

  const again = push(event('om_1', { text: '买牛奶' }));
  await waitFor(() => acksFor(again).length, '重复那条的回执');
  await pause(200);
  assert.equal(ideas().filter(i => i.text === '买牛奶').length, 1);
  assert.equal(repliesTo('om_1').length, 1);
});

test('发「待办」：回一张卡片，有顺手的事，不带冻结、不用盯和已勾选的', async () => {
  push(event('om_2', { text: '待办' }));
  const sent = await waitFor(() => pushed.find(p => JSON.stringify(p.card).includes('示例头像')), '待办卡片');
  const text = JSON.stringify(sent.card);
  for (const hidden of ['示例冻结一', '示例等待', '已勾选的事']) assert.ok(!text.includes(hidden), hidden);
  assert.ok(!ideas().some(i => i.text === '待办'));
});

test('别人发的不记也不回；图片提示只认文字', async () => {
  const stranger = push(event('om_3', { text: '我是别人', openId: 'ou_other' }));
  await waitFor(() => acksFor(stranger).length, '陌生人那条的回执');
  push(event('om_4', { type: 'image', content: JSON.stringify({ image_key: 'img_x' }) }));
  await waitFor(() => repliesTo('om_4').length, '图片那条的回复');
  assert.match(repliesTo('om_4')[0].text, /只认文字/);
  assert.equal(repliesTo('om_3').length, 0);
  assert.ok(!ideas().some(i => i.text === '我是别人'));
});

test('大的事件拆成两片发：收齐再处理，只回一次执', async () => {
  const id = push(event('om_5', { text: '分两段发的灵感' }), 2);
  await waitFor(() => ideas().some(i => i.text === '分两段发的灵感'), '拼起来的灵感');
  await waitFor(() => acksFor(id).length, '分片的回执');
  await pause(100);
  assert.equal(acksFor(id).length, 1);
});

test('手机发送健康导出文本：存进 health.txt（只有自己能读写），回复已同步，不作为灵感，回复里没有数值', async () => {
  push(event('om_health_1', { text: HEALTH_EXPORT }));
  await waitFor(() => repliesTo('om_health_1').length, '健康回复');
  const { text } = repliesTo('om_health_1')[0];
  assert.match(text, /身体数据已同步/);
  assert.ok(!text.includes('4820'));
  assert.equal(ideas().some(i => i.text.includes('中控台健康导出')), false);
  assert.equal(readFileSync(HEALTH_FILE, 'utf8'), HEALTH_EXPORT);
  assert.equal(statSync(HEALTH_FILE).mode & 0o777, 0o600);
});

test('健康导出格式不对，或者一项数据都没有：不存，不覆盖上一份好数据，也不进灵感，回复说清楚', async () => {
  const cut = HEALTH_EXPORT.replace(/\n完$/, ''); // 粘贴时被截断
  push(event('om_health_cut', { text: cut }));
  await waitFor(() => repliesTo('om_health_cut').length, '截断那条的回复');
  assert.match(repliesTo('om_health_cut')[0].text, /格式不对.*没有存/s);

  const blank = ['中控台健康导出 v2', '导出于', '2026-11-02T09:00:00+08:00', '步数日期', '步数', '睡眠开始', '睡眠结束', '完'].join('\n');
  push(event('om_health_blank', { text: blank }));
  await waitFor(() => repliesTo('om_health_blank').length, '空导出那条的回复');
  assert.match(repliesTo('om_health_blank')[0].text, /什么都没读到.*没有存/s);

  assert.equal(readFileSync(HEALTH_FILE, 'utf8'), HEALTH_EXPORT);
  assert.equal(ideas().some(i => i.text.includes('中控台健康导出')), false);
});

test('发「卡片测试」：回一张带按钮的卡片，不当灵感；主人一点：回执里带提示和改好的卡片', async () => {
  push(event('om_card_test', { text: '卡片测试' }));
  const [r] = await waitFor(() => repliesTo('om_card_test').length && repliesTo('om_card_test'), '测试卡片');
  assert.equal(r.msgType, 'interactive');
  assert.equal(r.content.schema, '2.0');
  assert.ok(!ideas().some(i => i.text === '卡片测试'));

  const { value } = r.content.body.elements.find(e => e.tag === 'interactive_container').behaviors[0];
  const id = push(clickEvent('click_1', { value }));
  const ack = await waitFor(() => acksFor(id)[0], '点击的回执');
  const { code, result } = ackBody(ack);
  assert.equal(code, 200);
  assert.equal(result.toast.type, 'success');
  assert.equal(result.card.type, 'raw');
  assert.ok(!result.card.data.body.elements.some(e => e.tag === 'interactive_container'), '点完按钮没了');
  assert.equal(headerOf(ack, 'message_id'), `msg-${id}`);

  // 飞书重推同一次点击：结果一样，不出错
  const again = push(clickEvent('click_1', { value }));
  const second = ackBody(await waitFor(() => acksFor(again)[0], '重推的回执'));
  assert.equal(second.result.toast.type, 'success');
  const s = await fetch(`${base}/api/feishu/status`).then(res => res.json());
  assert.ok(Date.parse(s.lastClickAt) > 0);
});

test('卡片点击：陌生人点的只回提示，不改卡片；认不出的内容提示过期；都不当成灵感', async () => {
  const value = { cc: 'test', choice: '批准' };
  const strangerId = push(clickEvent('click_2', { openId: 'ou_other', value }));
  const stranger = ackBody(await waitFor(() => acksFor(strangerId)[0], '陌生人的回执'));
  assert.equal(stranger.code, 200);
  assert.equal(stranger.result.toast.type, 'error');
  assert.equal(stranger.result.card, undefined);
  const before = ideas().length;
  const unknownId = push(clickEvent('click_3', { value: { cc: 'nope' } }));
  const unknown = ackBody(await waitFor(() => acksFor(unknownId)[0], '认不出内容的回执'));
  assert.equal(unknown.result.toast.type, 'warning');
  assert.equal(ideas().length, before);
});

test('引擎：发「引擎测试」→ 卡片发到和主人的单聊 → 陌生人点不算 → 主人一点转交回答 → 原卡片改成结果；不当灵感', async () => {
  push(event('om_hub_test', { text: '引擎测试' }));
  await waitFor(() => repliesTo('om_hub_test').length, '发给引擎的回复');
  assert.match(repliesTo('om_hub_test')[0].text, /已发给引擎/);
  assert.ok(!ideas().some(i => i.text === '引擎测试'));

  const sent = await waitFor(() => pushed.find(p => /引擎自检/.test(p.card.header.title.content)), '卡片发到飞书', 30_000);
  assert.deepEqual([sent.receiveId, sent.idType, sent.msgType], [CHAT, 'chat_id', 'interactive']);
  const { value } = sent.card.body.elements.find(e => e.tag === 'interactive_container').behaviors[0];
  assert.equal(value.cc, 'hub');

  const strangerId = push(clickEvent('hub_stranger', { openId: 'ou_other', value, messageId: sent.messageId }));
  assert.equal(ackBody(await waitFor(() => acksFor(strangerId)[0], '陌生人的回执')).result.toast.type, 'error');

  const id = push(clickEvent('hub_owner', { value, messageId: sent.messageId }));
  const answered = ackBody(await waitFor(() => acksFor(id)[0], '主人的回执', 10_000));
  assert.equal(answered.code, 200);
  assert.equal(answered.result.toast.type, 'success');

  const final = await waitFor(() => patches.find(p => p.messageId === sent.messageId && /已执行/.test(JSON.stringify(p.card))), '原卡片改成结果', 30_000);
  assert.ok(!final.card.body.elements.some(e => e.tag === 'interactive_container'), '做完了就没有按钮');

  const againId = push(clickEvent('hub_again', { value, messageId: sent.messageId }));
  assert.match(ackBody(await waitFor(() => acksFor(againId)[0], '第二次点的回执')).result.toast.content, /定过/);
  assert.equal(pushed.filter(p => /引擎自检/.test(p.card.header.title.content)).length, 1, '不多发第二张');
});

test('引擎：状态接口不带密钥和内容；通道一直在领卡片', async () => {
  const res = await fetch(`${base}/api/autoloop/status`);
  const text = await res.text();
  const s = JSON.parse(text);
  assert.deepEqual([s.enabled, s.installed, s.running], [true, true, true]);
  assert.ok(Date.parse(s.lastCardAt) > 0);
  for (const secret of [HUB_KEYS.channel, HUB_KEYS.source, '引擎自检']) assert.ok(!text.includes(secret), secret);
});

test('引擎：断一下再连回来，状态里不留旧错误', { skip: Boolean(REAL_HUB) }, async () => {
  const error = async () => (await (await fetch(`${base}/api/autoloop/status`)).json()).error;
  hubState.down = true;
  await waitFor(async () => /连不上引擎/.test((await error()) ?? ''), '状态里报连不上', 10_000);
  hubState.down = false;
  await waitFor(async () => (await error()) === null, '错误消失', 15_000);
});

test('状态接口：配好了、连上了、认了主人；回应里没有 App ID 和 Secret', async () => {
  const res = await fetch(`${base}/api/feishu/status`);
  const text = await res.text();
  const s = JSON.parse(text);
  assert.deepEqual([s.configured, s.connected, s.bound], [true, true, true]);
  assert.ok(s.events >= 6, `收到的事件数 ${s.events}`);
  assert.ok(Date.parse(s.lastFrameAt) > 0);
  for (const secret of [APP.secret, APP.id]) assert.ok(!text.includes(secret), secret);
});

test('同一个 .local 再起一份服务：看到锁就不连飞书，免得抢走消息', async () => {
  const before = feishu.upgrades;
  const SECOND = 14889;
  second = collectLogs(spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(SECOND), CC_LOCAL: LOCAL, CC_TODO: path.join(dir, 'TODO.md'), CC_VAULT: dir, CC_DEEPSEEK_KEY: '', CC_AUTO_SORT: '0',
      CC_FEISHU_BASE: feishu.url, CC_FEISHU_APP_ID: APP.id, CC_FEISHU_APP_SECRET: APP.secret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }), 'second');
  const s = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${SECOND}/api/feishu/status`).catch(() => null);
    return res?.ok ? res.json() : null;
  }, '第二份服务的状态');
  assert.equal(s.connected, false);
  assert.match(s.error, /另一份中控台服务（进程 \d+）已经连着飞书/);
  await pause(300);
  assert.equal(feishu.upgrades, before);
});

test('补拉时某一条没处理成：停在那一条，不跳过去处理后面的；下次连上从那里接着补，两条都补回来', async () => {
  const ideasFile = path.join(LOCAL, 'ideas.json');
  const saved = existsSync(ideasFile) ? readFileSync(ideasFile, 'utf8') : '[]';
  const t = Date.now() + 1000;
  history.push(
    { message_id: 'om_gap_a', msg_type: 'text', create_time: String(t), sender: { id: OWNER, id_type: 'open_id', sender_type: 'user' }, body: { content: JSON.stringify({ text: '补拉甲' }) } },
    { message_id: 'om_gap_b', msg_type: 'text', create_time: String(t + 1000), sender: { id: OWNER, id_type: 'open_id', sender_type: 'user' }, body: { content: JSON.stringify({ text: '补拉乙' }) } },
  );
  try {
    // 灵感收件箱写不进（换成一个目录）：补拉到「补拉甲」就失败
    rmSync(ideasFile, { force: true });
    mkdirSync(ideasFile);
    const queries = historyQueries.length;
    feishu.dropConnection();
    // 断开后服务过 5 秒重连，重连后补拉
    await waitFor(() => historyQueries.length > queries && JSON.parse(readFileSync(path.join(LOCAL, 'feishu.json'), 'utf8')).catchUpFrom, '补拉停下并记下补到哪', 20_000);
    const state = JSON.parse(readFileSync(path.join(LOCAL, 'feishu.json'), 'utf8'));
    assert.ok(!state.seen.includes('om_gap_b'), '没跳过甲去处理乙');
    assert.ok(state.lastTime < t, '水位没推过没处理成的那一条');
    rmSync(ideasFile, { recursive: true });
    writeFileSync(ideasFile, saved);
    feishu.dropConnection();
    await waitFor(() => ideas().some(i => i.text === '补拉乙'), '下次连上两条都补回来', 20_000);
    assert.ok(ideas().some(i => i.text === '补拉甲'));
    await waitFor(() => !JSON.parse(readFileSync(path.join(LOCAL, 'feishu.json'), 'utf8')).catchUpFrom, '补完清掉标记');
  } finally {
    history.splice(-2);
    if (!existsSync(ideasFile) || statSync(ideasFile).isDirectory()) {
      rmSync(ideasFile, { recursive: true, force: true });
      writeFileSync(ideasFile, saved);
    }
  }
});
