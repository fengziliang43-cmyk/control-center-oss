// 本机页（二期第 6 件，方案见 docs/本机页方案-2026-11-14.md）：GET /api/local。
// 只读：引擎的 /v1/state；回应里不带卡片正文、命令、钥匙、路径。
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { hubState } from './autoloop.mjs';
import { buildLocalView, coveredFrom, scheduleFrom } from './lib/local.mjs';

// 引擎一页 60 轮（现在大约一天）。最多再往前翻 9 页：补齐定时规则要看的那几天（每周整理看近 8 天）
const MAX_PAGES = 10;

// 只读规则名和 cron 表达式，别的字段（如飞书主人编号）一律不往外拿
export async function readSchedules(file) {
  try {
    const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    const data = JSON.parse(text);
    const schedules = (Array.isArray(data?.rules) ? data.rules : [])
      .filter(r => typeof r?.name === 'string' && typeof r?.when?.cron === 'string')
      .map(r => ({ name: r.name, cron: r.when.cron }));
    return { schedules, since: Number.isFinite(info.mtimeMs) ? info.mtimeMs : null };
  } catch {
    return { schedules: [], since: null };
  }
}

export async function localStatus(now = Date.now()) {
  const rulesFile = !config.autoloopHomeIsDefault || config.localIsDefault
    ? path.join(config.autoloopHome, 'rules.json')
    : null;
  const [hub, sched] = await Promise.all([
    hubState(),
    rulesFile ? readSchedules(rulesFile) : { schedules: [], since: null },
  ]);
  const runs = hub.status === 'ok' ? [...(hub.state.runs ?? [])] : [];
  let coverFrom = null;
  if (hub.status === 'ok') {
    const from = scheduleFrom(sched.schedules, sched.since, now);
    let page = hub.state;
    const wantOlder = () => from !== null && coveredFrom(runs, page.nextBefore) > from;
    for (let n = 1; n < MAX_PAGES && page.hasMore && page.nextBefore != null && wantOlder(); n++) {
      const more = await hubState({ before: page.nextBefore });
      if (more.status !== 'ok') break;
      runs.push(...(more.state.runs ?? []));
      page = more.state;
    }
    // 没翻到底（翻够了、翻满了或后面的读不到）：比手里最早一轮还早的定时落点不判断
    if (page.hasMore && page.nextBefore != null) coverFrom = coveredFrom(runs, page.nextBefore);
  }
  return buildLocalView({
    hub: { status: hub.status, state: hub.state ?? null, error: hub.error ?? null, runs },
    schedules: sched.schedules, since: sched.since, coverFrom, now,
  });
}

export async function handleLocal(req, res, p, { send }) {
  if (p !== '/api/local') return false;
  if (req.method !== 'GET') {
    send(res, 405, { error: 'method not allowed' });
    return true;
  }
  send(res, 200, await localStatus());
  return true;
}
