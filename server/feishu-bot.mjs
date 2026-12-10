// 飞书机器人 v1（2026-11-02 决定）：在手机飞书里记灵感、看待办、收健康导出。由 Mac 主动连飞书（长连接），不用公网地址。
// · 连上以后先补拉关机期间的单聊记录（按 message_id 去重），关机时发的不会丢，只是开机后才处理、才回复。
// · 只认单聊里主人发的消息：第一个发消息的人就是主人，记在 .local/feishu.json；别人发的不理也不回。
// · 回复只带待办标题、时间和下一步；健康导出的回复只说有哪几类，不带数值。密码不经过飞书。
//   健康导出原文是用户自己从手机发来的，会留在飞书的聊天记录里（2026-11-05 决定放宽）。改待办留到 v2。
// · 快捷指令也能经自定义机器人把健康导出发进一个群（全自动，不用用户动手）：只认第一个发来有效导出的群，只认机器人发的、
//   以「中控台健康导出」开头的文字；成功了不说话，第一次连上和出问题才到单聊说一声。Mac 睡着时发的，醒来从群的历史补。
// · 卡片点击（card.action.trigger）也走这条长连接，回应放在回执的 data 里。发「卡片测试」回一张测试卡，什么都不改。
// · 二期引擎的卡片也从这个应用发（feishuChannel），不另开飞书连接（飞书会把消息分给同一应用的不同连接）；引擎的事在 autoloop.mjs。
// · App ID 和 App Secret 在钥匙串（服务名 control-center-feishu），不进日志、接口回应、Git。
// 长连接协议照飞书官方 Node SDK（larksuite/node-sdk 的 ws-client）：先 POST /callback/ws/endpoint 拿地址，
// 连上后定时发 ping；事件是数据帧，可能分片，拼齐处理完把原帧带上 {"code":200} 发回去当回执。
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { readJson, updateJson, writeAtomic, writeJson } from './lib/store.mjs';
import { releaseLock, takeLock } from './lib/lock.mjs';
import { FRAME_CONTROL, FRAME_DATA, decodeFrame, encodeFrame, headerOf } from './lib/feishu-frame.mjs';
import { HEALTH_BLANK, HEALTH_GROUP_BOUND, HELP, cardClickFromEvent, cardClickResult, clickAllowed, connectBlocker, decide, groupExportFromEvent, groupExportFromHistory, healthBadReply, healthReply, hubAnswerOf, messageFromEvent, messageFromHistory, remember, testCard, todoReply } from './lib/feishu.mjs';
import { exportedMetrics, parseHealthExport } from './lib/health.mjs';
import { absorbHealth } from './health-history.mjs';
import { privateWhy } from './lib/deepseek.mjs';

const STATE = path.join(config.localDir, 'feishu.json');
const IDEAS = path.join(config.localDir, 'ideas.json');
const LOCK = path.join(config.localDir, 'feishu.lock');
const te = new TextEncoder();
const td = new TextDecoder();

// lastFrameAt、events 用来查问题：最近一次收到飞书任何数据（含心跳回应）的时间、连上以来收到几个事件
const status = { configured: false, connected: false, connectedAt: null, lastFrameAt: null, events: 0, lastMessageAt: null, lastClickAt: null, lastHealthAt: null, bound: false, healthChat: false, error: null };
let readTodo = null, hubAnswer = null, hubSelftest = null, approvals = null, onIdea = null; // server.mjs 传进来：读当前的待办、把回答转交给引擎、发一条自检事件、批灵感和待办、记下灵感后马上分拣
let creds = null, checking = null;
let token = null, tokenUntil = 0;
let socket = null, serviceId = 0, pingMs = 120_000, lastFrameAt = 0;
let pingTimer = null, retryTimer = null, retryMs = 5_000;
const pieces = new Map(); // 分片的事件：message_id → { parts, at }
let chain = Promise.resolve(); // 消息一条一条处理，免得同时改 .local 里的文件
// 日志带时间，只记连没连上和事件类型，不记消息内容和凭证（app 启动的服务写到 ~/Library/Logs/中控台/server.log）
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

async function feishuJson(pathname, init) {
  const res = await fetch(new URL(pathname, config.feishuBase), { ...init, signal: AbortSignal.timeout(15_000) });
  return { res, data: await res.json().catch(() => ({})) };
}

async function accessToken() {
  if (token && Date.now() < tokenUntil) return token;
  const { res, data } = await feishuJson('/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: creds.appId, app_secret: creds.appSecret }),
  });
  if (data.code !== 0 || !data.tenant_access_token) throw new Error(`拿不到飞书访问令牌（${data.code ?? res.status}：${data.msg ?? ''}）`);
  token = data.tenant_access_token;
  tokenUntil = Date.now() + Math.max(60, (Number(data.expire) || 7200) - 300) * 1000;
  return token;
}

async function call(method, pathname, body) {
  const { res, data } = await feishuJson(pathname, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json; charset=utf-8' },
  });
  if (data.code !== 0) throw new Error(`飞书接口报错（${data.code ?? res.status}：${data.msg ?? ''}）`);
  return data.data ?? {};
}

/* ---------- 长连接 ---------- */
async function connect() {
  clearTimeout(retryTimer);
  try {
    const { res, data } = await feishuJson('/callback/ws/endpoint', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', locale: 'zh' },
      body: JSON.stringify({ AppID: creds.appId, AppSecret: creds.appSecret }),
    });
    if (data.code !== 0 || !data.data?.URL) {
      // 403、514：App ID、Secret 不对或没权限，重试也没用；下次有人看状态时再读一遍钥匙串
      if (data.code === 403 || data.code === 514) creds = null;
      throw new Error(`飞书不让连（${data.code ?? res.status}：${data.msg ?? ''}）`);
    }
    serviceId = Number(new URL(data.data.URL).searchParams.get('service_id')) || 0;
    pingMs = (Number(data.data.ClientConfig?.PingInterval) || 120) * 1000;
    open(data.data.URL);
  } catch (err) {
    status.error = err.message;
    log(`飞书没连上：${err.message}`);
    if (creds) retry();
  }
}

function open(url) {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  socket = ws;
  ws.addEventListener('open', () => {
    lastFrameAt = Date.now();
    retryMs = 5_000;
    Object.assign(status, { connected: true, connectedAt: new Date().toISOString(), events: 0, error: null });
    log('飞书长连接已连上');
    ping();
    catchUp().catch(err => { status.error = `补拉聊天记录没成功：${err.message}`; });
  });
  ws.addEventListener('message', ev => onFrame(new Uint8Array(ev.data)));
  ws.addEventListener('close', () => {
    if (socket !== ws) return; // 已经换成新连接了，旧的关掉不用管
    socket = null;
    status.connected = false;
    log('飞书长连接断了，稍后重连');
    clearTimeout(pingTimer);
    retry();
  });
}

// 断了就等一会儿再连：5 秒起，每次翻倍，最多 2 分钟，带一点随机免得一起涌上去
function retry() {
  clearTimeout(retryTimer);
  const wait = retryMs * (0.8 + Math.random() * 0.4);
  retryMs = Math.min(retryMs * 2, 120_000);
  retryTimer = setTimeout(connect, wait);
  retryTimer.unref();
}

function send(frame) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(encodeFrame(frame));
}

function ping() {
  clearTimeout(pingTimer);
  if (!socket) return;
  // 两轮心跳都没收到任何帧（比如 Mac 睡过一觉），当连接已经死了：扔掉重连
  if (Date.now() - lastFrameAt > pingMs * 2 + 30_000) {
    const dead = socket;
    socket = null;
    status.connected = false;
    dead.close();
    retry();
    return;
  }
  send({ service: serviceId, method: FRAME_CONTROL, headers: [{ key: 'type', value: 'ping' }] });
  pingTimer = setTimeout(ping, pingMs);
  pingTimer.unref();
}

// 大的事件会拆成几帧（sum 片，第 seq 片），收齐了按顺序拼起来；半截的放 30 秒就扔
function merge(frame) {
  const sum = Number(headerOf(frame, 'sum') || 1), seq = Number(headerOf(frame, 'seq') || 0);
  if (!Number.isInteger(sum) || sum < 1 || !Number.isInteger(seq) || seq < 0 || seq >= sum) return null;
  if (sum === 1) return frame.payload;
  const id = headerOf(frame, 'message_id') || '', now = Date.now();
  for (const [k, v] of pieces) if (now - v.at > 30_000) pieces.delete(k);
  const entry = pieces.get(id) ?? { parts: Array.from({ length: sum }), at: now };
  if (entry.parts.length !== sum) return null;
  entry.parts[seq] = frame.payload;
  pieces.set(id, entry);
  if (!entry.parts.every(Boolean)) return null;
  pieces.delete(id);
  return Buffer.concat(entry.parts);
}

function onFrame(buf) {
  lastFrameAt = Date.now();
  status.lastFrameAt = new Date(lastFrameAt).toISOString();
  let frame;
  try {
    frame = decodeFrame(buf);
  } catch {
    return;
  }
  const type = headerOf(frame, 'type');
  if (frame.method === FRAME_CONTROL) {
    if (type === 'pong' && frame.payload.length) {
      try {
        const c = JSON.parse(td.decode(frame.payload));
        if (c.PingInterval > 0) pingMs = c.PingInterval * 1000;
      } catch { /* 看不懂的 pong 不管 */ }
    }
    return;
  }
  if (frame.method !== FRAME_DATA) return;
  if (type !== 'event') {
    log(`飞书数据帧：类型 ${type}，没处理`); // 官方 SDK 也只处理 event；留这一行，万一飞书换了帧类型能查出来
    return;
  }
  const whole = merge(frame);
  if (!whole) return;
  let event = null;
  try {
    event = JSON.parse(td.decode(whole));
  } catch { /* 坏的事件也回执，免得飞书一直重推 */ }
  status.events += 1;
  log(`飞书事件：${event?.header?.event_type ?? '看不懂'}`); // 只记类型，不记内容
  const click = cardClickFromEvent(event);
  if (click) {
    status.lastClickAt = new Date().toISOString();
    onCardClick(click).then(result => ack(frame, 200, result), () => ack(frame, 500));
    return;
  }
  const msg = messageFromEvent(event), groupExport = msg ? null : groupExportFromEvent(event);
  (msg ? handle(msg, true) : groupExport ? handleGroupExport(groupExport) : Promise.resolve()).then(() => 200, () => 500).then(code => ack(frame, code));
}

// 飞书要 3 秒内回应：这里只读一个小文件，转交回答也只是问一下本机的引擎
async function onCardClick(click) {
  const state = await readJson(STATE, {});
  if (clickAllowed(click, state)) {
    const answer = hubAnswerOf(click);
    if (answer && hubAnswer) return hubAnswer(click, answer);
    const result = await approvals?.click(click);
    if (result) return result;
  }
  return cardClickResult(click, state);
}

// 回执：把原帧带回去。卡片点击的回应放在 data 里，是 base64 的 JSON（照官方 Node SDK 的 ws-client）
function ack(frame, code, result) {
  const body = result ? { code, data: Buffer.from(JSON.stringify(result)).toString('base64') } : { code };
  send({ ...frame, headers: [...frame.headers, { key: 'biz_rt', value: '0' }], payload: te.encode(JSON.stringify(body)) });
}

/* ---------- 处理消息 ---------- */
// 存灵感按 message_id 去重：补拉和长连接推来同一条也只存一次
function addIdea(text, msg) {
  return updateJson(IDEAS, [], ideas => {
    if (ideas.some(i => i.feishuMessageId === msg.messageId)) return undefined;
    const createdAt = new Date(msg.createTime > 0 ? msg.createTime : Date.now()).toISOString();
    return [{ id: randomUUID(), text, createdAt, receivedAt: new Date().toISOString(), source: 'feishu', status: 'pending', feishuMessageId: msg.messageId }, ...ideas];
  });
}

// 健康导出先解析再存：粘贴被截断、或者这次什么都没读到，都不能把上一份好数据冲掉。回复算好放在 action.reply，存下了 action.saved 为真。
// 先并进历史；补拉时可能先收到新的再收到旧的，旧的只补空缺，health.txt 还是最新那份
async function saveHealth(action) {
  let parsed;
  try {
    parsed = parseHealthExport(action.text);
  } catch (err) {
    action.reply = healthBadReply(err.message);
    return;
  }
  if (!exportedMetrics(parsed).length) {
    action.reply = HEALTH_BLANK;
    return;
  }
  const merged = await absorbHealth(parsed);
  if (merged.exportedAt === parsed.exportedAt) await writeAtomic(path.join(config.appleDir, 'health.txt'), action.text, { mode: 0o600 });
  action.saved = true;
  action.reply = healthReply(parsed);
}

async function replyText(action, msg) {
  if (action.kind === 'idea' && action.blocked) return `没记下：这条${action.blocked}。中控台不存这类内容，也不交给 AI；去掉之后再发一次。`;
  if (action.kind === 'idea') {
    const n = (await readJson(IDEAS, [])).length;
    return `记下了，已放进中控台的灵感收件箱（现在 ${n} 条）。DeepSeek 会自动分拣，拿不准的发卡片问你。`;
  }
  if (action.kind === 'health') return action.reply;
  if (action.kind === 'ideas') return approvals ? approvals.listIdeas() : '回到 Mac 上的中控台看。';
  if (action.kind === 'todo') {
    if (!readTodo) return '中控台还没准备好，过一会儿再发「待办」。';
    const view = await readTodo();
    return view.ok ? todoReply(view.items, view.now, view.ideas) : '读不到 TODO.md，回到 Mac 上看看中控台。';
  }
  if (action.kind === 'hubtest') return hubSelftest ? hubSelftest(msg.messageId) : '引擎还没装。';
  if (action.kind === 'help') return HELP;
  if (action.kind === 'unsupported') return '现在只认文字。图片、语音、文件以后再说。';
  return null; // 别人发的、看不懂的：不回
}

// 回一条消息：默认是文字；回卡片时 msgType 传 interactive，content 传卡片
function reply(messageId, content, msgType = 'text') {
  call('POST', `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    msg_type: msgType, content: JSON.stringify(msgType === 'text' ? { text: content } : content), uuid: `cc-${messageId}`.slice(0, 50),
  }).catch(err => { status.error = `回复没发出去：${err.message}`; });
}

// 先存灵感，再记「处理过了」，最后回复；第一个发消息的人成为主人
function handle(msg, live) {
  const run = chain.then(async () => {
    let state = await readJson(STATE, {});
    if ((state.seen ?? []).includes(msg.messageId)) return;
    if (!state.owner && live && msg.openId) state = { ...state, owner: msg.openId };
    const action = decide(msg, state.owner);
    if (action.kind === 'idea') {
      // 像是有身份证号、病历编号、钥匙这类敏感内容的不存、不交给 AI，回一句请用户改了再发
      action.blocked = privateWhy(action.text);
      if (!action.blocked) {
        await addIdea(action.text, msg);
        onIdea?.();
      }
    }
    if (action.kind === 'health') await saveHealth(action);
    if (msg.openId === state.owner && msg.chatId) state = { ...state, chatId: msg.chatId };
    // 陌生人的消息不记：不然会挤掉「处理过的消息」名单，还会把补拉的时间往后推
    if (action.kind === 'stranger') return;
    await writeJson(STATE, remember(state, msg), { mode: 0o600 });
    status.bound = Boolean(state.owner);
    if (action.kind === 'ignore') return;
    status.lastMessageAt = new Date().toISOString();
    if (action.kind === 'cardtest') return reply(msg.messageId, testCard(), 'interactive');
    // 「待办」回卡片；卡片发不出去就退回文字，不能让用户等不到回复
    if (action.kind === 'todo' && approvals && await approvals.sendTodo(msg.messageId).catch(err => { status.error = `待办卡片没发出去：${err.message}`; return false; })) return;
    const text = await replyText(action, msg);
    if (text) reply(msg.messageId, text);
  });
  chain = run.catch(err => { status.error = `处理飞书消息出错：${err.message}`; });
  return run;
}

// 主动到和主人的单聊说一句。uuid 让飞书去重：同一条导出处理两次也只说一次
async function tell(text, key) {
  const { chatId } = await readJson(STATE, {});
  if (!chatId) return;
  await call('POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', {
    receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }), uuid: `cc-h-${key}`.slice(0, 50),
  }).catch(err => { status.error = `单聊提醒没发出去：${err.message}`; });
}

// 群里来的健康导出。第一份有效的导出记住这个群，以后别的群发的不认；群里不说话，别人（比如以后加进群的人）看不到回复
function handleGroupExport(g) {
  const run = chain.then(async () => {
    const state = await readJson(STATE, {});
    if ((state.seen ?? []).includes(g.messageId)) return;
    if (state.healthChat && state.healthChat !== g.chatId) return;
    const action = { text: g.text };
    await saveHealth(action);
    const first = action.saved && !state.healthChat;
    await writeJson(STATE, { ...remember(state, g, 'healthLastTime'), ...(first ? { healthChat: g.chatId } : {}) }, { mode: 0o600 });
    if (action.saved) {
      status.lastHealthAt = new Date().toISOString();
      status.healthChat = true;
    }
    if (first) await tell(`${HEALTH_GROUP_BOUND}\n${action.reply}`, g.messageId);
    else if (!action.saved) await tell(action.reply, g.messageId);
  });
  chain = run.catch(err => { status.error = `处理健康导出出错：${err.message}`; });
  return run;
}

// Mac 关机一周以上也补得回来（11-17 从 7 天、10 页放宽）
const BACKFILL_DAYS = 30, BACKFILL_PAGES = 40;

// 从 since 往后（最多往前 30 天、40 页）一条条看一个会话的历史消息
async function pullHistory(chatId, since, onItem) {
  const from = Math.max(since || 0, Date.now() - BACKFILL_DAYS * 86_400_000);
  let pageToken = '';
  for (let page = 0; page < BACKFILL_PAGES; page++) {
    const q = new URLSearchParams({
      container_id_type: 'chat', container_id: chatId, start_time: String(Math.floor(from / 1000) - 60),
      sort_type: 'ByCreateTimeAsc', page_size: '50',
    });
    if (pageToken) q.set('page_token', pageToken);
    const data = await call('GET', `/open-apis/im/v1/messages?${q}`);
    for (const item of data.items ?? []) await onItem(item);
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }
}

// 改 feishu.json 里的几个字段（和处理消息排同一队，谁也不盖谁）；值是 null 就删掉
function patchState(patch) {
  const run = chain.then(async () => {
    const state = await readJson(STATE, {});
    for (const [k, v] of Object.entries(patch)) if (v === null) delete state[k]; else state[k] = v;
    await writeJson(STATE, state, { mode: 0o600 });
  });
  chain = run.catch(() => {});
  return run;
}

// 补拉一个会话：从上次处理到的时间往后。补的时候一条一条往前推「补到哪了」（mark）：某一条没处理成、或者中途断了线，
// 就停在那一条，下次从那里接着补；不跳过它去处理后面的（不然水位推过去，这一条就再也补不回来了）。
// 补拉期间实时来的消息会把 clock 往后推，所以下次从 clock 和 mark 里早的那个开始；已经处理过的靠 seen 去重
async function catchUpChat(chatId, clock, mark, take) {
  const state = await readJson(STATE, {});
  const from = Math.min(...[state[clock], state[mark]].map(Number).filter(n => Number.isFinite(n) && n > 0), Infinity);
  const start = from === Infinity ? 0 : from;
  await patchState({ [mark]: start || null });
  let reached = start;
  await pullHistory(chatId, start, async item => {
    await take(item); // 没处理成就抛出来，停在这里
    reached = Math.max(reached, Number(item.create_time) || 0);
    await patchState({ [mark]: reached || null });
  });
  await patchState({ [mark]: null });
}

// 连上以后补拉：主人在单聊里发的、快捷指令发进群的，从上次处理到的时间往后，还没处理过的补上
async function catchUp() {
  const state = await readJson(STATE, {});
  if (state.chatId && state.owner) {
    await catchUpChat(state.chatId, 'lastTime', 'catchUpFrom', async item => {
      const msg = messageFromHistory(item, state.chatId);
      if (msg) await handle(msg, false);
    });
  }
  if (state.healthChat) {
    await catchUpChat(state.healthChat, 'healthLastTime', 'healthCatchUpFrom', async item => {
      const g = groupExportFromHistory(item, state.healthChat);
      if (g) await handleGroupExport(g);
    });
  }
}

/* ---------- 对外 ---------- */
// 钥匙串里有 App ID 和 Secret 才连；还没有就等状态接口来问时再看一眼（页面每分钟问一次）
async function ensureStarted() {
  if (creds || !config.feishu) return;
  checking ??= config.readFeishuCreds().finally(() => { checking = null; });
  const found = await checking;
  status.configured = Boolean(found);
  if (!found || creds) return;
  const blocked = connectBlocker({
    fromEnv: found.fromEnv, localIsDefault: config.localIsDefault, lockPid: 0, ownPid: process.pid, lockAlive: false,
  });
  if (blocked) {
    status.error = blocked;
    return;
  }
  await mkdir(config.localDir, { recursive: true });
  const lock = await takeLock(LOCK, process.pid, alive);
  if (!lock.ok) {
    status.error = lock.holder ? `另一份中控台服务（进程 ${lock.holder}）已经连着飞书，这份不连` : '飞书锁被另一份服务抢先拿走了，这份不连';
    return;
  }
  creds = found;
  token = null;
  const known = await readJson(STATE, {});
  status.bound = Boolean(known.owner);
  status.healthChat = Boolean(known.healthChat);
  connect();
}

// 同一个 .local 只让一份服务连飞书：锁文件记着进程号。进程还活着就不连；它死了（比如被强制退出）就接手。
// 进程号会被系统重新分配（比如强制退出后又重启了 Mac）：这个号上活着的不是中控台服务，也当旧锁
// 正常退出时把锁删掉（还是自己的才删）
function alive(pid) {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code !== 'EPERM') return false;
  }
  return new Promise(resolve => {
    execFile('/bin/ps', ['-p', String(pid), '-o', 'command='], { timeout: 2000 }, (err, out) => {
      if (err) return resolve(err.code !== 1); // 1：没有这个进程；别的错误看不了，当它还活着（宁可这份不连）
      resolve(/server\.mjs/.test(String(out)));
    });
  });
}
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, async () => {
    if (creds) await releaseLock(LOCK, process.pid).catch(() => {});
    process.exit(0);
  });
}

// 给引擎通道用：往和主人的单聊发卡片、改已经发出去的卡片。uuid 让飞书去重：报告丢了重发，也不会多一条
export const feishuChannel = {
  async ready() {
    return Boolean(creds && status.connected && (await readJson(STATE, {})).chatId);
  },
  async pushCard(card, uuid) {
    const { chatId } = await readJson(STATE, {});
    const data = await call('POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', {
      receive_id: chatId, msg_type: 'interactive', content: JSON.stringify(card), uuid: uuid.slice(0, 50),
    });
    return data.message_id;
  },
  async pushText(text, uuid) {
    const { chatId } = await readJson(STATE, {});
    const data = await call('POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', {
      receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }), uuid: uuid.slice(0, 50),
    });
    return data.message_id;
  },
  updateCard: (messageId, card) => call('PATCH', `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, { content: JSON.stringify(card) }),
};

export function startFeishuBot(opts) {
  readTodo = opts.readTodo;
  hubAnswer = opts.hubAnswer ?? null;
  hubSelftest = opts.hubSelftest ?? null;
  approvals = opts.approvals ?? null;
  onIdea = opts.onIdea ?? null;
  ensureStarted().catch(err => { status.error = err.message; });
}

export async function feishuStatus() {
  await ensureStarted().catch(err => { status.error = err.message; });
  return { ...status };
}
