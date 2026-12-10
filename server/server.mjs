// 中控台本机服务：网页 + 接口。只监听本机地址。
// 改 TODO.md 先给用户看改动、他确认才写（todo-routes.mjs）；写知识库的接口还没有。见 操作边界约定。
import http from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { config } from './config.mjs';

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 24) {
  console.error(`中控台需要 Node.js 24 或更高版本（当前是 v${process.versions.node}），请升级 Node 后重试`);
  process.exit(1);
}
import { readJson, updateJson } from './lib/store.mjs';
import { nowIn } from './lib/clock.mjs';
import { parseTodo, buildView, HINT_STATUSES } from './lib/todo.mjs';
import { privateWhy } from './lib/deepseek.mjs';
import { agendaFrom } from './lib/agenda.mjs';
import { appleOverview } from './apple.mjs';
import { handleSentinel } from './sentinel-routes.mjs';
import { handleTodo } from './todo-routes.mjs';
import { handleDeepseek } from './deepseek-routes.mjs';
import { handleExplain } from './explain-routes.mjs';
import { feishuChannel, feishuStatus, startFeishuBot } from './feishu-bot.mjs';
import { autoloopStatus, hubAnswer, hubSelftest, startAutoloop } from './autoloop.mjs';
import { handleLocal } from './local-routes.mjs';
import { handleProjects } from './project-routes.mjs';
import { handleRecap } from './recap-routes.mjs';
import { handleWardrobe } from './wardrobe-routes.mjs';
import { handleWeather } from './weather-routes.mjs';
import { handleSkills } from './skills-routes.mjs';
import { approvalClick, listIdeasOnFeishu, sendIdeaCard, sendTodoCard, startApprovals } from './approvals.mjs';
import { autoStatus, dropIdea, kickAutoSort, restoreDropped, startAutoSort, undoAutoAdded } from './idea-auto.mjs';
import { hostAllowed, isLoopback } from './lib/net.mjs';
import { teeConsole } from './lib/logs.mjs';

if (config.logDir) teeConsole(config.logDir, 'server-history');

const INSTANCE = createHash('sha256').update(`${config.root}\0${config.localDir}`).digest('hex').slice(0, 12);
const IDEAS = path.join(config.localDir, 'ideas.json');
const HINTS = path.join(config.localDir, 'hints.json');
const MAX_BODY = 16 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
// 只认本机地址，防止别的网页借浏览器去打本机服务
const allowed = host => hostAllowed(host, config.port);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// 页面上只是「看」的几份小 JSON（灵感、提示、自动分拣记录）：坏了（空文件、被别的程序写坏）就先按空的显示，不让整个首页打不开。
// 要写的时候 updateJson 照旧读不懂就报错，不会拿空的把原文件盖掉
async function readForView(file, fallback) {
  try {
    return await readJson(file, fallback);
  } catch (err) {
    console.error(`${path.basename(file)} 读不懂，先按空的显示：`, err.message);
    return fallback;
  }
}

async function readTodo(now) {
  try {
    const pad2 = n => String(n).padStart(2, '0');
    const [text, info, hints, recordText] = await Promise.all([
      readFile(config.todoPath, 'utf8'),
      stat(config.todoPath),
      readForView(HINTS, {}),
      readFile(path.join(config.vaultDir, 'archive', '行动记录.md'), 'utf8').catch(() => ''),
    ]);
    const parsed = parseTodo(text);
    const items = buildView(parsed, { today: { year: now.year, month: now.month, day: now.day }, hints, timeZone: config.timeZone });
    const agenda = agendaFrom(items, now); // 用看板视图的条目：key 和待办卡片一致（同名的带行号）
    const todayPrefix = `- ${now.year}-${pad2(now.month)}-${pad2(now.day)}：`;
    const doneToday = recordText.split(/\r?\n/).filter(l => l.startsWith(todayPrefix) && l.includes('勾掉「')).length;
    return { ok: true, path: config.todoPath, mtime: info.mtime.toISOString(), items, agenda, doneToday };
  } catch (err) {
    return { ok: false, path: config.todoPath, error: { code: err.code || 'ERROR', message: err.message }, items: [], agenda: [], doneToday: 0 };
  }
}

async function overview() {
  const now = nowIn(config.timeZone);
  const [todo, ideas, apple, autoSort] = await Promise.all([
    readTodo(now), readForView(IDEAS, []), appleOverview(),
    autoStatus().catch(err => {
      console.error('自动分拣记录读不懂：', err.message);
      return { enabled: config.autoSort, since: null, recent: [] };
    }),
  ]);
  return { now, name: config.name, todo, ideas, autoSort, apple, vaultDir: config.vaultDir, demo: process.env.CC_DEMO === '1' };
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function readBody(req, max = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'bad json');
  }
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(config.webDir, rel);
  if (!file.startsWith(config.webDir + path.sep)) throw new HttpError(403, 'forbidden');
  let data;
  try {
    // web/ 里万一有指到外面的软链接，也只给 web/ 里面真有的文件
    const real = await realpath(file), webReal = await realpath(config.webDir);
    if (!real.startsWith(webReal + path.sep)) throw new HttpError(403, 'forbidden');
    data = await readFile(real);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(err.code === 'ENOENT' || err.code === 'EISDIR' ? 404 : 500, 'not found');
  }
  // 不让别的网页把中控台嵌进去（防止被套在别的页面里诱导点击）
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY',
  });
  res.end(data);
}

async function route(req, res) {
  // 只监听本机，这里再核一遍对方也是本机（万一监听地址被改了，也不把待办、灵感、健康数据交给别的机器）
  if (!isLoopback(req.socket?.remoteAddress)) throw new HttpError(403, 'only this Mac');
  if (!allowed(req.headers.host)) throw new HttpError(403, 'host not allowed');
  const { pathname: p } = new URL(req.url, `http://${req.headers.host}`);
  const write = req.method !== 'GET' && req.method !== 'HEAD';
  if (write) {
    const origin = req.headers.origin;
    if (origin && !allowed(origin.replace(/^https?:\/\//, ''))) throw new HttpError(403, 'origin not allowed');
    if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'json only');
  }

  // 启动器靠这个认出「中控台已经在跑」与是不是同一个工程实例
  if (p === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, service: 'control-center', instance: INSTANCE });
  if (p === '/api/overview' && req.method === 'GET') return send(res, 200, await overview(req));

  // 原哨塔：服务启停、存储体检、后台运行
  if (await handleSentinel(req, res, p, { send, readBody })) return;
  // 改 TODO.md：先预览，用户确认后才写
  if (await handleTodo(req, res, p, { send, readBody })) return;
  // DeepSeek 分拣灵感和月度预算
  if (await handleDeepseek(req, res, p, { send, readBody })) return;
  // DeepSeek 白话解读：健康、日程、屏幕时间的汇总数字翻译成人话
  if (await handleExplain(req, res, p, { send, readBody })) return;
  // 飞书机器人：只给状态（连没连上、有没有绑定主人），不给 App ID、Secret
  if (p === '/api/feishu/status' && req.method === 'GET') return send(res, 200, await feishuStatus());
  if (p === '/api/autoloop/status' && req.method === 'GET') return send(res, 200, autoloopStatus());
  // 本机页：引擎状态和定时规则（只读）
  if (await handleLocal(req, res, p, { send })) return;
  // Skill 合集：本机四个 Skill 文件夹的名字和简介（只读，不返回路径）
  if (await handleSkills(req, res, p, { send })) return;
  // 项目页：vault 项目卡一页看全（只读）
  if (await handleProjects(req, res, p, { send })) return;
  // 回顾页：一段时间的汇总（只读；一句话总结要花一点 DeepSeek 的钱）
  if (await handleRecap(req, res, p, { send, readBody })) return;
  // 穿搭：衣橱和今天穿什么（只在 Mac 上，照片只存本机）
  if (await handleWardrobe(req, res, p, { send, readBody })) return;
  if (await handleWeather(req, res, p, { send, readBody })) return;

  // 灵感收件箱：存在本机，记下后自动交给 DeepSeek 分拣（idea-auto.mjs）
  if (p === '/api/ideas' && req.method === 'POST') {
    const text = String((await readBody(req)).text || '').trim().slice(0, 2000);
    if (!text) throw new HttpError(400, 'empty');
    // 像是有身份证号、病历编号或钥匙的不存、不交给 DeepSeek：退回去让用户改了再记
    const blocked = privateWhy(text);
    if (blocked) throw new HttpError(422, `${blocked}。这类内容不存、也不交给 AI，去掉之后再记`);
    const idea = { id: randomUUID(), text, createdAt: new Date().toISOString(), source: 'mac', status: 'pending' };
    await updateJson(IDEAS, [], ideas => [idea, ...ideas]);
    kickAutoSort();
    return send(res, 201, idea);
  }
  // 把自动删掉的灵感放回收件箱
  const back = p.match(/^\/api\/ideas\/auto\/([\w-]{1,64})\/restore$/);
  if (back && req.method === 'POST') {
    if (!isLoopback(req.socket?.remoteAddress)) throw new HttpError(403, '只能在 Mac 上操作');
    const restored = await restoreDropped(back[1]);
    if (!restored) throw new HttpError(404, 'not found');
    return send(res, 200, restored);
  }
  // 撤回自动加进 TODO.md 收件箱的条目（不记行动记录，退回灵感收件箱）
  const undo = p.match(/^\/api\/ideas\/auto\/([\w-]{1,64})\/undo$/);
  if (undo && req.method === 'POST') {
    if (!isLoopback(req.socket?.remoteAddress)) throw new HttpError(403, '只能在 Mac 上操作');
    const restored = await undoAutoAdded(undo[1]);
    if (!restored) throw new HttpError(404, 'not found');
    return send(res, 200, restored);
  }
  const idea = p.match(/^\/api\/ideas\/([\w-]{1,64})$/);
  if (idea && req.method === 'DELETE') {
    const it = (await readJson(IDEAS, [])).find(i => i.id === idea[1]);
    if (!it) throw new HttpError(404, 'not found');
    await dropIdea(it, 'mac');
    return send(res, 200, { ok: true });
  }

  // 急不急、该谁动：只是显示提示，存在本机，不改 TODO.md
  if (p.startsWith('/api/hints/') && req.method === 'PUT') {
    const key = decodeURIComponent(p.slice('/api/hints/'.length)).slice(0, 200);
    const { status } = await readBody(req);
    if (!key || (status !== null && !HINT_STATUSES.includes(status))) throw new HttpError(400, 'bad hint');
    await updateJson(HINTS, {}, hints => {
      if (status === null) delete hints[key];
      else hints[key] = { status, at: new Date().toISOString() };
      return hints;
    });
    return send(res, 200, { ok: true });
  }

  if (p.startsWith('/api/')) throw new HttpError(404, 'not found');
  if (write) throw new HttpError(405, 'method not allowed');
  return serveStatic(res, p);
}

const handle = (req, res) => {
  route(req, res).catch(err => {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : 'server error' });
  });
};

// 给飞书用的待办：现在的时间、看板、灵感条数
async function todoForFeishu() {
  const now = nowIn(config.timeZone);
  const [todo, ideas] = await Promise.all([readTodo(now), readForView(IDEAS, [])]);
  return { ok: todo.ok, now, items: todo.items, ideas: ideas.length };
}

// 中控台只给这台 Mac 用（AGENTS.md「网络」）：监听地址改成别的就不启动
if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
  console.error(`中控台只监听本机地址，CC_HOST=${config.host} 不行，没启动`);
  process.exit(1);
}

const srv = http.createServer(handle);
srv.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${config.port} 已被占用（可能已有中控台在跑，或设 CC_PORT 换个端口），没启动`);
  } else {
    console.error('中控台启动失败：', err.message);
  }
  process.exit(1);
});
srv.listen(config.port, config.host, async () => {
  console.log(`中控台已启动：http://${config.host}:${config.port}`);
  // 飞书上批灵感和待办：先把上次处理到一半的记下来，再收点击
  await startApprovals({ channel: feishuChannel, readTodo: todoForFeishu }).catch(err => console.error('批奏折起不来：', err.message));
  // 新灵感自动分拣：记下就分，每 30 秒再看一眼兜底。飞书上记的判成「等你定」就发卡片，自动处理或失败回一句短提醒
  startAutoSort({
    onAsk: sendIdeaCard,
    onNotify: async ({ idea, kind, title, code }) => {
      if (!(await feishuChannel.ready())) return;
      const msg = kind === 'added'
        ? `已把「${title}」自动加进 TODO.md 收件箱（错的话回 Mac 可无痕撤回）。`
        : kind === 'dropped'
          ? `判断「${title}」不用做，已从灵感移除（可在 Mac 最近处理与回收站放回）。`
          : kind === 'pre-sensitive'
            ? '这条涉及敏感内容，未发给 DeepSeek，已留在 Mac 收件箱等你定。'
            : kind === 'failed'
              ? `这条自动分拣没成功（${code === 'BUDGET' ? '本月 DeepSeek 预算到上限' : code === 'TIMEOUT' ? 'DeepSeek 思考超时' : code === 'BAD_REPLY' ? 'DeepSeek 返回格式不对' : '暂不可用'}），已留在 Mac 收件箱，可回 Mac 手动处理。`
              : null;
      if (msg) await feishuChannel.pushText(msg, `auto-${kind}-${idea.id}`);
    },
  });
  // 手机入口：飞书机器人（钥匙串里有 App ID 和 Secret 才连）
  startFeishuBot({
    readTodo: todoForFeishu,
    hubAnswer,
    hubSelftest,
    approvals: { click: approvalClick, sendTodo: sendTodoCard, listIdeas: listIdeasOnFeishu },
    onIdea: kickAutoSort,
  });
  // 二期引擎：装了才起，起了就当它的飞书通道
  startAutoloop(feishuChannel);
});
