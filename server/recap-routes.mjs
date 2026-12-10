// 回顾页：GET /api/recap?range=… 与 POST /api/recap/say。
// 只读各现有数据源；DeepSeek 总结按指纹存在 .local/deepseek-recap.json，只发汇总数字。
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { hubState } from './autoloop.mjs';
import { DeepseekError, callDeepseek } from './deepseek-call.mjs';
import { readSchedules } from './local-routes.mjs';
import { nowIn } from './lib/clock.mjs';
import { parseHealthExport } from './lib/health.mjs';
import { buildView, parseTodo } from './lib/todo.mjs';
import { coveredFrom, scheduleStats } from './lib/local.mjs';
import { isLoopback } from './lib/net.mjs';
import {
  RANGES, buildRecapMessages, doneOf, healthOf, ideasOf, parseRecapReply,
  rangeOf, recapHash, recapSummary, screenOf,
} from './lib/recap.mjs';
import { parseScreenTime } from './lib/screentime.mjs';
import { readJson, updateJson } from './lib/store.mjs';

const CACHE = path.join(config.localDir, 'deepseek-recap.json');
const MAX_PAGES = 40;
const HEALTH_TXT_LIMIT = 4 * 1024 * 1024;

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

async function safeReadJson(file, fallback) {
  try {
    return await readJson(file, fallback);
  } catch {
    return fallback;
  }
}

async function readHealthHistory() {
  try {
    const raw = JSON.parse(await readFile(path.join(config.appleDir, 'health-history.json'), 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch (err) {
    if (err.code === 'ENOENT') {
      try {
        const txtPath = path.join(config.appleDir, 'health.txt');
        const info = await stat(txtPath);
        if (info.size > HEALTH_TXT_LIMIT) return null;
        return parseHealthExport(await readFile(txtPath, 'utf8'));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function readParsedScreen() {
  try {
    const raw = JSON.parse(await readFile(path.join(config.appleDir, 'screentime.json'), 'utf8'));
    return parseScreenTime(raw);
  } catch {
    return null;
  }
}

async function readEngineRuns(from) {
  const rulesFile = !config.autoloopHomeIsDefault || config.localIsDefault
    ? path.join(config.autoloopHome, 'rules.json')
    : null;
  const [hub, sched] = await Promise.all([
    hubState(),
    rulesFile ? readSchedules(rulesFile) : { schedules: [], since: null },
  ]);
  if (hub.status !== 'ok') return { schedules: [], runs: [], since: null, coverFrom: null };

  const runs = [...(hub.state.runs ?? [])];
  let page = hub.state;
  let coverFrom = null;
  for (let n = 1; n < MAX_PAGES && page.hasMore && page.nextBefore != null; n++) {
    const min = coveredFrom(runs, page.nextBefore);
    if (Number.isFinite(min) && min <= from) break;
    const more = await hubState({ before: page.nextBefore });
    if (more.status !== 'ok') break;
    runs.push(...(more.state.runs ?? []));
    page = more.state;
  }
  if (page.hasMore && page.nextBefore != null) {
    const min = coveredFrom(runs, page.nextBefore);
    if (Number.isFinite(min)) coverFrom = min;
  }
  return { schedules: sched.schedules, runs, since: sched.since, coverFrom };
}

async function computeRecap(range, now = Date.now()) {
  const r = rangeOf(range, now);
  const [doneText, keptText, inbox, autoObj, todoText, hintsObj, healthHist, screenParsed, engine] = await Promise.all([
    readText(path.join(config.vaultDir, 'archive', '行动记录.md')),
    readText(path.join(config.vaultDir, 'archive', '灵感记录.md')),
    safeReadJson(path.join(config.localDir, 'ideas.json'), []),
    safeReadJson(path.join(config.localDir, 'idea-auto.json'), {}),
    readText(config.todoPath),
    safeReadJson(path.join(config.localDir, 'hints.json'), {}),
    readHealthHistory(),
    readParsedScreen(),
    readEngineRuns(r.from),
  ]);

  const done = doneOf(doneText, r);
  const ideas = ideasOf({ inbox, autoLog: autoObj?.log ?? [], keptText }, r);
  const clockNow = nowIn(config.timeZone, new Date(now));
  const todoItems = todoText ? buildView(parseTodo(todoText), {
    today: { year: clockNow.year, month: clockNow.month, day: clockNow.day },
    hints: hintsObj,
    timeZone: config.timeZone,
  }) : [];
  const cleanup = {
    inbox: todoItems.filter(t => t.tier === 'inbox' && t.status !== 'done').length,
    overdue: todoItems.filter(t => t.status === 'overdue').length,
    waitingIdeas: ideas.waiting,
  };
  const health = healthOf(healthHist, r);
  const screen = screenOf(screenParsed, r);
  const auto = {
    rules: scheduleStats({
      schedules: engine.schedules,
      runs: engine.runs,
      from: r.from,
      to: r.to,
      since: engine.since,
      coverFrom: engine.coverFrom,
      now,
    }),
    coverFrom: engine.coverFrom,
  };

  const view = {
    range: { range: r.range, key: r.key, label: r.label, closed: r.closed, days: r.days, from: r.from, to: r.to },
    done,
    ideas,
    cleanup,
    health,
    screen,
    auto,
  };
  const summary = recapSummary(view);
  const hash = recapHash(summary);
  return { view, summary, hash };
}

// 已过完的时段写过一次就一直复用，不因后续滚动窗口或待定灵感数变化而重复花钱；未过完的时段仍按指纹判断。
// 「这周」和「上周」、「这个月」和「上个月」同一段时间用同一个缓存键：期中写的那句只算期中的，过完以后要重写一次正式的，
// 所以只复用「写的时候这段已经过完」的（新记录带 closed；旧记录看写的时间是不是在这段结束之后）
const writtenAfterClose = (cached, range) => cached.closed === true || (cached.closed === undefined && Date.parse(cached.at) >= range.to);
const isRecapCacheHit = (cached, range, hash) => Boolean(
  cached && typeof cached.say === 'string' && (cached.hash === hash || (range.closed && writtenAfterClose(cached, range))),
);

export async function handleRecap(req, res, p, { send, readBody }) {
  if (p === '/api/recap') {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const range = url.searchParams.get('range');
    if (!range || !RANGES.includes(range)) {
      send(res, 400, { error: 'bad range' });
      return true;
    }
    const [{ view, hash }, cache, key] = await Promise.all([
      computeRecap(range),
      safeReadJson(CACHE, {}),
      config.readDeepseekKey(),
    ]);
    const cached = cache && typeof cache === 'object' ? cache[view.range.key] : null;
    const hit = isRecapCacheHit(cached, view.range, hash);
    send(res, 200, {
      ...view,
      say: hit ? cached.say : null,
      sayAt: hit ? (cached.at ?? null) : null,
      sayReady: Boolean(key),
      generatedAt: new Date().toISOString(),
    });
    return true;
  }

  if (p === '/api/recap/say') {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    if (!isLoopback(req.socket?.remoteAddress)) {
      send(res, 403, { error: '只能在 Mac 上操作' });
      return true;
    }
    const body = await readBody(req);
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    if (!keys || keys.length !== 1 || keys[0] !== 'range' || !RANGES.includes(body.range)) {
      send(res, 400, { error: '这个接口只收 range', code: 'BAD_FIELD' });
      return true;
    }

    const { view, summary, hash } = await computeRecap(body.range);
    const cache = await safeReadJson(CACHE, {});
    const cached = cache && typeof cache === 'object' ? cache[view.range.key] : null;
    if (isRecapCacheHit(cached, view.range, hash)) {
      send(res, 200, { say: cached.say, at: cached.at ?? null, cached: true });
      return true;
    }

    let reply;
    try {
      reply = await callDeepseek(buildRecapMessages(summary), { maxTokens: 2048 });
    } catch (err) {
      if (!(err instanceof DeepseekError)) throw err;
      send(res, err.status, { error: err.message, code: err.code });
      return true;
    }

    let parsed;
    try {
      parsed = parseRecapReply(reply.content);
    } catch {
      send(res, 502, { error: 'DeepSeek 这次返回的格式不对，稍后再试', code: 'BAD_REPLY' });
      return true;
    }

    const at = new Date().toISOString();
    try {
      await updateJson(CACHE, {}, all => ({ ...(all && typeof all === 'object' ? all : {}), [view.range.key]: { hash, say: parsed.say, at, closed: view.range.closed } }));
    } catch { /* 旧缓存损坏时不阻断返回 */ }
    send(res, 200, { say: parsed.say, at, cached: false, usage: reply.usage });
    return true;
  }

  return false;
}
