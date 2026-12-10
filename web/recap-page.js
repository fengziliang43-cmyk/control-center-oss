// 回顾页：
// 一周 / 一个月汇总：DeepSeek 一句话总结、灵感、做完了什么、身体、屏幕使用时间、自动化。只拼字符串。
import { IC, esc } from './shared.js';

const RANGE_BUTTONS = [
  ['this-week', '这周'],
  ['last-week', '上周'],
  ['this-month', '这个月'],
  ['last-month', '上个月'],
];

const ICR = {
  done: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M5.4 8.2 7.2 10l3.4-3.6"/></svg>',
  body: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M8 13.5s-5-3.1-5-6.8A2.9 2.9 0 0 1 8 4.8a2.9 2.9 0 0 1 5 1.9c0 3.7-5 6.8-5 6.8z"/></svg>',
  screen: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6"/></svg>',
  auto: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/></svg>',
};

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const DAY = 86_400_000;
const bjDate = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const bjMD = ms => bjDate(ms).slice(5);
const bjMDHM = iso => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ');
const hmText = min => (min >= 60 ? `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分` : ''}` : `${min} 分钟`);
const secHM = sec => `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;

function rangeSeg(active) {
  return `<div class="seg recap-seg" role="group" aria-label="看哪一段">${RANGE_BUTTONS.map(([r, label]) => `<button data-act="recap-range" data-range="${r}" aria-pressed="${r === active}">${label}</button>`).join('')}</div>`;
}

function minuteCmp(cur, prev, lessIsGood = false) {
  if (cur == null || prev == null) return '';
  const d = Math.round(cur - prev);
  if (Math.abs(cur - prev) <= 5) return '<span class="cmp">持平</span>';
  const good = lessIsGood ? d < 0 : d > 0;
  return `<span class="cmp ${good ? 'good' : 'warn'}">${d < 0 ? '少' : '多'} ${esc(Math.abs(d))} 分钟</span>`;
}

function stepCmp(cur, prev) {
  if (cur == null || prev == null) return '';
  const d = cur - prev;
  if (Math.abs(d) <= prev * 0.05) return '<span class="cmp">持平</span>';
  if (prev === 0) return '';
  return `<span class="cmp ${d > 0 ? 'good' : 'warn'}">${d > 0 ? '多' : '少'} ${esc(Math.round(Math.abs(d / prev) * 100))}%</span>`;
}

function bucketsFor(daily, rangeInfo) {
  const map = new Map((daily ?? []).map(d => [d.date, d.value]));
  if (rangeInfo.range === 'this-week' || rangeInfo.range === 'last-week') {
    return WEEK_LABELS.map((label, i) => ({
      label,
      value: map.get(bjDate(rangeInfo.from + i * DAY)) ?? null,
    }));
  }
  const d0 = new Date(rangeInfo.from + 8 * 3600_000);
  const nextMonth = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 1) - 8 * 3600_000;
  const weeks = [];
  let cur = [];
  for (let t = rangeInfo.from; t < nextMonth; t += DAY) {
    const dow = new Date(t + 8 * 3600_000).getUTCDay();
    if (dow === 1 && t > rangeInfo.from) {
      weeks.push(cur);
      cur = [];
    }
    const v = map.get(bjDate(t));
    if (v != null) cur.push(v);
  }
  weeks.push(cur);
  return weeks.map((vals, i) => ({
    label: `第 ${i + 1} 周`,
    value: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
  }));
}

function miniBars(buckets, color, ariaLabel, avg) {
  const W = 300, H = 120, top = 6, base = 98;
  const n = Math.max(1, buckets.length);
  const bw = Math.min(26, Math.floor((W - (n - 1) * 8) / n));
  const gap = n > 1 ? (W - n * bw) / (n - 1) : 0;
  const max = Math.max(1, avg ?? 0, ...buckets.map(b => b.value ?? 0));
  const last = buckets.findLastIndex(b => b.value != null);
  const els = buckets.map((b, i) => {
    const x = (i * (bw + gap)).toFixed(1);
    const bar = b.value != null && b.value > 0
      ? (() => {
          const h = Math.max(4, Math.round((b.value / max) * (base - top)));
          return `<rect x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="5" fill="${esc(color)}" fill-opacity="${i === last ? '1' : '.3'}"/>`;
        })()
      : `<rect x="${x}" y="${base - 3}" width="${bw}" height="3" rx="1.5" fill="var(--track)"/>`;
    const cx = (Number(x) + bw / 2).toFixed(1);
    return `${bar}<text x="${cx}" y="116" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity=".6">${esc(b.label)}</text>`;
  }).join('');
  const y = base - ((avg ?? 0) / max) * (base - top);
  const line = avg != null ? `<line class="avg" x1="0" x2="${W}" y1="${y}" y2="${y}"/>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ariaLabel)}">${els}${line}</svg>`;
}

function buildTitle(done, rangeInfo) {
  const range = typeof rangeInfo === 'string' ? rangeInfo : rangeInfo.range;
  const closed = typeof rangeInfo === 'object' ? Boolean(rangeInfo.closed) : true;
  const days = typeof rangeInfo === 'object' ? rangeInfo.days : null;
  const { total, prevTotal } = done;
  const prev = range === 'this-week' || range === 'last-week' ? '前一周' : '前一个月';
  const curWord = range === 'this-week' ? '这周' : '这个月';
  if (!closed && days) {
    return total === 0
      ? `${curWord}前 ${days} 天还没勾掉事（${prev}共 ${prevTotal} 件）`
      : `${curWord}前 ${days} 天已勾掉 ${total} 件（${prev}共 ${prevTotal} 件）`;
  }
  if (total === 0) return '这段时间还没勾掉事';
  if (total > prevTotal) return `勾掉 ${total} 件，比${prev} 多 ${total - prevTotal} 件`;
  if (total < prevTotal) return `勾掉 ${total} 件，比${prev}少 ${prevTotal - total} 件`;
  return `勾掉 ${total} 件，和${prev}一样多`;
}

function head(icon, title, meta = '') {
  return `<div class="rhd"><span class="ric">${icon}</span><h2>${esc(title)}</h2>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</div>`;
}

function emptyCard(id, icon, title, text) {
  return `<section id="${esc(id)}" class="rcard glass empty" aria-label="${esc(title)}">${head(icon, title)}<p class="cmp">${esc(text)}</p></section>`;
}

function sumCard(view, saying, sayError) {
  let body;
  if (view.say) {
    body = `<span class="say">${esc(view.say)}</span>${view.sayAt ? `<small>${esc(bjMDHM(view.sayAt))} 写的</small>` : ''}`;
  } else if (saying) {
    body = '<span class="say cmp">正在写…</span>';
  } else if (sayError) {
    body = `<span class="say">${esc(sayError)}</span><button class="say-btn" data-act="recap-say">再试一次</button>`;
  } else if (!view.sayReady) {
    body = '<span class="say cmp">还没把 DeepSeek key 放进钥匙串，写不了总结。</span>';
  } else {
    body = '<button class="say-btn" data-act="recap-say">让 DeepSeek 写一句</button><small>约几分钱，同样的数只写一次</small>';
  }
  return `<section id="r-say" class="glass" aria-label="一句话总结"><span class="by">DeepSeek</span>${body}</section>`;
}

function doneCard(done) {
  if (done.total === 0) return emptyCard('r-done', ICR.done, '做完了什么', '这段时间还没勾掉事');
  const colors = done.groups.map((g, i) => g.name === '没挂项目' ? 'var(--r-unassigned)' : `var(--r-project-${i % 6 + 1})`);
  const stack = done.groups.map((g, i) => `<i style="width:${esc(g.count / done.total * 100)}%;--c:${colors[i]}" title="${esc(g.name)} ${esc(g.count)} 件"></i>`).join('');
  const rows = done.groups.map((g, i) => `<div class="g" style="--c:${colors[i]}"><i class="sq"></i><b>${esc(g.name)}<em>${esc(g.count)} 件</em></b><span title="${esc(g.titles.join(' · '))}">${g.titles.map(esc).join(' · ')}</span></div>`);
  const more = rows.length > 6 ? `<details><summary>还有 ${esc(rows.length - 6)} 个项目 ›</summary><div class="groups">${rows.slice(6).join('')}</div></details>` : '';
  return `<section id="r-done" class="rcard glass" aria-label="做完了什么">${head(ICR.done, '做完了什么', `${done.total} 件 · 按项目分`)}<div class="stack" aria-label="按项目分色条">${stack}</div><div class="groups">${rows.slice(0, 6).join('')}</div>${more}</section>`;
}

function bodyCard(health, rangeInfo) {
  if (!health || [health.steps.avg, health.sleep.avg, health.restingHR.avg].every(v => v == null)) {
    return emptyCard('r-body', ICR.body, '身体', '这段时间没有身体数据');
  }
  const st = health.steps, sl = health.sleep, hr = health.restingHR;
  const minis = [
    hr.avg != null ? `<span>静息心率 <b>${esc(hr.avg)}</b>${hr.prevAvg != null ? `（前一段 ${esc(hr.prevAvg)}）` : ''}</span>` : '',
    sl.missing > 0 ? `<span>有 <b>${esc(sl.missing)}</b> 晚没有睡眠记录（只留最近 30 晚）</span>` : '',
  ].join('');
  return `<section id="r-body" class="rcard glass" aria-label="身体">${head(ICR.body, '身体', '日均 · 和前一段比')}<div class="pair"><div class="mchart"><span class="k">睡眠</span><div class="v"><span class="num">${esc(sl.avg != null ? hmText(sl.avg) : '—')}</span>${minuteCmp(sl.avg, sl.prevAvg)}</div>${miniBars(bucketsFor(sl.daily, rangeInfo), 'var(--r-sleep)', '睡眠柱状图', sl.avg)}</div><div class="mchart"><span class="k">步数</span><div class="v"><span class="num">${esc(st.avg != null ? st.avg.toLocaleString('en-US') : '—')}</span>${stepCmp(st.avg, st.prevAvg)}</div>${miniBars(bucketsFor(st.daily, rangeInfo), 'var(--r-steps)', '步数柱状图', st.avg)}</div></div><div class="minis">${minis}</div></section>`;
}

function ideasCard(ideas, periodWord) {
  if (ideas.created === 0) return emptyCard('r-ideas', IC.idea, '灵感', '这段时间没记灵感');
  const rows = [['新记', ideas.created], ['自动处理', ideas.auto], ['写进记录', ideas.kept]].map(([name, count], i) => `<div class="fl"><i style="--w:${esc(Math.max(12, count / ideas.created * 70))}%;--a:${34 - i * 8}%">${esc(count)}</i><span>${esc(name)}</span></div>`).join('');
  const capped = ideas.logCapped ? '<p class="cmp capped">自动处理记录只留最近 50 条，可能没算全</p>' : '';
  return `<section id="r-ideas" class="rcard glass" aria-label="灵感">${head(IC.idea, '灵感', periodWord)}<div class="funnel">${rows}</div><p class="left">${ideas.waiting > 0 ? `<button class="lnk" data-view="ideas">还有 ${esc(ideas.waiting)} 条等你定 ›</button>` : '没有等你定的'}</p>${capped}</section>`;
}

function screenCard(screen) {
  if (!screen || screen.avg == null) return emptyCard('r-screen', ICR.screen, '屏幕时间', '这段时间没有屏幕使用时间');
  const total = screen.top.reduce((n, c) => n + c.sec, 0);
  const color = i => `var(--r-category-${i % 4 + 1})`;
  const stack = screen.top.map((c, i) => `<i style="width:${esc(total > 0 ? c.sec / total * 100 : 0)}%;--c:${color(i)}"></i>`).join('');
  const legend = screen.top.map((c, i) => `<div><i style="--c:${color(i)}"></i><span>${esc(c.cat)}</span><em>${esc(secHM(c.sec))}</em></div>`).join('');
  return `<section id="r-screen" class="rcard glass" aria-label="屏幕时间">${head(ICR.screen, '屏幕时间', '日均')}<div class="v"><span class="num">${esc(hmText(Math.round(screen.avg / 60)))}</span>${minuteCmp(screen.avg / 60, screen.prevAvg == null ? null : screen.prevAvg / 60, true)}</div><div class="stack" aria-label="屏幕时间分类叠条">${stack}</div><div class="leg">${legend}</div></section>`;
}

function autoCard(auto, rangeInfo) {
  const cover = auto.coverFrom && auto.coverFrom > rangeInfo.from ? `<span class="cmp">只算 ${esc(bjMD(auto.coverFrom))} 以后的 ·</span>` : '';
  const rows = auto.rules.map(r => {
    const late = r.late > 0 ? `<span class="warn">晚跑 ${esc(r.late)}</span>` : '';
    const missed = r.missed > 0 ? `<span class="warn">没跑 ${esc(r.missed)}</span>` : '';
    return `<span class="auto-rule">${esc(r.rule)} <b>${esc(r.ran)} 次</b>${late}${missed}</span>`;
  }).join('');
  return `<section id="r-auto" class="glass" aria-label="自动化">${head(ICR.auto, '自动化')}<div class="auto-rules">${cover}${rows || '<span class="cmp">引擎没读到</span>'}</div><a href="#local">去后台看 ›</a></section>`;
}

function cleanupCard(cleanup) {
  if (!cleanup) return '';
  const items = [];
  if (cleanup.inbox > 0) items.push(`<button class="cleanup-btn" data-view="todo">待办收件箱还有 ${esc(cleanup.inbox)} 条没归位 ›</button>`);
  if (cleanup.overdue > 0) items.push(`<button class="cleanup-btn" data-view="todo">过期待核 ${esc(cleanup.overdue)} 条 ›</button>`);
  if (cleanup.waitingIdeas > 0) items.push(`<button class="cleanup-btn" data-view="ideas">灵感还有 ${esc(cleanup.waitingIdeas)} 条等你定 ›</button>`);
  if (!items.length) return '';
  return `<section id="r-cleanup" class="glass" aria-label="待收尾">${head(ICR.done, '待收尾', '当前积压')}<div class="cleanup-items">${items.join('')}</div></section>`;
}

export function recapPage(view, { range = 'this-week', error = null, saying = false, sayError = null } = {}) {
  const activeRange = view?.range?.range ?? range;
  const seg = rangeSeg(activeRange);
  if (!view && !error) {
    return { title: '回顾', brief: '正在读取…', tools: seg, board: '', notes: '' };
  }
  if (error) {
    return {
      title: '回顾',
      brief: '读不到回顾数据',
      tools: seg,
      board: `<section class="rcard err glass"><div class="rhd">读不到回顾数据</div><p>${esc(error)}</p></section>`,
      notes: '',
    };
  }
  const periodWord = String(view.range.label ?? '').split(' ')[0];
  return {
    date: view.range.label,
    title: esc(buildTitle(view.done, view.range)),
    brief: '',
    tools: seg,
    board: '<div class="rgrid">'
      + sumCard(view, saying, sayError)
      + doneCard(view.done)
      + bodyCard(view.health, view.range)
      + ideasCard(view.ideas, periodWord)
      + screenCard(view.screen)
      + autoCard(view.auto, view.range)
      + cleanupCard(view.cleanup)
      + '</div>',
    notes: '<p>数都来自现有的页面：行动记录和灵感（事项面板）、健康和屏幕使用时间（身体页）、定时任务（本机页）。一句话总结只把上面这些数发给 DeepSeek，不发事情标题、灵感原文和项目名。</p>',
  };
}
