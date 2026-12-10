// TODO.md 解析和状态推断的行为规格。示例文件是假数据，结构照着真实的行动看板写。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTodo, buildView } from '../server/lib/todo.mjs';

const md = readFileSync(fileURLToPath(new URL('./fixtures/todo-sample.md', import.meta.url)), 'utf8');
const lines = md.split('\n');
const lineOf = prefix => lines.findIndex(l => l.startsWith(prefix)) + 1;
const parsed = parseTodo(md);
const item = title => parsed.items.find(i => i.title === title);

test('小节按顺序对应分量', () => {
  assert.deepEqual(parsed.sections.map(s => [s.title, s.tier]), [
    ['主线', 'main'],
    ['顺手小事', 'side'],
    ['不用盯', 'watch'],
    ['冻结', 'frozen'],
    ['备选，不默认启动', 'backup'],
    ['其他杂项', 'other'],
  ]);
});

test('只有小节里的条目算待办', () => {
  assert.deepEqual(parsed.items.map(i => i.title), [
    '示例主线 A', '示例主线 B', '示例头像', '示例推送', '已勾选的事', '跨行的事',
    '示例等待', '示例冻结一', '示例冻结二', '示例备选', '没有加粗标题的一条',
  ]);
  assert.deepEqual(parsed.sections.map(s => s.items.length), [2, 4, 1, 2, 1, 1]);
  assert.deepEqual(parsed.items.map(i => i.tier), [
    'main', 'main', 'side', 'side', 'side', 'side', 'watch', 'frozen', 'frozen', 'backup', 'other',
  ]);
});

test('标题、括号备注、交给谁、勾选框', () => {
  assert.equal(item('示例推送').titleNote, '交给 Codex');
  assert.equal(item('示例推送').who, 'Codex');
  assert.equal(item('示例主线 B').titleNote, '10-16 收窄');
  assert.equal(item('示例主线 B').who, null);
  assert.equal(item('示例头像').titleNote, null);
  assert.deepEqual([item('示例头像').hasCheckbox, item('示例头像').checked], [true, false]);
  assert.deepEqual([item('已勾选的事').hasCheckbox, item('已勾选的事').checked], [true, true]);
  assert.deepEqual([item('示例等待').hasCheckbox, item('示例等待').checked], [false, false]);
  assert.equal(item('没有加粗标题的一条').body, '冒号前是标题');
});

test('行号指向条目所在行', () => {
  assert.equal(item('示例主线 A').line, lineOf('- [ ] **示例主线 A**'));
  assert.equal(item('跨行的事').line, lineOf('- [ ] **跨行的事**'));
  assert.equal(item('示例备选').line, lineOf('- **示例备选**'));
});

test('链接、项目卡和正文', () => {
  const a = item('示例主线 A');
  assert.deepEqual(a.links, [
    { target: 'TODO#主线', alias: '行动看板' },
    { target: 'projects/示例求职', alias: null },
  ]);
  assert.equal(a.card, 'projects/示例求职');
  assert.equal(a.body, '下一步：示例投递已于 11-02 提交，成功页已核；留意邮件短信，不重复申请。 其余背景见 行动看板，用 applications/ 目录。');
  assert.equal(item('示例主线 B').card, 'projects/示例项目乙');
  assert.equal(item('示例主线 B').body, '10-25 不去现场。下一步：11-01 晚核对资料包；11-02（周一）20:30 和伙伴对齐产品认识，定 PPT 框架。之后再定日子。');
  assert.equal(item('跨行的事').body, '第一行内容 第二行接着写');
  assert.equal(item('跨行的事').card, 'resources/示例资源');
  assert.deepEqual(item('跨行的事').links, [{ target: 'resources/示例资源', alias: '示例资源' }]);
  assert.equal(item('示例冻结一').card, 'projects/示例内容甲');
  assert.equal(item('示例冻结一').links.length, 2);
  assert.equal(item('示例冻结一').body, '恢复时从项目卡继续。');
  assert.equal(item('没有加粗标题的一条').card, null);
});

test('日期和时间从整行里取', () => {
  assert.deepEqual(item('示例主线 B').dates, [
    { month: 10, day: 16 }, { month: 10, day: 25 }, { month: 11, day: 1 }, { month: 11, day: 2 },
  ]);
  assert.deepEqual(item('示例冻结二').dates, [{ month: 9, day: 10 }, { month: 10, day: 8 }]);
  assert.deepEqual(item('示例主线 B').times, ['20:30']);
  const p = parseTodo('## 主线\n- **t**：2026-10-16 和 9:05\n');
  assert.deepEqual(p.items[0].dates, [{ month: 10, day: 16 }]);
  assert.deepEqual(p.items[0].times, ['09:05']);
});

test('「收件箱」一节的条目分量是 inbox，状态按「你来做」算', () => {
  const p = parseTodo('## 收件箱\n\n中控台加进来、还没整理归位的新事。\n\n- [ ] **新灵感**：先列提纲\n');
  assert.deepEqual([p.sections[0].tier, p.items[0].tier], ['inbox', 'inbox']);
  assert.equal(buildView(p, { today: { month: 1, day: 1 } })[0].status, 'you');
});

test('空输入或没有小节时没有条目', () => {
  assert.deepEqual(parseTodo('').items, []);
  assert.deepEqual(parseTodo('- **x**：不在任何一节里\n').items, []);
});

test('buildView 推断状态、时间、颜色和下一步', () => {
  const view = buildView(parsed, { today: { month: 11, day: 2 } });
  const v = t => view.find(i => i.title === t);
  assert.equal(view.length, parsed.items.length);
  assert.deepEqual(view.map(i => i.title), parsed.items.map(i => i.title));
  assert.deepEqual([v('示例主线 A').status, v('示例主线 A').time, v('示例主线 A').domain], ['today', null, 'other']);
  assert.deepEqual([v('示例主线 B').status, v('示例主线 B').time, v('示例主线 B').domain], ['today', '20:30', 'other']);
  assert.equal(v('示例主线 A').next, '留意邮件短信，不重复申请');
  assert.equal(v('示例主线 B').next, '11-02（周一）20:30 和伙伴对齐产品认识，定 PPT 框架');
  assert.equal(v('示例头像').next, null);
  assert.deepEqual([v('示例头像').status, v('示例头像').domain], ['you', 'other']);
  assert.deepEqual([v('示例推送').status, v('示例推送').who, v('示例推送').domain], ['assist', 'Codex', 'other']);
  assert.equal(v('已勾选的事').status, 'done');
  assert.equal(v('示例等待').status, 'wait');
  assert.deepEqual([v('示例冻结一').status, v('示例冻结一').domain], ['frozen', 'other']);
  assert.deepEqual([v('示例冻结二').status, v('示例冻结二').domain], ['frozen', 'other']);
  assert.deepEqual([v('示例备选').status, v('示例备选').tier], ['frozen', 'backup']);
  assert.equal(v('没有加粗标题的一条').status, 'you');
  assert.equal(v('跨行的事').domain, 'other');
  assert.equal(v('示例主线 B').key, '示例主线 B');
  assert.equal(v('示例主线 B').line, item('示例主线 B').line);
  assert.equal(v('示例主线 B').card, 'projects/示例项目乙');
  assert.equal(v('示例主线 B').body, item('示例主线 B').body);
});

test('换一天，「今天」跟着变', () => {
  const view = buildView(parsed, { today: { month: 11, day: 3 } });
  const b = view.find(i => i.title === '示例主线 B');
  assert.deepEqual([b.status, b.time], ['you', null]);
});

test('「今天」「今晚」两个词也算今天，项目卡默认自动上色，research/ 保留通用规则', () => {
  const p = parseTodo([
    '## 主线',
    '- [ ] **今晚的事**：今晚 21:00 打电话。[[projects/示例项目甲]]',
    '- [ ] **示例应用的事**：做安装验收。[[projects/示例项目丙|示例应用]]',
    '- [ ] **电商的事**：核权限。[[projects/示例商店]]',
    '- [ ] **研究的事**：查主网状态。[[research/Circle 与 AI Agent 稳定币支付 2026-09]]',
  ].join('\n'));
  const view = buildView(p, { today: { month: 1, day: 1 } });
  assert.deepEqual([view[0].status, view[0].time, view[0].domain], ['today', '21:00', 'other']);
  assert.deepEqual(view.slice(1).map(x => x.domain), ['other', 'other', 'res']);
  const fullView = buildView(parsed, { today: { month: 11, day: 2 } });
  assert.equal(fullView.find(x => x.title === '示例等待').domain, 'other');
  assert.equal(fullView.find(x => x.title === '示例备选').domain, 'other');
});

test('提示只在允许的地方覆盖状态', () => {
  const view = buildView(parsed, {
    today: { month: 11, day: 2 },
    hints: { '示例头像': { status: 'overdue' }, '示例冻结一': { status: 'today' }, '跨行的事': { status: 'nonsense' }, '已勾选的事': { status: 'you' } },
  });
  const v = t => view.find(i => i.title === t);
  assert.deepEqual([v('示例头像').status, v('示例头像').statusAuto], ['overdue', 'you']);
  assert.equal(v('示例冻结一').status, 'frozen');
  assert.equal(v('跨行的事').status, 'you');
  assert.equal(v('已勾选的事').status, 'done');
});

test('该整理了：正文含多个「下一步」标记 multi-next，卡片取第一个带冒号的', () => {
  const p = parseTodo('## 主线\n- [ ] **求职**：下一步继续核入口。**下一步：留意邮件。** 下一步留意退信。');
  const [view] = buildView(p, { today: { month: 11, day: 10 } });
  assert.ok(view.tidy?.why.includes('multi-next'));
  assert.equal(view.tidy?.nextCount, 3);
  assert.equal(view.next, '留意邮件');
});

test('该整理了：带书名号的「下一步」不算', () => {
  const p = parseTodo('## 主线\n- [ ] **求职**：11-06 定了顺序（见项目卡「下一步」）。下一步：做第 2 件。');
  const [view] = buildView(p, { today: { month: 11, day: 10 } });
  assert.equal(view.tidy, null);
});

test('该整理了：正文超过 800 字标记 long', () => {
  const p = parseTodo(`## 主线\n- [ ] **求职**：${'字'.repeat(801)}`);
  const [view] = buildView(p, { today: { month: 11, day: 10 } });
  assert.deepEqual(view.tidy?.why, ['long']);
  assert.equal(view.tidy?.chars, view.body.length);
  assert.ok(view.tidy?.chars > 800);
});

test('该整理了：普通一条 tidy 为 null', () => {
  const p = parseTodo('## 主线\n- [ ] **求职**：这是普通一条。下一步：做完。');
  const [view] = buildView(p, { today: { month: 11, day: 10 } });
  assert.equal(view.tidy, null);
});

test('日期区间里的每一天都算今天（含两头），没到、过了都不算；跨年的区间也认', () => {
  const p = parseTodo([
    '## 主线',
    '- [ ] **求职**：缴费已完成。下一步：11-30 报到；12-01—12-06 打印准考证，12-06 周日笔试；跟进 12-09 双选会。',
    '- [ ] **跨年**：下一步：12-28~01-03 交材料。',
  ].join('\n'));
  const at = (month, day) => buildView(p, { today: { month, day } });
  for (const day of [1, 2, 3, 4, 5, 6]) {
    const [job] = at(12, day);
    assert.deepEqual([job.status, job.time, job.next], ['today', null, '12-01—12-06 打印准考证，12-06 周日笔试'], `12-${day}`);
  }
  assert.equal(at(11, 30)[0].next, '11-30 报到');
  assert.equal(at(12, 7)[0].status, 'you');
  assert.deepEqual([at(12, 28)[1].status, at(12, 31)[1].status, at(1, 2)[1].status, at(1, 3)[1].status], ['today', 'today', 'today', 'today']);
  assert.equal(at(1, 4)[1].status, 'you');
  assert.equal(at(12, 27)[1].status, 'you');
});

test('下一步含今天多句或排在前面时优先显示今天动作，背景里的已于记录不算今天', () => {
  const p = parseTodo([
    '## 顺手小事',
    '- [ ] **示例项目**：现状。下一步：11-22 继续推进推广；11-16 补完收录。',
    '- [ ] **中控台**：11-21 14:58 复盘。下一步：11-22 中控台开源；11-25 22:00 宏观核验；11-22 20:00 每周整理。',
    '- [ ] **示例账号**：已于 2026-11-22 00:05 确认发布。下一步：11-25 00:05 复盘。',
  ].join('\n'));
  const view = buildView(p, { today: { month: 11, day: 22 } });
  assert.deepEqual([view[0].status, view[0].time, view[0].next], ['today', null, '11-22 继续推进推广']);
  assert.deepEqual([view[1].status, view[1].time, view[1].next], ['today', '20:00', '11-22 中控台开源；11-22 20:00 每周整理']);
  assert.deepEqual([view[2].status, view[2].time, view[2].next], ['you', null, '11-25 00:05 复盘']);
  const nextDay = buildView(p, { today: { month: 11, day: 25 } });
  assert.deepEqual([nextDay[1].status, nextDay[1].time, nextDay[1].next], ['today', '22:00', '11-25 22:00 宏观核验']);
});



test('同名的两条：key 带行号区分，提示只按各自的 key 认；标题只出现一次的 key 还是标题', () => {
  const p = parseTodo(['## 主线', '- [ ] **交初稿**：甲项目。', '- [ ] **交初稿**：乙项目。', '- [ ] **独一条**：内容。'].join('\n'));
  const view = buildView(p, { today: { month: 11, day: 30 }, hints: { '交初稿': { status: 'wait' }, '交初稿#L3': { status: 'assist' }, '独一条': { status: 'today' } } });
  assert.deepEqual(view.map(v => v.key), ['交初稿#L2', '交初稿#L3', '独一条']);
  assert.deepEqual(view.map(v => v.status), ['you', 'assist', 'today'], '按标题存的旧提示不套到同名的两条上');
});

test('标为 today 的提示只在标的那一天有效，隔天自动失效', () => {
  const p = parseTodo(['## 主线', '- [ ] **交初稿**：甲项目。', '- [ ] **另一件**：乙项目。'].join('\n'));
  const view = buildView(p, {
    today: { year: 2026, month: 11, day: 30 },
    timeZone: 'Asia/Shanghai',
    hints: {
      '交初稿': { status: 'today', at: '2026-11-29T10:00:00.000Z' }, // 北京时间 11-29 18:00 -> 隔天失效
      '另一件': { status: 'today', at: '2026-11-29T17:00:00.000Z' }, // 北京时间 11-30 01:00 -> 当天仍有效
    },
  });
  assert.equal(view[0].status, 'you');
  assert.equal(view[1].status, 'today');
});
