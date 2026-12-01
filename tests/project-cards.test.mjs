// 项目页纯函数测试（server/lib/project-cards.mjs）：不读写文件、不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjects, parseCard, plain } from '../server/lib/project-cards.mjs';

test('plain: 清理加粗、代码、双链、Markdown 链接、多余空白并按字数截断', () => {
  assert.equal(plain('**粗体** 和 `代码`'), '粗体 和 代码');
  assert.equal(plain('看 [[projects/示例项目甲|中控台]] 和 [[TODO#冻结]]'), '看 中控台 和 TODO');
  assert.equal(plain('看 [[TODO#冻结|行动看板]]'), '看 行动看板');
  assert.equal(plain('[官网](https://example.com) 上线'), '官网 上线');
  assert.equal(plain('  a   b  '), 'a b');
  assert.equal(plain('字'.repeat(61)), '字'.repeat(60) + '…');
  assert.equal(plain('字'.repeat(60)), '字'.repeat(60));
});

test('plain: 未闭合括号不触发指数回溯（线性时间）', () => {
  const nasty = '[文档](https://example.feishu.cn/docx/' + 'a'.repeat(5000) + '（内部）';
  const t0 = performance.now();
  const out = plain(nasty, 60);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 100, `plain 耗时过长: ${elapsed.toFixed(1)}ms`);
  assert.equal(out.length, 61);
  assert.equal(plain('[维基](https://en.wikipedia.org/wiki/Foo_(bar)) 说明'), '维基 说明');
});

test('parseCard: 识别模板卡、带日期的状态小节、跳过缩进子条目与兜底', () => {
  assert.deepEqual(
    parseCard('# 示例应用\n\n## 当前要记住\n\n- 公开定位是 X。\n- 第二条\n\n## 继续工作与边界\n\n- 2026-10-16 起冻结。\n\n## 历史与证据\n\n- 旧事'),
    { title: '示例应用', doing: '公开定位是 X。', cardNext: '2026-10-16 起冻结。' },
  );

  assert.deepEqual(
    parseCard('# 形象\n\n## 当前状态（2026-10-22）\n\n- 已出两版。\n\n## 下一步\n\n- 挑一版定稿。'),
    { title: '形象', doing: '已出两版。', cardNext: '挑一版定稿。' },
  );

  assert.equal(
    parseCard('# 甲\n\n## 当前要记住\n\n  - 子条目\n- 顶层').doing,
    '顶层',
  );

  // 兜底只剩缩进列表项或编号列表项时，也要剥去列表符号
  assert.equal(
    parseCard('# 甲\n\n## 当前要记住\n\n  - 唯一子条目').doing,
    '唯一子条目',
  );
  assert.equal(
    parseCard('# 甲\n\n## 当前要记住\n\n  1. 唯一编号子步骤').doing,
    '唯一编号子步骤',
  );

  // 现状小节存在但空着时，不误去翻后面的历史小节
  assert.deepEqual(
    parseCard('# 空现状\n\n## 当前要记住\n\n## 历史与证据\n\n- 2025 旧事'),
    { title: '空现状', doing: null, cardNext: null },
  );

  assert.deepEqual(
    parseCard('# 甲\n\n## 定位与前提\n\n- 透明代充\n'),
    { title: '甲', doing: '透明代充', cardNext: null },
  );

  assert.deepEqual(
    parseCard('# 股报\n\n只有一级标题和**一段话**。'),
    { title: '股报', doing: '只有一级标题和一段话。', cardNext: null },
  );

  assert.deepEqual(
    parseCard('## 当前要记住\n\n- 没有标题'),
    { title: null, doing: '没有标题', cardNext: null },
  );
});

test('buildProjects: 分组、排序、优先级、下一步来源、闲置天数、多链接与子文档、已勾选忽略与缺失列表', () => {
  const now = Date.parse('2026-11-17T10:00:00+08:00');
  const dayMs = 86_400_000;
  // 故意打乱输入顺序（雷达在中控台前、乙在甲前），真正验证组内按 daysIdle 升序排序
  const cards = [
    { name: '雷达', rel: 'projects/雷达/README', title: '雷达', doing: '现状 雷达', cardNext: null, mtimeMs: now - 1 * dayMs },
    { name: '乙', rel: 'projects/乙', title: '乙', doing: '现状 乙', cardNext: null, mtimeMs: now - 20 * dayMs },
    { name: '量化', rel: 'projects/量化', title: '量化', doing: '现状 B', cardNext: '等新方向', mtimeMs: now - 18 * dayMs },
    { name: '中控台', rel: 'projects/示例项目甲', title: '中控台', doing: '现状 A', cardNext: '卡内下一步', mtimeMs: now },
    { name: '甲', rel: 'projects/甲', title: '甲', doing: '现状 甲', cardNext: '归档', mtimeMs: now - 3 * dayMs },
    { name: '副项', rel: 'projects/副项', title: '副项', doing: '现状 副项', cardNext: null, mtimeMs: now - 5 * dayMs },
  ];
  const todoItems = [
    { card: 'projects/示例项目甲', tier: 'main', next: '11-20 交周报', checked: false },
    { card: 'projects/示例项目甲', tier: 'watch', next: '忽略这个低优先级', checked: false },
    {
      card: 'projects/量化',
      tier: 'frozen',
      next: null,
      checked: false,
      raw: '**联合冻结**：等待恢复。[[projects/量化]] · [[projects/副项]]',
    },
    {
      card: 'projects/雷达/子文档',
      tier: 'watch',
      next: '看等待的',
      checked: false,
      raw: '**雷达子文档**：等更新。[[projects/雷达/子文档]]',
    },
    { card: 'projects/雷达', tier: 'side', next: '修一个样式', checked: false },
    { card: 'projects/乙', tier: 'main', next: '已勾掉的不算数', checked: true },
    { card: 'projects/不存在', tier: 'side', next: null, checked: false },
    { card: 'projects/不存在', tier: 'frozen', next: null, checked: false },
    { card: 'research/某某', tier: 'watch', next: null, checked: false },
  ];

  const view = buildProjects({ cards, todoItems, now });
  assert.equal(view.total, 6);
  assert.equal(view.stale, 2);
  // 子文档 projects/雷达/子文档 应归到文件夹项目雷达，不进 missing
  assert.deepEqual(view.missing, ['不存在']);

  assert.deepEqual(view.groups.active.map(p => p.name), ['中控台', '雷达']);
  assert.equal(view.groups.active[0].section, '主线');
  assert.equal(view.groups.active[0].next, '11-20 交周报');
  assert.equal(view.groups.active[0].nextFrom, 'todo');
  assert.equal(view.groups.active[0].daysIdle, 0);
  assert.equal(view.groups.active[0].domain, 'other');
  assert.equal(view.groups.active[1].section, '顺手');
  assert.equal(view.groups.active[1].next, '修一个样式');

  // 末尾双链让 副项 也落入 waiting，且按 daysIdle 升序排在 量化 前面
  assert.deepEqual(view.groups.waiting.map(p => p.name), ['副项', '量化']);
  assert.equal(view.groups.waiting[0].section, '冻结');
  assert.equal(view.groups.waiting[1].section, '冻结');
  assert.equal(view.groups.waiting[1].next, '等新方向');
  assert.equal(view.groups.waiting[1].nextFrom, 'card');
  assert.equal(view.groups.waiting[1].daysIdle, 18);

  assert.deepEqual(view.groups.none.map(p => p.name), ['甲', '乙']);
  assert.equal(view.groups.none[0].section, '没入口');
  assert.equal(view.groups.none[0].next, '归档');
  assert.equal(view.groups.none[0].nextFrom, 'card');
  assert.equal(view.groups.none[1].next, null);
  assert.equal(view.groups.none[1].nextFrom, null);
});

test('buildProjects: daysIdle 按北京日历天算，不按满 24 小时', () => {
  const now = Date.parse('2026-11-17T00:10:00+08:00');
  const mtimeMs = Date.parse('2026-11-16T23:50:00+08:00');
  const view = buildProjects({
    cards: [{ name: '跨天卡', rel: 'projects/跨天卡', title: '跨天卡', doing: null, cardNext: null, mtimeMs }],
    todoItems: [],
    now,
  });
  assert.equal(view.groups.none[0].daysIdle, 1);
});
