// 本机页的纯函数测试（web/local-page.js）：只拼字符串，不依赖浏览器 DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localPage, localProblems, localSummary, rulesSheet } from '../web/local-page.js';

const SAMPLE = {
  generatedAt: '2026-11-14T14:10:00.000Z',
  summary: {
    attention: 1,
    label: '1 处要看',
    items: ['引擎没回应'],
    brief: '引擎在跑。',
    entry: '引擎没回应',
  },
  engine: {
    state: 'running',
    stateText: '在跑',
    note: null,
    rows: [
      { label: '接单程序', value: '在线', note: '1 分钟前报到', warn: false },
      { label: '飞书通道', value: '在线', note: '卡片能发到手机', warn: false },
      { label: '等你回答', value: '0 张卡片', note: '', warn: false },
      { label: '今天', value: '47 轮', note: '做了 29 · 没事 18 · 没跑成 0', warn: false },
      { label: '下一次定时', value: '11-15 20:00', note: '每周整理', warn: false },
    ],
    rules: [
      { name: '每周整理', trigger: '0 20 * * 0', counts: '做了 75 · 没事 237', last: '11-14 22:00 没事可做：没有待处理的任务' },
    ],
  },
  flows: [
    {
      id: 'weekly',
      name: '每周整理',
      when: '周日 20:00',
      next: '11-15 20:00',
      steps: [
        { label: '到点', who: '定时', state: 'ok', text: '20:00 跑了', wait: false },
        { label: '出建议', who: 'agy', state: 'run', text: '正在出建议', wait: false },
        { label: '飞书卡片', who: '你点「同意 / 不改」', state: 'off', text: '20:25 发了', wait: true },
        { label: '写 vault', who: '脚本', state: 'off', text: '等你点了再写', wait: false },
      ],
      foot: [{ text: '近 8 天按时跑了', warn: false }],
      waiting: 1,
      missed: 0,
    },
  ],
};
const SENTINEL = {
  generatedAt: '2026-11-14T14:10:00.000Z',
  health: { a: true, b: true },
  storage: { freeBytes: 207e9, usedPercent: 52, scanGeneratedAt: '2026-11-02T14:19:58.000Z' },
  summary: { running: 2, waiting: 0, backgroundProcesses: 4 },
  activeTasks: [{ title: '示例任务一' }, { title: '示例任务二' }],
};

const NOW = Date.parse(SAMPLE.generatedAt);
const card = (board, id) => board.slice(board.indexOf(`id="${id}"`), board.indexOf('</section>', board.indexOf(`id="${id}"`)));
const healthy = () => {
  const local = structuredClone(SAMPLE);
  local.summary = { attention: 0, label: '一切正常', items: [], brief: '后台正常。', entry: '后台一切正常' };
  return local;
};

test('localPage: 结论标题、北京时间与六张卡顺序，缺少本机数据时提示并保留后两张', () => {
  const page = localPage(SAMPLE, SENTINEL);
  assert.equal(page.title, '1 处要看，其余都正常');
  assert.equal(page.date, '后台 · 11月14日 22:10 刚查过');
  assert.equal(page.brief, SAMPLE.summary.brief);
  assert.ok(page.board.startsWith('<div class="lgrid">'));
  let previous = -1;
  for (const [id, label] of [['w-need', '要你看的'], ['w-flows', '自动化'], ['w-checks', '定时检查'], ['w-engine', '引擎'], ['w-disk', '存储'], ['w-tasks', '后台任务']]) {
    const index = page.board.indexOf(`id="${id}" aria-label="${label}"`);
    assert.ok(index > previous, id);
    previous = index;
  }
  assert.equal(localPage(healthy(), SENTINEL).title, '后台一切正常');
  assert.ok(page.notes.includes('（22:10）'));
  assert.ok(localPage({ ...SAMPLE, flows: [] }, SENTINEL).board.includes('id="w-flows"'));
  const unavailable = localPage(null, SENTINEL, { localError: { status: 404, message: 'not found' } });
  assert.ok(unavailable.title.includes('⌘Q'));
  assert.ok(!('date' in unavailable));
  assert.deepEqual([...unavailable.board.matchAll(/id="(w-[^"]+)"/g)].map(m => m[1]), ['w-disk', 'w-tasks', 'w-skills']);
  assert.ok(unavailable.board.includes('w err glass'));
  assert.equal(localPage(null, null).brief, '正在读取…');
});

test('localProblems: 表内文案、动态数量、未知摘要和后台读不到，正常时空数组', () => {
  const local = healthy();
  local.summary.items = ['引擎没回应', '接单程序不在线', '飞书通道不在线', '等你回答 2 张卡片', '今天有 3 轮没跑成', '新问题'];
  const problems = localProblems(local, { health: { storage: false, tasks: false, sites: true } }, null, NOW);
  assert.deepEqual(problems.map(p => p.title), [...local.summary.items, '后台有一项读不到']);
  assert.deepEqual(problems[0], { title: '引擎没回应', why: '中控台连不上引擎，所有定时任务都停着。', todo: '按 ⌘Q 退出中控台再打开。', since: null });
  assert.deepEqual(problems[1], { title: '接单程序不在线', why: '引擎在跑，但干活的程序没报到。', todo: '按 ⌘Q 退出中控台再打开。', since: null });
  assert.equal(problems[2].why, '卡片发不到手机上。');
  assert.equal(problems[3].todo, '打开飞书，把这几张卡片处理掉。');
  assert.equal(problems[4].todo, '看下面「定时检查」里红色的那几次。');
  assert.deepEqual(problems[5], { title: '新问题', why: '', todo: '', since: null });
  assert.deepEqual(problems[6], { title: '后台有一项读不到', why: '读不到：storage、tasks', todo: '刷新一下；还读不到就重开中控台。', since: null });
  assert.deepEqual(localProblems(healthy(), SENTINEL, null, NOW), []);
  assert.deepEqual(localProblems(healthy(), { health: { codexApp: false, codexRecords: false, storageSnapshot: true } }, null, NOW), []);
  const onlyCodexClosed = localSummary(healthy(), { health: { codexApp: false, codexRecords: false, storageSnapshot: true } });
  assert.equal(onlyCodexClosed.attention, 0);
  assert.equal(onlyCodexClosed.label, '一切正常');
  const feishuBroken = localSummary(healthy(), SENTINEL, null, { configured: true, connected: false, error: '连接断了' });
  assert.equal(feishuBroken.attention, 1);
  assert.deepEqual(localProblems(healthy(), SENTINEL, null, NOW, { configured: true, connected: false, error: '连接断了' }), [{
    title: '飞书机器人没连上',
    why: '连接断了',
    todo: '点下面「引擎」卡片里的飞书状态查看原因，网络恢复后会自动重连。',
    since: null,
  }]);
});

test('need: 展开首项、复制句子及更多问题；正常状态与无 todo', () => {
  const local = structuredClone(SAMPLE);
  local.summary.items.push('接单程序不在线');
  let need = card(localPage(local, SENTINEL).board, 'w-need');
  assert.ok(need.includes('<h3>引擎没回应</h3>'));
  assert.ok(need.includes('<p class="do"><b>你要做的</b>按 ⌘Q 退出中控台再打开。'));
  assert.ok(need.includes('data-act="copy" data-text="按 ⌘Q 退出中控台再打开。"'));
  assert.ok(need.includes('<summary>还有 1 处 ›</summary>'));
  assert.ok(!need.includes('<details class="more" open'));
  const normal = card(localPage(healthy(), SENTINEL).board, 'w-need');
  assert.ok(normal.includes('class="all-ok"'));
  assert.ok(normal.includes('<h3>后台一切正常</h3>'));
  assert.ok(normal.includes('<p class="why">后台正常。</p>'));
  assert.ok(!normal.includes('data-act="copy"'));
  const unknown = healthy();
  unknown.summary.items = ['新问题'];
  const withoutTodo = card(localPage(unknown, SENTINEL).board, 'w-need');
  assert.ok(!withoutTodo.includes('class="do"'));
  assert.ok(!withoutTodo.includes('data-act="copy"'));
});

test('flows: 卡住、正在跑、还没跑过和正常四种状态与原细节', () => {
  const local = structuredClone(SAMPLE);
  const { board } = localPage(local, SENTINEL);
  const flows = card(board, 'w-flows');
  assert.equal((flows.match(/<details class="flow-row/g) ?? []).length, 1);
  assert.ok(flows.includes('1 条 · 点一行看详细'));
  assert.ok(flows.includes('正在出建议'));
  for (const text of ['出建议', 'agy', '近 8 天按时跑了', 'class="wait"', 'class="st run"']) assert.ok(flows.includes(text), text);
  local.flows[0].steps.forEach(s => { s.state = 'off'; });
  let rendered = card(localPage(local, SENTINEL).board, 'w-flows');
  assert.ok(rendered.includes('<b>还没跑过</b>'));
  local.flows[0].steps[0].state = 'ok';
  rendered = card(localPage(local, SENTINEL).board, 'w-flows');
  assert.ok(rendered.includes('<b>正常</b>'));
  local.flows[0].steps[1].state = 'bad';
  local.flows[0].steps[2].state = 'warn';
  rendered = card(localPage(local, SENTINEL).board, 'w-flows');
  assert.ok(rendered.includes('卡在「出建议」'));
  assert.ok(rendered.includes('<summary class="flow bad">'));
});

test('checks: 24 小时内点数、汇总、位置、空心没跑与六小时刻度；只画最近 120 点', () => {
  const local = structuredClone(SAMPLE);
  const kinds = ['nothing', 'found', 'failed', 'late', 'missed'];
  local.timeline = kinds.map((kind, i) => ({ at: new Date(NOW - (5 - i) * 3600_000).toISOString(), kind, rule: '规则' }));
  local.timeline.push({ at: new Date(NOW - 86_400_001).toISOString(), kind: 'nothing', rule: '太早' }, { at: new Date(NOW + 1).toISOString(), kind: 'nothing', rule: '未来' });
  const checks = card(localPage(local, SENTINEL).board, 'w-checks');
  assert.equal((checks.match(/class="p /g) ?? []).length, 5);
  assert.ok(checks.includes('3 次 · 干了活 1 次 · 要看 2 次 · 没跑 1 次'));
  assert.ok(checks.includes('class="p missed hollow"'));
  assert.ok(checks.includes('class="p nothing" style="left:79.16666666666666%"'));
  assert.equal((checks.match(/class="tk"/g) ?? []).length, 5);
  for (const text of ['22:10', '04:10', '10:10', '16:10', 'class="nowm"', '按时间列出来 ›']) assert.ok(checks.includes(text), text);
  local.timeline = Array.from({ length: 125 }, (_, i) => ({ at: new Date(NOW - (125 - i) * 60_000).toISOString(), kind: 'nothing', rule: `规则${i}` }));
  const many = card(localPage(local, SENTINEL).board, 'w-checks');
  assert.equal((many.match(/class="p /g) ?? []).length, 120);
  assert.ok(many.includes('125 次'));
  assert.ok(!many.includes('干了活 0'));
  assert.ok(!many.includes('· 规则0"'));
  assert.ok(many.includes('· 规则5"'));
});

test('checks: 错过在前、按时在后，保留 schedules', () => {
  const local = structuredClone(SAMPLE);
  local.schedules = [
    { rule: '示例定时检查', slots: 3, rows: [{ kind: 'missed', when: '12:00', text: '没跑：Mac 睡着或中控台没开' }] },
    { rule: '每周整理', days: 8, slots: 1, rows: [] },
    { rule: '测试规则', slots: 2, rows: [] },
  ];
  const checks = card(localPage(local, SENTINEL).board, 'w-checks');
  assert.ok(!checks.includes('class="axis"'));
  for (const text of ['示例定时检查 · 12:00', '近 8 天该跑 1 次，都按时跑了', '近 1 天该跑 2 次，都按时跑了']) assert.ok(checks.includes(text), text);
  assert.ok(checks.indexOf('示例定时检查 · 12:00') < checks.indexOf('都按时跑了'));
  const onlySchedules = card(localPage(local, SENTINEL).board, 'w-checks');
  assert.ok(onlySchedules.includes('<div class="logs">'));
  assert.ok(!onlySchedules.includes('近一天没有定时检查的记录'));
});

test('engine: 在线三格、飞书设置入口、规则与底栏；离线与有卡片用橙点；没在跑给原因', () => {
  const local = structuredClone(SAMPLE);
  let engine = card(localPage(local, SENTINEL).board, 'w-engine');
  assert.equal((engine.match(/class="stat"/g) ?? []).length, 3);
  assert.ok(engine.includes('<button class="stat" data-act="feishu">'));
  assert.equal((engine.match(/class="d ok"/g) ?? []).length, 3);
  for (const text of ['1 分钟前报到', '今天 47 轮', '下一次定时 11-15 20:00', '1 条规则 ›', 'data-act="rules"']) assert.ok(engine.includes(text), text);
  local.engine.rows[0].value = '不在线';
  local.engine.rows[2].value = '2 张卡片';
  engine = card(localPage(local, SENTINEL).board, 'w-engine');
  assert.equal((engine.match(/class="d warn"/g) ?? []).length, 2);
  local.engine = { state: 'down', stateText: '没回应', note: '连不上（超时）', rows: [], rules: [] };
  engine = card(localPage(local, SENTINEL).board, 'w-engine');
  assert.ok(engine.includes('没回应 · 连不上（超时）'));
  assert.ok(!engine.includes('class="stats"'));
  assert.ok(!engine.includes('data-act="rules"'));
  assert.ok(engine.includes('data-act="feishu"'));
});

test('disk: 两个 SVG circle、总容量计算、80% 和 90% 变色阈值', () => {
  const sentinel = structuredClone(SENTINEL);
  let disk = card(localPage(SAMPLE, sentinel).board, 'w-disk');
  assert.equal((disk.match(/<circle /g) ?? []).length, 2);
  assert.ok(disk.includes('一共 431 GB，用了 52%'));
  assert.ok(disk.includes('207<small> GB 可用</small>'));
  assert.ok(disk.includes('data-act="storage"'));
  for (const [percent, tone] of [[79.9, 'ok'], [80, 'warn'], [89.9, 'warn'], [90, 'bad']]) {
    sentinel.storage = { freeBytes: 100e9, usedPercent: percent };
    disk = card(localPage(SAMPLE, sentinel).board, 'w-disk');
    assert.ok(disk.includes(`class="ring ${tone}"`), String(percent));
    assert.ok(disk.includes(`stroke-dasharray="${percent / 100 * 251.3} 251.3"`));
  }
  sentinel.storage.usedPercent = 100;
  disk = card(localPage(SAMPLE, sentinel).board, 'w-disk');
  assert.ok(!disk.includes('Infinity'));
});

test('本机页不再显示站点卡和服务开关', () => {
  const { board } = localPage(SAMPLE, SENTINEL);
  assert.ok(!board.includes('w-sites'));
  assert.ok(!board.includes('data-svc-id'));
});

test('tasks: 三个数、最多两条任务与全部入口', () => {
  const sentinel = structuredClone(SENTINEL);
  sentinel.activeTasks.push({ title: '第三条不显示' });
  const tasks = card(localPage(SAMPLE, sentinel).board, 'w-tasks');
  for (const text of ['全部 ›', 'data-act="tasks"', '>2</b><span>在跑', '>0</b><span>等你', '>4</b><span>常驻', '示例任务一', '示例任务二']) assert.ok(tasks.includes(text), text);
  assert.ok(!tasks.includes('第三条不显示'));
});

test('localPage: 标题、步骤、foot、复制属性与分隔符都经过转义', () => {
  const local = structuredClone(SAMPLE);
  local.summary.items = ['引擎没回应', '<script>bad</script>'];
  local.summary.attention = 2;
  local.flows[0].name = '<script>flow</script>';
  local.flows[0].steps[0].text = '<em>step-xss</em>';
  local.flows[0].steps[0].who = '<script>who</script>';
  local.flows[0].foot = [
    { text: '近一天检查 10 次', warn: false },
    { text: '（18:00）', warn: false, sep: '' },
    { text: '<b>foot-xss</b>', warn: false, br: true },
    { text: '拦截分隔符', warn: false, sep: '<svg onload=1>' },
  ];
  const { board } = localPage(local, SENTINEL);
  for (const text of ['&lt;script&gt;bad&lt;/script&gt;', '&lt;script&gt;flow&lt;/script&gt;', '&lt;em&gt;step-xss&lt;/em&gt;', '近一天检查 10 次（18:00）<br>&lt;b&gt;foot-xss&lt;/b&gt;，拦截分隔符', 'data-text="按 ⌘Q 退出中控台再打开。"']) assert.ok(board.includes(text), text);
  assert.ok(!board.includes('<script>'));
  assert.ok(!board.includes('<svg onload=1>'));
});

test('localPage: 最后一张 Skill 卡片带复制胶囊', () => {
  const skills = { total: 1, byTool: { Claude: 1, Codex: 0, OpenClaw: 0, Antigravity: 0 }, plugins: { count: 0, names: [] }, favorites: [{ name: 'task-helper', note: '假的说明' }] };
  const { board } = localPage(SAMPLE, SENTINEL, { skills });
  assert.ok(board.includes('id="w-skills"'));
  assert.ok(card(board, 'w-skills').includes('data-act="copy"'));
  assert.ok(board.indexOf('id="w-skills"') > board.indexOf('id="w-tasks"'));
});

test('rulesSheet: 显示规则名称、触发条件和只读说明', () => {
  const html = rulesSheet(SAMPLE);
  assert.ok(html.includes('每周整理'));
  assert.ok(html.includes('0 20 * * 0'));
  assert.ok(html.includes('只读'));
});
