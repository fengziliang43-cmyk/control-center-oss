// 待办独立页（2026-11-13）：按小节、状态、项目和关键词筛选，保留勾选、调小节、改提示、打开 Obsidian、加进收件箱。
// 保持纯函数拼字符串，方便 node --test 直接验证。
import {
  ALPHA, CHECK_SVG, IC, SELECT_ARROW, TIERS,
  actionLine, cleanNext, displayTitle, domainOf, esc, obsidianUrl, statusEl, tidyText, trimParens,
} from './shared.js';

export const TIER_ORDER = ['main', 'side', 'inbox', 'watch', 'frozen', 'backup', 'other'];
const TIER_SECTION = {
  main: ['主线', '重点推进的大事'],
  side: ['顺手小事', '做完即从看板删除'],
  inbox: ['收件箱', '新加进来，点开可挪去对应小节'],
  watch: ['不用盯', '由程序或他人推进，有消息再看'],
  frozen: ['冻结', '暂不推进，点开看恢复条件'],
  backup: ['备选', '按需要再决定'],
  other: ['其他', '未归入标准小节的条目'],
};

const TIER_FILTERS = [
  ['all', '全部'],
  ['active', '进行中'],
  ['main', '主线'],
  ['side', '顺手'],
  ['inbox', '收件箱'],
  ['watch', '不用盯'],
  ['frozen', '冻结'],
  ['backup', '备选'],
  ['other', '其他'],
];

const STATUS_FILTERS = [
  ['all', '不限状态'],
  ['today', '今天'],
  ['you', '你来做'],
  ['assist', '交给助手'],
  ['wait', '在等别人'],
  ['overdue', '过期待核'],
  ['tidy', '该整理'],
  ['done', '已勾选'],
];

export const DEFAULT_TODO_FILTER = { tier: 'all', status: 'all', domain: 'all', q: '' };

export function todoDomainKey(t) {
  if (t.card) return `c:${t.card}`;
  if (t.domain && t.domain !== 'other') return `d:${t.domain}`;
  return 'd:other';
}

export function todoDomainOptions(items) {
  const map = new Map();
  for (const t of items) {
    const key = todoDomainKey(t);
    const d = domainOf(t);
    const cur = map.get(key);
    if (cur) cur.count++;
    else map.set(key, { key, name: d.name, rgb: d.rgb, count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

export function todoFilteredActive(f) {
  return Boolean(
    (f.tier && f.tier !== 'all')
    || (f.status && f.status !== 'all')
    || (f.domain && f.domain !== 'all')
    || String(f.q || '').trim(),
  );
}

export function filterTodos(items, filter = {}) {
  const f = { ...DEFAULT_TODO_FILTER, ...filter };
  const q = String(f.q || '').trim().toLowerCase();
  return items.filter(t => {
    if (f.tier === 'active') {
      if (t.tier === 'frozen' || t.tier === 'backup') return false;
    } else if (f.tier !== 'all' && t.tier !== f.tier) {
      return false;
    }
    if (f.status === 'tidy') {
      if (!t.tidy) return false;
    } else if (f.status !== 'all' && t.status !== f.status) {
      return false;
    }
    if (f.domain !== 'all' && todoDomainKey(t) !== f.domain) return false;
    if (q) {
      const hay = [t.title, t.titleNote, t.who, t.next, t.body, t.card, domainOf(t).name]
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function todoCardHtml(t, vaultDir) {
  const d = domainOf(t);
  const frozenLike = t.tier === 'frozen' || t.tier === 'backup';
  const passive = frozenLike || t.tier === 'watch';
  const doneCls = t.status === 'done' ? ' done' : '';
  const glassCls = passive ? 'clear' : 'tint';
  const nextLine = t.next ? cleanNext(t.next) : '';
  const ctx = trimParens((t.body || '').replace(/下一步[：:][^。]*。?/, '').trim());
  const ctxShort = ctx.length > 180 ? `${ctx.slice(0, 180)}…` : ctx;
  const fallback = !t.next ? actionLine(t) : '';
  const bodyDisplay = ctxShort || (fallback && fallback !== displayTitle(t) ? fallback : '');
  const canCheck = t.tier === 'main' || t.tier === 'side' || t.tier === 'inbox';
  const checkBtn = canCheck
    ? `<button type="button" class="ck" data-act="todo-done" data-key="${esc(t.key)}" aria-label="做完了，勾掉「${esc(t.title)}」" title="做完了，勾掉">${CHECK_SVG}</button>`
    : '';
  const tierLabel = t.tier === 'inbox' ? '收件箱 · 待归位' : (TIERS[t.tier] || TIERS.other);

  return `<article class="sub-card glass ${glassCls}${doneCls}" style="--tc:${d.rgb};--ta:${ALPHA[t.status] ?? .2}" data-card-open="${esc(t.key)}">
    <div class="sub-card-top">
      <div class="sub-badges">
        ${statusEl(t)}
        <span class="sub-area"><i class="dot" style="background:rgb(${d.rgb})"></i>${esc(d.name)} · ${esc(tierLabel)}</span>
      </div>
      ${checkBtn}
    </div>
    <button type="button" class="sub-title" data-act="open" data-key="${esc(t.key)}">${esc(displayTitle(t))}</button>
    ${nextLine ? `<div class="sub-next"><span class="sub-k">下一步</span><p>${esc(nextLine)}${t.time ? `（${esc(t.time)}）` : ''}</p></div>` : ''}
    ${bodyDisplay ? `<p class="sub-body">${esc(bodyDisplay)}</p>` : ''}
    ${t.tidy ? `<p class="tag">${esc(tidyText(t.tidy))}</p>` : ''}
    <div class="sub-foot">
      <button type="button" class="btn-chip" data-act="open" data-key="${esc(t.key)}">${frozenLike ? '查看 / 恢复条件' : '详情 / 改分量'}</button>
      ${t.card && vaultDir ? `<a class="btn-chip" href="${obsidianUrl(t.card, vaultDir)}">项目卡 ↗</a>` : ''}
    </div>
  </article>`;
}

export function todoResultsHtml(todo, filter, tools) {
  const items = todo?.items || [];
  if (!todo?.ok) {
    const err = todo?.error || { code: 'ERROR', message: '读不到 TODO.md' };
    const hint = /EPERM|EACCES/.test(err.code)
      ? 'macOS 没给这个程序读「文稿」文件夹的权限。从终端运行 <code>npm start</code> 启动，或在系统设置里给权限。'
      : esc(err.message);
    return `<section class="w err glass"><div class="hd">读不到 TODO.md</div><p class="t">${hint}<br><code>${esc(todo?.path || '')}</code></p></section>`;
  }

  const f = { ...DEFAULT_TODO_FILTER, ...filter };
  const filtered = todoFilteredActive(f);
  const shown = filterTodos(items, f);
  const summary = `<div class="sub-summary">
    <span>${filtered ? `找到 ${shown.length} 条（共 ${items.length} 条）` : `共 ${items.length} 条`}</span>
    ${filtered ? '<button type="button" class="lnk-inline" data-todo-reset="1">清除筛选</button>' : ''}
  </div>`;

  if (!shown.length) {
    return `${summary}<section class="sub-empty glass">
      <p class="sub-empty-ttl">${items.length ? '当前筛选下没有匹配的待办' : 'TODO.md 里现在还没有待办'}</p>
      <p class="cap2">${items.length ? '可以换个条件、清空关键词，或点下面看全部。' : '点上面「+ 加进收件箱」可以先记一条到 TODO.md。'}</p>
      ${filtered ? '<div class="actions" style="margin-top:12px"><button type="button" class="btn-sm" data-todo-reset="1">显示全部待办</button></div>' : ''}
    </section>`;
  }

  const section = tier => {
    const group = shown.filter(t => t.tier === tier);
    if (!group.length) return '';
    const [head, desc] = TIER_SECTION[tier] || ['其他', ''];
    const icon = tier === 'frozen' || tier === 'backup' ? IC.frozen : '';
    return `<section class="sub-section" data-tier="${tier}" aria-label="${esc(head)}">
      <header class="sub-sec-hd">
        <h2>${icon}${esc(head)}<span class="sub-sec-cnt">${group.length}</span></h2>
        ${desc ? `<p class="sub-sec-desc">${esc(desc)}</p>` : ''}
      </header>
      <div class="sub-grid">${group.map(t => todoCardHtml(t, tools.vaultDir)).join('')}</div>
    </section>`;
  };
  // 事项面板里分两列、各自往下排：主线、顺手在左，收件箱、不用盯、冻结、备选、其他在右（窄窗口叠成一列）
  const left = TIER_ORDER.filter(t => t === 'main' || t === 'side').map(section).join('');
  const right = TIER_ORDER.filter(t => t !== 'main' && t !== 'side').map(section).join('');
  return `${summary}<div class="sub-cols">${left ? `<div class="sub-col">${left}</div>` : ''}${right ? `<div class="sub-col">${right}</div>` : ''}</div>`;
}

export function todoPage(todo, filter, tools) {
  const f = { ...DEFAULT_TODO_FILTER, ...filter };
  const items = todo?.items || [];
  const tierCounts = Object.fromEntries(TIER_ORDER.map(k => [k, 0]));
  const statusCounts = { today: 0, overdue: 0, you: 0, assist: 0, wait: 0, done: 0, tidy: 0 };
  for (const t of items) {
    tierCounts[t.tier] = (tierCounts[t.tier] || 0) + 1;
    if (t.status in statusCounts) statusCounts[t.status]++;
    if (t.tidy) statusCounts.tidy++;
  }
  const activeN = items.length - tierCounts.frozen - tierCounts.backup;
  const frozenLikeN = tierCounts.frozen + tierCounts.backup;

  const briefParts = todo?.ok
    ? [
        `主线 ${tierCounts.main} 件`,
        `顺手 ${tierCounts.side} 件`,
        tierCounts.inbox ? `收件箱 ${tierCounts.inbox} 件待归位` : '',
        statusCounts.today ? `今天 ${statusCounts.today} 件` : '',
        statusCounts.overdue ? `${statusCounts.overdue} 件过期待核` : '',
        statusCounts.tidy ? `${statusCounts.tidy} 条该整理了` : '',
        frozenLikeN ? `冻结与备选 ${frozenLikeN} 件` : '',
      ].filter(Boolean)
    : ['现在读不到 TODO.md，点下方看具体提示'];

  const domainOpts = todoDomainOptions(items);
  const hasSelectedDomain = f.domain === 'all' || domainOpts.some(d => d.key === f.domain);

  const tierPills = TIER_FILTERS
    .filter(([k]) => k !== 'other' || tierCounts.other > 0 || f.tier === 'other')
    .map(([k, label]) => {
      const count = k === 'all' ? items.length : k === 'active' ? activeN : (tierCounts[k] || 0);
      return `<button type="button" class="sub-pill" data-todo-tier="${k}" aria-pressed="${f.tier === k}">${label}<span class="cnt">${count}</span></button>`;
    }).join('');

  const statusPills = STATUS_FILTERS
    .filter(([k]) => ['all', 'today', 'you', 'assist', 'wait'].includes(k) || (statusCounts[k] || 0) > 0 || f.status === k)
    .map(([k, label]) => {
      const count = k === 'all' ? items.length : (statusCounts[k] || 0);
      return `<button type="button" class="sub-pill" data-todo-status="${k}" aria-pressed="${f.status === k}">${label}${k === 'all' ? '' : `<span class="cnt">${count}</span>`}</button>`;
    }).join('');

  const toolbar = `<section class="sub-toolbar glass" aria-label="筛选与操作">
    <div class="sub-bar">
      <div class="sub-search">
        <label for="todoSearch" class="sr-only">搜索待办</label>
        <input type="search" id="todoSearch" value="${esc(f.q)}" placeholder="搜索待办标题、下一步或项目卡…" autocomplete="off" maxlength="100">
        <button type="button" class="sub-clear" id="todoClearQ"${f.q ? '' : ' hidden'}>清空</button>
      </div>
      <div class="sub-bar-actions">
        <span class="sub-select-wrap">
          <select id="todoDomain" class="sub-select" aria-label="按项目筛选">
            <option value="all"${f.domain === 'all' ? ' selected' : ''}>全部项目</option>
            ${domainOpts.map(d => `<option value="${esc(d.key)}"${f.domain === d.key ? ' selected' : ''}>${esc(d.name)}（${d.count}）</option>`).join('')}
            ${!hasSelectedDomain ? `<option value="${esc(f.domain)}" selected>已选项目</option>` : ''}
          </select>
          ${SELECT_ARROW}
        </span>
        <button type="button" class="btn-sm" data-act="todo-new">+ 加进收件箱</button>
        ${tools.vaultDir ? `<a class="lnk-pill" href="${obsidianUrl('TODO', tools.vaultDir)}">打开 TODO.md ↗</a>` : ''}
      </div>
    </div>
    <div class="sub-filter-group">
      <div class="sub-pills" role="group" aria-label="按小节筛选">${tierPills}</div>
      <div class="sub-pills" role="group" aria-label="按状态筛选">${statusPills}</div>
    </div>
  </section>`;

  const mtimeText = todo?.mtime && tools.now?.timeZone
    ? `最后修改 ${new Date(todo.mtime).toLocaleString('zh-CN', { timeZone: tools.now.timeZone, hour12: false })}`
    : '';

  return {
    title: `待办 <span>· ${todo?.ok ? `共 ${items.length} 条` : '读取失败'}</span>`,
    brief: `${briefParts.join(' · ')}。`,
    board: `${toolbar}<div id="todoResults">${todoResultsHtml(todo, f, tools)}</div>`,
    notes: `<p>实时读自 TODO.md${mtimeText ? `（${esc(mtimeText)}）` : ''}。勾选完成、挪小节、加进收件箱都会先给你看改动预览，点确认才写；急不急 / 该谁动只存这台 Mac。</p>`,
  };
}
