import { esc } from './shared.js';

const TOOLS = ['Claude', 'Codex', 'OpenClaw', 'Antigravity'];
const COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const copyButton = (name, content, className = 'sk-copy') => `<button type="button" class="${className}" data-act="copy" data-text="${esc(name)}" aria-label="复制 ${esc(name)}">${content}${COPY}</button>`;
const message = error => error ? `读不到 Skill：${esc(error)}` : '正在读取…';

export function skillsCard(view, error) {
  const head = '<div class="sk-head"><span class="sk-badge"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5 12 3.5l8 4v9l-8 4-8-4zM4 7.5l8 4 8-4M12 11.5v9"/></svg></span><h2>Skill 合集</h2><button type="button" class="sk-all" data-act="skills">全部 ›</button></div>';
  const body = view ? `<div class="sk-body"><div><div class="sk-total"><b>${esc(view.total)}</b><span>个，装在 4 个工具里</span></div><div class="sk-tools">${TOOLS.map(tool => `<div><span>${tool}</span><b>${esc(view.byTool[tool])}${tool === 'Antigravity' ? ` <small>+ 插件自带 ${esc(view.plugins.count)}</small>` : ''}</b></div>`).join('')}</div></div><div><div class="sk-k">常用 · 点一下复制名字</div><div class="sk-chips">${view.favorites.length ? view.favorites.map(skill => copyButton(skill.name, `${esc(skill.name)} <small>${esc(skill.note.slice(0, 9))}${skill.note.length > 9 ? '…' : ''}</small>`, 'sk-chip')).join('') : '在 .local/skill-tiers.json 里标常用的，就会出现在这里'}</div></div></div>` : `<p class="sk-message">${message(error)}</p>`;
  return `<section class="w glass sk-card" id="w-skills" data-act="skills" aria-label="Skill 合集">${head}${body}</section>`;
}

export function skillsSheet(view, filter, error) {
  return `<div class="sk-sheet"><span class="sk-subtitle">本机装的 Skill · 只读名字和简介</span><h3>Skill 合集</h3><input class="sk-search" id="skillSearch" type="search" placeholder="搜名字或用途，比如「PPT」「抖音」「复盘」…" value="${esc(filter.q)}"><div class="sk-tabs">${['all', ...TOOLS].map(tool => `<button type="button" data-act="skill-tool" data-tool="${tool}" aria-pressed="${filter.tool === tool}">${tool === 'all' ? '全部' : tool} ${esc(view ? tool === 'all' ? view.total : view.byTool[tool] : '—')}</button>`).join('')}</div><div id="skillList">${error || !view ? `<p class="sk-message">${message(error)}</p>` : skillsListHtml(view, filter)}</div><p class="sk-note">只读本机四个 Skill 文件夹里每个 SKILL.md 开头的名字和简介，不读别的、不改文件。分级、说明和常用列表可在 .local/skill-tiers.json 里配置；未配置的会出现在「装着没怎么用」，用的是它自己的简介。</p></div>`;
}

export function skillsListHtml(view, filter) {
  if (!view) return `<p class="sk-message">${message()}</p>`;
  const q = filter.q.trim().toLowerCase();
  const matching = view.skills.filter(skill => (filter.tool === 'all' || skill.tools.includes(filter.tool)) && (!q || `${skill.name} ${skill.note}`.toLowerCase().includes(q)));
  const row = skill => `<div class="sk-row"><span class="sk-name" title="${esc(skill.name)}">${esc(skill.label ?? skill.name)}</span><span class="sk-description">${esc(skill.note)}${skill.macUnusable ? '<small class="sk-unusable">这台 Mac 用不了</small>' : ''}</span><span class="sk-tags">${skill.tools.map(tool => `<i>${esc(tool)}</i>`).join('')}</span>${copyButton(skill.name, '')}</div>`;
  let html = '';
  for (const [tier, label] of [['core', '常用'], ['some', '偶尔用'], ['rare', '装着没怎么用']]) {
    const skills = matching.filter(skill => skill.tier === tier);
    if (!skills.length) continue;
    const rows = skills.map(row).join('');
    const unusable = skills.filter(skill => skill.macUnusable);
    const summary = `${skills.length} 个：${skills.slice(0, 6).map(skill => skill.name).join('、')}${skills.length > 6 ? '…' : ''}`;
    html += `<section class="sk-tier"><div class="sk-k">${label} <small>${skills.length} 个</small></div>${tier === 'core' ? `<div class="sk-rows">${rows}</div>` : `<details${q ? ' open' : ''}><summary class="sk-fold">${esc(summary)}<span>展开</span></summary><div class="sk-rows">${rows}</div></details>`}${tier === 'rare' && unusable.length ? `<p class="sk-warning">其中 ${unusable.length} 个是 Windows 专用，这台 Mac 上用不了：${esc(unusable.map(skill => skill.name).join('、'))}</p>` : ''}</section>`;
  }
  const plugins = view.plugins.names.filter(name => !q || name.toLowerCase().includes(q));
  if ((filter.tool === 'all' || filter.tool === 'Antigravity') && view.plugins.count && (!q || plugins.length)) {
    html += `<section class="sk-tier"><div class="sk-k">插件自带 <small>Antigravity 装插件时带的</small></div><p class="sk-fold">${q ? plugins.length : view.plugins.count} 个：${esc(plugins.slice(0, 6).join('、'))}${(q ? plugins.length : view.plugins.count) > 6 ? '…' : ''}</p></section>`;
  }
  return html || '<p class="sk-message">没有对得上的 Skill。</p>';
}
