// Apple 数据：只读 config.appleDir 里的文件（「中控台数据助手」写的，健康导出也可能是飞书机器人存的），整理成总览要的样子，
// 并把只含汇总数字的 summary 登记给白话解读（lib/summaries.mjs）。服务自己不碰日历、提醒事项、iCloud 云盘，也不要这些权限。
// · health.txt：iPhone 快捷指令的「中控台健康导出」：助手从 iCloud 云盘原样复制过来，或飞书机器人收到后存进来
// · calendar.json：今明两天的日程和到期的提醒
// · screentime.json：近 15 天每天、每类设备、每个分类的使用秒数（助手读 knowledgeC.db，需要完全磁盘访问；不含 app 名字）
// · status.json：助手最近一次跑的时间、健康导出找没找到、屏幕使用时间读到几行（只含条数的诊断，不往外给）
// · health-history.json：每份健康导出并起来的历史（health-history.mjs 写的，服务自己的，不是助手写的）
// 回应里不带文件路径；读错了只说是哪一类出了问题。
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { absorbHealth, readHealthHistory } from './health-history.mjs';
import { healthSummary, healthView, parseHealthExport } from './lib/health.mjs';
import { calendarSummary, calendarView, parseCalendar } from './lib/calendar.mjs';
import { parseScreenTime, screentimeSummary, screentimeView } from './lib/screentime.mjs';
import { provideSummary } from './lib/summaries.mjs';

const MAX_BYTES = 4 * 1024 * 1024;

async function readSmall(name) {
  const file = path.join(config.appleDir, name);
  const info = await stat(file);
  if (info.size > MAX_BYTES) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' });
  return readFile(file, 'utf8');
}

// 助手的运行记录：没有就是助手还没跑过（或者不是从中控台.app 打开的）
async function helperStatus() {
  try {
    const s = JSON.parse(await readSmall('status.json'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
  } catch {
    return null;
  }
}

export async function readHealth(now = Date.now()) {
  const files = ['health.txt', 'health-icloud.txt'];
  const texts = [];
  let readErr = null;
  for (const name of files) {
    try {
      texts.push(await readSmall(name));
    } catch (err) {
      if (err.code !== 'ENOENT' && !readErr) readErr = err;
    }
  }
  const history = await readHealthHistory().catch(() => null);
  if (!texts.length) {
    if (history) {
      const warning = readErr ? '最新健康导出太大或暂时读不到，仍显示历史数据' : undefined;
      return { status: 'ok', ...healthView(history, now), ...(warning ? { warning } : {}) };
    }
    if (readErr) return { status: 'error', message: '读不到健康导出' };
    const s = await helperStatus();
    return { status: 'none', helperRanAt: typeof s?.generatedAt === 'string' ? s.generatedAt : null, source: typeof s?.health === 'string' ? s.health : null };
  }

  let merged = null;
  let badErr = null;
  for (const text of texts) {
    try {
      merged = await absorbHealth(parseHealthExport(text));
    } catch (err) {
      if (!badErr) badErr = err;
    }
  }
  if (merged) {
    const warning = badErr
      ? `最新一次健康导出格式不对（${badErr.code ? badErr.message : '格式不对'}），已继续显示有效历史数据`
      : undefined;
    return { status: 'ok', ...healthView(merged, now), ...(warning ? { warning } : {}) };
  }
  if (history) {
    return {
      status: 'ok',
      ...healthView(history, now),
      warning: `最新一次健康导出格式不对（${badErr?.code ? badErr.message : '格式不对'}），已回退显示历史数据`,
    };
  }
  return { status: 'bad', code: badErr?.code || 'ERROR', message: badErr?.code ? badErr.message : '健康导出的格式不对' };
}

export async function readCalendar(now = Date.now()) {
  let text;
  try {
    text = await readSmall('calendar.json');
  } catch (err) {
    return err.code === 'ENOENT' ? { status: 'none' } : { status: 'error', message: '读不到日历数据' };
  }
  try {
    return { status: 'ok', ...calendarView(parseCalendar(JSON.parse(text)), now, config.timeZone) };
  } catch (err) {
    return { status: 'bad', message: err.code === 'BAD_DATA' ? err.message : '数据助手写的日历文件格式不对' };
  }
}

export async function readScreenTime(now = Date.now()) {
  let text;
  try {
    text = await readSmall('screentime.json');
  } catch (err) {
    return err.code === 'ENOENT' ? { status: 'none' } : { status: 'error', message: '读不到屏幕使用时间数据' };
  }
  try {
    const view = screentimeView(parseScreenTime(JSON.parse(text)), now);
    // 助手没读到时 status 是 denied、missing 等：原样带上，界面按状态说清楚怎么办
    return view.status === 'ok' ? { ...view } : { status: view.status, generatedAt: view.generatedAt, ageMinutes: view.ageMinutes };
  } catch (err) {
    return { status: 'bad', message: err.code === 'BAD_DATA' ? err.message : '数据助手写的屏幕使用时间文件格式不对' };
  }
}

export async function appleOverview(now = Date.now()) {
  const [health, calendar, screentime] = await Promise.all([readHealth(now), readCalendar(now), readScreenTime(now)]);
  return { health, calendar, screentime };
}

provideSummary('health', async () => {
  const v = await readHealth();
  return v.status === 'ok' ? healthSummary(v) : null;
});
provideSummary('calendar', async () => {
  const v = await readCalendar();
  return v.status === 'ok' ? calendarSummary(v) : null;
});
provideSummary('screentime', async () => {
  const v = await readScreenTime();
  return v.status === 'ok' ? screentimeSummary(v) : null;
});
