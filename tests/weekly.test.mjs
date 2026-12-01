// 每周整理的纯函数测试（server/lib/weekly.mjs）：用写死的假看板和假项目卡，不读真实 vault。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTodo } from '../server/lib/todo.mjs';
import { boardFindings, upcoming, cardFindings, agyPrompt, parseAgyOutput, validate, actionsThisWeek, weekRuns, reportText, askCard, addCardLink, moveHistory, applySuggestion, fingerprint } from '../server/lib/weekly.mjs';
import { localScenario, FIXTURE_NOW } from './fixtures/local-fixture.mjs';

const NOW = Date.parse('2026-11-15T12:00:00+08:00');
const DAY = 86400_000;
const MD = `# 行动看板

## 主线
- [ ] **主线一**：背景。下一步：11-10 交材料。[[projects/大卡]]
- [ ] **主线二**：下一步：11-20 面试。
- [ ] **主线三**：下一步：随时。
- [ ] **主线四**：下一步：之后再说。

## 顺手
- [ ] **顺手一**：下一步：11-18 买书。
- [ ] **超长条**：${'字'.repeat(420)}

## 收件箱

中控台加进来、还没整理归位的新事。

- [ ] **想法甲**：一个新点子。
- [ ] **想法乙**：挂了卡的点子。[[projects/示例项目甲]]
- [ ] **想法丙**：第一行
  第二行续写

## 冻结
- **冻结一**：暂停。
`;
const smallCard = '# 中控台\n\n## 现状\n\n- 等飞书回复后再接健康导出。\n';
const historyLines = Array.from({ length: 30 }, (_, k) => `- 第 ${k + 1} 步：` + '流水'.repeat(30));
const bigCard = '# 大卡\n\n## 现状\n\n- 正在做。' + '现状'.repeat(800) + '\n\n## 历史\n\n' + historyLines.join('\n') + '\n\n## 下一步\n\n- 写完。\n';
const looseCard = '# 小卡\n\n## 现状\n\n- 等导师回信再定题目。\n'; // 看板上没有条目挂这张卡
const cards = [{ name: '中控台', text: smallCard }, { name: '大卡', text: bigCard }, { name: '小卡', text: looseCard }];
const item = title => parseTodo(MD).items.find(i => i.title === title);
const ref = title => ({ line: item(title).line, raw: item(title).raw });
const lineTimes = new Map([[item('冻结一').line, NOW - 60 * DAY]]);
const historyRef = { start: '## 历史', end: historyLines.at(-1), cardName: '大卡', date: '2026-11-15' };
const out = {
  inbox: [
    { ...ref('想法甲'), action: 'move', toTier: 'backup', why: '先放备选' },
    { ...ref('想法乙'), action: 'link', card: 'projects/示例项目甲' },
    { line: 999, raw: 'x', action: 'complete' },
    { ...ref('想法丙'), action: 'unsure' },
    { ...ref('想法甲'), action: 'move', toTier: 'nowhere' },
  ],
  history: [
    { card: 'projects/大卡', start: historyRef.start, end: historyRef.end },
    { card: 'projects/大卡', start: '# 大卡', end: historyRef.end },
    { card: 'projects/大卡', start: '## 下一步', end: '- 写完。' },
  ],
  missing: [
    { card: 'projects/小卡', quote: '等导师回信再定题目。' },
    { card: 'projects/示例项目甲', quote: '等飞书回复后再接健康导出。' }, // 看板上「想法乙」挂着中控台：一个项目一条汇总入口就够，不提醒
    { card: 'projects/示例项目甲', quote: '没有这句' },
  ],
};
const validated = () => validate({ out, md: MD, cards, now: NOW });

test('查看板：收件箱、超长、过期、超额和久没动的条目', () => {
  const findings = boardFindings({ md: MD, now: NOW, lineTimes });
  assert.deepEqual(findings.inbox.map(i => i.title), ['想法甲', '想法乙', '想法丙']);
  assert.equal(findings.inbox[1].card, 'projects/示例项目甲');
  assert.deepEqual(findings.long, [{ title: '超长条', chars: item('超长条').raw.length }]);
  assert.deepEqual(findings.overdue, [{ title: '主线一', next: '11-10 交材料' }]);
  assert.deepEqual(findings.overLimit, [{ tier: 'main', count: 4, limit: 3 }]);
  assert.deepEqual(findings.stale, [{ title: '冻结一', tier: 'frozen', days: 60 }]);
});

test('下周到期：只取下一步里的日期，按先后排', () => {
  assert.deepEqual(upcoming(MD, NOW), [{ title: '顺手一', date: '11-18' }, { title: '主线二', date: '11-20' }]);
});

test('跨年：12 月底写的 01 月日子算明年，不算过期；不存在的日子不算', () => {
  const md = '## 主线\n- [ ] **交稿**：下一步：01-02 交稿。\n- [ ] **旧事**：下一步：12-20 已经过了。\n- [ ] **怪日子**：下一步：02-30 核对。\n';
  const dec28 = Date.parse('2026-12-28T12:00:00+08:00');
  assert.deepEqual(boardFindings({ md, now: dec28 }).overdue, [{ title: '旧事', next: '12-20 已经过了' }]);
  assert.deepEqual(upcoming(md, dec28), [{ title: '交稿', date: '01-02' }]);
  // 反过来：1 月初写的「12-30」是去年的事，算过期
  const jan3 = Date.parse('2027-01-03T12:00:00+08:00');
  assert.deepEqual(boardFindings({ md: '## 主线\n- [ ] **年底**：下一步：12-30 收尾。\n', now: jan3 }).overdue, [{ title: '年底', next: '12-30 收尾' }]);
});

test('项目卡：超过一万字才列出', () => {
  assert.deepEqual(cardFindings([{ name: '中控台', text: smallCard }, { name: '大卡', text: '字'.repeat(10001) }]), [{ name: '大卡', chars: 10001 }]);
});

test('agy 提示词：只出清单，列文件和原文，空列表有说明', () => {
  const args = { todoFile: '/v/TODO.md', cardFiles: ['/v/projects/大卡.md'], outFile: '/tmp/out.json', inbox: [{ line: 15, raw: '**想法甲**：一个新点子。' }] };
  const text = agyPrompt(args);
  for (const part of ['只读、只出建议，不改任何文件', '  - /v/projects/大卡.md', '- 第 15 行：**想法甲**：一个新点子。', '/tmp/out.json', '不要用 find ~', '不要把命令或子任务留在后台运行']) assert.ok(text.includes(part));
  assert.ok(agyPrompt({ ...args, cardFiles: [] }).includes('（这次没有要看的项目卡）'));
  assert.ok(agyPrompt({ ...args, inbox: [] }).includes('（收件箱是空的）'));
});

test('agy 交回清单：先用文件，没文件时用最后一个 JSON 块', () => {
  assert.deepEqual(parseAgyOutput({ fileText: '{"inbox":[1]}' }), { inbox: [1], missing: [], history: [] });
  const answer = '```json\n{"inbox":[1]}\n```\n再交一份\n```json\n{"inbox":[2],"missing":[3]}\n```';
  assert.deepEqual(parseAgyOutput({ fileText: null, answer }), { inbox: [2], missing: [3], history: [] });
  assert.throws(() => parseAgyOutput({}), { message: 'agy 没交回清单' });
});

test('核对清单：原文、目标、历史段落和引用都核对，不改建议拦八周', () => {
  const result = validated();
  assert.deepEqual(result.asks.map(a => a.type), ['move', 'history']);
  const { id, ...move } = result.asks[0];
  assert.deepEqual(move, { type: 'move', ...ref('想法甲'), title: '想法甲', toTier: 'backup', why: '先放备选' });
  const lines = bigCard.split('\n'), i = lines.indexOf(historyRef.start), j = lines.indexOf(historyRef.end);
  assert.equal(result.asks[1].chars, lines.slice(i, j + 1).join('\n').length);
  assert.equal(result.more, 0);
  assert.deepEqual(result.unsure, [{ title: '想法丙' }]);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].card, '小卡');
  assert.equal(result.dropped, 7);
  const declined = { [id]: new Date(NOW - 10 * DAY).toISOString() };
  const recent = validate({ out, md: MD, cards, declined, now: NOW });
  assert.deepEqual(recent.asks.map(a => a.type), ['history']);
  assert.equal(recent.dropped, 8);
  const expired = validate({ out, md: MD, cards, declined: { [id]: new Date(NOW - 60 * DAY).toISOString() }, now: NOW });
  assert.deepEqual(expired.asks.map(a => a.type), ['move', 'history']);
});

test('核对清单：行号写成字符串也认，不是对象的条目丢掉', () => {
  const messy = { inbox: [{ ...ref('想法甲'), line: String(ref('想法甲').line), action: 'complete' }, null, 'x'], missing: [7], history: [[]] };
  const result = validate({ out: messy, md: MD, cards, now: NOW });
  assert.deepEqual(result.asks.map(a => [a.type, a.title]), [['complete', '想法甲']]);
  assert.equal(result.dropped, 4);
});

test('一周最多五条建议（引擎一份回执最多收 5 张要你点的卡片），收件箱按行号排，其余留到下周', () => {
  const md = '## 收件箱\n' + Array.from({ length: 10 }, (_, k) => `- [ ] **事 ${k + 1}**：x`).join('\n');
  const inbox = parseTodo(md).items.map(i => ({ line: i.line, raw: i.raw, action: 'move', toTier: 'frozen' })).reverse();
  const result = validate({ out: { inbox, missing: [], history: [] }, md, cards: [], now: NOW });
  assert.equal(result.asks.length, 5);
  assert.equal(result.more, 5);
  assert.deepEqual(result.asks.map(a => a.line), [2, 3, 4, 5, 6]);
});

test('发出去的「同意 / 不改」卡片合引擎回执的规矩：有标题、正文，2–5 个选项，推荐的是其中一个', () => {
  const md = '## 收件箱\n' + Array.from({ length: 3 }, (_, k) => `- [ ] **事 ${k + 1}**：x`).join('\n');
  const inbox = parseTodo(md).items.map(i => ({ line: i.line, raw: i.raw, action: 'move', toTier: 'frozen' }));
  const cardsOut = [...validate({ out: { inbox, missing: [], history: [] }, md, cards: [], now: NOW }).asks, ...validated().asks].map(askCard);
  assert.ok(cardsOut.length >= 4);
  for (const c of cardsOut) {
    assert.ok(typeof c.title === 'string' && c.title.length > 0, c.title);
    assert.ok(typeof c.text === 'string' && c.text.length > 0, c.title);
    assert.ok(Array.isArray(c.options) && c.options.length >= 2 && c.options.length <= 5, c.title);
    assert.ok(Number.isInteger(c.recommend) && c.recommend >= 0 && c.recommend < c.options.length, c.title);
  }
});

test('这周行动记录：北京日期含两头，保留文件顺序', () => {
  assert.deepEqual(actionsThisWeek('# 行动记录\n\n- 2026-11-15：勾掉甲。\n- 2026-11-09：勾掉乙。\n- 2026-11-07：勾掉丙。\n', NOW), [
    { date: '2026-11-15', text: '勾掉甲。' },
    { date: '2026-11-09', text: '勾掉乙。' },
  ]);
});

test('近七天自动化：统计引擎总轮数和失败', () => {
  assert.deepEqual(weekRuns(localScenario().state.runs, FIXTURE_NOW), { total: 49, failed: 0 });
});

test('周报：完成、自动化、到期和提醒依次列出，违规时不发建议', () => {
  const args = {
    now: NOW,
    done: [{ text: '勾掉甲。' }, { text: '勾掉乙。' }],
    automation: { total: 4, failed: 2 },
    upcoming: upcoming(MD, NOW),
    findings: boardFindings({ md: MD, now: NOW, lineTimes }),
    cardLong: [{ name: '大卡', chars: 12345 }],
    missing: validated().missing,
    unsure: [{ title: '想法丙' }],
    asks: [validated().asks[0]],
    more: 0,
  };
  const text = reportText(args);
  assert.equal(text.split('\n')[0], '**每周整理 · 11-15 周报**');
  for (const part of [
    '这周做完了 2 件：',
    '自动化（近 7 天）：引擎跑了 4 轮，没跑成 2 轮。',
    '- 「顺手一」11-18',
    '- 「超长条」写了 ',
    '- 主线 4 条，超过 3 条',
    '- 「冻结一」在冻结里 60 天没动了',
    '- 「主线一」的下一步日期已过：11-10 交材料',
    '- 《大卡》12345 字',
    '- 《小卡》：「等导师回信再定题目。」',
    '收件箱里 agy 拿不准的：「想法丙」',
  ]) assert.ok(text.includes(part), part);
  assert.equal(text.split('\n').at(-1), '这次整理建议 1 条，在下面的卡片里点「同意」才改。');
  assert.equal(reportText({ ...args, violation: { count: 3 } }).split('\n').at(-1), '这次没发整理建议：agy 跑的时候 vault 里有 3 个文件变了（见另一张卡片）。');
  const empty = reportText({ ...args, done: [], automation: null });
  assert.ok(empty.includes('这周行动记录里没有新完成的事。'));
  assert.ok(empty.includes('自动化：这次读不到引擎的记录。'));
});

test('建议卡片：同意才改，不改八周内不提', () => {
  const [move, history] = validated().asks;
  const card = askCard(move);
  assert.equal(card.title, '每周整理：挪「想法甲」');
  for (const part of ['从「收件箱」挪到「备选」', '理由：先放备选', '8 周内不再提']) assert.ok(card.text.includes(part));
  assert.deepEqual(card.options, ['同意', '不改']);
  assert.equal(JSON.parse(card.about).id, move.id);
  assert.equal(card.key, 'weekly-' + move.id);
  const historyCard = askCard(history);
  assert.equal(historyCard.title, '每周整理：项目卡《大卡》瘦身');
  assert.ok(historyCard.text.includes('原样挪到 archive/project-history/大卡.md'));
});

test('挂项目卡：续行末尾加链接，已挂卡或原文变了就拒绝', () => {
  const linked = addCardLink(MD, ref('想法甲'), 'projects/大卡').md;
  assert.ok(linked.split('\n')[item('想法甲').line - 1].endsWith(' [[projects/大卡]]'));
  const continued = addCardLink(MD, ref('想法丙'), 'projects/大卡').md.split('\n');
  const first = item('想法丙').line - 1;
  assert.equal(continued[first], MD.split('\n')[first]);
  assert.equal(continued[first + 1], '  第二行续写 [[projects/大卡]]');
  assert.throws(() => addCardLink(MD, ref('想法乙'), 'projects/大卡'), { code: 'LINKED' });
  assert.throws(() => addCardLink(MD, { ...ref('想法甲'), raw: '不对' }, 'projects/大卡'), { code: 'STALE' });
});

test('挪历史：逐字剪切，原处留链接，历史页接在末尾', () => {
  const result = moveHistory(bigCard, null, historyRef);
  assert.ok(!result.card.includes('- 第 1 步：'));
  assert.ok(result.card.includes('（2026-11-15 每周整理：这一段已原样挪到 [[archive/project-history/大卡|历史页]]。）'));
  assert.ok(result.card.includes('## 下一步'));
  assert.equal(result.moved, '## 历史\n\n' + historyLines.join('\n'));
  assert.ok(result.history.startsWith('# 大卡（历史）\n\n从项目卡 [[projects/大卡]] 挪来的历史段落，新的在最后。\n'));
  assert.ok(result.history.endsWith(result.moved + '\n'));
  const existing = moveHistory(bigCard, '# 大卡（历史）\n\n旧的。\n\n', historyRef);
  assert.ok(existing.history.startsWith('# 大卡（历史）\n\n旧的。\n\n## 2026-11-15 从项目卡挪来\n\n'));
  assert.throws(() => moveHistory(bigCard, null, { ...historyRef, start: '不存在' }), { code: 'STALE' });
});

test('挪历史：出卡时记下整段指纹，用户点同意前中间被改过就不挪（首尾行没变也不挪）', () => {
  const md = '- [ ] **想法甲**：一个新点子。';
  const v = validate({ out: { inbox: [], missing: [], history: [{ card: 'projects/大卡', start: historyRef.start, end: historyRef.end, why: '旧' }] }, md, cards: [{ name: '大卡', text: bigCard }], now: NOW });
  const s = v.asks.find(a => a.type === 'history');
  assert.match(s.hash, /^[0-9a-f]{64}$/);
  assert.ok(moveHistory(bigCard, null, { ...historyRef, hash: s.hash }).moved);
  const edited = bigCard.replace('- 第 5 步：', '- 第 5 步（改过）：');
  assert.throws(() => moveHistory(edited, null, { ...historyRef, hash: s.hash }), { code: 'STALE' });
});

test('应用建议：四种改法调用纯函数，未知类型拒绝', () => {
  const base = { ...ref('想法甲'), title: '想法甲' };
  const moved = applySuggestion({ ...base, type: 'move', toTier: 'frozen' }, { todo: MD }, NOW);
  assert.equal(parseTodo(moved.todo).items.find(i => i.title === '想法甲').tier, 'frozen');
  const completed = applySuggestion({ ...base, type: 'complete' }, { todo: MD }, NOW);
  assert.ok(!parseTodo(completed.todo).items.some(i => i.title === '想法甲'));
  assert.ok(completed.record.includes('- 2026-11-15：在中控台勾掉「想法甲」。'));
  const linked = applySuggestion({ ...base, type: 'link', card: 'projects/大卡' }, { todo: MD }, NOW);
  assert.equal(parseTodo(linked.todo).items.find(i => i.title === '想法甲').card, 'projects/大卡');
  const history = applySuggestion(validated().asks[1], { card: bigCard }, NOW);
  const direct = moveHistory(bigCard, null, historyRef);
  assert.equal(history.card, direct.card);
  assert.equal(history.history, direct.history);
  assert.throws(() => applySuggestion({ type: 'nope' }, {}, NOW), { code: 'BAD_TYPE' });
});

test('指纹：保留字符串边界，相同输入相同结果', () => {
  assert.notEqual(fingerprint(['a', 'b']), fingerprint(['ab']));
  assert.equal(fingerprint(['a', 'b']), fingerprint(['a', 'b']));
});
