// 本机页（二期第 6 件，2026-11-14）：引擎、最近的定时检查，加上存储、后台任务；总览上的小入口；「规则」弹层。
// 只拼字符串（照 web/todo-page.js），数据是 GET /api/local 的回应和 GET /api/sentinel/status。
import { IC, esc } from './shared.js';
import { skillsCard } from './skills-page.js';

export const gb = bytes => `${Math.round(bytes / 1e9)} GB`;
export const meterColor = pct => (pct >= 90 ? '#ff3b30' : pct >= 80 ? '#ff9500' : '#34c759');

const ICL = {
  flows: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="3" cy="4" r="1.6"/><circle cx="3" cy="12" r="1.6"/><circle cx="13" cy="8" r="1.6"/><path d="M4.6 4h3l2 4h1.8M4.6 12h3l2-4"/></svg>',
  engine: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/></svg>',
  clock: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.6"/></svg>',
  disk: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="12" height="8" rx="1.6"/><path d="M5 9.2h1.6"/></svg>',
  tasks: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h6"/></svg>',
};
const NODE = {
  ok: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2 5 8.6 9.5 3.6"/></svg>',
  warn: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 3v3.6M6 8.8v.1"/></svg>',
  bad: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5"/></svg>',
  run: '',
  off: '',
};
const hm = iso => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const md = iso => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' }).format(new Date(iso)).replace('/', '-');

const OPTIONAL_HEALTH = new Set(['codexApp', 'codexRecords']); // 没开桌面软件或暂无历史记录不是故障
const unreadableHealth = sentinel => Object.entries(sentinel?.health ?? {})
  .filter(([name, value]) => value === false && !OPTIONAL_HEALTH.has(name))
  .map(([name]) => name);

export function localSummary(local, sentinel, localError = null, feishu = null) {
  const bad = unreadableHealth(sentinel).length > 0;
  const feishuBroken = Boolean(feishu?.configured && !feishu.connected);
  let attention, label, entry, tone;
  if (local) {
    attention = local.summary.attention + (bad ? 1 : 0) + (feishuBroken ? 1 : 0);
    label = attention ? `${attention} 处要看` : '一切正常';
    entry = local.summary.attention ? local.summary.entry : (bad ? '后台有一项读不到' : (feishuBroken ? '飞书机器人没连上' : local.summary.entry));
    tone = attention ? 'warn' : 'ok';
  } else if (localError) {
    attention = 1;
    label = localError.status === 404 ? '要重开一次' : '读不到';
    entry = localError.status === 404 ? '服务要重开一次才有本机页（⌘Q 退出中控台再打开）' : `读不到本机状态：${localError.message}`;
    tone = 'warn';
  } else {
    attention = 0;
    label = '正在读取…';
    entry = '正在读取…';
    tone = '';
  }
  return { attention, label, entry, ok: attention === 0, tone };
}

export function localPage(local, sentinel, tools = {}) {
  const feishu = tools.feishu ?? null;
  const sum = localSummary(local, sentinel, tools.localError, feishu);
  const now = tools.now ?? (local ? Date.parse(local.generatedAt) : Date.now());
  const board = local ? needCard(local, sentinel, tools.localError, now, feishu) + flowsCard(local) + checksCard(local, now) + engineCard(local, feishu)
    : `<section class="w err glass"><div class="hd">本机页</div><p class="t">${esc(sum.entry)}</p></section>`;
  const date = local ? new Date(Date.parse(local.generatedAt) + 8 * 3600_000) : null;
  return {
    title: local ? (sum.attention > 0 ? `${esc(sum.attention)} 处要看，其余都正常` : '后台一切正常') : esc(sum.entry), // 和右上角胶囊用同一个数（含后台读不到的那一项）
    ...(date ? { date: `后台 · ${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${hm(local.generatedAt)} 刚查过` } : {}),
    brief: local ? local.summary.brief : sum.entry,
    board: `<div class="lgrid">${board}${diskCard(sentinel)}${tasksCard(sentinel)}${skillsCard(tools.skills, tools.skillsError)}</div>`,
    notes: `<p>引擎状态读自引擎自己的状态接口${local ? `（${hm(local.generatedAt)}）` : ''}，和它的命令行 status 看到的是同一份；不显示卡片正文、命令和钥匙。存储、后台任务读自本机${sentinel?.generatedAt ? `（${hm(sentinel.generatedAt)}）` : ''}。页面不在前台时不刷新。</p>`,
  };
}

export function localProblems(local, sentinel, localError, now, feishu = null) {
  const problems = [];
  const messages = {
    '引擎没回应': ['中控台连不上引擎，所有定时任务都停着。', '按 ⌘Q 退出中控台再打开。'],
    '接单程序不在线': ['引擎在跑，但干活的程序没报到。', '按 ⌘Q 退出中控台再打开。'],
    '飞书通道不在线': ['卡片发不到手机上。', '看一眼飞书机器人的状态，不行就重开中控台。'],
  };
  for (const title of local?.summary?.items ?? []) {
    const [why, todo] = messages[title]
      ?? (/^等你回答 \d+ 张卡片$/.test(title) ? ['飞书上有卡片在等你点。', '打开飞书，把这几张卡片处理掉。']
        : /^今天有 \d+ 轮没跑成$/.test(title) ? ['引擎今天有几轮出错了。', '看下面「定时检查」里红色的那几次。'] : ['', '']);
    problems.push({ title, why, todo, since: null });
  }
  const unreadable = unreadableHealth(sentinel);
  if (unreadable.length) problems.push({ title: '后台有一项读不到', why: `读不到：${unreadable.join('、')}`, todo: '刷新一下；还读不到就重开中控台。', since: null });
  if (feishu?.configured && !feishu.connected) {
    problems.push({
      title: '飞书机器人没连上',
      why: feishu.error || '飞书长连接断开了，手机上发的灵感暂时收不到。',
      todo: '点下面「引擎」卡片里的飞书状态查看原因，网络恢复后会自动重连。',
      since: null,
    });
  }
  return problems;
}

function cardHead(icon, title, meta = '') {
  return `<div class="hd"><span class="badge">${icon}</span><h2>${title}</h2>${meta}</div>`;
}

function needCard(local, sentinel, localError, now, feishu = null) {
  const problems = localProblems(local, sentinel, localError, now, feishu), first = problems[0];
  let body;
  if (first) {
    const minutes = Math.max(0, Math.floor((now - Date.parse(first.since)) / 60_000));
    const hours = Math.floor(minutes / 60);
    const age = hours >= 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : `${hours} 小时 ${minutes % 60} 分`;
    body = `<h3>${esc(first.title)}</h3><p class="why">${esc(first.why)}</p>`
      + (first.todo ? `<p class="do"><b>你要做的</b>${esc(first.todo)}</p>` : '')
      + `<div class="acts">${first.todo ? `<button class="btn soft" data-act="copy" data-text="${esc(first.todo)}">复制这句话</button>` : ''}${first.since && Number.isFinite(minutes) ? `<span class="age">到期 ${age} 了</span>` : ''}</div>`
      + (problems.length > 1 ? `<details class="more"><summary>还有 ${problems.length - 1} 处 ›</summary>${problems.slice(1).map(p => `<p><b>${esc(p.title)}</b> ${esc(p.why)}</p>`).join('')}</details>` : '');
  } else body = `<div class="all-ok">${NODE.ok}</div><h3>后台一切正常</h3><p class="why">${esc(local.summary.brief)}</p>`;
  return `<section class="w need glass${first ? '' : ' healthy'}" id="w-need" aria-label="要你看的">${cardHead(NODE.warn, '要你看的')}${body}</section>`;
}

function flowsCard(local) {
  const flows = local.flows ?? [];
  const renderFoot = foot => (foot ?? []).map((f, i) => {
    const sep = f.sep === '' ? '' : '，';
    const prefix = i === 0 ? '' : f.br ? '<br>' : sep;
    const txt = f.warn ? `<span class="warn">${esc(f.text)}</span>` : f.bold ? `<b>${esc(f.text)}</b>` : esc(f.text);
    return prefix + txt;
  }).join('');
  const rows = flows.map(l => {
    const steps = l.steps ?? [], blocked = steps.find(s => s.state === 'warn' || s.state === 'bad'), running = steps.find(s => s.state === 'run');
    const status = blocked ? `卡在「${blocked.label}」` : running ? `正在${running.label}` : steps.every(s => s.state === 'off') ? '还没跑过' : '正常';
    return `<details class="flow-row${blocked ? ' bad' : ''}"><summary class="flow${blocked ? ' bad' : ''}">`
      + `<div class="nm"><b>${esc(l.name)}</b><span>${esc(l.when)}</span></div>`
      + `<div class="track" role="list" aria-label="${esc(l.name)}走到哪">${steps.map(s => `<div class="st ${esc(s.state)}" role="listitem"><i>${NODE[s.state] ?? ''}</i><span>${esc(s.label)}</span></div>`).join('')}</div>`
      + `<div class="now"><b${blocked ? ' class="warn"' : ''}>${esc(status)}</b><span>${l.next ? `下一次 ${esc(l.next)}` : ''}</span></div></summary>`
      + `<div class="flow-detail">${steps.map(s => `<div class="step ${esc(s.state)}"><b>${esc(s.label)}</b><i class="who">${esc(s.who)}</i><span>${esc(s.text)}</span>${s.wait ? '<em class="wait">等你</em>' : ''}</div>`).join('')}<div class="lane-f">${renderFoot(l.foot)}</div></div></details>`;
  }).join('');
  return `<section class="w flows glass" id="w-flows" aria-label="自动化">${cardHead(ICL.flows, '自动化', `<span class="meta">${flows.length} 条 · 点一行看详细</span>`)}<div class="list">${rows}</div></section>`;
}

function engineCard(local, feishu = null) {
  const e = local.engine;
  const stat = part => {
    const r = e.rows.find(r => r.label.includes(part));
    if (!r) return '';
    const button = part === '飞书', tag = button ? 'button' : 'div';
    const ok = part === '等你' ? /^0 张/.test(r.value) : r.value === '在线';
    return `<${tag} class="stat"${button ? ' data-act="feishu"' : ''}><div class="v"><i class="d ${ok ? 'ok' : 'warn'}"></i>${esc(r.value)}</div><div class="k">${esc(r.label)}${r.note ? ` · ${esc(r.note)}` : ''}</div></${tag}>`;
  };
  const foot = e.rows.filter(r => r.label === '今天' || r.label.includes('下一次')).map(r => `${esc(r.label)} ${esc(r.value)}`).join(' · ');
  const feishuLabel = feishu?.configured ? (feishu.connected ? '飞书已连上 ›' : '飞书没连上，看原因 ›') : '飞书机器人设置与状态 ›';
  const body = e.state === 'running'
    ? `<div class="stats">${['接单', '飞书', '等你'].map(stat).join('')}</div><p class="foot">${foot} · <button class="lnk" data-act="rules">${e.rules.length} 条规则 ›</button></p>`
    : `<p class="cap2">${esc(e.stateText)}${e.note ? ` · ${esc(e.note)}` : ''}</p><p class="foot"><button class="lnk" data-act="feishu">${feishuLabel}</button></p>`;
  return `<section class="w engine glass" id="w-engine" aria-label="引擎">${cardHead(ICL.engine, '引擎', `<span class="meta${e.state === 'running' ? ' ok' : ''}">${esc(e.stateText)}</span>`)}${body}</section>`;
}

function checksCard(local, now) {
  const DOT = { nothing: 'var(--ink-3)', found: '#34c759', failed: '#ff3b30', missed: 'var(--ink-3)' };
  // 定时规则没跑、晚跑的放最前面，都按时跑了的放最后
  const schedules = local.schedules ?? [];
  const missRows = schedules.flatMap(s => s.rows.map(r => `<div class="lg"><i style="background:var(--ink-3)"></i><div><div class="when">${esc(s.rule)} · ${esc(r.when)}</div><div class="what">${esc(r.text)}</div></div></div>`)).join('');
  const okRows = schedules.filter(s => !s.rows.length).map(s => `<div class="lg"><i style="background:#34c759"></i><div><div class="when">${esc(s.rule)}</div><div class="what">近 ${Number(s.days) || 1} 天该跑 ${s.slots} 次，都按时跑了</div></div></div>`).join('');
  const rows = missRows + okRows;
  const logs = rows
    ? `<div class="logs">${rows}</div>`
    : `<p class="cap2">${local.engine.state === 'running' ? '近一天没有定时检查的记录。' : '引擎没在跑，看不到检查记录。'}</p>`;
  let body = logs;
  if (Array.isArray(local.timeline)) {
    const day = 86_400_000, start = now - day;
    const timeline = local.timeline.filter(t => Date.parse(t.at) >= start && Date.parse(t.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const counts = kind => timeline.filter(t => t.kind === kind).length;
    const total = ['nothing', 'found', 'failed'].reduce((sum, k) => sum + counts(k), 0);
    const summary = [[total, '次'], [counts('found'), '干了活'], [counts('failed') + counts('late'), '要看'], [counts('missed'), '没跑']]
      .filter(([n]) => n > 0).map(([n, text]) => text === '次' ? `${n} 次` : `${text} ${n} 次`).join(' · ');
    const points = timeline.slice(-120).map(t => `<span class="p ${esc(t.kind)}${t.kind === 'missed' ? ' hollow' : ''}" style="left:${(Date.parse(t.at) - start) / day * 100}%" title="${esc(hm(t.at) + ' · ' + t.rule)}"></span>`).join('');
    const ticks = [0, 6, 12, 18, 24].map(h => `<span class="tk" style="left:${h / 24 * 100}%">${hm(start + h * 3600_000)}</span>`).join('');
    body = `<p class="sum">${esc(summary)}</p><div class="axis" aria-label="24 小时时间轴"><span class="line"></span>${points}${ticks}<span class="nowm"></span></div>`
      + '<div class="checks-foot"><div class="legend"><span><i class="nothing"></i>查了没事</span><span><i class="found"></i>干了活</span><span><i class="late"></i>要看</span><span><i class="missed hollow"></i>没跑</span></div>'
      + `<details class="log"><summary>按时间列出来 ›</summary>${logs}</details></div>`;
  }
  return `<section class="w checks glass" id="w-checks" aria-label="定时检查">${cardHead(ICL.clock, '定时检查 · 近 24 小时')}${body}</section>`;
}

function diskCard(sentinel) {
  const st = sentinel?.storage;
  const total = st && st.usedPercent < 100 ? Math.round(st.freeBytes / (1 - st.usedPercent / 100) / 1e9) : null;
  const tone = st?.usedPercent >= 90 ? 'bad' : st?.usedPercent >= 80 ? 'warn' : 'ok';
  const body = st ? `<div class="body"><svg class="ring ${tone}" viewBox="0 0 96 96" role="img" aria-label="磁盘已用 ${esc(st.usedPercent)}%"><circle class="trk" cx="48" cy="48" r="40"/><circle class="val" cx="48" cy="48" r="40" stroke-dasharray="${esc(st.usedPercent / 100 * 251.3)} 251.3"/></svg><div class="tx"><div class="num">${esc(Math.round(st.freeBytes / 1e9))}<small> GB 可用</small></div><p>${total === null ? '' : `一共 ${esc(total)} GB，`}用了 ${esc(st.usedPercent)}%</p><button class="lnk" data-act="storage">体检结果 ›</button></div></div>` : '<p class="cap2">正在读取…</p>';
  return `<section class="w store glass" id="w-disk" aria-label="存储">${cardHead(ICL.disk, '存储', `<span class="meta">${st?.scanGeneratedAt ? `深度扫描 ${md(st.scanGeneratedAt)}` : '还没做过深度扫描'}</span>`)}${body}</section>`;
}

function tasksCard(sentinel) {
  const s = sentinel?.summary;
  const names = (sentinel?.activeTasks ?? []).slice(0, 2).map(t => `<span><i class="d ok"></i>${esc(t.title)}</span>`).join('');
  const body = s ? `<div class="tnums"><div><b class="num">${esc(s.running)}</b><span>在跑</span></div><div><b class="num">${esc(s.waiting)}</b><span>等你</span></div><div><b class="num">${esc(s.backgroundProcesses)}</b><span>常驻</span></div></div><div class="tlist">${names || '没有在跑的任务'}</div>` : '<p class="cap2">正在读取…</p>';
  return `<section class="w tasks glass" id="w-tasks" aria-label="后台任务">${cardHead(ICL.tasks, '后台任务', '<button class="meta" data-act="tasks">全部 ›</button>')}${body}</section>`;
}

export function rulesSheet(local) {
  const rules = local?.engine?.rules ?? [];
  return `<span class="st">引擎 · 规则</span><h3>${rules.length} 条规则</h3><div class="row"><ul class="list">${rules.map(r => `<li><div class="li-h"><b>${esc(r.name)}</b><span class="tag">${esc(r.trigger)}</span></div><p>${esc(r.counts)}</p><p class="path">最近一次：${esc(r.last)}</p></li>`).join('')}</ul></div><p class="note">只读：这里不能回答卡片、停任务或改规则；改规则要你在对话里同意。</p>`;
}
