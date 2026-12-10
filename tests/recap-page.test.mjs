// 回顾页前端纯函数测试（web/recap-page.js）：不依赖浏览器 DOM。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recapPage } from '../web/recap-page.js';

const BASE = {
  range: {
    range: 'last-week',
    key: 'week:2026-11-09',
    label: '上周 11-09 – 11-15',
    closed: true,
    from: Date.parse('2026-11-09T00:00:00+08:00'),
    to: Date.parse('2026-11-16T00:00:00+08:00'),
  },
  done: {
    total: 3,
    prevTotal: 2,
    groups: [{ name: '<b>项目</b>', count: 3, titles: ['<b>任务</b>'] }],
  },
  ideas: { created: 4, auto: 2, kept: 1, waiting: 1, logCapped: false },
  health: {
    steps: {
      avg: 7800,
      prevAvg: 7600,
      daily: [
        { date: '2026-11-09', value: 7000 },
        { date: '2026-11-10', value: 8600 },
      ],
    },
    sleep: {
      avg: 420,
      prevAvg: 400,
      daily: [{ date: '2026-11-09', value: 420 }],
      missing: 1,
    },
    restingHR: { avg: 61, prevAvg: 62 },
  },
  screen: { avg: 18000, prevAvg: 20000, top: [{ cat: '效率与财务', sec: 7200 }] },
  auto: { rules: [{ rule: '示例定时检查', slots: 8, ran: 7, missed: 1, late: 1 }], coverFrom: null },
  say: '这周推进稳定。',
  sayAt: '2026-11-16T01:05:00.000Z',
  sayReady: true,
};

const card = (page, id) => page.board.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))?.[0] ?? '';
const healthWith = (part, values) => ({ ...BASE, health: { ...BASE.health, [part]: { ...BASE.health[part], ...values } } });

test('recapPage: 标题四种写法与周/月的前一段，date、brief、六个区块顺序', () => {
  for (const range of ['this-week', 'last-week', 'this-month', 'last-month']) {
    const prev = range.endsWith('week') ? '前一周' : '前一个月';
    const cases = [
      [5, 2, `勾掉 5 件，比${prev} 多 3 件`],
      [2, 5, `勾掉 2 件，比${prev}少 3 件`],
      [3, 3, `勾掉 3 件，和${prev}一样多`],
      [0, 2, '这段时间还没勾掉事'],
      [0, 0, '这段时间还没勾掉事'],
    ];
    for (const [total, prevTotal, title] of cases) {
      const page = recapPage({ ...BASE, range: { ...BASE.range, range, closed: true }, done: { ...BASE.done, total, prevTotal } });
      assert.equal(page.title, title);
      assert.equal(page.date, BASE.range.label);
      assert.equal(page.brief, '');
    }
  }
  const openWeek = recapPage({
    ...BASE,
    range: { ...BASE.range, range: 'this-week', closed: false, days: 3, label: '这周 11-16 – 11-22' },
    done: { ...BASE.done, total: 5, prevTotal: 2 },
  });
  assert.equal(openWeek.title, '这周前 3 天已勾掉 5 件（前一周共 2 件）');
  const openEmpty = recapPage({
    ...BASE,
    range: { ...BASE.range, range: 'this-month', closed: false, days: 4, label: '这个月 11 月' },
    done: { ...BASE.done, total: 0, prevTotal: 9 },
  });
  assert.equal(openEmpty.title, '这个月前 4 天还没勾掉事（前一个月共 9 件）');
  const withCleanup = recapPage({ ...BASE, cleanup: { inbox: 2, overdue: 1, waitingIdeas: 1 } });
  const cleanCard = card(withCleanup, 'r-cleanup');
  assert.ok(cleanCard.includes('待收尾'));
  assert.ok(cleanCard.includes('data-view="todo"'));
  assert.ok(cleanCard.includes('data-view="ideas"'));
  const page = recapPage(BASE);
  assert.ok(page.board.startsWith('<div class="rgrid">'));
  assert.deepEqual([...page.board.matchAll(/id="(r-[^"]+)"/g)].map(m => m[1]), ['r-say', 'r-done', 'r-body', 'r-ideas', 'r-screen', 'r-auto']);
  assert.ok(page.notes.includes('不发事情标题、灵感原文和项目名'));
  assert.ok(!page.board.includes('$'));
});

test('recapPage: tools 保留四个时间段按钮属性，读取与失败状态保留提示', () => {
  for (const active of ['this-week', 'last-week', 'this-month', 'last-month']) {
    const page = recapPage({ ...BASE, range: { ...BASE.range, range: active } });
    assert.equal((page.tools.match(/<button /g) ?? []).length, 4);
    for (const r of ['this-week', 'last-week', 'this-month', 'last-month']) {
      assert.ok(page.tools.includes(`data-act="recap-range" data-range="${r}" aria-pressed="${r === active}"`));
    }
    assert.ok(!page.board.includes('data-act="recap-range"'));
  }
  const loading = recapPage(null, { range: 'last-month' });
  assert.equal(loading.title, '回顾');
  assert.equal(loading.brief, '正在读取…');
  assert.ok(loading.tools.includes('data-range="last-month" aria-pressed="true"'));
  assert.ok(!loading.board.includes('data-act="recap-range"'), '时间段按钮只在标题右边出现一次');
  const failed = recapPage(null, { error: '<script>fail</script>' });
  assert.equal(failed.title, '回顾');
  assert.equal(failed.brief, '读不到回顾数据');
  assert.ok(failed.tools.includes('data-act="recap-range"'));
  assert.ok(failed.board.includes('&lt;script&gt;fail&lt;/script&gt;'));
  assert.ok(!failed.board.includes('data-act="recap-range"'));
});

test('recapPage: DeepSeek 条的五种状态', () => {
  const written = card(recapPage(BASE), 'r-say');
  assert.ok(written.includes('DeepSeek'));
  assert.ok(written.includes('这周推进稳定。'));
  assert.ok(written.includes('11-16 09:05 写的'));
  assert.ok(!written.includes('data-act="recap-say"'));
  const noSay = { ...BASE, say: null };
  const writing = card(recapPage(noSay, { saying: true }), 'r-say');
  assert.ok(writing.includes('正在写…'));
  assert.ok(!writing.includes('data-act="recap-say"'));
  const failed = card(recapPage(noSay, { sayError: '<b>超时</b>' }), 'r-say');
  assert.ok(failed.includes('&lt;b&gt;超时&lt;/b&gt;'));
  assert.ok(failed.includes('data-act="recap-say">再试一次'));
  const ready = card(recapPage(noSay), 'r-say');
  assert.ok(ready.includes('data-act="recap-say">让 DeepSeek 写一句'));
  assert.ok(ready.includes('约几分钱，同样的数只写一次'));
  const noKey = card(recapPage({ ...noSay, sayReady: false }), 'r-say');
  assert.ok(noKey.includes('还没把 DeepSeek key 放进钥匙串，写不了总结。'));
  assert.ok(!noKey.includes('data-act="recap-say"'));
});

test('recapPage: 做完了什么的分色比例、灰色未挂项目、六行与折叠项目', () => {
  const groups = Array.from({ length: 8 }, (_, i) => ({ name: i === 7 ? '没挂项目' : `项目 ${i}`, count: i === 0 ? 3 : 1, titles: [`任务 ${i}`, '另一件'] }));
  const html = card(recapPage({ ...BASE, done: { total: 10, prevTotal: 2, groups } }), 'r-done');
  const stack = html.match(/<div class="stack"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.equal((stack.match(/<i /g) ?? []).length, 8);
  assert.ok(stack.includes('width:30%;--c:var(--r-project-1)'));
  assert.ok(stack.includes('width:10%;--c:var(--r-unassigned)'));
  assert.ok(html.includes('10 件 · 按项目分'));
  const [shown, folded] = html.split('<details>');
  assert.equal((shown.match(/class="g"/g) ?? []).length, 6);
  assert.equal((folded.match(/class="g"/g) ?? []).length, 2);
  assert.ok(folded.includes('<summary>还有 2 个项目 ›</summary>'));
  assert.ok(html.includes('任务 0 · 另一件'));
  const six = card(recapPage({ ...BASE, done: { total: 8, prevTotal: 0, groups: groups.slice(0, 6) } }), 'r-done');
  assert.ok(!six.includes('<details>'));
  const empty = card(recapPage({ ...BASE, done: { total: 0, prevTotal: 1, groups: [] } }), 'r-done');
  assert.ok(empty.includes('class="rcard glass empty"'));
  assert.ok(empty.includes('这段时间还没勾掉事'));
  assert.ok(!empty.includes('class="stack"') && !empty.includes('class="groups"'));
});

test('recapPage: 身体图和分钟、步数比较的持平阈值，空数据压缩', () => {
  for (const diff of [-5, 0, 5]) {
    const html = card(recapPage(healthWith('sleep', { avg: 420 + diff, prevAvg: 420 })), 'r-body');
    assert.ok(html.includes('<span class="cmp">持平</span>'));
    assert.ok(!html.includes(`${Math.abs(diff)} 分钟</span>`));
  }
  for (const [avg, expected] of [[414, 'warn">少 6 分钟'], [426, 'good">多 6 分钟']]) {
    assert.ok(card(recapPage(healthWith('sleep', { avg, prevAvg: 420 })), 'r-body').includes(expected));
  }
  for (const avg of [9500, 10000, 10500]) {
    const html = card(recapPage(healthWith('steps', { avg, prevAvg: 10000 })), 'r-body');
    assert.ok(html.includes('<span class="cmp">持平</span>'));
    assert.ok(!html.includes('5%</span>'));
  }
  for (const [avg, expected] of [[9400, 'warn">少 6%'], [10600, 'good">多 6%']]) {
    assert.ok(card(recapPage(healthWith('steps', { avg, prevAvg: 10000 })), 'r-body').includes(expected));
  }
  const html = card(recapPage(BASE), 'r-body');
  assert.ok(!html.includes('等第 4 件做完'));
  assert.ok(html.indexOf('睡眠柱状图') < html.indexOf('步数柱状图'));
  assert.equal((html.match(/<line class="avg"/g) ?? []).length, 2);
  assert.ok(html.includes('fill-opacity="1"') && html.includes('fill-opacity=".3"'));
  assert.ok(html.includes('静息心率 <b>61</b>（前一段 62）'));
  assert.ok(html.includes('1</b> 晚没有睡眠记录'));
  const noMissing = card(recapPage(healthWith('sleep', { missing: 0 })), 'r-body');
  assert.ok(!noMissing.includes('没有睡眠记录'));
  for (const health of [null, { steps: { avg: null, daily: [] }, sleep: { avg: null, daily: [], missing: 7 }, restingHR: { avg: null } }]) {
    const empty = card(recapPage({ ...BASE, health }), 'r-body');
    assert.ok(empty.includes('class="rcard glass empty"'));
    assert.ok(empty.includes('这段时间没有身体数据'));
    assert.ok(!empty.includes('柱状图'));
  }
});

test('recapPage: 灵感三层漏斗比例、最低宽度、等待与记录封顶、零条压缩', () => {
  const html = card(recapPage(BASE), 'r-ideas');
  assert.equal((html.match(/class="fl"/g) ?? []).length, 3);
  for (const width of [70, 35, 17.5]) assert.ok(html.includes(`--w:${width}%`));
  for (const label of ['新记', '自动处理', '写进记录']) assert.ok(html.includes(label));
  assert.ok(html.includes('还有 1 条等你定 ›'));
  const capped = card(recapPage({ ...BASE, ideas: { ...BASE.ideas, auto: 0, kept: 0, waiting: 0, logCapped: true } }), 'r-ideas');
  assert.equal((capped.match(/--w:12%/g) ?? []).length, 2);
  assert.ok(capped.includes('没有等你定的'));
  assert.ok(capped.includes('<p class="cmp capped">自动处理记录只留最近 50 条，可能没算全</p>'));
  const empty = card(recapPage({ ...BASE, ideas: { ...BASE.ideas, created: 0 } }), 'r-ideas');
  assert.ok(empty.includes('class="rcard glass empty"'));
  assert.ok(empty.includes('这段时间没记灵感'));
  assert.ok(!empty.includes('class="funnel"'));
});

test('recapPage: 屏幕分类叠条、图例时长与比较阈值与无数据压缩', () => {
  const top = [{ cat: '效率与财务', sec: 7200 }, { cat: '社交', sec: 3600 }];
  const screen = card(recapPage({ ...BASE, screen: { avg: 18000, prevAvg: 18300, top } }), 'r-screen');
  assert.ok(screen.includes('<span class="cmp">持平</span>'));
  assert.ok(screen.includes('width:66.66666666666666%;--c:var(--r-category-1)'));
  assert.ok(screen.includes('效率与财务</span><em>2:00</em>'));
  assert.ok(screen.includes('社交</span><em>1:00</em>'));
  for (const [prevAvg, expected] of [[18360, 'good">少 6 分钟'], [17640, 'warn">多 6 分钟']]) {
    assert.ok(card(recapPage({ ...BASE, screen: { ...BASE.screen, prevAvg } }), 'r-screen').includes(expected));
  }
  for (const [key, id, text, value] of [
    ['screen', 'r-screen', '这段时间没有屏幕使用时间', null],
  ]) {
    const empty = card(recapPage({ ...BASE, [key]: value }), id);
    assert.ok(empty.includes('class="rcard glass empty"'));
    assert.ok(empty.includes(text));
    assert.ok(!empty.includes('class="v"') && !empty.includes('class="stack"'));
  }
});

test('recapPage: 自动化规则、晚跑、规则橙色没跑与覆盖起点', () => {
  const auto = {
    rules: [
      { rule: '每周整理', ran: 40, missed: 60, late: 1 },
      { rule: '示例定时检查', ran: 7, missed: 1, late: 0 },
    ],
    coverFrom: Date.parse('2026-11-10T00:00:00+08:00'),
  };
  const html = card(recapPage({ ...BASE, auto }), 'r-auto');
  assert.ok(html.includes('每周整理 <b>40 次</b>'));
  assert.ok(html.includes('<span class="warn">没跑 60</span>'));
  assert.ok(html.includes('<span class="warn">晚跑 1</span>'));
  assert.ok(html.includes('<span class="warn">没跑 1</span>'));
  assert.ok(html.includes('只算 11-10 以后的 ·'));
  assert.ok(html.includes('<a href="#local">去后台看 ›</a>'));
  const noRules = card(recapPage({ ...BASE, auto: { rules: [], coverFrom: null } }), 'r-auto');
  assert.ok(noRules.includes('引擎没读到'));
  assert.ok(!noRules.includes('只算'));
});

test('recapPage: 标题和各类文本含 script 时转义，不注入 HTML', () => {
  const attack = '<script>alert("x")</script>';
  const page = recapPage({
    ...BASE,
    done: { ...BASE.done, groups: [{ name: attack, count: 3, titles: [attack] }] },
    say: attack,
    screen: { ...BASE.screen, top: [{ cat: attack, sec: 7200 }] },
    auto: { ...BASE.auto, rules: [{ rule: attack, ran: 1, missed: 0, late: 0 }] },
  });
  assert.ok(!page.board.includes('<script>'));
  assert.ok(!page.title.includes('<script>'));
  assert.ok(page.board.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(page.board.includes('&lt;script&gt;'));
  assert.ok(!recapPage(BASE).board.includes('<b>项目</b>'));
  assert.ok(recapPage(BASE).board.includes('&lt;b&gt;任务&lt;/b&gt;'));
});

test('recapPage: 月份范围身体柱状图按固定日历周切分，不吞掉空周', () => {
  // 2026-10（10-01 周四起）有 5 个日历周；仅从 10-15 起有数据，仍应输出 第 1–5 周（前 2 周为空柱）
  const monthView = {
    ...BASE,
    range: {
      range: 'last-month',
      key: 'month:2026-10',
      label: '上个月 10 月',
      closed: true,
      from: Date.parse('2026-10-01T00:00:00+08:00'),
      to: Date.parse('2026-11-01T00:00:00+08:00'),
    },
    health: {
      steps: {
        avg: 7000,
        prevAvg: null,
        daily: [
          { date: '2026-10-15', value: 6500 },
          { date: '2026-10-20', value: 7500 },
        ],
      },
      sleep: {
        avg: 420,
        prevAvg: null,
        daily: [{ date: '2026-10-15', value: 420 }],
        missing: 30,
      },
      restingHR: { avg: null, prevAvg: null },
    },
  };
  const p = recapPage(monthView, { range: 'last-month' });
  const stepSvg = p.board.match(/aria-label="步数柱状图">([\s\S]*?)<\/svg>/)?.[1] ?? '';
  const labels = [...stepSvg.matchAll(/<text[^>]*>(第 \d+ 周)<\/text>/g)].map(m => m[1]);
  assert.deepEqual(labels, ['第 1 周', '第 2 周', '第 3 周', '第 4 周', '第 5 周']);
  // 第 1、2、5 周无数据，应画成空轨道条（fill="var(--track)"）
  const trackBars = [...stepSvg.matchAll(/fill="var\(--track\)"/g)];
  assert.equal(trackBars.length, 3);
});
