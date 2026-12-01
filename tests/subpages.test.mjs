// 待办、灵感独立页的纯函数测试（web/shared.js、web/todo-page.js、web/ideas-page.js）。
// 数据走真实的 parseTodo + buildView，不碰真实 vault，也不依赖浏览器 DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTodo, buildView } from '../server/lib/todo.mjs';
import {
  actionLine, ago, dayProgress, displayTitle, domainOf, esc, ideaRowStatus, ideaSorting, tidyText, untilText,
} from '../web/shared.js';
import {
  DEFAULT_TODO_FILTER, filterTodos, todoDomainKey, todoDomainOptions, todoPage, todoResultsHtml,
} from '../web/todo-page.js';
import {
  DEFAULT_IDEAS_FILTER, filterAutoLog, filterIdeas, ideaBucket, ideasPage, ideasProjectOptions, ideasResultsHtml,
} from '../web/ideas-page.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sampleMd = readFileSync(path.join(root, 'tests', 'fixtures', 'todo-sample.md'), 'utf8');
const TODAY = { month: 11, day: 2 };
const NOW_ISO = '2026-11-02T14:00:00+08:00';
const VAULT = '/tmp/test-vault';

function makeTodoItems(hints = {}) {
  return buildView(parseTodo(sampleMd), { today: TODAY, hints });
}

test('shared.js: 转义、颜色分配、时间差与状态渲染', () => {
  assert.equal(esc('<a "x"&\'y\'>'), '&lt;a &quot;x&quot;&amp;&#39;y&#39;&gt;');
  assert.equal(domainOf({ domain: { name: '示例标签', rgb: '0 122 255' } }).name, '示例标签');
  assert.equal(domainOf({ domain: 'other', card: 'projects/全新实验项目' }).name, '全新实验项目');
  assert.equal(untilText('15:30', 14 * 60), '还有 1 小时 30 分');
  assert.equal(untilText('14:20', 14 * 60), '还有 20 分钟');
  assert.equal(dayProgress('12:00', 9 * 60), 0.5);
  assert.equal(ago('2026-11-02T13:30:00+08:00', NOW_ISO), '30 分钟前');
  assert.equal(displayTitle({ title: '示例账号', titleNote: 'AI / 认知', who: null }), '示例账号（AI / 认知）');
  assert.equal(displayTitle({ title: '推送', titleNote: '交给 Codex', who: 'Codex' }), '推送');
  assert.match(actionLine({ next: '11-02（周一）20:30 对齐（备注很长超过七个字要去掉）', body: '' }), /^对齐$/);
  assert.equal(actionLine({ next: '11-22（周日）开源中控台；11-22（周日）20:00 每周整理', body: '' }), '开源中控台；20:00 每周整理');
  assert.match(tidyText({ why: ['multi-next', 'long'], nextCount: 2, chars: 900 }), /写了 2 个「下一步」.*正文 900 字/);
});

test('shared.js: ideaSorting 与 ideaRowStatus 区分等你定、分拣中、失败与已放回', () => {
  const autoSort = { enabled: true, since: '2026-11-02T00:00:00.000Z' };
  const sorting = { id: '1', createdAt: '2026-11-02T02:00:00.000Z' };
  const restored = { id: '2', createdAt: '2026-11-02T02:00:00.000Z', auto: { state: 'restored' } };
  const failed = { id: '3', createdAt: '2026-11-02T02:00:00.000Z', auto: { state: 'failed' } };
  assert.equal(ideaSorting(sorting, autoSort), true);
  assert.equal(ideaSorting(restored, autoSort), false);
  assert.match(ideaRowStatus(sorting, autoSort), /DeepSeek 分拣中/);
  assert.match(ideaRowStatus(restored, autoSort), /已放回/);
  assert.match(ideaRowStatus(failed, autoSort), /自动分拣没成功/);
  assert.match(ideaRowStatus({ id: '4', createdAt: '2026-11-01T00:00:00.000Z' }, autoSort, '4'), /DeepSeek 分拣中/);
});

test('todo-page.js: 按小节、状态、领域与关键词筛选真实样板', () => {
  const items = makeTodoItems({ 示例主线A: { status: 'overdue' } });
  const todo = { ok: true, mtime: '2026-11-02T05:00:00Z', items };

  assert.equal(filterTodos(items, DEFAULT_TODO_FILTER).length, items.length);
  const active = filterTodos(items, { tier: 'active' });
  assert.ok(active.every(t => t.tier !== 'frozen' && t.tier !== 'backup'));
  assert.ok(active.length < items.length);

  assert.equal(filterTodos(items, { tier: 'frozen' }).length, 2);
  assert.equal(filterTodos(items, { status: 'assist' }).map(t => t.title).join(','), '示例推送');
  assert.equal(filterTodos(items, { status: 'today' }).some(t => t.title === '示例主线 B'), true);
  assert.equal(filterTodos(items, { status: 'done' }).map(t => t.title).join(','), '已勾选的事');

  const opts = todoDomainOptions(items);
  const quantOpt = opts.find(o => o.name === '示例研究');
  assert.ok(quantOpt);
  assert.equal(filterTodos(items, { domain: quantOpt.key }).every(t => todoDomainKey(t) === quantOpt.key), true);

  assert.equal(filterTodos(items, { q: '20:30' }).map(t => t.title).join(','), '示例主线 B');

  const p = todoPage(todo, DEFAULT_TODO_FILTER, { vaultDir: VAULT, now: { timeZone: 'Asia/Shanghai' } });
  assert.match(p.title, /共 \d+ 条/);
  assert.match(p.board, /id="todoSearch"/);
  assert.match(p.board, /data-act="todo-new"/);
  assert.match(p.board, /data-act="todo-done"/);
  assert.match(p.board, /data-act="open"/);
  assert.match(p.board, /obsidian:\/\/open\?/);
  assert.ok(!/<article[^>]*role="button"/.test(p.board), '卡片外框不用 role=button 嵌套交互元素');
});

test('todo-page.js: 空结果与读取失败都能给出明确提示', () => {
  const items = makeTodoItems();
  const emptyHtml = todoResultsHtml({ ok: true, items }, { q: '绝对不存在的关键词' }, { vaultDir: VAULT });
  assert.match(emptyHtml, /当前筛选下没有匹配的待办/);
  assert.match(emptyHtml, /data-todo-reset="1"/);

  const errPage = todoPage({ ok: false, path: '/fake/TODO.md', error: { code: 'EPERM', message: 'denied' }, items: [] }, DEFAULT_TODO_FILTER, { vaultDir: VAULT });
  assert.match(errPage.title, /读取失败/);
  assert.match(errPage.board, /读不到 TODO\.md/);
  assert.match(errPage.board, /npm start/);
});

test('todoResultsHtml: 每个小节带对应的 data-tier', () => {
  const tiers = ['main', 'side', 'inbox', 'watch', 'frozen', 'backup', 'other'];
  const items = tiers.map(tier => ({ key: tier, tier, title: tier, status: 'you', domain: 'other' }));
  const html = todoResultsHtml({ ok: true, items }, DEFAULT_TODO_FILTER, { vaultDir: VAULT });
  const sections = [...html.matchAll(/<section class="sub-section" data-tier="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
  assert.equal(sections.length, tiers.length);
  assert.deepEqual(sections.map(section => section[1]), tiers);
  for (const section of sections) assert.ok(section[2].includes(`data-card-open="${section[1]}"`));
});

test('ideas-page.js: 分桶、多维筛选、放回按钮与自动处理记录完整呈现', () => {
  const autoSort = {
    enabled: true,
    since: '2026-11-02T00:00:00.000Z',
    recent: [
      {
        logId: 'log-drop-1', at: '2026-11-02T05:30:00.000Z', createdAt: '2026-11-02T05:29:00.000Z',
        source: 'mac', action: 'dropped', title: '废话一条', text: '晚上吃什么', reason: '纯碎碎念', report: '无须跟进',
      },
      {
        logId: 'log-add-1', at: '2026-11-02T05:00:00.000Z', createdAt: '2026-11-02T04:59:00.000Z',
        source: 'feishu', action: 'added', title: '补齐单测', text: '给独立页写测试', project: '中控台', reason: '明确小任务',
      },
      {
        logId: 'log-restored-1', at: '2026-11-02T04:00:00.000Z', createdAt: '2026-11-02T03:59:00.000Z',
        source: 'mac', action: 'dropped', title: '已放回过', text: '之前删错的灵感', restored: '2026-11-02T04:10:00.000Z',
      },
    ],
  };
  const ideas = [
    {
      id: 'i-ask', text: '要不要把周报改版', createdAt: '2026-11-02T05:40:00.000Z', source: 'feishu',
      auto: { state: 'ask', askWhy: '可能涉及方向调整' },
      suggestion: { kind: 'todo', title: '评估周报改版', body: '列三项对比', tier: '顺手小事', project: '中控台', reason: '需要确认' },
      chat: [{ role: 'assistant', content: '{}' }, { role: 'user', content: '先看本周' }, { role: 'assistant', content: '{}' }],
    },
    {
      id: 'i-note', text: '今天复盘文章结构的一点想法', createdAt: '2026-11-02T05:20:00.000Z', source: 'mac',
      suggestion: { kind: 'note', title: '结构复盘笔记', report: '这是整理后的完整汇报内容', project: '示例内容甲', reason: '属于长期笔记' },
    },
    {
      id: 'i-sorting', text: '刚记下来的正在分拣', createdAt: '2026-11-02T05:50:00.000Z', source: 'mac',
    },
    {
      id: 'i-fail', text: '昨天断网没分成功', createdAt: '2026-11-01T12:00:00.000Z', source: 'mac',
      auto: { state: 'failed', code: 'NO_KEY' },
    },
    {
      id: 'i-restored', text: '手动放回的一条', createdAt: '2026-11-01T10:00:00.000Z', source: 'feishu',
      auto: { state: 'restored', at: '2026-11-02T01:00:00.000Z' },
    },
    {
      id: 'i-pending', text: '老收件箱里还没分拣的旧灵感', createdAt: '2026-11-01T08:00:00.000Z', source: 'mac',
    },
  ];

  assert.deepEqual(ideas.map(i => ideaBucket(i, autoSort)), ['ask', 'suggested', 'sorting', 'failed', 'restored', 'pending']);
  assert.equal(filterIdeas(ideas, autoSort, { status: 'ask' }).length, 1);
  assert.equal(filterIdeas(ideas, autoSort, { kind: 'note' }).map(i => i.id).join(','), 'i-note');
  assert.equal(filterIdeas(ideas, autoSort, { source: 'feishu' }).length, 2);
  assert.equal(filterIdeas(ideas, autoSort, { project: '中控台' }).length, 1);
  assert.equal(filterIdeas(ideas, autoSort, { q: '完整汇报' }).map(i => i.id).join(','), 'i-note');
  assert.equal(filterIdeas(ideas, autoSort, { status: 'auto' }).length, 0);

  assert.equal(filterAutoLog(autoSort.recent, DEFAULT_IDEAS_FILTER).length, 3);
  assert.equal(filterAutoLog(autoSort.recent, { status: 'auto', source: 'feishu' }).length, 1);
  assert.equal(filterAutoLog(autoSort.recent, { status: 'all', kind: 'todo' }).length, 0, '选了建议去向时不混入自动记录');

  const projects = ideasProjectOptions(ideas, autoSort.recent);
  assert.equal(projects[0].name, '中控台');
  assert.equal(projects[0].count, 2);

  const page = ideasPage({ ideas, autoSort }, DEFAULT_IDEAS_FILTER, {
    nowIso: NOW_ISO,
    sortingIdeaId: null,
    usage: { spentYuan: 1.25, capYuan: 30 },
  });
  assert.match(page.title, /收件箱 6 条/);
  assert.match(page.board, /id="capForm"/);
  assert.match(page.board, /id="ideaSearch"/);
  assert.match(page.board, /¥1\.25 \/ ¥30/);
  assert.match(page.board, /详情 \/ 追问 \(1\/5\)/);
  assert.match(page.board, /data-act="idea-add"/);
  assert.match(page.board, /data-act="idea-note"/);
  assert.match(page.board, /data-act="idea-copy"/);
  assert.match(page.board, /data-act="idea-sort"/);
  assert.match(page.board, /data-act="del-idea"/);
  assert.match(page.board, /还没把 key 放进钥匙串/);
  assert.match(page.board, /data-act="idea-restore" data-id="log-drop-1"/);
  assert.ok(!page.board.includes('data-act="idea-restore" data-id="log-restored-1"'), '已经放回过的不重复显示放回按钮');
  const cardOf = id => page.board.split('<article').find(c => c.includes(`data-idea-open="${id}"`)) || '';
  assert.ok(!cardOf('i-ask').includes('data-act="idea-note"'), '建议进待办的卡片不给「写进灵感记录」，和详情弹层一致');
  assert.match(cardOf('i-note'), /class="btn-chip primary" data-act="idea-note"/, '建议写汇报的卡片，主按钮是写进灵感记录');
  assert.ok(!cardOf('i-note').includes('class="btn-chip primary" data-act="idea-add"'));

  const autoOnly = ideasResultsHtml({ ideas, autoSort }, { status: 'auto', q: '吃什么' }, { nowIso: NOW_ISO });
  assert.match(autoOnly, /废话一条/);
  assert.ok(!autoOnly.includes('补齐单测'));
});
