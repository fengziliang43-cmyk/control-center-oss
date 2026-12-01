// 中控台前端共享小工具：总览、待办页、灵感页共用；保持纯函数，不碰 DOM，方便直接单测。

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// 颜色 = 哪一块事；浓淡 = 急不急；大小 = 分量
export const DOMAIN = {
  res: { name: '研究', rgb: '175 82 222' },
  other: { name: '其他', rgb: '142 142 147' },
};

// 以后新加、还没配进 DOMAIN_BY_CARD 的项目卡，按名字自动领一个固定颜色
export const AUTO_RGB = [
  '255 59 48', '255 149 0', '234 179 8', '52 199 89', '0 199 190', '48 176 199',
  '50 173 230', '0 122 255', '88 86 214', '175 82 222', '255 45 85', '162 132 94',
];

export function domainOf(t) {
  if (t.domain && typeof t.domain === 'object') return t.domain;
  if (t.domain && t.domain !== 'other' && DOMAIN[t.domain]) return DOMAIN[t.domain];
  if (t.card) {
    const short = t.card.replace(/^projects\//, '');
    let h = 0;
    for (let i = 0; i < t.card.length; i++) h = (h * 31 + t.card.charCodeAt(i)) >>> 0;
    return { name: short, rgb: AUTO_RGB[h % AUTO_RGB.length] };
  }
  return DOMAIN.other;
}

export const ALPHA = { today: .44, overdue: .34, you: .26, assist: .18, wait: 0, frozen: 0, done: .08 };
export const TIERS = { main: '主线', side: '顺手', inbox: '收件箱', watch: '不用盯', frozen: '冻结', backup: '备选', other: '其他' };
export const MOVE_TO = ['main', 'side', 'watch', 'frozen', 'backup']; // 能挪去的小节（收件箱只进不出：加进来以后再归位）
export const STATUS_TEXT = { today: '今天', overdue: '过期待核', you: '你来做', assist: '交给助手', wait: '在等别人', frozen: '冻结', done: '已勾选' };
export const FOLLOW_MAX = 5; // 和服务端 FOLLOWUP_MAX 一致

export const ICON = {
  you: '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="currentColor"/></svg>',
  assist: '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5 1.1a3.9 3.9 0 0 1 0 7.8z" fill="currentColor"/></svg>',
  wait: '<svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
};
ICON.done = ICON.you;

export const CHECK_SVG = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const SELECT_ARROW = '<svg class="sub-select-ic" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>';
export const SUN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/></svg>';
export const MOON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12.8 10.2A5.6 5.6 0 0 1 5.8 3.2a5.6 5.6 0 1 0 7 7z"/></svg>';

export const IC = {
  cal: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 6.8h11M5.5 2v2.8M10.5 2v2.8"/></svg>',
  idea: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.6 10.6C4.4 9.8 3.6 8.5 3.6 7a4.4 4.4 0 0 1 8.8 0c0 1.5-.8 2.8-2 3.6v1.4H5.6z"/><path d="M6.2 14h3.6"/></svg>',
  sleep: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12.8 10.2A5.6 5.6 0 0 1 5.8 3.2a5.6 5.6 0 1 0 7 7z"/></svg>',
  move: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9.5" cy="2.8" r="1.3"/><path d="M5 14l2-4 2.2 1.6V15M7 10l.8-3.6 2.2 1.6 2.2.6M7.8 6.4L5.4 7.4 4.4 9.6"/></svg>',
  screen: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2h8M4 14h8M5 2c0 3 6 3.5 6 6s-6 3-6 6M11 2c0 3-6 3.5-6 6s6 3 6 6"/></svg>',
  sys: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="4.5" rx="1.2"/><rect x="2" y="9" width="12" height="4.5" rx="1.2"/></svg>',
  frozen: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 1.5v13M2.4 4.75l11.2 6.5M2.4 11.25l11.2-6.5"/></svg>',
  chat: '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3h11v7.5h-6L4.5 13v-2.5h-2z"/></svg>',
  send: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 11.5v-9M3 6l4-3.5L11 6"/></svg>',
};

export const pad = n => String(n).padStart(2, '0');
export const toMin = hhmm => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export function skyOf(hour) {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 16) return 'day';
  return 'dusk';
}

export function untilText(hhmm, nowMinutes) {
  const d = toMin(hhmm) - nowMinutes;
  if (d >= 60) return `还有 ${Math.floor(d / 60)} 小时${d % 60 ? ` ${d % 60} 分` : ''}`;
  if (d > 0) return `还有 ${d} 分钟`;
  if (d > -90) return '正在进行';
  return '已经过了';
}

export function dayProgress(hhmm, nowMinutes) {
  const start = 6 * 60;
  return Math.max(0, Math.min(1, (nowMinutes - start) / Math.max(1, toMin(hhmm) - start)));
}

// 长括号注释（路径、补充说明）在小格子里太占地方
export const trimParens = s => s
  .replace(/（[^）]{7,}）/g, '')
  .replace(/\([^)]{12,}\)/g, '')
  .replace(/\/(?:Users|Volumes)\/\S+?\/([^/\s]+)(?=\s|$)/g, '$1')
  .trim();

// 「11-02（周一）20:30 和…」去掉开头的日期和时间，时间另外显示；多段「；」拼接时各段去开头日期
export const cleanNext = s => s
  .split(/[；;]/)
  .map((part, i) => {
    const noDate = part.trim().replace(/^\d{1,2}-\d{1,2}(（[^）]*）|\([^)]*\))?\s*/, '');
    return i === 0 ? noDate.replace(/^(今晚|今天)?\s*\d{1,2}:\d{2}\s*/, '').trim() : noDate.trim();
  })
  .filter(Boolean)
  .join('；');

const ACTION = /^(去|把|在|给|核|等|待|先|用|换|推|做|写|查|跑|建|改|留意|恢复|看|找|约|问|发|提交|补)/;

// 格子里那一句：有「下一步」用下一步，否则找第一句像动作的话
export function actionLine(t) {
  if (t.next) return trimParens(cleanNext(t.next));
  for (const sentence of (t.body || '').split('。')) {
    for (const clause of sentence.split('；')) {
      if (ACTION.test(clause.trim())) return trimParens(clause.trim());
    }
  }
  return trimParens((t.body || '').split(/[。；]/)[0] || '');
}

export function ago(iso, nowIso) {
  const m = Math.round((Date.parse(nowIso) - Date.parse(iso)) / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  if (m < 60 * 24) return `${Math.floor(m / 60)} 小时前`;
  return `${Math.floor(m / 1440)} 天前`;
}

// 数据助手多久前读的：分钟数换成好读的说法
export const agoMin = m => (m < 1 ? '刚刚' : m < 120 ? `${m} 分钟前` : m < 2880 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`);

// 标题里的括号备注：「AI / 认知」这种补充说明保留，「10-16 收窄」这种带日期的、「交给 Codex」已经显示在状态里的不重复显示
export const displayTitle = t => (t.titleNote && !t.who && !/\d-\d/.test(t.titleNote) ? `${t.title}（${t.titleNote}）` : t.title);

export const obsidianUrl = (rel, vaultDir) => `obsidian://open?path=${encodeURIComponent(`${vaultDir}/${rel}.md`)}`;

export function statusEl(t) {
  if (t.status === 'today') return `<span class="cap">今天${t.time ? ` ${t.time}` : ''}</span>`;
  if (t.status === 'overdue') return '<span class="cap">过期待核</span>';
  if (t.status === 'frozen') return `<span class="st">${t.tier === 'backup' ? '备选' : '冻结'}</span>`;
  const text = t.status === 'assist' && t.who ? `交给 ${t.who}` : (STATUS_TEXT[t.status] || '');
  return `<span class="st">${ICON[t.status] || ''}${esc(text)}</span>`;
}

export function areaEl(t) {
  const d = domainOf(t);
  return `<div class="area"><i class="dot" style="background:rgb(${d.rgb})"></i>${esc(d.name)} · ${TIERS[t.tier] || TIERS.other}</div>`;
}

export const nextEl = (t, text) => `<div class="nx"><button class="ck" data-act="todo-done" data-key="${esc(t.key)}" aria-label="做完了，勾掉「${esc(t.title)}」" title="做完了，勾掉">${CHECK_SVG}</button><span class="t">${esc(text)}</span></div>`;

// 这条该整理了：写了几个「下一步」，或者太长
export const tidyText = d => '该整理了：' + [
  d.why.includes('multi-next') ? `写了 ${d.nextCount} 个「下一步」，这里显示的不一定是最新的` : '',
  d.why.includes('long') ? `正文 ${d.chars} 字，过程该挪进项目卡` : '',
].filter(Boolean).join('；');

// 新灵感记下后由服务端自动分拣：还没轮到结果的算「分拣中」
export function ideaSorting(i, autoSort) {
  return Boolean(autoSort?.enabled && !i.suggestion && !i.auto && i.createdAt >= autoSort.since);
}

export function ideaRowStatus(i, autoSort, sortingIdeaId = null) {
  if (i.auto?.state === 'ask') return '<i class="dot" style="background:#ff9500"></i><b>等你定</b>';
  if (i.suggestion?.kind === 'todo') return '<i class="dot" style="background:#007aff"></i><b>建议：待办</b>';
  if (i.suggestion?.kind === 'note') return '<i class="dot" style="background:#8e8e93"></i><b>建议：汇报</b>';
  if (sortingIdeaId === i.id || ideaSorting(i, autoSort)) return '<i class="dot" style="background:#34c759"></i><b>DeepSeek 分拣中…</b>';
  if (i.auto?.state === 'failed') return '<i class="dot" style="background:#ff3b30"></i><b>自动分拣没成功</b>';
  if (i.auto?.state === 'restored') return '<i class="dot" style="background:#af52de"></i><b>已放回</b>';
  return '<i class="dot" style="background:transparent;box-shadow:inset 0 0 0 1.5px currentColor"></i><b>待分拣</b>';
}
