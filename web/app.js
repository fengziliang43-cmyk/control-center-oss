// 中控台前端：从本机服务取数据，画成小组件面板。视觉定稿见 design-demos/overview-v2.html。
import { bodyPage, metricSheet } from './body.js';
import {
  ALPHA, CHECK_SVG, DOMAIN, FOLLOW_MAX, IC, ICON, MOON, MOVE_TO, STATUS_TEXT, SUN, TIERS,
  actionLine, ago as agoAt, agoMin, areaEl, cleanNext, dayProgress as dayProgressAt, displayTitle, domainOf, esc,
  ideaRowStatus as ideaRowStatusAt, ideaSorting as ideaSortingAt, nextEl, obsidianUrl, pad, statusEl, tidyText, toMin,
  skyOf, trimParens, untilText as untilTextAt,
} from './shared.js';
import { DEFAULT_TODO_FILTER, todoPage, todoResultsHtml } from './todo-page.js';
import { DEFAULT_IDEAS_FILTER, ideasPage, ideasResultsHtml } from './ideas-page.js';
import { gb, localPage, localSummary, meterColor, rulesSheet } from './local-page.js';
import { skillsSheet, skillsListHtml } from './skills-page.js';
import { projectsPage } from './projects-page.js';
import { recapPage } from './recap-page.js';
import { pickToday, todayHeadline, projectCounts } from './today-page.js';
import { dayPlan, dayLabel, planHtml, upcomingHtml, unscheduledHtml } from './agenda.js';
import { wardrobeItemSheet, wardrobePage } from './wardrobe-page.js';

const $ = (s, el = document) => el.querySelector(s);

let data = null;
let sentinel = null, sentinelError = null; // 原哨塔的状态，单独取，慢一点也不拖住整页
let feishu = null; // 飞书机器人的状态：配没配、连没连上、认没认主人
let local = null, localError = null, localAt = 0; // 本机页：/api/local 的回应；只在总览和本机页取
let skills = null, skillsError = null, skillsAt = 0, skillFilter = { q: '', tool: 'all' };
let sheetKind = null; // 当前打开的是哪种弹层，刷新时按需重画
let booted = false;
const INIT_VIEW = ['#body', '#local', '#recap', '#wardrobe'].includes(location.hash) ? location.hash.slice(1) : 'overview';
let view = INIT_VIEW, explainFor = null; // 现在看的是哪一页（总览、待办、灵感、项目、身体、回顾、本机）；白话解读是按哪份导出取的
let panel = null;
let panelLastFocus = null;
let todoFilter = { ...DEFAULT_TODO_FILTER };
let ideaFilter = { ...DEFAULT_IDEAS_FILTER };
// npm run open 和中控台.app 菜单带的 #storage / #tasks（加载完直接打开对应的详情）
function openFromHash() {
  const open = {
    '#storage': () => openStorage(),
    '#tasks': () => openTasks(),
    '#overview': () => setView('overview'),
    '#todo': () => openPanel('todo'),
    '#ideas': () => openPanel('ideas'),
    '#projects': () => openPanel('projects'),
    '#body': () => setView('body'),
    '#recap': () => setView('recap'),
    '#local': () => setView('local'),
    '#wardrobe': () => setView('wardrobe'),
  }[location.hash];
  if (!open) return;
  history.replaceState(null, '', location.pathname);
  open();
}

/* ---------- 取数据 ---------- */
async function api(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `HTTP ${res.status}`);
    err.code = body.code;
    err.status = res.status;
    throw err;
  }
  return body;
}
// 每分钟刷新会重画面板，正在输入的灵感或搜索框别被冲掉
function paint() {
  const active = document.activeElement;
  const activeId = active && ['capInput', 'todayCapInput', 'todoSearch', 'ideaSearch', 'wardrobeNameInput', 'wardrobeCityInput', 'sheetItemName'].includes(active.id) ? active.id : null;
  const sel = activeId ? [active.selectionStart, active.selectionEnd] : null;
  const input = $('#capInput');
  const draft = input ? input.value : '';
  const todayInput = $('#todayCapInput');
  const todayDraft = todayInput ? todayInput.value : '';
  render();
  if (draft && $('#capInput')) $('#capInput').value = draft;
  if (todayDraft && $('#todayCapInput')) $('#todayCapInput').value = todayDraft;
  const restore = activeId && document.getElementById(activeId);
  if (restore) {
    restore.focus({ preventScroll: true });
    if (sel && restore.setSelectionRange) {
      try { restore.setSelectionRange(sel[0], sel[1]); } catch { /* ignore */ }
    }
  }
}
async function load() {
  try {
    const [overview, status, bot] = await Promise.allSettled([api('/api/overview'), api('/api/sentinel/status'), api('/api/feishu/status'), wantsLocal() ? loadLocal() : null, wantsProjects() && Date.now() - projectsAt > 300_000 ? loadProjects() : null, wantsRecap() && Date.now() - recapAt > 600_000 ? loadRecap() : null, wantsWardrobe() && Date.now() - wardrobeAt > 300_000 ? loadWardrobe() : null, wantsOutfit() && Date.now() - outfitAt > 1_800_000 ? loadOutfit() : null]);
    if (overview.status === 'rejected') throw overview.reason;
    data = overview.value;
    if (status.status === 'fulfilled') { sentinel = status.value; sentinelError = null; } else sentinelError = status.reason.message;
    feishu = bot.status === 'fulfilled' ? bot.value : null;
    paint();
    watchAuto();
    if (!booted) { booted = true; openFromHash(); }
  } catch (err) {
    const fix = document.documentElement.dataset.shell === 'mac' ? '按 ⌘R，中控台会自己把服务重新启动' : '服务停了的话，在终端里运行 <code>npm start</code>';
    $('#board').innerHTML = `<section class="w err glass"><div class="hd">连不上本机服务</div><p class="t">${esc(err.message)}。${fix}。</p></section>`;
  }
}
// 本机页和总览小入口用：只在这两页取（待办、灵感、身体页不取）；窗口不在前台时 schedule() 会停掉每分钟的刷新
const wantsLocal = () => view === 'overview' || view === 'local' || Date.now() - localAt > 120_000;
async function loadLocal() {
  try {
    local = await api('/api/local');
    localError = null;
  } catch (err) {
    localError = { status: err.status ?? null, message: err.message };
  }
  localAt = Date.now();
}

// 项目页：只在项目页取；5 分钟最多取一次（项目卡不常变），窗口不在前台时 schedule() 会停掉刷新
let projects = null, projectsError = null, projectsAt = 0;
const wantsProjects = () => view === 'overview' || panel === 'projects';
async function loadProjects() {
  try { projects = await api('/api/projects'); projectsError = null; } catch (err) { projectsError = err.message; }
  projectsAt = Date.now();
}

// 回顾页：只在回顾页取；10 分钟最多取一次，已过完的一段若配好了 DeepSeek key 就自动总结一次
let recap = null, recapError = null, recapAt = 0, recapRange = 'this-week';
const recapSayingRanges = new Set();
const recapSayErrors = new Map();
const recapAutoTried = new Set();
const wantsRecap = () => view === 'recap';
async function loadRecap() {
  const reqRange = recapRange;
  try {
    const res = await api(`/api/recap?range=${encodeURIComponent(reqRange)}`);
    if (recapRange !== reqRange) return;
    recap = res;
    recapError = null;
  } catch (err) {
    if (recapRange === reqRange) recapError = err.message;
  }
  recapAt = Date.now();
}
async function saySummary(targetRange = recapRange) {
  if (recapSayingRanges.has(targetRange)) return;
  recapSayingRanges.add(targetRange);
  recapSayErrors.delete(targetRange);
  if (data) paint();
  try {
    const res = await api('/api/recap/say', { method: 'POST', body: JSON.stringify({ range: targetRange }) });
    if (recap && recap.range.range === targetRange) {
      recap.say = res.say;
      recap.sayAt = res.at;
    }
  } catch (err) {
    recapSayErrors.set(targetRange, err.message);
  }
  recapSayingRanges.delete(targetRange);
  if (data) paint();
}

// 衣橱（三期第 6 件）：只在衣橱页取（总览用第二批接的 /api/outfit）；照片先缩小并转 JPEG 去掉拍摄地点等 EXIF
let wardrobe = null, wardrobeAt = 0, wardrobeDraft = { queue: [], saving: false }, sheetItemDraft = null;
let outfit = null, outfitAt = 0, outfitOffset = 0;
let weatherSearch = { query: '', results: [], searching: false, searched: false, changing: false, error: null };
const wantsWardrobe = () => view === 'wardrobe';
const wantsOutfit = () => view === 'overview' || view === 'wardrobe';
async function loadOutfit() {
  try {
    outfit = await api(`/api/outfit?offset=${outfitOffset}`);
  } catch { /* ignore */ }
  outfitAt = Date.now();
}
async function searchWeatherCity() {
  const input = $('#wardrobeCityInput');
  const q = (input ? input.value : weatherSearch.query).trim();
  weatherSearch.query = q;
  if (!q || weatherSearch.searching) return;
  weatherSearch.searching = true;
  weatherSearch.error = null;
  paint();
  try {
    const res = await api('/api/weather/search', { method: 'POST', body: JSON.stringify({ q }) });
    weatherSearch.results = res.results ?? [];
    weatherSearch.searched = true;
  } catch (err) {
    weatherSearch.error = err.message;
  }
  weatherSearch.searching = false;
  paint();
}
async function pickWeatherCity(idx) {
  const place = weatherSearch.results[idx];
  if (!place) return;
  try {
    await api('/api/weather/place', {
      method: 'PUT',
      body: JSON.stringify({ name: place.name, latitude: place.latitude, longitude: place.longitude }),
    });
    weatherSearch = { query: '', results: [], searching: false, searched: false, changing: false, error: null };
    outfitOffset = 0;
    await loadOutfit();
    paint();
    toast(`已设为 ${place.name}`);
  } catch (err) {
    toast(err.message);
  }
}
async function markOutfitWorn() {
  const ids = Object.values(outfit?.outfit?.pick ?? {}).filter(Boolean);
  if (!ids.length) return;
  try {
    await api('/api/wardrobe/worn', { method: 'POST', body: JSON.stringify({ ids }) });
    await Promise.all([loadWardrobe(), loadOutfit()]);
    paint();
    toast('记下了');
  } catch (err) {
    toast(err.message);
  }
}
async function loadWardrobe() {
  try {
    const res = await api('/api/wardrobe');
    wardrobe = res.items ?? [];
  } catch { /* ignore */ }
  wardrobeAt = Date.now();
}
async function processWardrobeFile(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bmp = await createImageBitmap(file);
  }
  try {
    const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.85));
    const image = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('read'));
      r.readAsDataURL(blob);
    });
    const c48 = document.createElement('canvas');
    c48.width = 48; c48.height = 48;
    const ctx = c48.getContext('2d');
    ctx.drawImage(c, 0, 0, 48, 48);
    const px = ctx.getImageData(12, 12, 24, 24).data;
    let rs = 0, gs = 0, bs = 0, cnt = 0, ars = 0, ags = 0, abs = 0, acnt = 0;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      ars += r; ags += g; abs += b; acnt++;
      if ((r > 240 && g > 240 && b > 240) || (r < 15 && g < 15 && b < 15)) continue;
      rs += r; gs += g; bs += b; cnt++;
    }
    const [R, G, B] = cnt ? [rs / cnt, gs / cnt, bs / cnt] : [ars / acnt, ags / acnt, abs / acnt];
    const color = '#' + [R, G, B].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    return { image, color, cat: '上衣', warm: '中', occ: '休闲', waterproof: false, name: '' };
  } finally {
    bmp.close?.();
  }
}
async function enqueueWardrobeFiles(files) {
  let added = 0;
  for (const file of files) {
    try {
      wardrobeDraft.queue.push(await processWardrobeFile(file));
      added++;
    } catch {
      toast('这张打不开，换一张试试');
    }
  }
  if (added && data && view === 'wardrobe') paint();
}
async function saveWardrobeItem() {
  const cur = wardrobeDraft.queue[0];
  if (!cur || wardrobeDraft.saving) return;
  const nameIn = $('#wardrobeNameInput');
  const rawName = (nameIn ? nameIn.value : cur.name ?? '').trim();
  const payload = {
    image: cur.image,
    cat: cur.cat,
    warm: cur.warm,
    occ: cur.occ,
    waterproof: (cur.cat === '外套' || cur.cat === '鞋') ? Boolean(cur.waterproof) : false,
    color: cur.color,
    ...(rawName ? { name: rawName } : {}),
  };
  wardrobeDraft.saving = true;
  if (data) paint();
  try {
    await api('/api/wardrobe/items', { method: 'POST', body: JSON.stringify(payload) });
    wardrobeDraft.queue.shift();
    await Promise.all([loadWardrobe(), loadOutfit()]);
    toast('存进衣橱了');
  } catch (err) {
    toast(err.message);
  }
  wardrobeDraft.saving = false;
  if (data) paint();
}
function openWardrobeItem(id) {
  const item = (wardrobe ?? []).find(x => x.id === id);
  if (!item) return;
  sheetItemDraft = { id: item.id, name: item.name, cat: item.cat, warm: item.warm, occ: item.occ, waterproof: Boolean(item.waterproof) };
  sheetKind = 'wardrobe-item';
  sheet(wardrobeItemSheet(item, sheetItemDraft, { today: todayKey() }));
}
async function patchWardrobeItem(id, patch, close = true) {
  try {
    await api(`/api/wardrobe/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
    await Promise.all([loadWardrobe(), loadOutfit()]);
    if (close) closeSheet();
    else {
      const updated = (wardrobe ?? []).find(x => x.id === id);
      if (updated) sheet(wardrobeItemSheet(updated, sheetItemDraft, { today: todayKey() }));
    }
    paint();
    toast('改好了');
  } catch (err) {
    toast(err.message);
  }
}
async function deleteWardrobeItem(id) {
  if (!confirm('删掉以后在衣橱里看不到了；照片挪进 .local 的回收处，不会马上没。')) return;
  try {
    await api(`/api/wardrobe/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await Promise.all([loadWardrobe(), loadOutfit()]);
    closeSheet();
    paint();
    toast('移进回收处了');
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- 文字和时间 ---------- */
const nowMin = () => data.now.hour * 60 + data.now.minute;
const untilText = hhmm => untilTextAt(hhmm, nowMin());
const dayProgress = hhmm => dayProgressAt(hhmm, nowMin());
const ago = iso => agoAt(iso, data.now.iso);
const obsidian = rel => obsidianUrl(rel, data.vaultDir);

/* ---------- 小部件 ---------- */
function ring(pct, color, size = 44, stroke = 5, attrs = '') {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return `<svg viewBox="0 0 ${size} ${size}" ${attrs} aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-opacity=".22" stroke-width="${stroke}"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}

const todayHead = (icon, title, right = '') => `<div class="hd"><span class="badge">${icon}</span><h2>${title}</h2>${right}</div>`;
const shortTitle = title => [...(title ?? '')].length > 16 ? [...title].slice(0, 16).join('') + '…' : (title ?? '');

function todayTodoW(items) {
  const picked = pickToday(items), doneToday = data.todo?.doneToday ?? 0;
  const dots = [...Array(Math.min(doneToday, 6)).fill(true), ...Array(Math.min(picked.length, Math.max(0, 8 - Math.min(doneToday, 6)))).fill(false)];
  const progress = `<span class="prog" aria-hidden="true">${dots.map(on => `<i${on ? ' class="on"' : ''}></i>`).join('')}</span>`;
  const rows = picked.map((t, i) => {
    const status = t.status, d = domainOf(t);
    const label = status === 'today' ? (t.time || '今天') : ({ overdue: '过期待核', assist: '交给助手', wait: '在等', you: '你来做' }[status] ?? '');
    const chip = status === 'today' ? (t.time ? 'time' : 'hot') : status === 'overdue' ? 'warn' : status === 'assist' ? 'ghost' : '';
    const project = t.card ? t.card.split('/').pop() : d.name;
    return `<li class="t${i === 0 && ['today', 'overdue'].includes(status) ? ' hot' : ''}${status === 'done' ? ' done' : ''}${status === 'assist' ? ' auto' : ''}" style="--c:rgb(${d.rgb})">
      <button class="ck" data-act="todo-done" data-key="${esc(t.key)}" aria-label="做完了，勾掉「${esc(t.title)}」"${status === 'done' ? ' disabled' : ''}>${CHECK_SVG}</button>
      <div class="task-text"><button class="task-title" data-act="open" data-key="${esc(t.key)}">${esc(displayTitle(t))}</button><span>${esc(project)} · ${esc(t.section || TIERS[t.tier] || TIERS.other)} · ${esc(actionLine(t))}</span></div>
      ${label ? `<em class="chip ${chip}">${esc(label)}</em>` : ''}</li>`;
  }).join('');
  const active = items.filter(t => !['frozen', 'backup'].includes(t.tier));
  const metaText = `${picked.length} 件待做${doneToday ? ` · 今天已勾 ${doneToday} 件` : ''}`;
  return `<section class="w today-card glass" id="w-todo">${todayHead(CHECK_SVG, '今天要做', `${progress}<span class="meta">${metaText}</span>`)}
    <ol class="tasks">${rows || '<li class="empty-note">今天没有标了要做的事</li>'}</ol>
    <div class="ft"><span>在等别人 ${items.filter(t => t.status === 'wait').length} · 冻结 ${items.filter(t => ['frozen', 'backup'].includes(t.tier)).length}</span><button data-view="todo">全部待办 ${active.length} ›</button></div></section>`;
}

const ideaSorting = i => ideaSortingAt(i, data.autoSort);
const ideaRowStatus = i => ideaRowStatusAt(i, data.autoSort, sortingIdeaId);
function ideasW() {
  const ideas = data.ideas;
  const recent = data.autoSort?.recent || [];
  const i = ideas.find(i => i.auto?.state === 'ask') ?? ideas[0];
  const quote = i ? `<button class="quote" data-act="idea" data-id="${esc(i.id)}"><p>「${esc(i.text)}」</p><span class="by">${ideaRowStatus(i)}</span></button>` : '<p class="empty-note">想到什么，在下面记一句</p>';
  const done = recent.length ? `<button class="auto-link" data-act="idea-auto-log">已处理 ${recent.length} 条（可找回 / 撤回）›</button>` : '';
  return `<section class="w today-card glass" id="w-ideas" aria-label="灵感">
    ${todayHead(IC.idea, '灵感', `<button class="meta more" data-view="ideas">收件箱 ${ideas.length} 条 ›</button>`)}
    ${quote}${done}
    <form class="cap-in" id="todayCap" autocomplete="off"><input id="todayCapInput" placeholder="想到什么，记下来…" aria-label="记灵感" enterkeyhint="send" maxlength="2000"><button class="go" type="submit" aria-label="记下">${IC.send}</button></form>
  </section>`;
}

function barPath(x, top, w, base, r) {
  const rr = Math.min(r, (base - top) / 2, w / 2);
  return `M${x},${base}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + w - rr}Q${x + w},${top} ${x + w},${top + rr}V${base}Z`;
}
/* ---------- 身体（Apple 健康，iPhone 快捷指令导出）、日程和提醒（Mac 上的日历和提醒事项） ---------- */
// 数据都由「中控台数据助手」读来，服务整理好放在 data.apple；屏幕使用时间还没接上，先用示例
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const todayKey = () => `${data.now.year}-${pad(data.now.month)}-${pad(data.now.day)}`;
const keyMD = key => `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日`;
const keyWeek = key => WEEK[new Date(`${key}T12:00:00+08:00`).getUTCDay()];
const bjHM = ms => new Date(ms + 8 * 3600e3).toISOString().slice(11, 16);
const hmText = min => (min >= 60 ? `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分` : ''}` : `${min} 分钟`);
const steps = n => (n === null ? '—' : n.toLocaleString('en-US'));
const health = () => (data.apple?.health?.status === 'ok' ? data.apple.health : null);
const calendar = () => (data.apple?.calendar?.status === 'ok' ? data.apple.calendar : null);
// 导出那天就是今天才说「昨晚」「昨天」，iPhone 好几天没导出时写日期
const lastNightText = h => (h.anchor === todayKey() ? '昨晚' : `${keyMD(h.anchor)}早上`);
const yesterdayText = h => (h.anchor === todayKey() ? '昨天' : keyMD(h.steps.week.at(-1).date));

function sleepNote(h) {
  const last = h.sleep.nights.at(-1), avg = h.sleep.avg;
  if (h.empty?.includes('睡眠')) return '这次导出没读到睡眠，点开看怎么办';
  if (last.asleep === null) return `${lastNightText(h)}没有睡眠记录`;
  if (avg === null || h.sleep.counted < 3) return `${bjHM(last.start)} 入睡，${bjHM(last.end)} 醒`;
  const d = last.asleep - avg;
  return Math.abs(d) < 10 ? '和 7 晚平均差不多' : `比 7 晚平均${d < 0 ? '少' : '多'} ${hmText(Math.abs(d))}`;
}
// 健康还没接上（iPhone 没导出过、导出的格式不对）：一张卡片说清楚，点开看设置步骤
function healthSetupW() {
  const h = data.apple?.health;
  const [title, line] = !h || h.status === 'none'
    ? ['还没收到 iPhone 的健康数据', '点开看怎么在 iPhone 上设置快捷指令']
    : h.status === 'bad' ? ['iPhone 导出的格式不对', h.message] : ['读不到健康数据', h.message];
  return `<section class="w today-card glass" id="w-sleep" data-act="health" tabindex="0" role="button" aria-label="身体，${esc(title)}，点开看怎么设置">
    ${todayHead(IC.sleep, '睡眠')}
    <div class="ttl setup">${esc(title)}</div>
    <p class="cap2">${esc(line)}</p>
  </section>`;
}
function sleepW() {
  const h = health();
  if (!h) return healthSetupW();
  const ns = h.sleep.nights, n = ns.length, last = ns[n - 1];
  const W = 200, H = 104, pt = 14, pb = 18, bw = 16, gap = (W - n * bw) / (n - 1);
  const max = Math.max(8.5, ...ns.map(x => (x.asleep ?? 0) / 60));
  const y = v => pt + (H - pt - pb) * (1 - v / max), base = H - pb;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="最近 ${n} 晚睡眠时长">`;
  ns.forEach((x, i) => {
    const X = i * (bw + gap), isLast = i === n - 1;
    svg += x.asleep !== null
      ? `<path d="${barPath(X, y(x.asleep / 60), bw, base, 4)}" fill="${isLast ? 'var(--body)' : 'color-mix(in srgb,var(--body) 32%,transparent)'}" data-tip="${keyMD(x.night)}早上 · ${hmText(x.asleep)}"/>`
      : `<rect x="${X}" y="${base - 3}" width="${bw}" height="3" rx="1.5" fill="var(--track)" data-tip="${keyMD(x.night)}早上 · 没有记录"/>`;
    svg += `<text x="${X + bw / 2}" y="${H - 3}" text-anchor="middle" font-size="12" fill="currentColor" fill-opacity="${isLast ? 1 : .62}" font-weight="${isLast ? 600 : 400}">${isLast && h.anchor === todayKey() ? '昨晚' : keyWeek(x.night)}</text>`;
  });
  if (h.sleep.avg !== null) {
    const ya = y(h.sleep.avg / 60);
    svg += `<line x1="0" x2="${W}" y1="${ya}" y2="${ya}" stroke="currentColor" stroke-opacity=".5" stroke-dasharray="3 3"/><text x="${W}" y="${ya - 4}" text-anchor="end" font-size="12" fill="currentColor" fill-opacity=".7">平均 ${Math.floor(h.sleep.avg / 60)}:${pad(h.sleep.avg % 60)}</text>`;
  }
  svg += '</svg>';
  const big = last.asleep !== null ? `${Math.floor(last.asleep / 60)}<small> 时 </small>${last.asleep % 60}<small> 分</small>` : '—';
  return `<section class="w today-card glass" id="w-sleep" data-act="health" tabindex="0" role="button" aria-label="睡眠，点开看详情">
    ${todayHead(IC.sleep, '睡眠', `<span class="meta">${h.warning ? '导出格式有误 · 见详情' : h.stale ? `${esc(ago(h.exportedAt))}导出` : `${esc(lastNightText(h))} · 7 晚对比`}</span>`)}
    <div class="mrow"><div class="lft"><div class="vbig num">${big}</div><p class="cap2">${esc(sleepNote(h))}<br>成人建议每晚 ≥7 小时¹</p></div><div class="chart">${svg}</div></div>
  </section>`;
}
function moveW() {
  const h = health();
  if (!h) return `<section class="w today-card glass" id="w-move" data-act="health" tabindex="0" role="button">${todayHead(IC.move, '活动')}<p class="cap2">还没收到 iPhone 的健康数据</p><p class="cap2">点开看怎么在 iPhone 上设置快捷指令</p></section>`;
  const { yesterday: yd, avg30 } = h.steps;
  const day = yesterdayText(h);
  const note = yd === null ? `${day}没有步数记录`
    : avg30 === null ? '30 天里有 7 天以上的记录才算平均'
      : Math.abs(yd - avg30) / avg30 < .05 ? `${day}和 30 天平均差不多`
        : `${day}比 30 天平均${yd < avg30 ? '少' : '多'} ${Math.round(Math.abs(yd - avg30) / avg30 * 100)}%`;
  const tipText = `${day} ${steps(yd)} 步${avg30 === null ? '' : `，30 天平均 ${steps(avg30)} 步`}`;
  return `<section class="w today-card glass" id="w-move" data-act="health" tabindex="0" role="button" aria-label="活动，点开看详情">
    ${todayHead(IC.move, '活动')}
    <div class="ringwrap">${ring(yd !== null && avg30 ? Math.min(1, yd / avg30) : 0, 'var(--rose)', 84, 10, `class="ring" data-tip="${esc(tipText)}"`)}<div><div class="lg num">${steps(yd)}</div><p class="sub">步 · ${esc(note)}</p></div></div>
  </section>`;
}
const screentime = () => (data.apple?.screentime?.status === 'ok' ? data.apple.screentime : null);
const CAT_RGB = { 社交: '175 82 222', 娱乐: '255 45 85', 效率与财务: '0 122 255', 创意: '255 149 0', 信息与阅读: '50 173 230', 教育: '52 199 89', 游戏: '88 86 214', 健康与健身: '255 59 48', 购物与美食: '234 179 8', 旅游: '0 199 190', 实用工具: '142 142 147', 其他: '174 174 178' };
const durText = sec => hmText(Math.round(sec / 60));
const stScope = st => (st.weekClasses.every(c => c === 'mac') ? 'Mac' : '多设备');
function screenNote(st) {
  const y = st.yesterday;
  if (!y) return st.todaySoFar ? `昨天没有记录；今天到现在 ${durText(st.todaySoFar.seconds)}` : '昨天没有记录';
  if (st.baseline === null) return '之前 7 天里有记录的不到 3 天，还没法比';
  const d = Math.round((y.seconds - st.baseline) / 60);
  return Math.abs(d) < 10 ? '和之前 7 天平均差不多' : `比之前 7 天平均${d < 0 ? '少' : '多'} ${hmText(Math.abs(d))}`;
}
// 没读到屏幕使用时间：一张卡片说清楚卡在哪，点开有怎么办
function screenSetupW() {
  const st = data.apple?.screentime;
  const [title, line] = !st || st.status === 'none' ? ['还没读到屏幕使用时间', '中控台.app 开着时数据助手会去读；点开看详情']
    : st.status === 'denied' ? ['还差一个系统权限', '要给数据助手开「完全磁盘访问」，点开看怎么开']
      : st.status === 'missing' ? ['这台 Mac 没有使用记录', '没找到系统记应用使用的文件']
        : ['读不到屏幕使用时间', st.message || '数据助手没读出来，点开看详情'];
  return `<section class="w today-card glass" id="w-screen" data-act="screen" tabindex="0" role="button" aria-label="屏幕使用时间，${esc(title)}，点开看详情">
    ${todayHead(IC.screen, '屏幕时间')}
    <div class="ttl setup">${esc(title)}</div>
    <p class="cap2">${esc(line)}</p>
  </section>`;
}
function screenW() {
  const st = screentime();
  if (!st) return screenSetupW();
  const y = st.yesterday;
  const secs = y ? y.seconds : st.todaySoFar?.seconds ?? 0, mins = Math.round(secs / 60);
  const bar = y ? y.categories.map(([k, sec]) => `<span style="flex:${sec};background:rgb(${CAT_RGB[k] || '174 174 178'})" data-tip="${esc(k)} · ${durText(sec)}"></span>`).join('') : '';
  const top = y?.categories?.slice().sort((a, b) => b[1] - a[1])[0];
  const none = !y && !st.todaySoFar; // 昨天和今天都没有记录：不写「0 时 0 分」，免得像是真的只用了 0 分钟
  return `<section class="w today-card glass" id="w-screen" data-act="screen" tabindex="0" role="button" aria-label="屏幕使用时间，${none ? '昨天没有记录' : `${y ? '昨天' : '今天到现在'} ${hmText(mins)}`}，点开看详情">
    ${todayHead(IC.screen, '屏幕时间')}
    <div class="screen-body"><div class="lg num">${none ? '—' : `${Math.floor(mins / 60)}<small> 时 </small>${mins % 60}<small> 分</small>`}</div>
    ${y ? `<div class="stack" role="img" aria-label="昨天屏幕使用时间按分类分布">${bar}</div>` : ''}
    <p class="sub">${top && secs ? `${esc(top[0])}最多，占 ${Math.round(top[1] / secs * 100)}%` : esc(screenNote(st))}</p></div>
  </section>`;
}

// 今天的日程：日历上还没结束的和待办里标了今天的放在一起排；有到期的提醒占最后一行
function todayW(items) {
  const c = calendar();
  const evs = c && c.calendar.status === 'ok' ? c.calendar.today : [];
  const rem = c && c.reminders.status === 'ok' ? c.reminders : null;
  const plan = dayPlan({ events: evs, todos: items.filter(t => t.status === 'today' && t.time).map(t => ({ title: displayTitle(t), time: t.time })), nowMin: nowMin() });
  const upcoming = data.todo.agenda?.[0];
  const rows = [
    ...evs.filter(e => !e.allDay).map(e => ({
      at: /^\d{2}:\d{2}/.test(e.time) ? toMin(e.time.slice(0, 5)) : 0,
      tm: /^\d{2}:\d{2}/.test(e.time) ? e.time.slice(0, 5) : '', tx: e.title, past: e.state === 'past',
    })),
    ...items.filter(t => t.status === 'today' && t.time).map(t => ({ at: toMin(t.time), tm: t.time, tx: displayTitle(t), past: toMin(t.time) < nowMin() })),
  ].sort((a, b) => a.at - b.at);
  const next = rows.find(e => e.at >= nowMin() && !e.past);
  const now = { at: nowMin(), tm: `${pad(data.now.hour)}:${pad(data.now.minute)}`, tx: '现在', now: true };
  const timeline = [...rows, now].sort((a, b) => a.at - b.at || (a.now ? -1 : 1));
  const nowAt = timeline.indexOf(now);
  const shown = timeline.slice(Math.max(0, nowAt - 1), Math.max(0, nowAt - 1) + 4);
  const overdue = rem?.overdue ?? [], due = rem?.today ?? [];
  const reminders = [...overdue, ...due].slice(0, 2);
  const body = !c || c.calendar.status !== 'ok' ? '<p class="cap2">日历和提醒还没读到</p>'
    : `<ul class="tl">${shown.map(e => `<li class="${e.now ? 'now' : e === next ? 'next' : e.past ? 'past' : ''}"><time>${esc(e.tm)}</time><i class="pt"></i><div><b>${esc(e.tx)}</b>${e === next ? `<em>${esc(untilText(e.tm))}</em>` : ''}</div></li>`).join('')}</ul>`;
  return `<section class="w today-card glass" id="w-today" data-act="schedule" tabindex="0" role="button" aria-label="今天的日程，点开看今天和接下来及提醒">
    ${todayHead(IC.cal, '日程', `<span class="meta">${plan.count ? `今天 <b>${plan.count}</b> 件` : '今天没排事'}${plan.freeMin ? ` · 还空 <b>${hmText(plan.freeMin)}</b>` : ''}</span>`)}${body}
    <div class="ag-foot">${upcoming ? `<p class="rem next"><span class="tag">接下来</span><span>${esc(dayLabel(upcoming))} · ${esc(upcoming.title)}：${esc(upcoming.text)}</span></p>` : ''}
    ${reminders.length ? `<p class="rem"><span class="tag">${overdue.length ? '过期提醒' : '今天到期'}</span><span>${reminders.map(r => esc(r.title)).join(' · ')}</span></p>` : ''}</div></section>`;
}

/* ---------- 白话解读：先看存着的（不花钱），没有才显示按钮，你点了才让 DeepSeek 写 ---------- */
const explains = {}; // 类别 → { state: loading | none | busy | ready | nodata | error, data, error }
const EXPLAIN_SHEET = { health: ['health', () => openHealth(false)], calendar: ['schedule', () => openSchedule(false)], screentime: ['screen', () => openScreen(false)] };
const reopenExplain = kind => {
  const [sheet, reopen] = EXPLAIN_SHEET[kind];
  if (sheetKind === sheet) reopen();
  if (kind === 'health' && view === 'body') paint();
};
async function loadExplain(kind) {
  explains[kind] = { state: 'loading' };
  try {
    explains[kind] = { state: 'ready', data: (await api(`/api/explain/${kind}`)).explain };
  } catch (err) {
    explains[kind] = err.code === 'NOT_YET' ? { state: 'none' } : err.code === 'NO_DATA' ? { state: 'nodata' } : { state: 'error', error: err.message };
  }
  if (!deepseekUsage) await refreshDeepseekUsage();
  reopenExplain(kind);
}
async function runExplain(kind) {
  explains[kind] = { state: 'busy' };
  reopenExplain(kind);
  try {
    const res = await api(`/api/explain/${kind}`, { method: 'POST', body: '{}' });
    explains[kind] = { state: 'ready', data: res.explain };
    if (res.usage) deepseekUsage = { ...(deepseekUsage || {}), ...res.usage };
  } catch (err) {
    explains[kind] = { state: 'none', error: err.message };
  }
  reopenExplain(kind);
}
function explainBlock(kind) {
  const x = explains[kind];
  if (!x || x.state === 'nodata') return '';
  if (x.state === 'loading') return '<div class="row"><div class="k">白话解读</div><p class="cap2">正在看有没有解读过…</p></div>';
  if (x.state === 'ready') {
    const e = x.data;
    return `<div class="row"><div class="k">白话解读 · DeepSeek</div><div class="explain">
      <p class="hl">${esc(e.headline)}</p>
      <ul class="bul">${e.points.map(p => `<li>${esc(p.text)}${p.refName ? `<span class="ref">依据：${esc(p.refName)}</span>` : ''}</li>`).join('')}</ul>
      ${e.caveat ? `<p class="cap2">${esc(e.caveat)}</p>` : ''}
      <p class="tag">按 ${esc(e.period)} 的汇总数字写的（${fmtTime(e.at)}）；数字没变就不会再花钱</p></div></div>`;
  }
  const busy = x.state === 'busy';
  return `<div class="row"><div class="k">白话解读</div>
    ${x.error ? `<p class="why">${esc(x.error)}</p>` : ''}
    <div class="actions" style="margin-top:8px"><button class="btn mac-only" data-act="explain" data-kind="${kind}"${busy ? ' disabled' : ''}>${busy ? 'DeepSeek 在写…' : '让 DeepSeek 用白话讲讲'}</button></div>
    ${deepseekUsageLine()}</div>`;
}

/* ---------- 详情：身体、日程和提醒、屏幕使用时间 ---------- */
const SHORTCUT_STEPS = [
  'iPhone 打开「快捷指令」，点右上角「＋」新建，名字改成「中控台健康导出」。',
  '添加操作「查找健康样本」：分别添加步数、静息心率、心率变异性、活动能量、站立时间、距离、呼吸率（能按天分组的都按天分组，近 7 天）和睡眠分析（近 3 天）。Mac 上会一天天攒起来，所以每次只发最近几天就够。新加的这一步可能自动接上一步的结果：除了第一步，每一步开头的蓝字都不能是上一步的名字（比如步数、睡眠），否则读出来是空的，也不报错；点它选「清除」。',
  '添加操作「文本」，照模版一行一个地填入变量（日期选 ISO 8601，开「包括时间」）。',
  '在飞书新建一个群，群设置 →「群机器人」→ 添加中控台机器人；再添加「自定义机器人」，安全设置选「自定义关键词」，填 中控台健康导出，复制 Webhook 地址。这个地址等于钥匙，只放在快捷指令里，别发给任何人。',
  '回到快捷指令，添加「获取 URL 内容」：URL 粘贴这个地址，方法选 POST，请求体选 JSON，加一项 msg_type（文本）填 text，再加一项 content（词典），里面加 text（文本）选上一步的「文本」变量。',
  '点右下角 ▶︎ 运行一次；权限框里把每一项都打开。漏开的不会报错，只是读出来是空的；以后可以到 iPhone「设置 → 隐私与安全性 → 健康 → 快捷指令」补开。',
  '设自动化：「自动化」→「＋」→「App」→ 选一个你每天打开一两次的 app（如天气、时钟）→「已打开」→「立即运行」，关掉「运行时通知」→ 选「中控台健康导出」。iPhone 锁着时系统不让读健康数据，所以不能定时跑，只能挂在打开 app 的时候；一天多跑几次也没关系，Mac 上不会重复算。这些数字每天都会留在那个飞书群里，可以把群设成免打扰。',
  '不想建群也可以，把第 4、5 步换成：添加「拷贝到剪贴板」和「打开 App：飞书」，每次到和中控台机器人的单聊里粘贴发送；或者 iCloud 有空间时，添加「存储文件」到 iCloud 云盘的「快捷指令」文件夹，子路径填 中控台/health.txt，打开「覆盖」。',
];
// 第 3 步「文本」的内容：[文字, 是不是变量]
const SHORTCUT_TEMPLATE = [
  ['中控台健康导出 v2'], ['导出于'], ['当前日期 → ISO 8601，包括时间', true],
  ['步数日期'], ['步数「健康样本」→ 开始日期 → ISO 8601', true],
  ['步数'], ['步数「健康样本」→ 值', true],
  ['睡眠开始'], ['睡眠「健康样本」→ 开始日期 → ISO 8601', true],
  ['睡眠结束'], ['睡眠「健康样本」→ 结束日期 → ISO 8601', true],
  ['睡眠类型'], ['睡眠「健康样本」→ 值', true],
  ['静息心率日期'], ['静息心率「健康样本」→ 开始日期 → ISO 8601', true],
  ['静息心率'], ['静息心率「健康样本」→ 值', true],
  ['心率变异性日期'], ['HRV「健康样本」→ 开始日期 → ISO 8601', true],
  ['心率变异性'], ['HRV「健康样本」→ 值', true],
  ['活动能量日期'], ['活动能量「健康样本」→ 开始日期 → ISO 8601', true],
  ['活动能量'], ['活动能量「健康样本」→ 值', true],
  ['站立小时日期'], ['站立时间「健康样本」→ 开始日期 → ISO 8601', true],
  ['站立小时'], ['站立时间「健康样本」→ 值（单位是分钟，中控台会换算成小时）', true],
  ['步行跑步距离日期'], ['距离「健康样本」→ 开始日期 → ISO 8601', true],
  ['步行跑步距离'], ['距离「健康样本」→ 值', true],
  ['睡眠呼吸率日期'], ['呼吸率「健康样本」→ 开始日期 → ISO 8601', true],
  ['睡眠呼吸率'], ['呼吸率「健康样本」→ 值', true],
  ['完'],
];
const shortcutSteps = () => SHORTCUT_STEPS.map((x, i) => `<li>${esc(x)}${i === 2
  ? `<div class="tpl">${SHORTCUT_TEMPLATE.map(([t, v]) => `<div${v ? ' class="v"' : ''}>${esc(v ? `【${t}】` : t)}</div>`).join('')}</div>` : ''}</li>`).join('');
const HEALTH_PRIVACY = '<p class="note">¹ 成人每晚建议睡眠 7 小时或以上（AASM/SRS 成人睡眠时长共识，2015）。静息心率正常参考 60–100 次/分（《诊断学》第 9 版）。这里只做记录与趋势对比，不做临床诊断。导出原文经过飞书或 iCloud，走飞书时会留在聊天记录里；汇总只在这台 Mac 上算，交给 DeepSeek 的只有平均睡眠、步数这类数字。</p>';
// 怎么在 iPhone 上设置快捷指令。有数据时也能打开（比如这次没读到睡眠）
function openHealthSetup() {
  sheetKind = 'health-setup';
  const h = health(), raw = data.apple?.health;
  const why = h
    ? (h.empty?.length ? `这次导出没读到${h.empty.join('、')}。多半是快捷指令的设置：先看 iPhone「设置 → 隐私与安全性 → 健康 → 快捷指令」里这几项开了没有；开了就看快捷指令里查这一项的那一步，开头的蓝字不能是上一步的名字（点它选「清除」）。改好，再导出一次。` : `iPhone ${ago(h.exportedAt)}导出过一次。`)
    : !raw || raw.status === 'none'
      ? '尚未收到 iPhone 健康数据。照下面设好快捷指令，发进飞书群就会自动同步。'
      : `${raw.message}。改好后在 iPhone 上再运行一次快捷指令。`;
  sheet(`<span class="st">身体 · Apple 健康</span><h3>${raw?.status === 'bad' ? 'iPhone 导出的格式不对' : '把 iPhone 的健康数据接进来'}</h3>
    <p class="why">${esc(why)}</p>
    <div class="row"><div class="k">在 iPhone 上设置</div><ol class="steps">${shortcutSteps()}</ol></div>${HEALTH_PRIVACY}`);
}
function openHealth(refetch = true) {
  const h = health();
  if (!h) return openHealthSetup();
  sheetKind = 'health';
  if (refetch) loadExplain('health');
  const s = h.sleep, st = h.steps;
  const nightLi = x => `<li${x.asleep === null ? ' class="dim"' : ''}><div class="li-h"><b>${keyMD(x.night)}早上 · 周${keyWeek(x.night)}</b><span class="tag">${x.asleep === null ? '没有记录' : hmText(x.asleep)}</span></div>${x.asleep === null ? ''
    : `<p class="cap2">${bjHM(x.start)} 入睡，${bjHM(x.end)} 醒${x.deep + x.rem ? ` · 深睡 ${hmText(x.deep)} · 快速动眼 ${hmText(x.rem)}` : ''}${x.awake ? ` · 中间醒了 ${x.awake} 分钟` : ''}</p>`}</li>`;

  const day = yesterdayText(h);
  const extraRows = [];
  if (h.restingHeartRate || h.hrv) {
    extraRows.push(`<div class="row"><div class="k">心率</div><div class="kv" style="margin-top:0">
      ${h.restingHeartRate ? `<div><span>${esc(day)}静息心率</span><b>${h.restingHeartRate.yesterday ?? '—'} 次/分</b></div><div><span>30 天平均静息心率</span><b>${h.restingHeartRate.avg30 ?? '—'} 次/分</b></div>` : ''}
      ${h.hrv ? `<div><span>${esc(day)}心率变异性 (HRV)</span><b>${h.hrv.yesterday ?? '—'} 毫秒</b></div><div><span>30 天平均 HRV</span><b>${h.hrv.avg30 ?? '—'} 毫秒</b></div>` : ''}
    </div></div>`);
  }
  if (h.activeEnergy || h.distance || h.standHours || h.respiratoryRate) {
    extraRows.push(`<div class="row"><div class="k">活动和呼吸</div><div class="kv" style="margin-top:0">
      ${h.activeEnergy ? `<div><span>${esc(day)}活动能量</span><b>${h.activeEnergy.yesterday ?? '—'} 千卡</b></div><div><span>30 天平均能量</span><b>${h.activeEnergy.avg30 ?? '—'} 千卡</b></div>` : ''}
      ${h.distance ? `<div><span>${esc(day)}步行跑步</span><b>${h.distance.yesterday ?? '—'} 公里</b></div>` : ''}
      ${h.standHours ? `<div><span>${esc(day)}站立时长</span><b>${h.standHours.yesterday ?? '—'} 小时</b></div>` : ''}
      ${h.respiratoryRate ? `<div><span>${esc(day)}睡眠呼吸率</span><b>${h.respiratoryRate.yesterday ?? '—'} 次/分</b></div>` : ''}
    </div></div>`);
  }

  sheet(`<span class="st">身体 · Apple 健康</span><h3>身体与健康数据</h3>
    ${h.warning ? `<p class="warn">${esc(h.warning)}</p>` : ''}
    <p class="why">iPhone ${esc(ago(h.exportedAt))}导出的${h.stale ? '，超过一天半没更新：在手机上跑一次快捷指令，把导出发给飞书机器人就能更新' : ''}。</p>
    ${h.empty?.length ? `<p class="why">这次导出没读到：${esc(h.empty.join('、'))}。多半是快捷指令的设置：先看 iPhone「设置 → 隐私与安全性 → 健康 → 快捷指令」里这几项开了没有；开了就看快捷指令里查这一项的那一步，开头的蓝字不能是上一步的名字（点它选「清除」）。改好，再导出一次。</p>` : ''}
    ${s.counted ? `<div class="kv">
      <div><span>最近 7 晚平均睡眠</span><b>${s.avg === null ? '—' : hmText(s.avg)}</b></div>
      <div><span>再往前 7 晚平均</span><b>${s.prevAvg === null ? '—' : hmText(s.prevAvg)}</b></div>
      <div><span>平均深睡</span><b>${s.avgDeep === null ? '—' : hmText(s.avgDeep)}</b></div>
      <div><span>平均快速动眼</span><b>${s.avgRem === null ? '—' : hmText(s.avgRem)}</b></div>
    </div>
    <div class="row"><div class="k">每晚睡眠（7 晚里 ${s.counted} 晚有记录）</div><ul class="list">${[...s.nights].reverse().map(nightLi).join('')}</ul></div>` : ''}
    <div class="row"><div class="k">步数</div><div class="kv" style="margin-top:0">
      <div><span>${esc(yesterdayText(h))}</span><b>${steps(st.yesterday)} 步</b></div>
      <div><span>30 天平均（${st.counted30} 天有记录）</span><b>${steps(st.avg30)} 步</b></div>
      <div><span>${h.anchor === todayKey() ? '今天' : keyMD(h.anchor)}（到导出时）</span><b>${steps(st.today)} 步</b></div>
      <div><span>最近 7 天</span><b class="small">${st.week.map(d => steps(d.steps)).join(' · ')}</b></div>
    </div></div>
    ${extraRows.join('')}
    ${h.unknownLabels.length ? `<p class="why">有 ${h.unknownLabels.length} 种睡眠类型认不出（${esc(h.unknownLabels.join('、'))}），没算进去。</p>` : ''}
    ${explainBlock('health')}${HEALTH_PRIVACY}`);
}

const PERM_TEXT = {
  denied: '没有权限：系统设置 → 隐私与安全性 → {x}，打开「中控台数据助手」。',
  notDetermined: '还没问过权限：数据助手下次运行时会弹窗问，点「允许」。',
  restricted: '这台 Mac 限制了这项权限。',
  writeOnly: '只给了「仅添加」：系统设置 → 隐私与安全性 → {x}，把「中控台数据助手」改成「完全访问」。',
  error: '数据助手读的时候出错了，下次运行会再试。',
};
const permText = (status, what) => (PERM_TEXT[status] || PERM_TEXT.error).replace('{x}', what);
const evLi = e => `<li${e.state === 'past' ? ' class="dim"' : ''}><div class="li-h"><b><i class="dot" style="background:${e.color || '#8e8e93'}"></i> ${esc(e.title)}</b><span class="tag">${esc(e.time)}${e.state === 'now' ? ' · 正在进行' : ''}</span></div></li>`;
// 今天和明天的放在一个列表里，只写了时刻的补上哪天
const withDay = (r, day) => (/^\d/.test(r.when) ? { ...r, when: `${day} ${r.when}` } : r);
const remLi = (r, late) => `<li><div class="li-h"><b><i class="dot" style="background:${r.color || '#8e8e93'}"></i> ${esc(r.title)}</b><span class="tag${late ? ' late' : ''}">${esc(r.when)}</span></div></li>`;
function openSchedule(refetch = true) {
  sheetKind = 'schedule';
  const c = calendar(), raw = data.apple?.calendar;
  const head = '<span class="st">日程 · 日历、提醒事项和看板里写到的日子</span><h3>今天和接下来</h3>';
  const note = '<p class="note">日子是从看板每一条里认出来的『11-25』这种写法，只认明天起 30 天内的；认不准的以看板原文为准。只读：不改日历和提醒事项，交给 DeepSeek 的只有条数和时长，不带标题，也不带待办。</p>';
  if (c && refetch) loadExplain('calendar');
  const cal = c?.calendar, r = c?.reminders;
  const items = data.todo.items || [], agenda = data.todo.agenda || [];
  const timed = items.filter(t => t.status === 'today' && t.time).map(t => ({ title: displayTitle(t), time: t.time }));
  const unscheduled = items.filter(t => (t.status === 'today' && !t.time) || t.status === 'overdue');
  const plan = dayPlan({ events: cal?.status === 'ok' ? cal.today : [], todos: timed, nowMin: nowMin() });
  const today = todayKey();
  const tomorrow = new Date(Date.UTC(data.now.year, data.now.month - 1, data.now.day + 1)).toISOString().slice(0, 10);
  const tomorrowAgenda = agenda.filter(t => t.inDays === 1), laterAgenda = agenda.filter(t => t.inDays >= 2);
  const tomorrowEvents = cal?.status === 'ok' ? cal.tomorrow : [];
  const list = (items, li) => (items.length ? `<ul class="list">${items.map(li).join('')}</ul>` : '<p class="cap2">没有。</p>');
  const why = !c ? (!raw || raw.status === 'none'
    ? '还没读到：数据助手只在中控台.app 开着时读（每 10 分钟一次），从「应用程序」里的中控台打开就会读；第一次会弹窗问能不能读日历和提醒事项。'
    : raw.message) : cal.status !== 'ok' ? `日历：${permText(cal.status, '日历')}` : '';
  const calPart = `<div class="ag-sec"><div class="ag-k">今天 · ${today.slice(5)} 周${keyWeek(today)}</div>${why ? `<p class="why">${esc(why)}</p>` : ''}${planHtml(cal?.status === 'ok' ? plan : { ...plan, blocks: plan.blocks.filter(b => b.kind === 'todo') })}</div>`;
  const unscheduledPart = unscheduled.length ? `<div class="ag-sec"><div class="ag-k">今天要做，还没定时间 <small>可以排进上面的空档</small></div>${unscheduledHtml(unscheduled.map(t => {
    const title = displayTitle(t);
    const text = actionLine(t);
    return { key: t.key, title, text: text && text !== title ? text : '', overdue: t.status === 'overdue' };
  }))}</div>` : '';
  const tomorrowPart = `<div class="ag-sec"><div class="ag-k">明天 · ${tomorrow.slice(5)} 周${keyWeek(tomorrow)}</div>${tomorrowEvents.length ? list(tomorrowEvents, evLi) : ''}${tomorrowAgenda.length ? upcomingHtml(tomorrowAgenda, { tomorrow: true }) : ''}${!tomorrowEvents.length && !tomorrowAgenda.length ? '<p class="cap2">没有。</p>' : ''}</div>`;
  const upcomingPart = `<div class="ag-sec"><div class="ag-k">接下来 30 天 · 看板里写到的日子</div>${laterAgenda.length ? upcomingHtml(laterAgenda) : '<p class="cap2">看板里没写到这 30 天的日子。</p>'}</div>`;
  const remPart = !r ? '' : r.status !== 'ok' ? `<p class="why">提醒事项：${esc(permText(r.status, '提醒事项'))}</p>`
    : `<div class="row"><div class="k">提醒 · 还有 ${r.open} 条没完成，${r.doneToday === null ? '今天完成了几条要等数据助手刷新' : `今天完成了 ${r.doneToday} 条`}</div>
      ${r.overdue.length ? list(r.overdue, x => remLi(x, true)) : ''}${list([...r.today.map(x => withDay(x, '今天')), ...r.tomorrow.map(x => withDay(x, '明天'))], x => remLi(x, false))}</div>`;
  // 没有的那半句不写，免得出现「还空 0」「有 0 件」
  const lead = [plan.freeMin ? `今天还空 ${hmText(plan.freeMin)}` : '', unscheduled.length ? `看板里有 ${unscheduled.length} 件今天要做、还没定时间` : ''].filter(Boolean).join('；');
  const leadText = lead ? `${lead}。` : '';
  sheet(`${head}<p class="why">${c ? `数据助手 ${agoMin(c.ageMinutes)}读的${c.stale ? '（中控台.app 开着时每 10 分钟读一次；按 ⇧⌘R 可刷新）' : ''}。` : ''}${leadText}</p>${calPart}${unscheduledPart}${tomorrowPart}${upcomingPart}${remPart}${explainBlock('calendar')}${note}`);
}

const SCREEN_NOTE = '<p class="note">数据来自这台 Mac 记的「哪个 app 在前台、什么时候」，是估算：同一时刻只算一个 app，只算屏幕亮着的时间，凌晨 0–5 点是北京时间；可能和系统「屏幕使用时间」里的数字对不上。交给 DeepSeek 的只有时长和分类名，不带 app 名字。</p>';
function openScreen(refetch = true) {
  sheetKind = 'screen';
  const st = screentime(), raw = data.apple?.screentime;
  const head = '<span class="st">屏幕使用时间</span>';
  if (!st) {
    const status = raw?.status ?? 'none';
    if (status === 'denied' || status === 'none') {
      sheet(`${head}<h3>${status === 'denied' ? '还差一个系统权限' : '还没读到数据'}</h3>
        <p class="why">屏幕使用时间存在这台 Mac 受保护的文件夹里，要给「中控台数据助手」开「完全磁盘访问」才读得到。只给它，中控台本体拿不到。${status === 'none' ? '助手只在中控台.app 开着时读（每 10 分钟一次）。' : ''}</p>
        <div class="row"><div class="k">怎么开</div><ol class="steps">
          <li>菜单「中控台 → 给数据助手开权限…」：会打开系统设置的「完全磁盘访问」，同时在访达里选中数据助手。</li>
          <li>在列表里找到「中控台数据助手」，打开开关；列表里没有就把访达里选中的那个拖进去。</li>
          <li>菜单「显示 → 刷新 Apple 数据」，几秒后这里就有数了。</li>
        </ol></div>${SCREEN_NOTE}`);
    } else {
      sheet(`${head}<h3>读不到屏幕使用时间</h3><p class="why">${esc(status === 'missing' ? '没找到这台 Mac 记应用使用的文件。' : status === 'badSchema' ? '系统记应用使用的文件换了结构，数据助手认不出来了；打开「显示 → 刷新 Apple 数据」重试，仍读不到时查看数据助手日志。' : raw?.message || '数据助手没读出来，下一轮会再试。')}</p>${SCREEN_NOTE}`);
    }
    return;
  }
  if (refetch) loadExplain('screentime');
  const y = st.yesterday, scope = stScope(st);
  const total = y ? y.seconds : 0;
  const maxWeek = Math.max(1, ...st.week.map(w => w.seconds ?? 0));
  const weekRows = [...st.week].reverse().map(w => `<li${w.seconds === null ? ' class="dim"' : ''}><div class="li-h"><b>${keyMD(w.date)} · 周${keyWeek(w.date)}</b><span class="tag">${w.seconds === null ? '没有记录' : durText(w.seconds)}</span></div>${w.seconds === null ? '' : `<div class="hbar"><span style="width:${(w.seconds / maxWeek * 100).toFixed(1)}%"></span></div>`}</li>`).join('');
  const catRows = y ? y.categories.map(([k, sec]) => `<li><div class="li-h"><b><i class="dot" style="background:rgb(${CAT_RGB[k] || '174 174 178'})"></i> ${esc(k)}</b><span class="tag">${durText(sec)} · ${Math.round(sec / total * 100)}%</span></div></li>`).join('') : '';
  const DEV = { mac: 'Mac', iphone: 'iPhone', ipad: 'iPad', other: '别的设备' };
  const devRows = y && y.devices.length > 1 ? y.devices.map(([c, sec]) => `<div><span>${DEV[c] || c}</span><b>${durText(sec)}</b></div>`).join('') : '';
  const phone = st.weekClasses.includes('iphone') ? '' : '<p class="why">iPhone 和 iPad 的暂时读不到：它们的屏幕使用时间只存在系统受保护的数据库里（macOS 26 上连「完全磁盘访问」也进不去），所以这里只有这台 Mac 的。</p>';
  sheet(`${head}<h3>${y ? `昨天 ${durText(y.seconds)}` : '昨天没有记录'}</h3>
    <p class="why">${esc(scope)}的使用时间，数据助手 ${agoMin(st.ageMinutes)}读的${st.stale ? '（中控台.app 开着时每 10 分钟读一次；按 ⇧⌘R 可刷新）' : ''}。</p>
    <div class="kv">
      <div><span>昨天合计</span><b>${y ? durText(y.seconds) : '—'}</b></div>
      <div><span>之前 7 天平均</span><b>${st.baseline === null ? '—' : durText(st.baseline)}</b></div>
      <div><span>昨天凌晨 0–5 点</span><b>${y ? durText(y.night) : '—'}</b></div>
      <div><span>今天到现在</span><b>${st.todaySoFar ? durText(st.todaySoFar.seconds) : '—'}</b></div>
    </div>
    ${devRows ? `<div class="row"><div class="k">昨天各设备</div><div class="kv" style="margin-top:0">${devRows}</div></div>` : ''}
    ${catRows ? `<div class="row"><div class="k">昨天按分类</div><ul class="list">${catRows}</ul></div>` : ''}
    <div class="row"><div class="k">最近 7 天（${st.counted} 天有记录）</div><ul class="list">${weekRows}</ul></div>
    ${phone}${explainBlock('screentime')}${SCREEN_NOTE}`);
}

/* ---------- 后台：原哨塔的四块 ---------- */
const fmtTime = iso => (iso ? new Intl.DateTimeFormat('zh-CN', { timeZone: data.now.timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—');
const dur = sec => (sec >= 3600 ? `${Math.floor(sec / 3600)} 小时` : sec >= 60 ? `${Math.floor(sec / 60)} 分钟` : `${sec} 秒`);

/* ---------- 飞书机器人：手机入口（记灵感、看待办） ---------- */
function feishuState() {
  const f = feishu;
  if (!f) return ['读不到状态', '#8e8e93'];
  if (!f.configured) return ['还没设置', '#8e8e93'];
  if (f.connected) return [f.bound ? '已连上' : '已连上，等你发第一句', '#34c759'];
  return ['没连上', '#ff9500'];
}
function openFeishu() {
  const f = feishu, [state] = feishuState();
  sheetKind = 'feishu';
  const privacy = '<p class="note">经过飞书的只有你在飞书上发的灵感原话和 DeepSeek 对它的建议、你自己发的、或快捷指令发进群的健康导出原文（会留在飞书的聊天记录和群里），和「待办」卡片里的标题、时间、下一步。密码不经过飞书；在 Mac 上记的灵感，原话也不发到飞书。</p>';
  if (f?.configured) {
    sheet(`<span class="st">飞书机器人</span><h3>${esc(state)}</h3>
      <p class="why">${f.connected ? `连上于 ${fmtTime(f.connectedAt)}${f.lastMessageAt ? `，最近一条消息 ${fmtTime(f.lastMessageAt)}` : ''}。` : '正在重连，网络恢复后会自己连上。'}</p>
      ${f.error ? `<p class="why bad">${esc(f.error)}</p>` : ''}
      <div class="row"><div class="k">怎么用</div><ul class="steps"><li>发任何文字：记一条灵感，进这里的灵感收件箱；拿不准的发卡片问你，点一下就办。</li><li>发「灵感」：把等你定的再发一遍。</li><li>发「待办」：看今天、主线、顺手和收件箱里的事，点一条可以勾掉或换小节，确认了才写。</li><li>发快捷指令拷出来的健康导出：更新身体数据。</li><li>Mac 关着时发的不会丢，开机后补上再回复。卡片要 Mac 醒着、中控台开着才点得了。</li></ul></div>
      ${f.bound ? '' : '<p class="why">还没认主人：第一个在单聊里发消息的人会被认作主人，之后别人发的一律不理。</p>'}${privacy}`);
    return;
  }
  sheet(`<span class="st">飞书机器人</span><h3>把手机飞书接进来</h3>
    <p class="why">在飞书开放平台建一个只给你自己用的机器人，大约 10 分钟。App Secret 只放进这台 Mac 的钥匙串，不经过对话。</p>
    <div class="row"><div class="k">设置步骤</div><ol class="steps">
      <li>打开 open.feishu.cn/app，点「创建企业自建应用」，名字填「中控台」。提示没有企业的话，先在飞书里建一个只有你的团队。</li>
      <li>「添加应用能力」里加「机器人」。</li>
      <li>「权限管理」开通三项：读取用户发给机器人的单聊消息、以应用的身份发消息、获取单聊、群组消息。</li>
      <li>「凭证与基础信息」里复制 App ID，打开终端运行下面这行，把 App ID 换成你的；它会让你输入两次 App Secret，输入时不显示：<code>security add-generic-password -a App ID -s control-center-feishu -w</code></li>
      <li>回到这里，等这张卡片变成「已连上」（一分钟内）。</li>
      <li>「事件与回调」把订阅方式改成「使用长连接接收事件」并保存，再添加事件「接收消息 v2.0」。同一页的「回调配置」也选长连接，添加回调「卡片回传交互」（没有它，卡片上的按钮点不了）。</li>
      <li>「版本管理与发布」创建版本，可用范围只选你自己，提交发布并通过。</li>
      <li>手机飞书里搜「中控台」，给它发一句话；回「记下了」就成了。</li>
    </ol></div>${privacy}`);
}

const TIER = { green: ['可再生缓存', '#34c759'], yellow: ['用户内容', '#ff9500'], red: ['应用本体', '#ff3b30'] };
let scanTicker = null;
function openStorage() {
  if (!sentinel) return;
  const st = sentinel.storage;
  const scan = st.scanState === 'running'
    ? `正在扫描（${fmtTime(st.scanStartedAt)} 开始），完成后这里会自己更新…`
    : st.scanState === 'unavailable' ? '没装存储分析工具' : st.scanGeneratedAt ? `上次深度扫描 ${fmtTime(st.scanGeneratedAt)}，用了 ${Math.round(st.scanSeconds || 0)} 秒，${st.scanItemCount} 项` : '还没做过深度扫描';
  sheetKind = 'storage';
  sheet(`<span class="st">存储体检</span><h3>还剩 ${gb(st.freeBytes)}，用了 ${st.usedPercent}%</h3>
    <div class="meter big" role="img" aria-label="磁盘已用 ${st.usedPercent}%"><span style="width:${st.usedPercent}%;background:${meterColor(st.usedPercent)}"></span></div>
    <p class="why">只读存储统计和扫描结果。</p>
    <div class="row"><div class="k">深度扫描</div><p class="cap2">${scan}</p></div>
    ${st.topItems.length ? `<div class="row"><div class="k">上次扫描里最占地方的 5 项</div><ul class="list">${st.topItems.slice(0, 5).map((t, n) => `<li><div class="li-h"><b>${n + 1}. ${esc(t.name)}</b><span class="num">${gb(t.sizeBytes)}</span></div><p class="path"><i class="dot" style="background:${TIER[t.tier][1]}"></i> ${esc(t.category)} · ${esc(t.displayPath)}</p><p>${esc(t.note)}</p></li>`).join('')}</ul></div>` : ''}
    <p class="note">只读体检结果，不提供存储操作。</p>`);
  clearInterval(scanTicker);
  if (st.scanState === 'running') {
    scanTicker = setInterval(async () => {
      if (sheetKind !== 'storage') { clearInterval(scanTicker); return; }
      try {
        sentinel.storage = (await api('/api/sentinel/storage-scan')).storage;
        if (sentinel.storage.scanState !== 'running') clearInterval(scanTicker);
        // 等回应的这几秒里用户可能已经关掉或换了弹层：那就只更新数据，不把存储弹层顶回来
        if (sheetKind === 'storage') openStorage();
      } catch { /* 下一轮再试 */ }
    }, 3000);
  }
}
const TASK_STATE = { running: '正在跑', waiting: '等你确认', completed: '已结束', interrupted: '中断了', unknown: '说不准' };
const SRC = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', 'control-center': '中控台' };
const FRESH = { live: '刚有动静', quiet: '安静运行', stale: '需检查' };
function openTasks() {
  if (!sentinel) return;
  const s = sentinel;
  const task = t => `<li><div class="li-h"><b>${esc(t.title)}</b><span class="tagpill">${TASK_STATE[t.state] || esc(t.state)}${FRESH[t.freshness] && t.state !== 'completed' ? ` · ${FRESH[t.freshness]}` : ''}</span></div><p class="path">${SRC[t.source] || 'Codex'} · ${esc(t.project)} · ${fmtTime(t.updatedAt)}</p>${t.activity ? `<p>${esc(t.activity)}</p>` : ''}</li>`;
  const none = '<li><p>没有</p></li>';
  sheetKind = 'tasks';
  sheet(`<span class="st">后台运行</span><h3>运行 ${s.summary.running} · 等你 ${s.summary.waiting} · 常驻服务 ${s.summary.backgroundProcesses}</h3>
    ${s.activeTasks.length ? `<div class="row"><div class="k">进行中的任务</div><ul class="list">${s.activeTasks.map(task).join('')}</ul></div>` : ''}
    <div class="row"><div class="k">最近的任务</div><ul class="list">${s.recentTasks.map(task).join('') || none}</ul></div>
    <div class="row"><div class="k">常驻服务</div><ul class="list">${s.backgroundProcesses.map(p => `<li><div class="li-h"><b>${esc(p.label)}</b><span class="num">${p.cpuPercent}% · ${p.memoryMb} MB</span></div><p class="path">${esc(p.project)}${p.taskTitle ? ` · ${esc(p.taskTitle)}` : ''} · 已运行 ${dur(p.elapsedSeconds)}</p></li>`).join('') || none}</ul></div>
    <div class="row"><div class="k">定时任务（登记了不代表正在跑）</div><ul class="list">${s.automations.map(a => `<li><div class="li-h"><b>${esc(a.name)}</b><span class="tagpill">${a.enabled ? '开着' : '关了'}</span></div><p class="path">${esc(a.schedule)} · ${esc(a.kind)}</p></li>`).join('') || none}</ul></div>
    <p class="note">只读：读本机 Codex、Claude、Antigravity 与中控台的任务记录和进程，不显示任务正文、命令和密钥，也不能从这里控制任务。</p>`);
}

function openRules() { if (!local?.engine?.rules?.length) return; sheetKind = 'rules'; sheet(rulesSheet(local)); }
function openSkills() { sheetKind = 'skills'; sheet(skillsSheet(skills, skillFilter, skillsError)); }

function todayProjectsW() {
  const p = projectCounts(projects);
  const body = projectsError ? `<p class="cap2">${esc(projectsError)}</p>` : !projects ? '<p class="cap2">正在读取…</p>'
    : `<div class="pnums"><div><b class="num">${p.active}</b><span>在推进</span></div><div><b class="num">${p.waiting}</b><span>在等或冻结</span></div><div><b class="num">${p.none}</b><span>没入口</span></div></div>
      <div class="pbar" aria-hidden="true">${[['active', 'var(--job)'], ['waiting', 'var(--warn)'], ['none', 'var(--ink-3)']].map(([key, color]) => p[key] ? `<i style="flex:${p[key]};background:${color}"></i>` : '').join('')}</div>
      ${p.latest ? `<p class="latest"><i class="d"></i><b>${esc(p.latest.name)}</b> · ${esc(p.latest.line)}</p>` : ''}`;
  return `<section class="w today-card glass" id="w-projects">${todayHead(IC.sys, '项目', `<button class="meta more" data-view="projects">全部 ${p.total} ›</button>`)}${body}</section>`;
}

/* ---------- 整页 ---------- */
// 切换页面：顶栏和手机底栏的高亮跟着走；页面里的小组件在 render 里画
function syncNav() {
  document.documentElement.dataset.page = view;
  const activeNav = ['wardrobe', 'todo', 'ideas', 'projects'].includes(view) ? 'overview' : view;
  document.querySelectorAll('[data-view]').forEach(el => {
    if (el.dataset.view === activeNav) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}
function renderSysPill() {
  const sum = localSummary(local, sentinel, localError, feishu);
  const pill = $('#sysPill');
  $('.sys-v', pill).textContent = sum.tone === 'ok' ? '正常' : sum.tone === 'warn' ? ` · ${sum.label}` : '';
  const cnt = $('#sysPillN');
  if (cnt) {
    cnt.textContent = sum.tone === 'warn' && sum.attention > 0 ? String(sum.attention) : '';
    cnt.hidden = !(sum.tone === 'warn' && sum.attention > 0);
  }
  pill.classList.toggle('warn', sum.tone === 'warn');
  pill.classList.toggle('loading', sum.tone !== 'ok' && sum.tone !== 'warn');
  pill.setAttribute('aria-label', `后台：${sum.label}，点开看本机页`);
  const sideBtn = $('#sidePill'), sideN = $('#sidePillN');
  if (sideBtn && data) {
    const todoUrgent = (data.todo?.items || []).filter(t => t.status === 'today' || t.status === 'overdue').length;
    const ideasAsk = (data.ideas || []).filter(i => i.auto?.state === 'ask').length;
    const n = todoUrgent + ideasAsk;
    if (sideN) {
      sideN.textContent = n > 0 ? String(n) : '';
      sideN.hidden = n <= 0;
    }
    sideBtn.setAttribute('aria-pressed', String(Boolean(panel)));
  }
}
function setView(next) {
  if (['todo', 'ideas', 'projects'].includes(next)) return openPanel(next);
  if (panel) { panel = null; panelLastFocus = null; }
  view = next;
  history.replaceState(null, '', next === 'overview' ? location.pathname : `#${next}`);
  tip.hidden = true;
  if (data) paint();
  if (wantsLocal() && Date.now() - localAt > 30_000) loadLocal().then(() => { if (data && wantsLocal()) paint(); });
  if (wantsProjects() && Date.now() - projectsAt > 30_000) loadProjects().then(() => { if (data && wantsProjects()) paint(); });
  if (wantsRecap() && Date.now() - recapAt > 30_000) loadRecap().then(() => { if (data && wantsRecap()) paint(); });
  if (wantsWardrobe() && Date.now() - wardrobeAt > 30_000) loadWardrobe().then(() => { if (data && wantsWardrobe()) paint(); });
  if (wantsOutfit() && Date.now() - outfitAt > 1_800_000) loadOutfit().then(() => { if (data && wantsOutfit()) paint(); });
  scrollTo({ top: 0 });
}
function openPanel(kind) {
  if (!panel) panelLastFocus = document.activeElement;
  panel = kind;
  history.replaceState(null, '', `#${kind}`);
  if (kind === 'projects' && Date.now() - projectsAt > 30_000) loadProjects().then(() => { if (data && wantsProjects()) paint(); });
  if (kind === 'ideas' && !deepseekUsageLoaded) refreshDeepseekUsage();
  if (data) paint();
  ($('#sideBody input') || $('[data-act="panel-close"]')).focus({ preventScroll: true });
}
function closePanel() {
  const focus = panelLastFocus;
  panel = null;
  panelLastFocus = null;
  history.replaceState(null, '', view === 'overview' ? location.pathname : `#${view}`);
  if (data) paint();
  const restore = focus?.isConnected ? focus : focus?.id ? document.getElementById(focus.id) : focus?.dataset.view ? $(`[data-view="${focus.dataset.view}"]`) : null;
  if (restore?.focus) restore.focus({ preventScroll: true });
}
// 大图按卡片的实际宽度画，字才一直是 12px，不会跟着窗口缩放。数字对应 style.css 的 .w.bigcard 和 .bodyrow
// 页面顶部的标题区：date（标题上面一行小字，给了就换成大标题）、title、brief、tools（标题右边的按钮区），再放 board 和 notes
function showPage(page) {
  $('.greet').classList.toggle('hero', Boolean(page.date));
  $('#greetDate').textContent = page.date ?? '';
  $('#greetDate').hidden = !page.date;
  $('#greetTitle').innerHTML = page.title;
  if (page.briefHtml !== undefined) $('#brief').innerHTML = page.briefHtml;
  else $('#brief').textContent = page.brief ?? '';
  $('#brief').hidden = !(page.briefHtml ?? page.brief);
  $('#greetTools').innerHTML = page.tools ?? '';
  $('#board').innerHTML = page.board;
  $('#notes').innerHTML = page.notes ?? '';
}
function bigChartSize() {
  const board = $('#board').clientWidth;
  if (innerWidth <= 734) return { W: Math.round(board - 40), H: 170 };
  const card = innerWidth <= 1099 ? board : (board - 14) / 2;
  return { W: Math.round(card - 40 - 184), H: 250 };
}
function bodyTools() {
  const size = bigChartSize();
  return {
    esc, ago, keyMD, keyWeek, hmText, todayKey, yesterdayText, sleepNote, IC,
    chartSize: size, explain: explainBlock('health'),
  };
}
function renderBody() {
  const h = health();
  if (h && explainFor !== h.exportedAt) {
    explainFor = h.exportedAt;
    loadExplain('health');
  }
  const page = bodyPage(h, data.apple?.health, bodyTools());
  showPage(page);
}
function todoTools() {
  return { vaultDir: data.vaultDir, now: data.now };
}
function ideasTools() {
  return { nowIso: data.now.iso, sortingIdeaId, usage: deepseekUsage };
}
function renderPanel() {
  const side = $('#side'), body = $('#sideBody');
  side.hidden = $('#sideScrim').hidden = !panel;
  document.documentElement.classList.toggle('side-open', Boolean(panel));
  // 不用 data-panel：那是三段按钮的属性，<html> 带上它会让点击事件一路找到 <html>
  document.documentElement.dataset.sidePanel = panel ?? '';
  if (!panel) { side.classList.remove('on'); return; }
  $('#sideNTodo').textContent = data.todo.items.filter(t => !['frozen', 'backup'].includes(t.tier)).length;
  $('#sideNIdeas').textContent = data.ideas.length;
  $('#sideNProjects').textContent = projects ? ['active', 'waiting', 'none'].reduce((n, key) => n + (projects.groups?.[key]?.length ?? 0), 0) : '';
  side.querySelectorAll('[data-panel]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.panel === panel)));
  const top = body.scrollTop;
  let page;
  if (panel === 'todo') page = todoPage(data.todo, todoFilter, todoTools());
  else if (panel === 'ideas') {
    if (!deepseekUsageLoaded) refreshDeepseekUsage();
    page = ideasPage(data, ideaFilter, ideasTools());
  } else page = projectsPage(projects, { vaultDir: data.vaultDir, error: projectsError });
  body.innerHTML = (page.board || `<p class="sub-empty">${esc(page.brief ?? '')}</p>`) + `<div class="side-notes">${page.notes}</div>`;
  body.scrollTop = top;
  if (!side.classList.contains('on')) {
    void side.offsetWidth;
    side.classList.add('on');
  }
}

async function loadSkills() {
  try { skills = await api('/api/skills'); skillsError = null; }
  catch (err) { skillsError = err.message; }
}
function renderLocal() {
  const page = localPage(local, sentinel, { sentinelError, localError, skills, skillsError, feishu });
  showPage(page);
  if (!skills && !skillsError && Date.now() - skillsAt > 600_000) {
    skillsAt = Date.now();
    loadSkills().then(() => { if (view === 'local') paint(); });
  }
}

function renderRecap() {
  const page = recapPage(recap, {
    range: recapRange,
    error: recapError,
    saying: recapSayingRanges.has(recapRange),
    sayError: recapSayErrors.get(recapRange) ?? null,
  });
  showPage(page);
}

function outfitW() {
  const icon = '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.6V4.8a1.4 1.4 0 1 1 1.4-1.4"/><path d="M8 5.6 1.8 10.4c-.6.5-.3 1.6.6 1.6h11.2c.9 0 1.2-1.1.6-1.6z"/></svg>';
  let body = '';
  let why = '点开衣橱看详情';
  let label = '今天穿什么，点开看衣橱';
  if (!outfit) {
    why = '正在算今天穿什么…';
  } else if (outfit.place === null) {
    why = '先在衣橱里设一下城市';
  } else if (outfit.weather === null) {
    why = '读不到天气';
  } else {
    const w = outfit.weather;
    const byId = new Map((outfit.items ?? []).map(i => [i.id, i]));
    const picked = outfit.outfit?.pick ?? {};
    const hasAny = outfit.items?.length > 0;
    if (!hasAny) {
      why = (outfit.wardrobeCount ?? 0) > 0 ? '衣橱里的衣服暂时都标了别推荐' : '衣橱里还没有衣服，点进去加';
    } else {
      const thumbs = [['outer', '外套'], ['top', '上装'], ['bottom', '下装'], ['shoes', '鞋']].map(([key, category]) => {
        const id = picked[key];
        const it = id ? byId.get(id) : null;
        return `<figure${key === 'shoes' && w.rainMax >= 50 ? ' class="rain"' : ''}><span class="sw">${it ? `<img src="/api/wardrobe/img/${esc(it.id)}.jpg" alt="${esc(it.name)}">` : ''}</span><figcaption>${category}</figcaption></figure>`;
      }).join('');
      body = `<div class="fits">${thumbs}</div>`;
      why = outfit.outfit?.reasons?.[0] ?? '点开衣橱看详情';
      const names = outfit.items.map(i => i.name).join('、');
      if (names) label = `今天穿什么：${names}`;
    }
    const temp = data.now.hour < 12 ? w.morning : data.now.hour < 18 ? w.afternoon : w.evening;
    body = `<div class="wxrow"><div class="temp"><span class="num">${esc(temp)}°</span><span class="cond">${w.rainMax >= 50 ? `${esc(w.rainWhen || '')}有雨` : '不太会下雨'} · ${esc(w.min)}° / ${esc(w.max)}°</span><span class="wx-tip">${esc(why)}</span></div>${body}</div>
      <div class="hours">${[['早上 8 点', '上午', w.morning], ['下午 3 点', '下午', w.afternoon], ['晚上 9 点', '晚上', w.evening]].map(([text, period, temperature]) => `<div><span>${text}</span><b>${esc(temperature)}°</b>${w.rainMax >= 50 && w.rainWhen === period ? '<i class="drop" aria-label="有雨"></i>' : ''}</div>`).join('')}</div>`;
  }
  return `<section class="w today-card glass" id="w-outfit" data-act="wardrobe" tabindex="0" role="button" aria-label="${esc(label)}">
    ${todayHead(icon, '天气 · 穿什么', '<span class="meta more">衣橱 ›</span>')}
    ${body || `<p class="cap2">${esc(why)}</p>`}
  </section>`;
}

function renderWardrobe() {
  const page = wardrobePage(wardrobe ?? [], wardrobeDraft, { today: todayKey(), outfit, weatherSearch });
  showPage(page);
}

function render() {
  const { now, todo } = data;
  const items = todo.items;
  const demoBadge = $('#demoBadge');
  if (demoBadge) demoBadge.hidden = !data.demo;
  applyTheme();
  syncNav();
  renderSysPill();
  if (view === 'body') renderBody();
  else if (view === 'local') renderLocal();
  else if (view === 'recap') renderRecap();
  else if (view === 'wardrobe') renderWardrobe();
  else {

  const headline = todayHeadline(items, now, data.name);
  const title = esc(headline.title).replace(/今天有 (\d+) 件/, '今天有 <span class="n">$1</span> 件');
  const timed = [
    ...items.filter(t => t.status === 'today' && t.time).map(t => ({ time: t.time, title: displayTitle(t) })),
    ...(calendar()?.calendar?.status === 'ok' ? calendar().calendar.today : [])
      .filter(e => !e.allDay && e.state !== 'past' && /^\d{2}:\d{2}/.test(e.time)).map(e => ({ time: e.time.slice(0, 5), title: e.title })),
  ].sort((a, b) => toMin(a.time) - toMin(b.time));
  const first = timed[0];
  const parts = [];
  if (first) {
    const h = Math.floor(toMin(first.time) / 60);
    parts.push(`${h < 12 ? '上午' : h < 18 ? '下午' : '晚上'} <b>${h % 12 || 12}:${pad(toMin(first.time) % 60)}</b> ${esc(shortTitle(first.title))}`);
  }
  const askN = data.ideas.filter(i => i.auto?.state === 'ask').length;
  if (askN) parts.push(`灵感 ${askN} 条等你定`);

  const err = todo.ok ? '' : `<section class="w today-card err glass" id="w-todo"><div class="hd">读不到 TODO.md</div><p class="t">${
    todo.error?.code === 'ENOENT' ? '还没有找到 TODO.md，可以先创建一个空白看板模板开始用。'
      : /EPERM|EACCES/.test(todo.error.code) ? 'macOS 没给这个程序读「文稿」文件夹的权限。从终端运行 <code>npm start</code> 启动，或在系统设置里给权限。'
        : esc(todo.error.message)
  }<br><code>${esc(todo.path)}</code></p>${todo.error?.code === 'ENOENT' ? '<div class="actions" style="margin-top:10px"><button class="btn mac-only" data-act="todo-init">创建空白 TODO.md（先看预览）</button></div>' : ''}</section>`;

  showPage({
    date: `${now.month}月${now.day}日 ${now.weekday.startsWith('星期') ? now.weekday : `星期${now.weekday.replace(/^周/, '')}`} · ${now.hour < 11 ? '上午' : now.hour < 13 ? '中午' : now.hour < 18 ? '下午' : '晚上'} ${pad(now.hour)}:${pad(now.minute)}`,
    title, briefHtml: parts.length ? parts.join('；') + '。' : '今天没有排了时间的事。', tools: '',
    board: `<div class="tgrid">${err || todayTodoW(items)}${todayW(items)}${ideasW()}${sleepW()}${moveW()}${screenW()}${outfitW()}${todayProjectsW()}</div>`,
    notes: `<p>¹ 成人每晚建议睡眠 7 小时或以上。依据：美国睡眠医学会（AASM）与睡眠研究学会（SRS）2015 年联合共识。</p>
    <p>待办实时读自 TODO.md${todo.mtime ? `（最后修改 ${new Date(todo.mtime).toLocaleString('zh-CN', { timeZone: now.timeZone, hour12: false })}）` : ''}；看板时区为 ${esc(now.timeZone)}。后台读自本机${sentinel ? `（${fmtTime(sentinel.generatedAt)}）` : ''}；${appleSources()}。</p>`,
  });
  }
  renderPanel();
}

function appleSources() {
  const h = health(), c = calendar(), t = screentime();
  const helper = m => (m < 1 ? '刚刚' : ` ${agoMin(m)}`);
  const parts = [
    h ? `健康读自 iPhone 快捷指令的导出（${ago(h.exportedAt)}）` : '',
    c ? `日程和提醒读自 Mac 上的日历和提醒事项（数据助手${helper(c.ageMinutes)}读的）` : '',
    t ? `屏幕使用时间读自这台 Mac 的应用使用记录（数据助手${helper(t.ageMinutes)}读的，是估算）` : '',
  ].filter(Boolean);
  return parts.length ? parts.join('；') : '健康、日程和屏幕使用时间还没读到真实数据';
}

/* ---------- 弹层 ---------- */
let lastFocus = null, toastTimer = null;
function sheet(html) {
  if (!$('#sheet').classList.contains('on')) lastFocus = document.activeElement;
  $('#sheetBody').innerHTML = html;
  $('#scrim').hidden = false; $('#sheet').hidden = false;
  void $('#sheet').offsetWidth; // 先排一次版，过渡才会从起点开始
  $('#scrim').classList.add('on'); $('#sheet').classList.add('on');
}
function closeSheet() {
  if (!$('#sheet').classList.contains('on')) { sheetKind = null; return; }
  sheetKind = null;
  $('#scrim').classList.remove('on'); $('#sheet').classList.remove('on');
  setTimeout(() => { if (!$('#sheet').classList.contains('on')) { $('#scrim').hidden = true; $('#sheet').hidden = true; } }, 260);
  if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 3200);
}

function openTodoAdd() {
  sheetKind = 'todo-add';
  sheet(`<span class="st">${ICON.you}加进待办</span><h3>放进 TODO.md 的「收件箱」</h3>
    <form class="form" id="todoAddForm" autocomplete="off">
      <label class="fld"><span>标题</span><input id="todoAddTitle" maxlength="200" placeholder="要做什么（简短一句）"></label>
      <label class="fld"><span>内容（可以空着）</span><textarea id="todoAddBody" rows="3" maxlength="2000" placeholder="补充说明、下一步或 [[projects/项目名]]"></textarea></label>
      <div class="actions" style="margin-top:4px"><button class="btn" type="submit">看改动</button><button class="lnk" type="button" data-act="edit-cancel">取消</button></div>
    </form>
    <p class="note">先给你看 TODO.md 的改动，点确认才写进去。不知道放哪一节时，先放收件箱最安全。</p>`);
  setTimeout(() => $('#todoAddTitle')?.focus(), 60);
  $('#todoAddForm').onsubmit = e => {
    e.preventDefault();
    const title = $('#todoAddTitle').value.trim();
    if (!title) { toast('标题不能空着。'); return; }
    previewEdit({ op: 'add', title, body: $('#todoAddBody').value.trim() });
  };
}

function openTodo(key) {
  const t = data.todo.items.find(x => x.key === key);
  if (!t) return;
  const frozen = t.status === 'frozen' || t.status === 'done';
  const statusSeg = frozen ? '' : `<div class="row"><div class="k">急不急、该谁动（决定颜色浓淡；只存在这台 Mac，不改 TODO.md）</div>
    <div class="seg" data-seg="status" data-key="${esc(t.key)}">${[['today', '今天'], ['you', '你来做'], ['assist', '交给助手'], ['wait', '在等别人'], ['overdue', '过期待核']].map(([v, l]) => `<button data-v="${v}" aria-pressed="${t.status === v}">${l}</button>`).join('')}</div>
    ${t.status !== t.statusAuto ? `<p class="tag" style="margin-top:8px">自动判断是「${STATUS_TEXT[t.statusAuto]}」，<button class="lnk" style="font-size:12px;min-height:0" data-act="reset-hint" data-key="${esc(t.key)}">改回自动</button></p>` : ''}</div>`;
  const defaultDate = `${pad(data.now.month)}-${pad(data.now.day)}`;
  const schedPart = frozen ? '' : `<form class="row sched-row" id="todoSchedForm" data-key="${esc(t.key)}" autocomplete="off"><div class="k">改期 / 定时间（会改 TODO.md，先给你看改动）</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px">
      <input id="todoSchedDate" maxlength="10" placeholder="MM-DD" value="${esc(defaultDate)}" aria-label="日期" style="width:92px;font:inherit;font-size:14px;color:var(--ink);background:var(--chip);border:1px solid var(--track);border-radius:10px;padding:6px 10px">
      <input id="todoSchedTime" maxlength="5" placeholder="HH:MM 可空" value="${esc(t.time || '')}" aria-label="时间" style="width:104px;font:inherit;font-size:14px;color:var(--ink);background:var(--chip);border:1px solid var(--track);border-radius:10px;padding:6px 10px">
      <button class="lnk" type="submit">排进这天 ›</button>
    </div></form>`;
  sheetKind = 'todo';
  sheet(`<div style="--tc:${domainOf(t).rgb}">${statusEl(t)}<h3>${esc(displayTitle(t))}</h3>${areaEl(t)}
    ${t.next ? `<div class="row"><div class="k">下一步</div><div class="nx"><span class="ck static"></span><span class="t">${esc(cleanNext(t.next))}${t.time ? `（${t.time}）` : ''}</span></div></div>` : ''}
    ${t.tidy ? `<div class="row"><div class="k">提醒</div><p class="tag">${esc(tidyText(t.tidy))}</p></div>` : ''}
    <div class="row"><div class="k">TODO.md 第 ${t.line} 行原文</div><div class="full">${esc(t.body)}</div></div>
    <div class="row"><div class="k">分量（决定格子大小；会改 TODO.md，先给你看改动）</div>
      <div class="seg" data-seg="tier" data-key="${esc(t.key)}">${t.tier === 'inbox' ? '<button disabled aria-pressed="true">收件箱</button>' : ''}${MOVE_TO.map(v => `<button data-v="${v}" aria-pressed="${t.tier === v}"${t.tier === v ? ' disabled' : ''}>${TIERS[v]}</button>`).join('')}</div></div>
    ${schedPart}
    ${statusSeg}
    <div class="actions"><button class="btn" data-act="todo-done" data-key="${esc(t.key)}">${frozen ? '不做了，移出看板' : '做完了，勾掉'}</button></div>
    <div class="links">${t.card ? `<a href="${obsidian(t.card)}">在 Obsidian 打开项目卡</a>` : ''}<a href="${obsidian('TODO')}">打开 TODO.md</a></div></div>`);
}

/* ---------- 改 TODO.md：先预览改动，确认后才写 ---------- */
let pendingEdit = null; // { payload, pre }
async function previewEdit(payload) {
  try {
    const pre = await api('/api/todo/preview', { method: 'POST', body: JSON.stringify(payload) });
    pendingEdit = { payload, pre };
    showEditConfirm();
  } catch (err) {
    toast(`算不出改动：${err.message}`);
  }
}
const diffHTML = d => d.map(x => `<div class="dl ${x.type === '-' ? 'del' : 'add'}"><span class="ln">${x.type === '-' ? '删' : '加'} ${x.line}</span>${esc(x.text) || '（空行）'}</div>`).join('');
function showEditConfirm() {
  const { pre } = pendingEdit;
  const file = pre.file || 'TODO.md'; // 写进灵感记录时服务端会给出 archive/灵感记录.md
  sheetKind = 'edit';
  sheet(`<span class="st">确认改动</span><h3>${esc(pre.summary)}</h3>
    <p class="why">点确认才会写进 ${esc(file)}${pre.recordDiff ? '，同时在 archive/行动记录.md 顶部记一行' : ''}。写之前会再核对一次：这期间文件被别人改过，就不写，让你重新看。</p>
    <div class="row"><div class="k">${esc(file)} 的改动</div><div class="diff">${diffHTML(pre.diff)}</div></div>
    ${pre.recordDiff ? `<div class="row"><div class="k">行动记录的改动</div><div class="diff">${diffHTML(pre.recordDiff)}</div></div>` : ''}
    <div class="actions"><button class="btn" data-act="edit-apply">确认，写进${pre.file ? '灵感记录' : ' TODO.md'}</button><button class="lnk" data-act="edit-cancel">算了</button></div>`);
}
async function applyEdit(btn) {
  if (!pendingEdit) return;
  const { payload, pre } = pendingEdit;
  btn.disabled = true;
  btn.textContent = '正在写…';
  try {
    const res = await api('/api/todo/apply', {
      method: 'POST',
      body: JSON.stringify({ ...payload, baseHash: pre.baseHash, ...(pre.recordHash ? { recordHash: pre.recordHash } : {}) }),
    });
    pendingEdit = null;
    closeSheet();
    await load();
    const left = res.ideaLeft ? '但这条灵感没删掉，手动删一下。' : '';
    toast(pre.file ? `${res.summary}了。${left}` : `${res.summary}，已经写进 TODO.md。${left}`);
  } catch (err) {
    if (err.code === 'STALE' || /被改过/.test(err.message)) {
      await load();
      let canRetry = true;
      if (payload.raw) {
        const freshItem = (data?.todo?.items || []).find(x => x.raw === payload.raw);
        if (freshItem) pendingEdit.payload = { ...payload, line: freshItem.line, raw: freshItem.raw };
        else canRetry = false;
      }
      if (canRetry && sheetKind === 'edit') {
        const msg = `${pre.file ? '灵感记录' : 'TODO.md'}刚被别处改过，你写的草稿已保留。`;
        const errEl = $('#editStaleErr');
        if (errEl) errEl.textContent = msg;
        else $('#sheetBody .actions')?.insertAdjacentHTML('beforebegin', `<p class="bad" id="editStaleErr" role="alert" style="margin-top:10px">${msg}</p>`);
        btn.disabled = false;
        btn.dataset.act = 'edit-repreview';
        btn.textContent = '按最新版重新看改动';
        toast('文件刚被改过，点一下可按最新版重新看改动。');
        return;
      }
      pendingEdit = null;
      closeSheet();
      toast(`${pre.file ? '灵感记录' : 'TODO.md'}刚被别处改过，这一条找不到了，已经刷新。`);
      return;
    }
    pendingEdit = null;
    closeSheet();
    await load();
    toast(`没写成：${err.message}`);
  }
}
function todoRef(key) {
  const t = data.todo.items.find(x => x.key === key);
  return t ? { line: t.line, raw: t.raw } : null;
}
async function setHint(key, status) {
  try {
    await api(`/api/hints/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ status }) });
    await load();
    openTodo(key);
    toast(status ? `改成「${STATUS_TEXT[status]}」，颜色浓淡跟着变了。` : '改回自动判断了。');
  } catch (err) {
    toast(`没改成：${err.message}`);
  }
}

let deepseekUsage = null, deepseekUsageLoaded = false;
let sortingIdeaId = null;
let openIdeaId = null, openIdeaSorting = false; // 正开着的那条灵感在分拣中：出结果后跟着刷新

async function refreshDeepseekUsage(reopenId) {
  deepseekUsageLoaded = true;
  try {
    deepseekUsage = await api('/api/deepseek/usage');
    if (reopenId && sheetKind === 'idea') openIdea(reopenId);
    else if (panel === 'ideas' && data) paint();
  } catch { /* ignore */ }
}

function deepseekUsageLine() {
  const spent = deepseekUsage ? Number(deepseekUsage.spentYuan || 0).toFixed(2) : '0.00';
  const cap = deepseekUsage ? deepseekUsage.capYuan : 30;
  return `<p class="note" style="margin-top:14px">本月 DeepSeek 已花 ¥${spent} / ¥${cap}</p>`;
}

let pendingFollowup = ''; // 正在追问的那句话：等 DeepSeek 时显示出来，失败了放回输入框

// draft：重画后放回追问框的字
function openIdea(id, draft = '') {
  const i = data.ideas.find(x => x.id === id);
  if (!i) return;
  openIdeaId = id;
  openIdeaSorting = ideaSorting(i);
  // 重画弹层时别把正在打的追问冲掉
  const typing = $('#followForm')?.dataset.id === id ? $('#followInput').value : '';
  sheetKind = 'idea';
  if (!deepseekUsage) refreshDeepseekUsage(id);
  const busy = sortingIdeaId === i.id;
  const s = i.suggestion;
  const sortBtn = `<button class="${s ? 'lnk' : 'btn'} mac-only" data-act="idea-sort" data-id="${esc(i.id)}"${busy ? ' disabled' : ''}>${busy ? (pendingFollowup ? '在改…' : '分拣中…') : (s ? '重新分拣' : '让 DeepSeek 分拣')}</button>`;
  const del = `<button class="lnk" data-act="del-idea" data-id="${esc(i.id)}">删掉这条</button>`;
  let head = `<span class="st">${ICON.wait}待分拣</span>`;
  let detail = `<p class="why">${esc(ago(i.createdAt))}在${i.source === 'feishu' ? '飞书上' : '这台 Mac 上'}记的。可以点下面让 DeepSeek 先判断要不要做，或者自己决定。</p>`;
  let actions = `${sortBtn}<button class="btn" data-act="idea-add" data-id="${esc(i.id)}">加入待办</button><button class="lnk" data-act="idea-note" data-id="${esc(i.id)}">写进灵感记录</button>${del}`;
  if (!s && ideaSorting(i)) {
    head = `<span class="st">${ICON.assist}DeepSeek 分拣中…</span>`;
    detail = '<p class="why">刚记下，DeepSeek 正在判断：清楚的小事会直接加进待办，没用的直接删，拿不准的留在这里等你定。一般几十秒。</p>';
    actions = del;
  } else if (!s && i.auto?.state === 'failed') {
    const why = { NO_KEY: '还没把 key 放进钥匙串', BUDGET: '本月 DeepSeek 花费到上限了', BAD_KEY: 'key 不对', BAD_REPLY: 'DeepSeek 返回的格式不对', TIMEOUT: 'DeepSeek 思考超过 90 秒超时了' }[i.auto.code] || '连不上 DeepSeek';
    detail = `<p class="why">自动分拣没成功（${esc(why)}）。可以再让 DeepSeek 分拣一次，或者自己决定。</p>`;
  } else if (!s && i.auto?.state === 'ask' && i.auto.askWhy) {
    detail = `<p class="why"><b>要你定：</b>${esc(i.auto.askWhy)}</p>` + detail;
  }

  if (s) {
    const lines = `${s.body ? `<p>${esc(s.body)}</p>` : ''}${s.project ? `<p class="path">项目：${esc(s.project)}</p>` : ''}${s.reason ? `<p class="path">理由：${esc(s.reason)}</p>` : ''}`;
    detail = `<ul class="list" style="margin-top:12px"><li><b>${esc(s.title)}</b>${lines}</li></ul>`;
    if (i.auto?.state === 'ask') detail = `<p class="why"><b>要你定：</b>${esc(i.auto.askWhy)}</p>` + detail;
    if (s.kind === 'todo') {
      head = `<span class="st">${ICON.you}建议加入待办</span>`;
      actions = `<button class="btn" data-act="idea-add" data-id="${esc(i.id)}">照这个加入待办</button>${sortBtn}${del}`;
    } else {
      head = `<span class="st">${ICON.assist}建议写成汇报，不用做</span>`;
      if (s.report) detail += `<div class="report" id="ideaReport">${esc(s.report)}</div>`;
      detail += '<p class="hint">可以写进 vault 的 archive/灵感记录.md：写之前先给你看改动，写好后这条从收件箱删掉。</p>';
      actions = `<button class="btn" data-act="idea-note" data-id="${esc(i.id)}">写进灵感记录</button>${s.report ? `<button class="lnk" data-act="idea-copy" data-id="${esc(i.id)}">复制汇报</button>` : ''}${sortBtn}<button class="lnk" data-act="idea-add" data-id="${esc(i.id)}">加入待办</button>${del}`;
    }
    // 用户追问过的话，正在等的那句排在最后
    const asked = (i.chat || []).filter(c => c.role === 'user').map(c => c.content);
    const said = busy && pendingFollowup ? [...asked, pendingFollowup] : asked;
    if (said.length) detail += `<div class="asked">${said.map((t, n) => `<p><b>你：</b>${esc(t)}${busy && pendingFollowup && n === said.length - 1 ? '<span class="tag"> · DeepSeek 在想…</span>' : ''}</p>`).join('')}</div>`;
    const left = FOLLOW_MAX - asked.length;
    detail += left > 0
      ? `<form class="cap-in follow mac-only" id="followForm" data-id="${esc(i.id)}" autocomplete="off"><input id="followInput" maxlength="500" placeholder="${busy ? 'DeepSeek 在想…' : `不满意？告诉 DeepSeek 怎么改（还能追问 ${left} 次）`}" aria-label="追问 DeepSeek"${busy ? ' disabled' : ''}><button class="go" type="submit" aria-label="发给 DeepSeek"${busy ? ' disabled' : ''}>${IC.send}</button></form>`
      : `<p class="hint">已经追问 ${FOLLOW_MAX} 次了；还不满意可以点「重新分拣」从头来。</p>`;
  }

  sheet(`${head}<p class="q">「${esc(i.text)}」</p>${detail}<div class="actions">${actions}</div>${deepseekUsageLine()}`);
  if (!busy && (draft || typing) && $('#followInput')) $('#followInput').value = draft || typing;
}

// followup 为空：从头分拣（对话清空）；有字：带着之前的建议追问
async function sortIdea(id, followup = '') {
  if (sortingIdeaId) return;
  sortingIdeaId = id;
  pendingFollowup = followup;
  if (followup || sheetKind === 'idea') openIdea(id);
  else paint();
  try {
    const res = await api(`/api/ideas/${encodeURIComponent(id)}/sort`, { method: 'POST', body: JSON.stringify(followup ? { followup } : {}) });
    if (res.usage) deepseekUsage = { ...(deepseekUsage || {}), ...res.usage };
    sortingIdeaId = null;
    pendingFollowup = '';
    await load();
    if (sheetKind === 'idea') openIdea(id);
    toast(followup ? 'DeepSeek 按你说的改好了。' : res.suggestion?.kind === 'todo' ? 'DeepSeek 建议加入待办。' : 'DeepSeek 建议写成汇报，不用做。');
  } catch (err) {
    sortingIdeaId = null;
    pendingFollowup = '';
    await refreshDeepseekUsage();
    if (sheetKind === 'idea') openIdea(id, followup);
    else if (data) paint();
    const msg = {
      NO_KEY: '还没把 key 放进钥匙串',
      BUDGET: '本月已到上限',
      BAD_KEY: 'key 不对',
      BUSY: 'DeepSeek 还在忙上一条',
      CHAT_LIMIT: `已经追问 ${FOLLOW_MAX} 次了`,
      NO_SUGGESTION: '先分拣一次再追问',
      BAD_FOLLOWUP: '追问要写 1–500 个字',
      TIMEOUT: 'DeepSeek 思考超过 90 秒超时了，稍后再试',
      BAD_REPLY: 'DeepSeek 返回的格式不对，稍后再试',
      PRIVATE: err.message || '包含敏感信息，不发给 DeepSeek',
    }[err.code] || err.message || '稍后再试';
    toast(`${followup ? '没改成' : '没分拣成'}：${msg}`);
  }
}

async function copyReport(id) {
  const report = data.ideas.find(x => x.id === id)?.suggestion?.report;
  if (!report) return;
  try {
    await navigator.clipboard.writeText(report);
    toast('汇报复制好了。');
  } catch {
    // 有的窗口不让网页直接写剪贴板：把汇报选中，按 ⌘C 就行
    const el = $('#ideaReport');
    if (el) getSelection().selectAllChildren(el);
    toast('汇报选中了，按 ⌘C 复制。');
  }
}

// 灵感 → TODO.md 的「收件箱」：先改标题和内容，再看改动，确认后写入并删掉这条灵感
function openIdeaAdd(id) {
  const i = data.ideas.find(x => x.id === id);
  if (!i) return;
  const text = i.text.trim();
  const cut = text.search(/[。！？!?\n]/);
  const head = cut === -1 ? text : text.slice(0, cut);
  const fallbackTitle = head.length > 30 ? head.slice(0, 30) : head;
  const fallbackBody = text.slice(fallbackTitle.length).replace(/^[。！？!?\s]+/, '');
  const s = i.suggestion;
  const title = s?.title || fallbackTitle;
  // DeepSeek 认出了项目就在内容末尾带上项目卡链接，看板按它上色
  const body = s ? [s.body || '', s.project ? `[[projects/${s.project}]]` : ''].filter(Boolean).join(' ') : fallbackBody;
  sheetKind = 'idea-add';
  sheet(`<span class="st">${ICON.you}加入待办</span><h3>放进 TODO.md 的「收件箱」</h3>
    <form class="form" id="ideaAddForm" autocomplete="off">
      <label class="fld"><span>标题</span><input id="addTitle" maxlength="200" value="${esc(title)}"></label>
      <label class="fld"><span>内容（可以空着）</span><textarea id="addBody" rows="3" maxlength="2000">${esc(body)}</textarea></label>${s?.project ? '\n      <p class="hint" style="margin-top:0">内容末尾的 [[projects/…]] 是 DeepSeek 认出的项目，看板按它上色；不对可以改或删掉。</p>' : ''}
      <div class="actions" style="margin-top:4px"><button class="btn" type="submit">看改动</button><button class="lnk" type="button" data-act="idea" data-id="${esc(i.id)}">返回</button></div>
    </form>
    <p class="note">先给你看 TODO.md 的改动，点确认才写。写进去以后，这条灵感会从中控台的收件箱里删掉。</p>`);
  $('#ideaAddForm').onsubmit = e => {
    e.preventDefault();
    const t = $('#addTitle').value.trim();
    if (!t) { toast('标题不能空着。'); return; }
    previewEdit({ op: 'add', title: t, body: $('#addBody').value.trim(), ideaId: i.id });
  };
}
// 灵感 → vault 的 archive/灵感记录.md：先改标题和汇报，再看改动，确认后写入并删掉这条灵感
function openIdeaNote(id) {
  const i = data.ideas.find(x => x.id === id);
  if (!i) return;
  const s = i.suggestion || {};
  const raw = i.text.trim();
  const cut = raw.search(/[。！？!?\n]/);
  const head = cut === -1 ? raw : raw.slice(0, cut);
  const fallbackTitle = head.length > 30 ? head.slice(0, 30) : head;
  sheetKind = 'idea-note';
  sheet(`<span class="st">${ICON.assist}写进灵感记录</span><h3>放进 vault 的 archive/灵感记录.md</h3>
    <form class="form" id="ideaNoteForm" autocomplete="off">
      <label class="fld"><span>标题</span><input id="noteTitle" maxlength="200" value="${esc(s.title || fallbackTitle)}"></label>
      <label class="fld"><span>汇报</span><textarea id="noteBody" rows="7" maxlength="2000">${esc(s.report || s.body || raw)}</textarea></label>${s.project ? `
      <label class="chk"><input type="checkbox" id="noteProject" checked>带上项目卡链接 [[projects/${esc(s.project)}]]</label>` : ''}
      <div class="actions" style="margin-top:4px"><button class="btn" type="submit">看改动</button><button class="lnk" type="button" data-act="idea" data-id="${esc(i.id)}">返回</button></div>
    </form>
    <p class="note">新的一条放在最上面，带上日期和你的原话。先给你看改动，点确认才写；写好后这条灵感会从中控台的收件箱里删掉。</p>`);
  $('#ideaNoteForm').onsubmit = e => {
    e.preventDefault();
    const title = $('#noteTitle').value.trim(), body = $('#noteBody').value.trim();
    if (!title || !body) { toast('标题和汇报都不能空着。'); return; }
    const project = s.project && $('#noteProject')?.checked ? s.project : '';
    previewEdit({ op: 'note', title, body, project, quote: i.text, ideaId: i.id });
  };
}
async function delIdea(btn) {
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1';
    btn.textContent = '确定删掉？再点一次';
    btn.style.color = '#ff3b30';
    return;
  }
  try {
    await api(`/api/ideas/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
    closeSheet();
    await load();
    toast('已移到「最近处理与回收站」，点「放回灵感」可找回。');
  } catch (err) {
    toast(`没删成：${err.message}`);
  }
}
async function addIdea(text) {
  try {
    await api('/api/ideas', { method: 'POST', body: JSON.stringify({ text }) });
    await load();
    toast(data.autoSort?.enabled ? '记下了，DeepSeek 正在分拣。' : '记下了，点开可以让 DeepSeek 帮你分拣。');
    return true;
  } catch (err) {
    toast(`没记上：${err.message}`);
    return false;
  }
}

// 自动分拣：有灵感在分拣中就 3 秒刷新一次；处理完了弹一句告诉用户结果
let seenAuto = null, autoPoll = null;
function watchAuto() {
  const recent = data.autoSort?.recent || [];
  if (seenAuto) {
    const fresh = recent.filter(r => !seenAuto.has(r.logId));
    if (fresh.length === 1) toast(fresh[0].action === 'added' ? `DeepSeek 已把「${fresh[0].title}」加进待办收件箱。` : `DeepSeek 判断「${fresh[0].title}」不用做，已删掉（可在记录里放回）。`);
    else if (fresh.length > 1) toast(`DeepSeek 自动处理了 ${fresh.length} 条灵感。`);
  }
  seenAuto = new Set(recent.map(r => r.logId));
  clearTimeout(autoPoll);
  // 页面在后台就不轮询（回到前台时 visibilitychange 会刷新一次，接着看）
  if (data.ideas.some(ideaSorting) && document.visibilityState === 'visible') autoPoll = setTimeout(load, 3000);
  if (sheetKind === 'idea-auto-log') openAutoLog();
  if (sheetKind === 'idea' && !sortingIdeaId && openIdeaSorting) {
    if (data.ideas.some(i => i.id === openIdeaId)) openIdea(openIdeaId);
    else closeSheet(); // 被自动处理掉了，上面已经弹过结果
  }
}
function openAutoLog() {
  const recent = data.autoSort?.recent || [];
  sheetKind = 'idea-auto-log';
  const rows = recent.map(r => {
    const what = r.action === 'added'
      ? (r.undone ? '自动加进待办，已撤回' : r.by === 'mac' ? '你在 Mac 上加进了待办收件箱' : r.by === 'feishu' ? '你在飞书上加进了待办收件箱' : '加进了待办收件箱')
      : r.action === 'noted'
        ? '写进了灵感记录'
        : r.restored
          ? '删掉过，已放回灵感'
          : r.by === 'mac'
            ? '你在 Mac 上删掉了'
            : r.by === 'feishu'
              ? '你在飞书上删掉了'
              : '判断不用做，删掉了';
    const back = r.action === 'dropped' && !r.restored
      ? `<button class="lnk mac-only" data-act="idea-restore" data-id="${esc(r.logId)}">放回灵感</button>`
      : (r.action === 'added' && !r.by && r.addedRaw && !r.undone
          ? `<button class="lnk" data-act="idea-undo-add" data-id="${esc(r.logId)}">撤回入箱</button>`
          : '');
    return `<li><b>${esc(r.title || '处理记录')}</b><p class="path">${esc(what)} · <span class="ago">${esc(ago(r.at))}</span></p><p>「${esc(r.text)}」</p>${r.reason ? `<p class="path">理由：${esc(r.reason)}</p>` : ''}${r.report ? `<div class="report">${esc(r.report)}</div>` : ''}${back}</li>`;
  }).join('');
  sheet(`<span class="st">${ICON.assist}最近处理与回收站</span><h3>最近 ${recent.length} 条</h3>
    <ul class="list" style="margin-top:12px">${rows || '<li>还没有。</li>'}</ul>
    <p class="note">自动加进 TODO.md「收件箱」的可以点「撤回入箱」（不会记进完成记录）；删掉的点「放回灵感」就回到收件箱，放回的不再自动分拣。</p>`);
}
async function restoreIdea(logId) {
  try {
    await api(`/api/ideas/auto/${encodeURIComponent(logId)}/restore`, { method: 'POST', body: '{}' });
    await load();
    toast('放回灵感收件箱了。');
  } catch (err) {
    toast(`没放回：${err.message}`);
  }
}
async function undoIdeaAdd(logId) {
  try {
    await api(`/api/ideas/auto/${encodeURIComponent(logId)}/undo`, { method: 'POST', body: '{}' });
    await load();
    toast('已从 TODO.md 收件箱撤回并放回灵感。');
  } catch (err) {
    toast(`没撤回：${err.message}`);
  }
}
function openCapture() {
  const autoNote = data?.autoSort?.enabled
    ? '记下后 DeepSeek 自动分拣：清楚的小事直接进待办，没用的直接删，拿不准的留着等你定。'
    : '记下后先进灵感收件箱，打开右上角「事项 → 灵感」可手动分拣、加入待办或写进灵感记录。';
  sheet(`<span class="st">${ICON.you}记灵感</span><h3>想到什么，记下来。</h3>
    <form class="cap-in" id="sheetCap" autocomplete="off" style="margin-top:16px;height:48px"><input id="sheetCapInput" placeholder="一句话就行" aria-label="记灵感" enterkeyhint="send" maxlength="2000"><button class="go" type="submit" aria-label="记下">${IC.send}</button></form>
    <p class="note">${autoNote}</p>`);
  setTimeout(() => $('#sheetCapInput').focus(), 60);
}

/* ---------- 外观 ---------- */
function savedTheme() {
  try { return localStorage.getItem('cc-theme'); } catch { return null; }
}
function applyTheme() {
  const auto = data && (data.now.hour >= 19 || data.now.hour < 6) ? 'dark' : 'light';
  const t = savedTheme() || auto;
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.sky = skyOf(data ? data.now.hour : new Date().getHours());
  $('#themeBtn').innerHTML = t === 'dark' ? SUN : MOON;
}

/* ---------- 事件 ---------- */
function applySearchInput(el) {
  if (!data) return;
  if (el.id === 'todoSearch') {
    todoFilter.q = el.value;
    if ($('#todoClearQ')) $('#todoClearQ').hidden = !el.value;
    if ($('#todoResults')) $('#todoResults').innerHTML = todoResultsHtml(data.todo, todoFilter, todoTools());
  } else if (el.id === 'ideaSearch') {
    ideaFilter.q = el.value;
    if ($('#ideaClearQ')) $('#ideaClearQ').hidden = !el.value;
    if ($('#ideaResults')) $('#ideaResults').innerHTML = ideasResultsHtml(data, ideaFilter, ideasTools());
  }
}

let searchComposing = false;
document.addEventListener('compositionstart', e => {
  if (e.target.matches('#todoSearch, #ideaSearch')) searchComposing = true;
});
document.addEventListener('compositionend', e => {
  if (!e.target.matches('#todoSearch, #ideaSearch')) return;
  searchComposing = false;
  applySearchInput(e.target);
});
document.addEventListener('input', e => {
  if (e.target.matches('#todoSearch, #ideaSearch') && !searchComposing && !e.isComposing) {
    applySearchInput(e.target);
  }
});
document.addEventListener('change', e => {
  if (!data) return;
  if (e.target.id === 'todoDomain') { todoFilter.domain = e.target.value; paint(); }
  else if (e.target.id === 'ideaProject') { ideaFilter.project = e.target.value; paint(); }
  else if (e.target.id === 'wardrobeFileInput' && e.target.files?.length) {
    enqueueWardrobeFiles([...e.target.files]);
    e.target.value = '';
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'wardrobeNameInput' && wardrobeDraft.queue[0]) wardrobeDraft.queue[0].name = e.target.value;
  else if (e.target.id === 'skillSearch') {
    skillFilter.q = e.target.value;
    $('#skillList').innerHTML = skillsListHtml(skills, skillFilter);
  }
  else if (e.target.id === 'wardrobeCityInput') weatherSearch.query = e.target.value;
  else if (e.target.id === 'sheetItemName' && sheetItemDraft) sheetItemDraft.name = e.target.value;
});
document.addEventListener('dragover', e => {
  // 页面任何地方拖入文件都拦住默认跳转，防止 WKWebView/Safari 整个窗口变成那张图
  const types = e.dataTransfer?.types;
  if (types && [...types].includes('Files')) e.preventDefault();
  const dz = e.target.closest?.('#wardrobeDrop');
  if (dz) dz.classList.add('over');
});
document.addEventListener('dragleave', e => {
  const dz = e.target.closest?.('#wardrobeDrop');
  if (dz) dz.classList.remove('over');
});
document.addEventListener('drop', e => {
  const hasFiles = Boolean(e.dataTransfer?.files?.length);
  if (hasFiles) e.preventDefault();
  const dz = e.target.closest?.('#wardrobeDrop');
  if (!dz) return;
  dz.classList.remove('over');
  if (hasFiles) enqueueWardrobeFiles([...e.dataTransfer.files]);
});

document.addEventListener('click', e => {
  const filterEl = e.target.closest('[data-todo-tier],[data-todo-status],[data-todo-reset],#todoClearQ,[data-idea-status],[data-idea-kind],[data-idea-source],[data-idea-reset],#ideaClearQ');
  if (filterEl && !filterEl.disabled && data) {
    if (filterEl.dataset.todoTier) { todoFilter.tier = filterEl.dataset.todoTier; paint(); }
    else if (filterEl.dataset.todoStatus) { todoFilter.status = filterEl.dataset.todoStatus; paint(); }
    else if (filterEl.dataset.todoReset) { todoFilter = { ...DEFAULT_TODO_FILTER }; paint(); }
    else if (filterEl.id === 'todoClearQ') {
      todoFilter.q = '';
      const inp = $('#todoSearch');
      if (inp) { inp.value = ''; inp.focus(); }
      filterEl.hidden = true;
      if ($('#todoResults')) $('#todoResults').innerHTML = todoResultsHtml(data.todo, todoFilter, todoTools());
    } else if (filterEl.dataset.ideaStatus) { ideaFilter.status = filterEl.dataset.ideaStatus; paint(); }
    else if (filterEl.dataset.ideaKind) { ideaFilter.kind = filterEl.dataset.ideaKind; paint(); }
    else if (filterEl.dataset.ideaSource) { ideaFilter.source = filterEl.dataset.ideaSource; paint(); }
    else if (filterEl.dataset.ideaReset) { ideaFilter = { ...DEFAULT_IDEAS_FILTER }; paint(); }
    else if (filterEl.id === 'ideaClearQ') {
      ideaFilter.q = '';
      const inp = $('#ideaSearch');
      if (inp) { inp.value = ''; inp.focus(); }
      filterEl.hidden = true;
      if ($('#ideaResults')) $('#ideaResults').innerHTML = ideasResultsHtml(data, ideaFilter, ideasTools());
    }
    return;
  }

  const el = e.target.closest('[data-act],[data-soon],[data-view],[data-panel],[data-svc-id],[data-jump],[data-seg] button');
  if (!el) {
    if (!e.target.closest('button, a, input, select, textarea, label')) {
      const todoCard = e.target.closest('[data-card-open]');
      if (todoCard) { openTodo(todoCard.dataset.cardOpen); return; }
      const ideaCard = e.target.closest('[data-idea-open]');
      if (ideaCard) { openIdea(ideaCard.dataset.ideaOpen); return; }
    }
    return;
  }
  if (el.disabled) return;
  if (el.dataset.panel) { openPanel(el.dataset.panel); return; }
  const segBox = el.closest('[data-seg]');
  if (segBox) {
    if (segBox.dataset.seg === 'tier') {
      const ref = todoRef(segBox.dataset.key);
      if (ref) previewEdit({ op: 'move', ...ref, toTier: el.dataset.v });
    } else setHint(segBox.dataset.key, el.dataset.v);
    return;
  }
  if (el.dataset.view) {
    e.preventDefault();
    setView(el.dataset.view);
    return;
  }
  if (el.dataset.soon) {
    e.preventDefault();
    toast(`「${el.dataset.soon}」这一页下一步做，现在先看总览。`);
    return;
  }
  if (el.dataset.jump) {
    if (view !== 'overview') setView('overview');
    const target = el.dataset.jump === 'top' ? document.body : document.getElementById(el.dataset.jump);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const act = el.dataset.act;
  if (act === 'panel-open') { if (panel) closePanel(); else openPanel('todo'); }
  else if (act === 'panel-close') closePanel();
  else if (act === 'open') openTodo(el.dataset.key);
  else if (act === 'todo-new') openTodoAdd();
  else if (act === 'todo-init') previewEdit({ op: 'init' });
  else if (act === 'todo-done') {
    e.stopPropagation();
    const ref = todoRef(el.dataset.key);
    if (ref) previewEdit({ op: 'complete', ...ref });
  } else if (act === 'edit-apply') applyEdit(el);
  else if (act === 'edit-repreview' && pendingEdit) previewEdit(pendingEdit.payload);
  else if (act === 'edit-cancel') { pendingEdit = null; closeSheet(); }
  else if (act === 'idea-sort') sortIdea(el.dataset.id);
  else if (act === 'idea-copy') copyReport(el.dataset.id);
  else if (act === 'copy') {
    Promise.resolve().then(() => navigator.clipboard.writeText(el.dataset.text))
      .then(() => toast('已复制'), () => toast('复制不了，请手动选中'));
  }
  else if (act === 'idea-note') openIdeaNote(el.dataset.id);
  else if (act === 'idea-add') openIdeaAdd(el.dataset.id);
  else if (act === 'idea') openIdea(el.dataset.id);
  else if (act === 'del-idea') delIdea(el);
  else if (act === 'idea-auto-log') openAutoLog();
  else if (act === 'idea-restore') restoreIdea(el.dataset.id);
  else if (act === 'idea-undo-add') undoIdeaAdd(el.dataset.id);
  else if (act === 'reset-hint') setHint(el.dataset.key, null);
  else if (act === 'feishu') openFeishu();
  else if (act === 'health') { if (health()) setView('body'); else openHealthSetup(); }
  else if (act === 'health-detail') openHealth();
  else if (act === 'health-setup') openHealthSetup();
  else if (act === 'body-metric') {
    const html = metricSheet(el.dataset.key, health(), bodyTools());
    if (html) { sheetKind = 'body-metric'; sheet(html); }
  }
  else if (act === 'schedule') openSchedule();
  else if (act === 'screen') openScreen();
  else if (act === 'explain') runExplain(el.dataset.kind);
  else if (act === 'storage') openStorage();
  else if (act === 'tasks') openTasks();
  else if (act === 'rules') openRules();
  else if (act === 'skills') openSkills();
  else if (act === 'skill-tool') { skillFilter.tool = el.dataset.tool; openSkills(); }
  else if (act === 'recap-range') { recapRange = el.dataset.range; recap = null; recapError = null; loadRecap().then(paint); paint(); }
  else if (act === 'recap-say') saySummary(recapRange);
  else if (act === 'wardrobe-tag') {
    const cur = wardrobeDraft.queue[0];
    if (!cur) return;
    if (el.dataset.field === 'waterproof') cur.waterproof = !cur.waterproof;
    else {
      cur[el.dataset.field] = el.dataset.val;
      if (el.dataset.field === 'cat' && cur.cat !== '外套' && cur.cat !== '鞋') cur.waterproof = false;
    }
    paint();
  }
  else if (act === 'wardrobe-skip') { wardrobeDraft.queue.shift(); paint(); }
  else if (act === 'wardrobe-save') saveWardrobeItem();
  else if (act === 'wardrobe-item') openWardrobeItem(el.dataset.id);
  else if (act === 'sheet-wardrobe-tag' && sheetItemDraft) {
    if (el.dataset.field === 'waterproof') sheetItemDraft.waterproof = !sheetItemDraft.waterproof;
    else {
      sheetItemDraft[el.dataset.field] = el.dataset.val;
      if (el.dataset.field === 'cat' && sheetItemDraft.cat !== '外套' && sheetItemDraft.cat !== '鞋') sheetItemDraft.waterproof = false;
    }
    const item = (wardrobe ?? []).find(x => x.id === sheetItemDraft.id);
    if (item) sheet(wardrobeItemSheet(item, sheetItemDraft, { today: todayKey() }));
  }
  else if (act === 'sheet-wardrobe-skip' && sheetItemDraft) {
    patchWardrobeItem(sheetItemDraft.id, { skipDays: Number(el.dataset.days) }, false);
  }
  else if (act === 'sheet-wardrobe-save' && sheetItemDraft) {
    const nameIn = $('#sheetItemName');
    const name = (nameIn ? nameIn.value : sheetItemDraft.name).trim();
    patchWardrobeItem(sheetItemDraft.id, {
      name,
      cat: sheetItemDraft.cat,
      warm: sheetItemDraft.warm,
      occ: sheetItemDraft.occ,
      waterproof: (sheetItemDraft.cat === '外套' || sheetItemDraft.cat === '鞋') ? Boolean(sheetItemDraft.waterproof) : false,
    }, true);
  }
  else if (act === 'sheet-wardrobe-delete') deleteWardrobeItem(el.dataset.id);
  else if (act === 'wardrobe') setView('wardrobe');
  else if (act === 'weather-search') searchWeatherCity();
  else if (act === 'weather-pick') pickWeatherCity(Number(el.dataset.idx));
  else if (act === 'weather-change') { weatherSearch = { ...weatherSearch, changing: true, searched: false, results: [], error: null }; paint(); }
  else if (act === 'weather-cancel') { weatherSearch.changing = false; paint(); }
  else if (act === 'outfit-next') {
    const total = outfit?.outfit?.total ?? 0;
    outfitOffset = total > 0 ? (outfitOffset + 1) % total : outfitOffset + 1;
    loadOutfit().then(() => { if (data && wantsOutfit()) paint(); });
  }
  else if (act === 'outfit-wear') markOutfitWorn();
  else if (act === 'capture') {
    if (matchMedia('(max-width: 734px)').matches || !$('#todayCapInput')) openCapture();
    else $('#todayCapInput').focus();
  }
});
document.addEventListener('submit', async e => {
  if (e.target.id === 'todoSchedForm') {
    e.preventDefault();
    const ref = todoRef(e.target.dataset.key);
    const date = ($('#todoSchedDate')?.value || '').trim();
    const time = ($('#todoSchedTime')?.value || '').trim();
    if (ref && date) previewEdit({ op: 'schedule', ...ref, date, time });
    return;
  }
  if (e.target.id === 'followForm') {
    e.preventDefault();
    const text = $('#followInput').value.trim();
    if (text) sortIdea(e.target.dataset.id, text);
    return;
  }
  const form = e.target.closest('#capForm,#todayCap,#sheetCap');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  const ok = await addIdea(text);
  // 没记上（比如像是有身份证号、钥匙被退回）就把原话放回框里，改一下再记，不用重打
  if (!ok) {
    const box = document.querySelector(`#${form.id} input`);
    if (box && !box.value) box.value = text;
  } else if (form.id === 'sheetCap') closeSheet();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#sheet').classList.contains('on')) closeSheet();
  else if (e.key === 'Escape' && panel) closePanel();
  if (e.key === 'Enter' && e.target.matches('#w-sleep,#w-move,.w.metric,.w[data-act="health-setup"]')) e.target.click();
  if (e.key === 'Enter' && e.target.matches('#w-today')) openSchedule();
  if (e.key === 'Enter' && e.target.matches('#w-screen')) openScreen();
  if (e.key === 'Enter' && e.target.matches('#w-outfit[data-act],.w.item[data-act]')) e.target.click();
  if (e.key === 'Enter' && e.target.id === 'wardrobeCityInput') { e.preventDefault(); searchWeatherCity(); }
});
$('#scrim').addEventListener('click', closeSheet);
$('#sideScrim').addEventListener('click', closePanel);
$('#sheetClose').addEventListener('click', closeSheet);
$('#themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('cc-theme', next); } catch { /* 存不了就只管这一次 */ }
  applyTheme();
  toast(next === 'dark' ? '换成夜间外观。' : '换成白天外观。');
});
const tip = $('#tip');
document.addEventListener('pointerover', e => {
  const el = e.target.closest('[data-tip]');
  if (!el) { tip.hidden = true; return; }
  const r = el.getBoundingClientRect();
  tip.textContent = el.getAttribute('data-tip');
  tip.style.left = `${r.left + r.width / 2}px`;
  tip.style.top = `${r.top}px`;
  tip.hidden = false;
});
addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

// 页面在前台时每分钟刷新一次；切到后台就停，不让 Mac 白白干活
let timer = null;
function schedule() {
  clearInterval(timer);
  if (document.visibilityState === 'visible') timer = setInterval(load, 60_000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); schedule(); });
addEventListener('hashchange', () => { if (data) openFromHash(); });
// 窗口宽度变了，身体页的大图重画一次（等拖动停下来）
let resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (view === 'body' && data) paint(); }, 120);
});
load();
schedule();
