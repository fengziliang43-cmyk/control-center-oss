// 二期引擎 agent-autoloop（2026-11-05 决定路线）：调度、排队、重试、等回答都是它的事，中控台只做三件事：
// · 跟着服务起停它：装在 config.autoloopHome，不用 launchd；只停自己起的，已经有一份在跑就用那份，没了就再起。
// · 当它的飞书通道：领卡片 → 用现有的飞书应用发出去 → 报告送达；主人点了 → 转交回答。不另开飞书连接，也不装 lark-cli。
// · 发事件（现在只有「引擎测试」）。
// 只走它承诺兼容的 /v1 接口（它的 docs/protocol.md），不改它的代码。钥匙只放在 autoloopHome 里（目录 0700），不进日志、接口回应、Git、vault。
// 用临时 .local 的服务（预览、测试）不碰正式的引擎，免得和正式那份抢卡片。
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';
import { readJson } from './lib/store.mjs';
import { hubCardView } from './lib/feishu.mjs';
import { cleanAgyEnv } from './lib/agy.mjs';
import { rotate } from './lib/logs.mjs';

const HOME = config.autoloopHome;
const BIN = path.join(HOME, 'app', 'bin', 'agent-autoloop.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

const status = { enabled: config.autoloop, installed: false, running: false, lastCardAt: null, error: null };
let hub = null; // { url, channelKey, sourceKey }
let child = null, stopping = false;

async function readHub() {
  if (config.autoloopUrl) {
    return { url: config.autoloopUrl, channelKey: process.env.CC_AUTOLOOP_CHANNEL_KEY, sourceKey: process.env.CC_AUTOLOOP_SOURCE_KEY, external: true, ownerKey: process.env.CC_AUTOLOOP_OWNER_KEY || null };
  }
  if (config.autoloopHomeIsDefault && !config.localIsDefault) return null;
  if (!existsSync(BIN)) return null;
  const [own, keys] = await Promise.all([readJson(path.join(HOME, 'config.json'), null), readJson(path.join(HOME, 'control-center.json'), null)]);
  if (!own?.url || !keys?.channelKey) return null;
  return { url: own.url, channelKey: keys.channelKey, sourceKey: keys.sourceKey, external: false, ownerKey: own.owner || null };
}

async function hubCall(method, pathname, key, body, ms = 10_000) {
  const res = await fetch(hub.url + pathname, {
    method, signal: AbortSignal.timeout(ms),
    headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `引擎返回 ${res.status}`), { status: res.status });
  return data;
}

/* ---------- 起停 ---------- */
// 问它本人还在不在：比看 up.pid 可靠（进程号可能被别的程序用了）
async function hubAlive() {
  try {
    return (await fetch(`${hub.url}/healthz`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

// 不把中控台自己的环境变量（CC_ 开头，测试时有假的钥匙）传给引擎和它启动的 Agent。
// 只放过看板、笔记库、本机状态目录、时区、称呼这几项设置（都不是钥匙）：不然按 README 配了 CC_TODO / CC_VAULT，
// 网页用的是新位置，引擎定时跑的每周整理却去读写默认位置
export const HUB_PASS = ['CC_TODO', 'CC_VAULT', 'CC_LOCAL', 'CC_TZ', 'CC_NAME'];
export function hubEnv(source = process.env) {
  const env = Object.fromEntries(Object.entries(cleanAgyEnv(source)).filter(([k]) => !k.startsWith('CC_') || HUB_PASS.includes(k)));
  return { ...env, AGENT_AUTOLOOP_HOME: HOME };
}

function startHub() {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    status.error = '引擎要 Node 24 以上';
    return;
  }
  mkdirSync(path.join(HOME, 'logs'), { recursive: true });
  rotate(path.join(HOME, 'logs'), 'up', 3); // 上三次的日志留着（up.1.log 最新），出了事还能翻
  const out = openSync(path.join(HOME, 'logs', 'up.log'), 'w');
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', BIN, 'up'], { env: hubEnv(), cwd: HOME, stdio: ['ignore', out, out] });
  closeSync(out);
  status.running = true;
  child.on('error', err => { status.error = `引擎起不来：${err.message}`; });
  child.on('exit', code => {
    child = null;
    status.running = false;
    if (!stopping) log(`引擎退出了（${code}）`);
  });
}

// 自己起的还在就不用问；别人先起的（比如上次强退留下的）在跑就用它，不再起第二份；都没有就起一份。每 30 秒看一眼
async function keepHubUp() {
  if (stopping || child) return;
  status.running = await hubAlive();
  if (!status.running && !stopping && !child) startHub();
}

// 服务退出时只停自己起的那份；它启动的 Agent 是独立的进程组，引擎下次起来会接着盯
process.on('exit', () => {
  stopping = true;
  child?.kill('SIGTERM');
});

/* ---------- 飞书通道 ---------- */
async function deliver(card, feishu) {
  status.lastCardAt = new Date().toISOString();
  try {
    const view = hubCardView(card);
    let ref = card.ref;
    if (ref) {
      try {
        await feishu.updateCard(ref, view);
      } catch (err) {
        // 开着的卡片改不动就报告失败（原消息上的按钮还能点）；已经定了的宁可另发一条，也不能让它停在回答之前的样子
        if (card.state === 'open') throw err;
        log(`引擎卡片 ${card.id} 改不动，另发一条：${err.message}`);
        await feishu.pushCard(view, `hub-${card.id}-v${card.version}`);
      }
    } else {
      ref = await feishu.pushCard(view, `hub-${card.id}`); // 只用卡片编号：报告丢了重来，飞书按这个去重，不会多一条
    }
    await hubCall('POST', `/v1/cards/${card.id}/delivered`, hub.channelKey, { version: card.version, ref });
    status.error = null;
  } catch (err) {
    status.error = `卡片没发出去：${err.message}`;
    await hubCall('POST', `/v1/cards/${card.id}/failed`, hub.channelKey, { version: card.version, error: String(err.message).slice(0, 200) }).catch(() => {});
  }
}

// 飞书连上了、知道和主人的单聊在哪才领：还发不出去就让卡片留在引擎里（它说通道一直没来领不算发送失败）
async function channelLoop(feishu) {
  for (;;) {
    if (!(await feishu.ready().catch(() => false))) {
      await sleep(5000);
      continue;
    }
    let card = null;
    try {
      ({ card } = await hubCall('GET', '/v1/cards/next?wait=50', hub.channelKey, null, 70_000));
      if (status.error?.startsWith('连不上引擎')) status.error = null; // Mac 睡一下就会超时，连回来了别一直挂着旧错误
    } catch (err) {
      status.error = `连不上引擎：${err.message}`;
      await sleep(5000);
      continue;
    }
    if (card) await deliver(card, feishu);
  }
}

/* ---------- 对外 ---------- */
export async function startAutoloop(feishu) {
  if (!config.autoloop) return;
  hub = await readHub();
  if (!hub) return;
  status.installed = true;
  if (hub.external) {
    status.running = true;
  } else {
    await keepHubUp();
    setInterval(keepHubUp, 30_000).unref();
  }
  channelLoop(feishu).catch(err => { status.error = `飞书通道停了：${err.message}`; });
}

// 主人点了引擎的卡片。引擎会再核对回答的人和原消息，只算第一次
export async function hubAnswer(click, { card, choice }) {
  try {
    const r = await hubCall('POST', `/v1/cards/${card}/answer`, hub.channelKey, { choice, by: click.openId, ref: click.messageId }, 2500);
    // 通知类的卡片点完就结案（state 是 closed），后面没有什么在处理
    return { toast: r.changed ? { type: 'success', content: r.state === 'closed' ? '这张卡片关掉了' : '记下了，接着处理' } : { type: 'info', content: '这张卡片已经定过了' } };
  } catch (err) {
    return { toast: { type: 'error', content: err.status ? String(err.message).slice(0, 60) : '连不上引擎，回到 Mac 上看看中控台' } };
  }
}

// 发「引擎测试」：只发一条事件，交给安装时写好的自检规则（不调模型、不花钱、什么都不改）
export async function hubSelftest(messageId) {
  if (!hub) return '引擎还没装。';
  try {
    const r = await hubCall('POST', '/v1/events', hub.sourceKey, { id: `feishu-${messageId}`, type: 'cc.selftest', subject: '#selftest', summary: '引擎自检' });
    return r.routed?.length ? '已发给引擎，稍等会收到一张自检卡片。' : '引擎收到了，但没有规则接它。';
  } catch (err) {
    return `连不上引擎：${err.message}`;
  }
}

// 本机页用（二期第 6 件）：只读引擎的 /v1/state（它 docs/protocol.md「本人」一节）。
// 本人钥匙只在这里用来 GET，不回答、不结案、不停任务，也不进接口回应和日志。
// 演示时（用临时 .local）可以用 CC_AUTOLOOP_STATE_FIXTURE 指向一份假状态；正式运行（默认 .local）不认这个变量。
export async function hubState({ before = null } = {}) {
  const fixture = process.env.CC_AUTOLOOP_STATE_FIXTURE;
  if (fixture && !config.localIsDefault) {
    const state = await readJson(fixture, null);
    if (!state) return { status: 'down', error: '假数据读不到' };
    return { status: 'ok', state: before ? { ...state, runs: [], hasMore: false, nextBefore: null } : state };
  }
  if (!config.autoloop) return { status: 'off' };
  const h = await readHub();
  if (!h) return { status: config.autoloopHomeIsDefault && !config.localIsDefault ? 'off' : 'not-installed' };
  if (!h.ownerKey) return { status: 'down', error: '读不到引擎的本人钥匙' };
  try {
    const res = await fetch(`${h.url}/v1/state${before ? `?before=${encodeURIComponent(String(before))}` : ''}`, {
      headers: { authorization: `Bearer ${h.ownerKey}` }, signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { status: 'down', error: `引擎返回 ${res.status}` };
    return { status: 'ok', state: await res.json() };
  } catch (err) {
    return { status: 'down', error: err?.name === 'TimeoutError' ? '连不上（超时）' : '连不上' };
  }
}

// 只有状态，不带钥匙和卡片内容
export function autoloopStatus() {
  return { ...status };
}
