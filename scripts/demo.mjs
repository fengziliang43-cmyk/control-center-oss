// 用假数据起一份中控台，给预览和截图用：临时目录里放 tests/fixtures 的副本，
// 不碰真实的 vault、.local、钥匙串、飞书、引擎、DeepSeek。
// 用法：npm run demo（端口 4871，可用 CC_PORT 改）。临时目录在系统临时目录下，系统会自己清。
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeScenario } from '../tests/fixtures/local-fixture.mjs';
import { parseHealthExport } from '../server/lib/health.mjs';
import { shiftDates } from './demo-dates.mjs';

// 每周整理：最近一个周日北京 20:00 按时跑了（本机页对一天跑不到一次的规则看近 8 天）
function weeklyRun(now) {
  const bj = new Date(now + 8 * 3600_000);
  let at = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() - bj.getUTCDay(), 20) - 8 * 3600_000;
  if (at > now - 10 * 60_000) at -= 7 * 86_400_000;
  return { id: 89999, rule: '每周整理', agent: 'weekly-tidy', state: 'done', attempts: 1, createdAt: iso(at), claimedAt: iso(at + 1000), finishedAt: iso(at + 25 * 60_000), notBefore: null, summary: '做完了：发了本周整理的卡片', error: null, link: null, session: null, usage: null, stopping: false, events: [{ source: 'schedule', type: 'schedule.tick', subject: '', summary: '定时', link: '' }] };
}

function weeklyLine(now) {
  const bj = new Date(now + 8 * 3600_000);
  let at = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate() + ((7 - bj.getUTCDay()) % 7), 20) - 8 * 3600_000;
  if (at <= now) at += 7 * 86_400_000;
  return { id: 'weekly-tidy', name: '每周整理', group: '每周整理', agent: 'weekly-tidy', source: null, types: null, every: '每周日 20:00', next: iso(at), totals: {} };
}

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`演示需要 Node.js 24 或更高版本（当前是 v${process.versions.node}），请升级 Node 后重试`);
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = path.join(root, 'tests', 'fixtures');
const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-demo-'));
const vault = path.join(dir, 'vault'), apple = path.join(dir, 'apple'), local = path.join(dir, 'local');
for (const d of [path.join(vault, 'archive'), apple, local]) mkdirSync(d, { recursive: true });
const now = Date.now();
const DAY = 86_400_000;
const bjDay = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const bjTodayMs = Date.parse(`${bjDay(now)}T00:00:00+08:00`);
const sampleTodo = readFileSync(path.join(fx, 'todo-sample.md'), 'utf8');
const sampleToday = Date.parse('2026-11-02T00:00:00+08:00');
const todoDays = (bjTodayMs - sampleToday) / DAY;
const demoTodo = shiftDates(sampleTodo, todoDays).replace(/(?<![\d-])(?:10|11)-\d{2}(?![\d-])/g, md =>
  shiftDates(`2026-${md}`, todoDays).slice(5));
writeFileSync(path.join(vault, 'TODO.md'), demoTodo);
const bjDow = new Date(now + 8 * 3600_000).getUTCDay() || 7;
const thisMonMs = bjTodayMs - (bjDow - 1) * DAY;
const lastMonMs = thisMonMs - 7 * DAY;
const twDay = offset => bjDay(Math.min(bjTodayMs, thisMonMs + offset * DAY));
writeFileSync(path.join(vault, 'archive', '行动记录.md'), [
  '# 行动记录',
  '',
  `- ${twDay(2)}：在中控台勾掉「核对项目卡接口字段」。原文：补齐只读字段检查。详见 [[projects/示例项目甲]]。`,
  `- ${twDay(1)}：在中控台勾掉「整理简历示例清单」。原文：精简成 2 页展示稿。详见 [[projects/示例求职]]。`,
  `- ${twDay(1)}：在中控台勾掉「确认演示合作分工」。原文：列好交付节奏。详见 [[projects/示例项目乙]]。`,
  `- ${twDay(0)}：在中控台勾掉「续费演示手机套餐」。原文：核对每月套餐扣款。`,
  `- ${bjDay(lastMonMs + 5 * DAY)}：在中控台勾掉「补齐项目页纯函数单测」。原文：覆盖截断和日历天。详见 [[projects/示例项目甲]]。`,
  `- ${bjDay(lastMonMs + 4 * DAY)}：在中控台勾掉「复核项目验收规则」。原文：核对验收清单。详见 [[projects/示例研究]]。`,
  `- ${bjDay(lastMonMs + 3 * DAY)}：在中控台勾掉「更新两家示例面试复盘」。原文：整理问答要点。详见 [[projects/示例求职]]。`,
  `- ${bjDay(lastMonMs + 2 * DAY)}：在中控台勾掉「核查合作演示页面」。原文：跑通示例路径。详见 [[projects/示例项目乙]]。`,
  `- ${bjDay(lastMonMs + 1 * DAY)}：在中控台勾掉「清理演示版缓存目录」。原文：保留样例文件。详见 [[projects/示例项目甲]]。`,
  `- ${bjDay(lastMonMs)}：在中控台勾掉「检查求职投递状态」。原文：更新示例进展。详见 [[projects/示例求职]]。`,
  `- ${bjDay(lastMonMs - 4 * DAY)}：在中控台勾掉「核对历史项目记录」。原文：检查示例记录。详见 [[projects/示例研究]]。`,
  `- ${bjDay(lastMonMs - 7 * DAY)}：在中控台勾掉「整理早期中控台设计稿」。原文：归档旧截图。详见 [[projects/示例项目甲]]。`,
  '',
].join('\n'));
writeFileSync(path.join(vault, 'archive', '灵感记录.md'), [
  '# 灵感记录',
  '',
  `## ${twDay(0)} 回顾页按周和按月切换`,
  '',
  '用同一个接口返回这周、上周、这个月和上个月的汇总数字，DeepSeek 总结按指纹缓存。',
  '',
  '原话：「想把每周和每月做完的事放在同一页回顾」 · [[projects/示例项目甲]]',
  '',
  `## ${bjDay(lastMonMs + 2 * DAY)} 梳理求职演示岗位池`,
  '',
  '把公开示例岗位分成主线、备用两档，避免重复投递。',
  '',
  '原话：「先理清两档示例岗位」 · [[projects/示例求职]]',
  '',
].join('\n'));
cpSync(path.join(fx, 'projects'), path.join(vault, 'projects'), { recursive: true });
for (const [name, days] of [['示例项目甲', 0], ['示例求职', 2], ['示例项目乙', 6], ['示例教学', 40]]) {
  const t = new Date(now - days * DAY);
  utimesSync(path.join(vault, 'projects', `${name}.md`), t, t);
}
const healthText = readFileSync(path.join(fx, 'apple', 'health-export.txt'), 'utf8');
const exportedAt = parseHealthExport(healthText).exportedAt;
let appleDays = (bjTodayMs - Date.parse(`${bjDay(exportedAt)}T00:00:00+08:00`)) / DAY;
if (exportedAt + appleDays * DAY > now) appleDays--;
writeFileSync(path.join(apple, 'health.txt'), shiftDates(healthText, appleDays));
for (const n of ['calendar.json', 'screentime.json']) {
  const fixture = JSON.parse(shiftDates(readFileSync(path.join(fx, 'apple', n), 'utf8'), appleDays));
  fixture.generatedAt = new Date(now - 5 * 60_000).toISOString();
  writeFileSync(path.join(apple, n), JSON.stringify(fixture, null, 2));
}
cpSync(path.join(fx, 'ideas-sample.json'), path.join(local, 'ideas.json'));
const iso = ms => new Date(ms).toISOString();
writeFileSync(path.join(local, 'idea-auto.json'), JSON.stringify({
  log: [
    { logId: 'demo-1', at: iso(now - 3600_000), createdAt: iso(now - 3700_000), source: 'mac', action: 'added', title: '核对回顾页文案', text: '看一下回顾页标题' },
    { logId: 'demo-2', at: iso(thisMonMs + 3600_000), createdAt: iso(thisMonMs + 3000_000), source: 'feishu', action: 'dropped', by: 'mac', title: '随手记的一句', text: '晚上吃点清淡的' },
    { logId: 'demo-3', at: iso(thisMonMs + 7200_000), createdAt: iso(thisMonMs + 7000_000), source: 'mac', action: 'added', title: '补齐演示项目卡', text: '补齐项目页假数据' },
    { logId: 'demo-4', at: iso(lastMonMs + 4 * DAY), createdAt: iso(lastMonMs + 4 * DAY - 60_000), source: 'feishu', action: 'added', title: '核对项目进度', text: '看下周四验收' },
    { logId: 'demo-5', at: iso(lastMonMs + 3 * DAY), createdAt: iso(lastMonMs + 3 * DAY - 60_000), source: 'mac', action: 'dropped', title: '路过记录', text: '待会儿买瓶水' },
    { logId: 'demo-6', at: iso(lastMonMs + DAY), createdAt: iso(lastMonMs + DAY - 60_000), source: 'mac', action: 'added', title: '整理求职面经', text: '整理面试问题' },
  ],
}, null, 2));

const scenario = writeScenario(dir, now); // 本机页的假数据：引擎状态
const state = JSON.parse(readFileSync(scenario.stateFile, 'utf8'));
const wRun = weeklyRun(now);
const wAt = Date.parse(wRun.createdAt);
state.runs.push(wRun);
state.lines.push(weeklyLine(now));
const weeklyCard = process.env.CC_DEMO_WEEKLY_WAIT === '1'
  ? {
      id: 10, version: 2, ref: 'om_weekly_wait', kind: 'ask', state: 'open',
      title: '本周整理：6 条建议', text: '演示每周整理待批卡片', options: ['同意', '不改'], recommend: 0,
      choice: null, answer: null, by: null, result: null, link: null, rule: '每周整理',
      createdAt: iso(wAt + 25 * 60_000), decidedAt: null, closedAt: null,
    }
  : {
      id: 10, version: 2, ref: 'om_weekly_done', kind: 'ask', state: 'closed',
      title: '本周整理：6 条建议', text: '演示每周整理已答卡片', options: ['同意', '不改'], recommend: 0,
      choice: 0, answer: '同意', by: 'demo', result: '已办', link: null, rule: '每周整理',
      createdAt: iso(wAt + 25 * 60_000), decidedAt: iso(wAt + 40 * 60_000), closedAt: iso(wAt + 40 * 60_000),
    };
if (process.env.CC_DEMO_WEEKLY_WAIT === '1') {
  state.cards.push(weeklyCard);
  state.totals.attention = (state.totals.attention || 0) + 1;
} else {
  state.recentCards.push(weeklyCard);
}
writeFileSync(scenario.stateFile, JSON.stringify(state, null, 2));
// 本机页「最近的定时检查」从引擎的规则文件读每条规则该几点跑：写一份只有规则名和时间表达式的假规则文件，
// 改动时间放到 9 天前，免得要看的那几天（每周整理看近 8 天）都算在「规则装好之前」。真的规则文件在用临时 .local 时不读（见 server/local-routes.mjs）
const autoloopHome = path.join(dir, 'autoloop');
mkdirSync(autoloopHome, { recursive: true });
const rulesFile = path.join(autoloopHome, 'rules.json');
writeFileSync(rulesFile, JSON.stringify({ rules: [
  { name: '每周整理', when: { cron: '0 20 * * 0' } },
] }, null, 2));
utimesSync(rulesFile, new Date(now - 9 * 86_400_000), new Date(now - 9 * 86_400_000));
// 穿搭与天气假数据：复制 16 张示例衣服图，按 wardrobe-v1.html 标签造 items.json，并起一个假 Open-Meteo（早 9° / 午 17° / 晚 11°，下午 60% 下雨，北风 3 级）
const wDir = path.join(local, 'wardrobe'), wImg = path.join(wDir, 'img'), wTrash = path.join(wDir, 'trash');
for (const d of [local, wDir, wImg, wTrash]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
const dOff = delta => bjDay(bjTodayMs + delta * DAY);
const DEMO_WARDROBE = [
  ['jacket-navy.jpg', '深蓝夹克', '外套', '中', '通勤', false, '#2c3e66', '深蓝', null, [dOff(-3)]],
  ['trench-khaki.jpg', '卡其风衣', '外套', '中', '通勤', false, '#c2ab7f', '卡其', null, [dOff(-8)]],
  ['down-black.jpg', '黑色羽绒服', '外套', '厚', '休闲', false, '#1c1c1e', '黑', null, []],
  ['fleece-grey.jpg', '灰色抓绒', '外套', '薄', '休闲', false, '#8e8e93', '灰', dOff(3), []],
  ['knit-beige.jpg', '米色针织衫', '上衣', '中', '通勤', false, '#e9e4da', '米色', null, [dOff(-6)]],
  ['tee-white.jpg', '白 T 恤', '上衣', '薄', '休闲', false, '#f5f5f7', '白', null, [dOff(-2)]],
  ['shirt-lightblue.jpg', '浅蓝衬衫', '上衣', '薄', '正式', false, '#9fb8d8', '浅蓝', null, [dOff(-7)]],
  ['turtleneck-black.jpg', '黑色高领', '上衣', '中', '通勤', false, '#1c1c1e', '黑', null, [dOff(-4)]],
  ['hoodie-grey.jpg', '灰卫衣', '上衣', '中', '休闲', false, '#8e8e93', '灰', dOff(3), []],
  ['jeans-dark.jpg', '深色牛仔裤', '裤子', '中', '休闲', false, '#2c3e66', '深蓝', null, [dOff(-3)]],
  ['chinos-khaki.jpg', '卡其休闲裤', '裤子', '中', '通勤', false, '#c2ab7f', '卡其', null, [dOff(-5)]],
  ['trousers-black.jpg', '黑色西裤', '裤子', '中', '正式', false, '#1c1c1e', '黑', null, [dOff(-7)]],
  ['sneakers-white.jpg', '白球鞋', '鞋', '薄', '休闲', false, '#f5f5f7', '白', null, [dOff(-2)]],
  ['boots-black.jpg', '黑色防水鞋', '鞋', '中', '通勤', true, '#1c1c1e', '黑', null, [dOff(-6)]],
  ['oxford-brown.jpg', '棕色皮鞋', '鞋', '中', '正式', false, '#6b4a2b', '棕', null, [dOff(-7)]],
  ['scarf-grey.jpg', '灰围巾', '配饰', '厚', '休闲', false, '#8e8e93', '灰', null, []],
];
const demoWardrobeItems = DEMO_WARDROBE.map(([file, name, cat, warm, occ, waterproof, color, colorName, skipUntil, worn], idx) => {
  const id = randomUUID();
  const dest = path.join(wImg, `${id}.jpg`);
  copyFileSync(path.join(fx, 'wardrobe', file), dest);
  chmodSync(dest, 0o600);
  return { id, name, cat, warm, occ, waterproof, color, colorName, createdAt: iso(now - idx * 3600_000), skipUntil, worn };
});
writeFileSync(path.join(wDir, 'items.json'), JSON.stringify(demoWardrobeItems, null, 2), { mode: 0o600 });
chmodSync(path.join(wDir, 'items.json'), 0o600);

const demoWeatherPayload = () => {
  const today = bjDay(now);
  const hours = Array.from({ length: 24 }, (_, h) => `${today}T${String(h).padStart(2, '0')}:00`);
  const temps = [8, 8, 8, 8, 8, 8, 8, 8, 9, 10, 12, 14, 15, 16, 17, 17, 16, 15, 14, 13, 12, 11, 10, 9];
  const feels = [7, 7, 7, 7, 7, 7, 7, 8, 9, 10, 12, 14, 15, 16, 16, 16, 15, 14, 13, 12, 11, 10, 9, 8];
  const precip = hours.map((_, h) => (h === 14 ? 60 : 10));
  const winds = hours.map((_, h) => (h === 14 ? 15 : 9));
  const dirs = hours.map(() => 0);
  return {
    latitude: 30, longitude: 120, timezone: 'Asia/Shanghai',
    daily: { time: [today], temperature_2m_min: [9], temperature_2m_max: [17] },
    hourly: {
      time: hours, temperature_2m: temps, apparent_temperature: feels,
      precipitation_probability: precip, wind_speed_10m: winds, wind_direction_10m: dirs,
    },
  };
};
const weatherServer = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/v1/forecast') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(demoWeatherPayload()));
    return;
  }
  if (u.pathname === '/v1/search') {
    const q = u.searchParams.get('name') || '示例';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results: [
      { name: q, admin1: '示例省', country: '中国', latitude: 30, longitude: 120 },
      { name: `${q}新区`, admin1: '示例市', country: '中国', latitude: 30.2, longitude: 120.1 },
    ] }));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve, reject) => {
  weatherServer.once('error', reject);
  weatherServer.listen(0, '127.0.0.1', resolve);
});
const weatherBase = `http://127.0.0.1:${weatherServer.address().port}`;
writeFileSync(path.join(local, 'weather.json'), JSON.stringify({ name: '示例城市', latitude: 30, longitude: 120 }), { mode: 0o600 });
chmodSync(path.join(local, 'weather.json'), 0o600);

const sentinelFixture = path.join(local, 'sentinel-status.json');
copyFileSync(path.join(fx, 'sentinel-status.json'), sentinelFixture);

Object.assign(process.env, {
  CC_DEMO: '1',
  CC_SENTINEL_FIXTURE: sentinelFixture, CC_NAME: '',
  CC_SKILLS_HOME: path.join(fx, 'skills-home'),
  CC_PORT: process.env.CC_PORT || '4871',
  CC_LOCAL: local, CC_TODO: path.join(vault, 'TODO.md'), CC_VAULT: vault, CC_APPLE: apple,
  CC_AUTOLOOP_STATE_FIXTURE: scenario.stateFile, CC_AUTOLOOP_HOME: autoloopHome,
  CC_FEISHU: '0', CC_AUTOLOOP: '0', CC_AUTO_SORT: '0', CC_DEEPSEEK_KEY: '',
  CC_WEATHER_BASE: weatherBase, CC_GEO_BASE: weatherBase,
});
console.log(`演示数据在 ${dir}`);
await import('../server/server.mjs');
