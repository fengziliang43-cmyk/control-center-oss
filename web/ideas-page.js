// 灵感独立页（2026-11-13）：快速记灵感、按状态/去向/来源/项目/关键词筛选、展示全量列表和 DeepSeek 自动处理记录，
// 并直接提供查看追问、分拣、加入待办、写进灵感记录、复制汇报、删掉、放回灵感等全部操作。
import {
  FOLLOW_MAX, IC, SELECT_ARROW, ago, esc, ideaRowStatus, ideaSorting,
} from './shared.js';

export const DEFAULT_IDEAS_FILTER = {
  status: 'all', kind: 'all', source: 'all', project: 'all', q: '',
};

const FAIL_WHY = {
  NO_KEY: '还没把 key 放进钥匙串',
  BUDGET: '本月 DeepSeek 花费到上限了',
  BAD_KEY: 'key 不对',
  BAD_REPLY: 'DeepSeek 返回的格式不对',
  TIMEOUT: 'DeepSeek 思考超过 90 秒超时了',
};

export function ideaBucket(i, autoSort, sortingIdeaId = null) {
  if (i.auto?.state === 'ask') return 'ask';
  if (i.suggestion) return 'suggested';
  if (sortingIdeaId === i.id || ideaSorting(i, autoSort)) return 'sorting';
  if (i.auto?.state === 'failed') return 'failed';
  if (i.auto?.state === 'restored') return 'restored';
  return 'pending';
}

export function ideasProjectOptions(ideas = [], recent = []) {
  const counts = new Map();
  for (const i of ideas) {
    const p = i.suggestion?.project;
    if (p) counts.set(p, (counts.get(p) || 0) + 1);
  }
  for (const r of recent) {
    if (r.project) counts.set(r.project, (counts.get(r.project) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

export function ideasFilteredActive(f) {
  return Boolean(
    (f.status && f.status !== 'all')
    || (f.kind && f.kind !== 'all')
    || (f.source && f.source !== 'all')
    || (f.project && f.project !== 'all')
    || String(f.q || '').trim(),
  );
}

export function filterIdeas(ideas = [], autoSort = null, filter = {}, sortingIdeaId = null) {
  const f = { ...DEFAULT_IDEAS_FILTER, ...filter };
  if (f.status === 'auto') return [];
  const q = String(f.q || '').trim().toLowerCase();
  return ideas.filter(i => {
    if (f.status !== 'all' && ideaBucket(i, autoSort, sortingIdeaId) !== f.status) return false;
    if (f.kind !== 'all' && i.suggestion?.kind !== f.kind) return false;
    const src = i.source === 'feishu' ? 'feishu' : 'mac';
    if (f.source !== 'all' && src !== f.source) return false;
    if (f.project !== 'all' && i.suggestion?.project !== f.project) return false;
    if (q) {
      const s = i.suggestion || {};
      const hay = [i.text, i.auto?.askWhy, s.title, s.body, s.report, s.reason, s.project, s.tier]
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterAutoLog(recent = [], filter = {}) {
  const f = { ...DEFAULT_IDEAS_FILTER, ...filter };
  if (f.status !== 'all' && f.status !== 'auto') return [];
  if (f.status === 'all' && f.kind !== 'all') return [];
  const q = String(f.q || '').trim().toLowerCase();
  return recent.filter(r => {
    const src = r.source === 'feishu' ? 'feishu' : 'mac';
    if (f.source !== 'all' && src !== f.source) return false;
    if (f.project !== 'all' && r.project !== f.project) return false;
    if (q) {
      const hay = [r.title, r.text, r.reason, r.report, r.project]
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function cardTone(bucket, suggestion) {
  if (bucket === 'ask') return 'style="--tc:255 149 0;--ta:.22"';
  if (bucket === 'failed') return 'style="--tc:255 59 48;--ta:.18"';
  if (bucket === 'sorting') return 'style="--tc:52 199 89;--ta:.15"';
  if (suggestion?.kind === 'todo') return 'style="--tc:0 122 255;--ta:.16"';
  if (suggestion?.kind === 'note') return 'style="--tc:142 142 147;--ta:.16"';
  if (bucket === 'restored') return 'style="--tc:175 82 222;--ta:.15"';
  return 'style="--tc:255 204 0;--ta:.15"';
}

function ideaCardHtml(i, tools) {
  const { autoSort, nowIso, sortingIdeaId } = tools;
  const bucket = ideaBucket(i, autoSort, sortingIdeaId);
  const s = i.suggestion;
  const id = esc(i.id);
  const srcLabel = i.source === 'feishu' ? '飞书' : 'Mac';
  const sorting = bucket === 'sorting';
  const isSortingNow = sortingIdeaId === i.id;
  const askedN = (i.chat || []).filter(c => c.role === 'user').length;
  const reportText = s?.report || '';
  const reportPreview = reportText.length > 220 ? `${reportText.slice(0, 220)}…` : reportText;
  // 按钮和详情弹层一致：只有「建议写汇报」的才给「写进灵感记录」，并当主按钮；尚无建议时也提供手工「写进灵感记录」兜底
  const isNote = s?.kind === 'note';
  const addBtn = `<button type="button" class="btn-chip${isNote ? '' : ' primary'}" data-act="idea-add" data-id="${id}">${s?.kind === 'todo' ? '照建议加待办' : '加入待办'}</button>`;
  const noteBtn = isNote
    ? `<button type="button" class="btn-chip primary" data-act="idea-note" data-id="${id}">写进灵感记录</button>`
    : (!s && !sorting ? `<button type="button" class="btn-chip" data-act="idea-note" data-id="${id}">写进灵感记录</button>` : '');
  const copyBtn = s?.report ? `<button type="button" class="btn-chip" data-act="idea-copy" data-id="${id}">复制汇报</button>` : '';

  let suggestBlock = '';
  if (s) {
    suggestBlock = `<div class="sub-suggest">
      <div class="sub-suggest-hd">
        <b>${esc(s.title)}</b>
        ${s.tier ? `<span class="tagpill">${esc(s.tier)}</span>` : ''}
      </div>
      ${s.body ? `<p class="sub-suggest-body">${esc(s.body)}</p>` : ''}
      ${s.reason ? `<p class="path">理由：${esc(s.reason)}</p>` : ''}
      ${reportPreview ? `<div class="report compact">${esc(reportPreview)}</div>` : ''}
    </div>`;
  } else if (bucket === 'failed') {
    const why = FAIL_WHY[i.auto?.code] || '连不上 DeepSeek';
    suggestBlock = `<p class="sub-warn">自动分拣没成功（${esc(why)}），可以重新分拣或直接决定。</p>`;
  } else if (bucket === 'sorting') {
    suggestBlock = '<p class="cap2">DeepSeek 正在看：清楚的小事会直接进待办，拿不准的会留着等你定。</p>';
  } else if (bucket === 'restored') {
    suggestBlock = '<p class="cap2">从自动删除里放回来的，不会再自动分拣，等你手动处理。</p>';
  }

  return `<article class="sub-card glass tint" ${cardTone(bucket, s)} data-idea-open="${id}">
    <div class="sub-card-top">
      <div class="sub-badges">
        <span class="sub-idea-st">${ideaRowStatus(i, autoSort, sortingIdeaId)}</span>
        <span class="tagpill">${srcLabel}</span>
        ${s?.project ? `<span class="tagpill">${esc(s.project)}</span>` : ''}
      </div>
      <span class="sub-time ago">${esc(ago(i.createdAt, nowIso))}</span>
    </div>
    <p class="sub-quote">「${esc(i.text)}」</p>
    ${i.auto?.state === 'ask' && i.auto.askWhy ? `<p class="sub-ask"><b>要你定：</b>${esc(i.auto.askWhy)}</p>` : ''}
    ${suggestBlock}
    <div class="sub-foot">
      <button type="button" class="btn-chip" data-act="idea" data-id="${id}">详情 / 追问${askedN ? ` (${askedN}/${FOLLOW_MAX})` : ''}</button>
      ${isNote ? noteBtn + copyBtn + addBtn : addBtn + noteBtn + copyBtn}
      ${!sorting ? `<button type="button" class="btn-chip mac-only" data-act="idea-sort" data-id="${id}"${isSortingNow ? ' disabled' : ''}>${isSortingNow ? '分拣中…' : s ? '重新分拣' : '让 DeepSeek 分拣'}</button>` : ''}
      <button type="button" class="btn-chip danger-lnk" data-act="del-idea" data-id="${id}">删掉</button>
    </div>
  </article>`;
}

function autoRecordHtml(r, nowIso) {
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
  const dotColor = r.action === 'added' ? (r.undone ? '#af52de' : '#007aff') : r.action === 'noted' ? '#34c759' : r.restored ? '#af52de' : '#8e8e93';
  const srcLabel = r.source === 'feishu' ? '飞书' : 'Mac';
  const backBtn = r.action === 'dropped' && !r.restored
    ? `<div class="sub-foot"><button type="button" class="btn-chip primary mac-only" data-act="idea-restore" data-id="${esc(r.logId)}">放回灵感</button></div>`
    : (r.action === 'added' && !r.by && r.addedRaw && !r.undone
        ? `<div class="sub-foot"><button type="button" class="btn-chip" data-act="idea-undo-add" data-id="${esc(r.logId)}">撤回入箱</button></div>`
        : '');
  return `<article class="sub-card glass clear">
    <div class="sub-card-top">
      <div class="sub-badges">
        <span class="sub-idea-st"><i class="dot" style="background:${dotColor}"></i><b>${esc(what)}</b></span>
        <span class="tagpill">${srcLabel}</span>
        ${r.project ? `<span class="tagpill">${esc(r.project)}</span>` : ''}
      </div>
      <span class="sub-time ago">${esc(ago(r.at, nowIso))}</span>
    </div>
    <p class="sub-title static">${esc(r.title || '自动处理记录')}</p>
    <p class="sub-quote">「${esc(r.text)}」</p>
    ${r.reason ? `<p class="path">理由：${esc(r.reason)}</p>` : ''}
    ${r.report ? `<div class="report compact">${esc(r.report)}</div>` : ''}
    ${backBtn}
  </article>`;
}

export function ideasResultsHtml(payload, filter, tools) {
  const ideas = payload?.ideas || [];
  const autoSort = payload?.autoSort || null;
  const recent = autoSort?.recent || [];
  const f = { ...DEFAULT_IDEAS_FILTER, ...filter };
  const filtered = ideasFilteredActive(f);
  const nowIso = tools.nowIso;

  if (f.status === 'auto') {
    const logs = filterAutoLog(recent, f);
    const hasNarrowFilter = Boolean(f.source !== 'all' || f.project !== 'all' || String(f.q || '').trim());
    const summary = `<div class="sub-summary">
      <span>${hasNarrowFilter ? `最近处理与回收站里找到 ${logs.length} 条（共 ${recent.length} 条）` : `最近处理与回收站共 ${recent.length} 条`}</span>
      <button type="button" class="lnk-inline" data-idea-reset="1">回到全部收件箱</button>
    </div>`;
    if (!logs.length) {
      return `${summary}<section class="sub-empty glass">
        <p class="sub-empty-ttl">${recent.length ? '当前筛选下没有匹配的记录' : '最近处理与回收站还是空的'}</p>
        <p class="cap2">自动入待办、自动移除或手动删掉的条目会留在这里（最多 50 条）；删掉错的可以点「放回灵感」。</p>
      </section>`;
    }
    return `${summary}<section class="sub-section" aria-label="最近处理与回收站">
      <header class="sub-sec-hd">
        <h2>最近处理与回收站<span class="sub-sec-cnt">${logs.length}</span></h2>
        <p class="sub-sec-desc">加进待办的在 TODO.md「收件箱」；删掉的点「放回灵感」就会回到收件箱且不再自动分拣</p>
      </header>
      <div class="sub-grid ideas">${logs.map(r => autoRecordHtml(r, nowIso)).join('')}</div>
    </section>`;
  }

  const shown = filterIdeas(ideas, autoSort, f, tools.sortingIdeaId);
  const logs = filterAutoLog(recent, f);
  const summary = `<div class="sub-summary">
    <span>${filtered ? `收件箱找到 ${shown.length} 条（共 ${ideas.length} 条）` : `收件箱共 ${ideas.length} 条`}</span>
    ${filtered ? '<button type="button" class="lnk-inline" data-idea-reset="1">清除筛选</button>' : ''}
  </div>`;

  let inboxHtml = '';
  if (shown.length) {
    inboxHtml = `<div class="sub-grid ideas">${shown.map(i => ideaCardHtml(i, {
      autoSort,
      nowIso,
      sortingIdeaId: tools.sortingIdeaId,
    })).join('')}</div>`;
  } else {
    inboxHtml = `<section class="sub-empty glass">
      <p class="sub-empty-ttl">${ideas.length ? '当前筛选下没有匹配的灵感' : '灵感收件箱是空的'}</p>
      <p class="cap2">${ideas.length ? '可以换个筛选条件或关键词再看看。' : '在上面的输入框写一句话，DeepSeek 会帮你分拣；不确定的会留在这里等你定。'}</p>
      ${filtered ? '<div class="actions" style="margin-top:12px"><button type="button" class="btn-sm" data-idea-reset="1">查看全部收件箱</button></div>' : ''}
    </section>`;
  }

  const autoSection = logs.length
    ? `<section class="sub-section" aria-label="最近处理与回收站">
        <header class="sub-sec-hd">
          <h2>最近处理与回收站<span class="sub-sec-cnt">${logs.length}</span></h2>
          <p class="sub-sec-desc">加进待办的已进 TODO.md「收件箱」；删掉的可以直接在这里放回</p>
        </header>
        <div class="sub-grid ideas">${logs.map(r => autoRecordHtml(r, nowIso)).join('')}</div>
      </section>`
    : '';

  // 事项面板里分两列：左边收件箱，右边自动处理记录和本月 DeepSeek 花费
  const usage = tools.usage;
  const pct = usage ? Math.min(100, Math.round(Number(usage.spentYuan || 0) / Number(usage.capYuan || 30) * 100)) : 0;
  const usageHtml = `<section class="sub-usage" aria-label="DeepSeek 分拣和花费">
    <p class="sub-usage-hd">${autoSort?.enabled ? 'DeepSeek 自动分拣开着' : '手动分拣模式'}</p>
    ${usage ? `<p class="sub-usage-v">本月已花 ¥${Number(usage.spentYuan || 0).toFixed(2)} / ¥${esc(usage.capYuan)}</p><div class="sub-usage-bar"><i style="width:${pct}%"></i></div>` : '<p class="sub-usage-v">本月花费正在读取…</p>'}
  </section>`;
  return `${summary}<div class="sub-cols"><div class="sub-col">${inboxHtml}</div><div class="sub-col">${autoSection}${usageHtml}</div></div>`;
}

export function ideasPage(payload, filter, tools) {
  const ideas = payload?.ideas || [];
  const autoSort = payload?.autoSort || null;
  const recent = autoSort?.recent || [];
  const f = { ...DEFAULT_IDEAS_FILTER, ...filter };

  const counts = { ask: 0, suggested: 0, sorting: 0, failed: 0, restored: 0, pending: 0 };
  for (const i of ideas) {
    const b = ideaBucket(i, autoSort, tools.sortingIdeaId);
    counts[b] = (counts[b] || 0) + 1;
  }

  const briefParts = [
    ideas.length ? `收件箱 ${ideas.length} 条` : '收件箱是空的',
    counts.ask ? `${counts.ask} 条等你定` : '',
    counts.suggested ? `${counts.suggested} 条已有建议` : '',
    counts.sorting ? `${counts.sorting} 条正在分拣` : '',
    recent.length ? `自动处理过 ${recent.length} 条` : '',
  ].filter(Boolean);

  const statusTabs = [
    ['all', '全部收件箱', ideas.length, true],
    ['ask', '等你定', counts.ask, true],
    ['suggested', '已有建议', counts.suggested, true],
    ['pending', '待分拣', counts.pending, true],
    ['sorting', '分拣中', counts.sorting, counts.sorting > 0 || f.status === 'sorting'],
    ['failed', '分拣失败', counts.failed, counts.failed > 0 || f.status === 'failed'],
    ['restored', '已放回', counts.restored, counts.restored > 0 || f.status === 'restored'],
    ['auto', '已处理 / 可找回', recent.length, recent.length > 0 || f.status === 'auto'],
  ]
    .filter(([, , , show]) => show)
    .map(([k, label, n]) => `<button type="button" class="sub-pill" data-idea-status="${k}" aria-pressed="${f.status === k}">${label}<span class="cnt">${n}</span></button>`)
    .join('');

  const kindDisabled = f.status === 'auto';
  const kindTabs = [
    ['all', '全部去向'],
    ['todo', '建议进待办'],
    ['note', '建议写汇报'],
  ].map(([k, label]) => `<button type="button" class="sub-pill" data-idea-kind="${k}" aria-pressed="${f.kind === k}"${kindDisabled ? ' disabled' : ''}>${label}</button>`).join('');

  const srcTabs = [
    ['all', '全部来源'],
    ['mac', 'Mac'],
    ['feishu', '飞书'],
  ].map(([k, label]) => `<button type="button" class="sub-pill" data-idea-source="${k}" aria-pressed="${f.source === k}">${label}</button>`).join('');

  const projects = ideasProjectOptions(ideas, recent);
  const hasProject = f.project === 'all' || projects.some(p => p.name === f.project);

  // 分拣模式和本月花费在结果右列（ideasResultsHtml），这里只留输入框
  const captureCard = `<section class="sub-cap glass tint" style="--tc:255 204 0;--ta:.18" aria-label="记灵感">
    <form class="cap-in" id="capForm" autocomplete="off">
      <input id="capInput" placeholder="想到什么，记下来…（回车直接记下）" aria-label="记灵感" enterkeyhint="send" maxlength="2000">
      <button class="go" type="submit" aria-label="记下">${IC.send}</button>
    </form>
  </section>`;

  const toolbar = `<section class="sub-toolbar glass" aria-label="筛选灵感">
    <div class="sub-bar">
      <div class="sub-search">
        <label for="ideaSearch" class="sr-only">搜索灵感</label>
        <input type="search" id="ideaSearch" value="${esc(f.q)}" placeholder="搜索灵感原文、DeepSeek 建议、汇报或项目…" autocomplete="off" maxlength="100">
        <button type="button" class="sub-clear" id="ideaClearQ"${f.q ? '' : ' hidden'}>清空</button>
      </div>
      <div class="sub-bar-actions">
        <span class="sub-select-wrap">
          <select id="ideaProject" class="sub-select" aria-label="按项目筛选">
            <option value="all"${f.project === 'all' ? ' selected' : ''}>全部项目</option>
            ${projects.map(p => `<option value="${esc(p.name)}"${f.project === p.name ? ' selected' : ''}>${esc(p.name)}（${p.count}）</option>`).join('')}
            ${!hasProject ? `<option value="${esc(f.project)}" selected>${esc(f.project)}</option>` : ''}
          </select>
          ${SELECT_ARROW}
        </span>
      </div>
    </div>
    <div class="sub-filter-group">
      <div class="sub-pills" role="group" aria-label="按状态筛选">${statusTabs}</div>
      <div class="sub-pills-split">
        <div class="sub-pills" role="group" aria-label="按建议去向筛选">${kindTabs}</div>
        <div class="sub-pills" role="group" aria-label="按来源筛选">${srcTabs}</div>
      </div>
    </div>
  </section>`;

  return {
    title: `灵感 <span>· 收件箱 ${ideas.length} 条</span>`,
    brief: `${briefParts.join(' · ')}。`,
    board: `${captureCard}${toolbar}<div id="ideaResults">${ideasResultsHtml(payload, f, tools)}</div>`,
    notes: `<p>${autoSort?.enabled
      ? 'DeepSeek 自动分拣已开启：新记的灵感会先在后台判一遍，拿不准的才留着等你定；自动删掉的可以在这里点「放回灵感」。'
      : 'DeepSeek 自动分拣现在关着：每条都能直接点开追问，或手工点「让 DeepSeek 分拣」。'} 加入 TODO.md 或写进 archive/灵感记录.md 前都会先给你看改动预览。</p>`,
  };
}
