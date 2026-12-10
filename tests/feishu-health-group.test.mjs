// 快捷指令经飞书自定义机器人把健康导出发进群，Mac 自动收：假飞书 + 真服务。
// 重点：成功了不说话，只有第一次连上和出问题才到单聊说一声；别的群、人在群里说的话都不理；Mac 睡着时发的醒来能补上。
// 全是假数据，不碰钥匙串和真飞书。端口 14891。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeFeishu } from './fixtures/fake-feishu.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14891;
const base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'control-center-health-group-'));
const LOCAL = path.join(dir, '.local');
const APP = { id: 'cli_test_app', secret: 'test-secret-value' };
const OWNER = 'ou_owner', CHAT = 'oc_chat', GROUP = 'oc_group', OTHER = 'oc_other_group';
const HEALTH_FILE = path.join(dir, 'apple', 'health.txt');
const HISTORY_FILE = path.join(dir, 'apple', 'health-history.json');
const STATE_FILE = path.join(LOCAL, 'feishu.json');

const exportOn = (day, steps) => [
  '中控台健康导出 v2',
  '导出于', `${day}T08:15:00+08:00`,
  '步数日期', day,
  '步数', String(steps),
  '完',
].join('\n');

const groupHistory = { [GROUP]: [] };
const feishu = createFakeFeishu({ app: APP, owner: OWNER, chat: CHAT, groupHistory });
const { replies, pushed, historyQueries, groupEvent, event, push, acksFor } = feishu;
let server;
const serverLogs = [];
function collectLogs(child) {
  const push = chunk => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim()) {
        serverLogs.push(line);
        if (serverLogs.length > 30) serverLogs.shift();
      }
    }
  };
  child.stdout?.on('data', push);
  child.stderr?.on('data', push);
  child.on('exit', (code, sig) => serverLogs.push(`exited code=${code} sig=${sig}`));
  return child;
}

const pause = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(check, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await check();
    if (v) return v;
    await pause(40);
  }
  const tail = serverLogs.length ? `\n子进程日志：\n${serverLogs.join('\n')}` : '';
  throw new Error(`等不到：${what}${tail}`);
}
const state = () => JSON.parse(readFileSync(STATE_FILE, 'utf8'));
const seen = id => () => (state().seen ?? []).includes(id);
const health = () => readFileSync(HEALTH_FILE, 'utf8');
const pushedTexts = () => pushed.map(p => p.card?.text ?? '');
const ideas = () => (existsSync(path.join(LOCAL, 'ideas.json')) ? JSON.parse(readFileSync(path.join(LOCAL, 'ideas.json'), 'utf8')) : []);
const overview = async () => (await fetch(`${base}/api/overview`)).json();

before(async () => {
  await feishu.listen();
  mkdirSync(LOCAL, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ owner: OWNER, chatId: CHAT, lastTime: Date.now() - 3_600_000, seen: [] }));
  copyFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), path.join(dir, 'TODO.md'));
  server = collectLogs(spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env, CC_PORT: String(PORT), CC_LOCAL: LOCAL, CC_TODO: path.join(dir, 'TODO.md'), CC_VAULT: dir, CC_DEEPSEEK_KEY: '',
      CC_APPLE: path.join(dir, 'apple'), CC_AUTOLOOP: '0', CC_AUTO_SORT: '0',
      CC_FEISHU_BASE: feishu.url, CC_FEISHU_APP_ID: APP.id, CC_FEISHU_APP_SECRET: APP.secret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }));
  await waitFor(() => feishu.connected, '中控台连上假飞书的长连接');
});

after(() => {
  server?.kill();
  feishu.close();
  rmSync(dir, { recursive: true, force: true });
});

test('第一份导出：存下来（只有自己能读）、记住这个群、到单聊说一声连上了；群里不说话，不进灵感', async () => {
  const id = push(groupEvent('om_g1', { text: exportOn('2026-11-02', 8000), chatId: GROUP }));
  await waitFor(() => acksFor(id).length, '回执');
  await waitFor(() => pushed.length, '单聊里的那句话');
  assert.equal(health(), exportOn('2026-11-02', 8000));
  assert.equal(statSync(HEALTH_FILE).mode & 0o777, 0o600);
  assert.equal(statSync(HISTORY_FILE).mode & 0o777, 0o600);
  assert.equal(state().healthChat, GROUP);
  assert.equal(pushed[0].receiveId, CHAT, '说在和主人的单聊里，不在群里');
  assert.match(pushed[0].card.text, /连上了/);
  assert.match(pushed[0].card.text, /步数/);
  assert.ok(!/8000|8,000/.test(pushed[0].card.text), '不带数值');
  assert.equal(replies.length, 0);
  assert.equal(ideas().length, 0);
});

test('以后每天的导出：不说话；和前一份并起来；同一条推两次只算一次；不动单聊补拉的进度', async () => {
  const lastTime = state().lastTime;
  const n = pushed.length;
  push(groupEvent('om_g2', { text: exportOn('2026-11-03', 9000), chatId: GROUP }));
  await waitFor(seen('om_g2'), '第二份处理完');
  assert.equal(health(), exportOn('2026-11-03', 9000));
  push(groupEvent('om_g2', { text: exportOn('2026-11-03', 9000), chatId: GROUP }));
  await pause(200);
  assert.equal(pushed.length, n, '成功了不说话');
  assert.equal(replies.length, 0);
  const days = JSON.parse(readFileSync(HISTORY_FILE, 'utf8')).steps;
  assert.deepEqual(days.map(d => [d.date, d.steps]), [['2026-11-02', 8000], ['2026-11-03', 9000]]);
  const h = (await overview()).apple.health;
  assert.equal(h.status, 'ok');
  assert.equal(h.trends.steps.filter(d => d.value !== null).length, 1, '页面上能看到前一天的数（导出当天的不算进趋势）');
  assert.equal(state().lastTime, lastTime, '群里的消息不算单聊的进度，不然关机时在单聊发的灵感会漏');
  assert.ok(state().healthLastTime > 0);
});

test('晚到的旧导出：只补空缺，health.txt 还是最新那份', async () => {
  push(groupEvent('om_g_late', { text: exportOn('2026-11-01', 7000), chatId: GROUP }));
  await waitFor(seen('om_g_late'), '旧导出处理完');
  assert.equal(health(), exportOn('2026-11-03', 9000));
  const days = JSON.parse(readFileSync(HISTORY_FILE, 'utf8')).steps;
  assert.deepEqual(days.map(d => d.date), ['2026-11-01', '2026-11-02', '2026-11-03']);
});

test('出问题到单聊说清楚，不存：格式不对、什么都没读到', async () => {
  const n = pushed.length;
  push(groupEvent('om_g_bad', { text: exportOn('2026-11-04', 1).replace('\n完', ''), chatId: GROUP }));
  await waitFor(() => pushed.length === n + 1, '格式不对的提示');
  assert.match(pushed.at(-1).card.text, /格式不对.*没有存/s);
  assert.equal(pushed.at(-1).receiveId, CHAT);
  push(groupEvent('om_g_blank', { text: '中控台健康导出 v2\n导出于\n2026-11-04T08:15:00+08:00\n步数日期\n步数\n完', chatId: GROUP }));
  await waitFor(() => pushed.length === n + 2, '什么都没读到的提示');
  assert.match(pushed.at(-1).card.text, /什么都没读到.*没有存/s);
  assert.equal(health(), exportOn('2026-11-03', 9000));
  assert.equal(replies.length, 0);
});

test('不理：别的群发的导出、人在群里说的话、机器人说的别的话；都不进灵感，也不回', async () => {
  const n = pushed.length, before = health();
  const ids = [
    push(groupEvent('om_other', { text: exportOn('2026-11-09', 1), chatId: OTHER })),
    push(groupEvent('om_human', { text: exportOn('2026-11-09', 2), chatId: GROUP, senderType: 'user' })),
    push(groupEvent('om_chat', { text: '今天天气不错', chatId: GROUP })),
    push(groupEvent('om_image', { chatId: GROUP, type: 'image', content: JSON.stringify({ image_key: 'img_1' }) })),
  ];
  for (const id of ids) await waitFor(() => acksFor(id).length, '回执');
  await pause(200);
  assert.equal(health(), before);
  assert.equal(pushed.length, n);
  assert.equal(replies.length, 0);
  assert.equal(ideas().length, 0);
  assert.ok(!seen('om_other')() && !seen('om_human')());
});

test('单聊照旧：手动贴导出也并进历史；灵感照常记', async () => {
  push(event('om_p2p_health', { text: exportOn('2026-11-04', 4000) }));
  await waitFor(() => replies.some(r => r.messageId === 'om_p2p_health'), '单聊的回复');
  assert.equal(health(), exportOn('2026-11-04', 4000));
  assert.equal(JSON.parse(readFileSync(HISTORY_FILE, 'utf8')).steps.at(-1).steps, 4000);
  push(event('om_p2p_idea', { text: '一个灵感' }));
  await waitFor(() => ideas().length === 1, '灵感');
});

test('Mac 睡着时发的：连上以后从群的历史补；机器人发的才算，补两次也只算一次', async () => {
  const at = String(Date.now() - 600_000);
  groupHistory[GROUP].push(
    { message_id: 'om_g_sleep', msg_type: 'text', create_time: at, sender: { id: 'cli_custom', id_type: 'app_id', sender_type: 'app' }, body: { content: JSON.stringify({ text: exportOn('2026-11-05', 5000) }) } },
    { message_id: 'om_g_human', msg_type: 'text', create_time: at, sender: { id: OWNER, id_type: 'open_id', sender_type: 'user' }, body: { content: JSON.stringify({ text: exportOn('2026-11-06', 6000) }) } },
    { message_id: 'om_g_gone', deleted: true, msg_type: 'text', create_time: at, sender: { id: 'cli_custom', id_type: 'app_id', sender_type: 'app' }, body: { content: JSON.stringify({ text: exportOn('2026-11-07', 7000) }) } },
  );
  feishu.dropConnection();
  await waitFor(seen('om_g_sleep'), '补拉到睡着时发的导出', 15_000);
  assert.ok(historyQueries.some(q => q.container_id === GROUP));
  assert.equal(health(), exportOn('2026-11-05', 5000));
  assert.ok(!seen('om_g_human')() && !seen('om_g_gone')());
  const n = pushed.length;
  feishu.dropConnection();
  await waitFor(() => historyQueries.filter(q => q.container_id === GROUP).length >= 2, '再补拉一次', 15_000);
  await pause(200);
  assert.equal(pushed.length, n);
  assert.equal(health(), exportOn('2026-11-05', 5000));
});

test('状态接口：看得到群连上了没、上次什么时候收到；不带群 ID', async () => {
  const s = await (await fetch(`${base}/api/feishu/status`)).json();
  assert.equal(s.healthChat, true);
  assert.ok(Date.parse(s.lastHealthAt) > 0);
  assert.ok(!JSON.stringify(s).includes(GROUP));
});
