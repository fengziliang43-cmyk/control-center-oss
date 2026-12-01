// 项目页（三期第 2 件，2026-11-17；方案 docs/三期后五件方案-2026-11-17.md，样稿 design-demos/projects-page-v1.html）：
// 把 vault 项目卡按看板归属分三组列出，只读不改，点卡片在 Obsidian 里打开。只拼字符串（照 web/local-page.js）。
import { domainOf, esc, obsidianUrl } from './shared.js';

const GROUPS = [
  ['active', '在推进', '看板「主线」「顺手小事」「收件箱」里有它的条目'],
  ['waiting', '在等或冻结', '条目在「不用盯」「冻结」「备选」里'],
  ['none', '看板上没有入口', '项目卡还在，但看板上没有它的条目；要继续的话加一条'],
];

function cardHtml(p, vaultDir) {
  const rgb = domainOf({ ...p, card: p.rel }).rgb;
  const nextHtml = p.next != null && p.next !== ''
    ? `<p class="nx"><b>下一步</b>${esc(p.next)}</p>`
    : '<p class="nx none">卡片里没写下一步</p>';
  const old = p.daysIdle > 14;
  const age = p.daysIdle === 0 ? '今天动过' : old ? `${p.daysIdle} 天没动` : `${p.daysIdle} 天前动过`;
  return `<a class="w pc glass" href="${obsidianUrl(p.rel, vaultDir)}" aria-label="在 Obsidian 里打开：${esc(p.name)}"><div class="pt"><i class="dot" style="background:rgb(${rgb})"></i><b>${esc(p.title)}</b><span class="tagpill">${esc(p.section)}</span></div><p class="doing">${esc(p.doing ?? '卡片里没写现状')}</p>${nextHtml}<p class="age${old ? ' old' : ''}">${age}${p.nextFrom === 'card' ? ' · 下一步取自项目卡' : ''}</p></a>`;
}

export function projectsPage(view, { vaultDir = '', error = null } = {}) {
  if (!view && !error) {
    return { title: '项目', brief: '正在读取…', board: '', notes: '' };
  }
  if (error) {
    return {
      title: '项目',
      brief: '读不到项目卡',
      board: `<section class="w err glass"><div class="hd">读不到项目卡</div><p class="t">${esc(error)}</p></section>`,
      notes: '',
    };
  }
  const groups = view.groups ?? {};
  const a = groups.active?.length ?? 0;
  const b = groups.waiting?.length ?? 0;
  const c = groups.none?.length ?? 0;
  const stalePart = view.stale > 0 ? `；${view.stale} 个超过 14 天没动` : '';
  const parts = [];
  let first = true;
  for (const [key, label, desc] of GROUPS) {
    const list = groups[key] ?? [];
    if (!list.length) continue;
    parts.push(`<div class="grp${first ? ' first' : ''}"><b>${label}<span class="num">${list.length}</span></b><small>${desc}</small></div><div class="board">${list.map(p => cardHtml(p, vaultDir)).join('')}</div>`);
    first = false;
  }
  const noteLines = [
    '<p>读自 vault 的项目卡和看板，只读，不改它们。「下一步」先用看板上那一条的，看板上没有才用项目卡里的；「多久没动」按项目卡最后一次修改的时间。</p>',
  ];
  if (view.missing?.length) {
    noteLines.push(`<p>看板里链到了不存在的项目卡：${view.missing.map(esc).join('、')}。</p>`);
  }
  if (view.todoError) {
    noteLines.push('<p>读不到 TODO.md，下面都算「看板上没有入口」。</p>');
  }
  return {
    title: `项目 <span>· ${view.total} 个</span>`,
    brief: `在推进 ${a} 个，在等或冻结 ${b} 个，看板上没入口 ${c} 个${stalePart}。点卡片在 Obsidian 里打开。`,
    board: parts.join(''),
    notes: noteLines.join(''),
  };
}
