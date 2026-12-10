// DeepSeek 的纯函数：算钱、月份、预算、拼提示词（带项目卡名字、追问）、检查回答。不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRICE, costYuan, estimateMaxYuan, monthKey, canSpend, buildSortMessages, buildFollowupMessages, followupPrompt,
  parseSortReply, parseDecision, preSendSensitiveWhy, privateWhy, sensitiveWhy, SORT_MAX_TOKENS, FOLLOWUP_MAX, FOLLOWUP_MAX_CHARS,
} from '../server/lib/deepseek.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const PROJECTS = ['中控台', '示例求职', '示例招聘观察/README'];

test('价格表：deepseek-v4-pro，按高峰价（元 / 百万 tokens），写明核对日期', () => {
  assert.equal(PRICE.model, 'deepseek-v4-pro');
  assert.equal(PRICE.checkedAt, '2026-11-02');
  assert.deepEqual([PRICE.inputHit, PRICE.inputMiss, PRICE.output], [0.3, 9, 27]);
});

test('算钱：缓存命中、未命中、输出分开算', () => {
  close(costYuan({ prompt_cache_hit_tokens: 1_000_000, prompt_cache_miss_tokens: 0, completion_tokens: 0 }), 0.3);
  close(costYuan({ prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1_000_000, completion_tokens: 0 }), 9);
  close(costYuan({ prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, completion_tokens: 1_000_000 }), 27);
  close(costYuan({ prompt_cache_hit_tokens: 500, prompt_cache_miss_tokens: 1000, completion_tokens: 300 }), (500 * 0.3 + 1000 * 9 + 300 * 27) / 1e6);
});

test('算钱：没给命中/未命中时，prompt_tokens 全按未命中算；没有 usage 返回 null', () => {
  close(costYuan({ prompt_tokens: 1000, completion_tokens: 100 }), (1000 * 9 + 100 * 27) / 1e6);
  assert.equal(costYuan(null), null);
  assert.equal(costYuan(undefined), null);
  assert.equal(costYuan({}), null);
});

test('最多可能花多少：输入按每字一个 token、全按未命中，输出按 max_tokens 算满', () => {
  close(estimateMaxYuan(1000, 500), (1000 * 9 + 500 * 27) / 1e6);
  assert.ok(SORT_MAX_TOKENS > 0 && SORT_MAX_TOKENS <= 8192);
});

test('月份按传进来的「现在」（北京时间）算，补零', () => {
  assert.equal(monthKey({ year: 2026, month: 11 }), '2026-11');
  assert.equal(monthKey({ year: 2027, month: 1 }), '2027-01');
});

test('预算：已花 + 这次最多花 不超过上限才放行', () => {
  assert.equal(canSpend(0, 0.01, 30), true);
  assert.equal(canSpend(29.99, 0.01, 30), true);
  assert.equal(canSpend(29.995, 0.01, 30), false);
  assert.equal(canSpend(30, 0, 30), false);
});

test('分拣提示词：带 json 字样和灵感原文，只带小节名，不带别的', () => {
  const msgs = buildSortMessages('周末把简历第二页重写一下', ['主线', '顺手小事']);
  assert.ok(Array.isArray(msgs) && msgs.length >= 2);
  for (const m of msgs) assert.ok(['system', 'user'].includes(m.role) && typeof m.content === 'string');
  const all = msgs.map(m => m.content).join('\n');
  assert.match(all, /json/i);
  assert.ok(all.includes('周末把简历第二页重写一下'));
  assert.ok(all.includes('主线') && all.includes('顺手小事'));
});

test('分拣提示词：系统提示列出项目卡名字，要 project 和 report 两个字段；没有项目卡写「（暂无）」', () => {
  const msgs = buildSortMessages('把中控台的分拣改成能追问', ['主线'], PROJECTS);
  assert.equal(msgs.length, 2);
  const [sys, user] = msgs;
  assert.equal(sys.role, 'system');
  assert.equal(user.role, 'user');
  assert.equal(user.content, '灵感原文：把中控台的分拣改成能追问');
  assert.ok(sys.content.includes('用户的项目卡（只有名字）：中控台、示例求职、示例招聘观察/README。'));
  assert.ok(sys.content.includes('"project"') && sys.content.includes('"report"'));
  assert.ok(buildSortMessages('随便', ['主线'])[0].content.includes('用户的项目卡（只有名字）：（暂无）。'));
});

test('检查回答：合格的 todo 和 note；project 只认传进来的项目卡名字；todo 的 report 一律空串', () => {
  assert.deepEqual(
    parseSortReply(JSON.stringify({ kind: 'todo', title: ' 重写简历第二页 ', body: '周末做', reason: '是具体要做的事', project: '示例求职', report: '不该留', extra: 1 }), PROJECTS),
    { kind: 'todo', title: '重写简历第二页', body: '周末做', reason: '是具体要做的事', project: '示例求职', report: '' },
  );
  assert.deepEqual(
    parseSortReply(JSON.stringify({ kind: 'note', title: '关于睡眠的想法', body: '只是记录', reason: '没有要做的动作', project: '不存在的项目', report: ' 一段汇报 ' }), PROJECTS),
    { kind: 'note', title: '关于睡眠的想法', body: '只是记录', reason: '没有要做的动作', project: '', report: '一段汇报' },
  );
});

test('检查回答：没传项目卡名字时 project 一律空串；不是字符串也当空串；前后空格去掉再比', () => {
  assert.equal(parseSortReply('{"kind":"todo","title":"x","project":"中控台"}').project, '');
  assert.equal(parseSortReply('{"kind":"todo","title":"x","project":5}', PROJECTS).project, '');
  assert.equal(parseSortReply('{"kind":"todo","title":"x","project":null}', PROJECTS).project, '');
  assert.equal(parseSortReply('{"kind":"todo","title":"x","project":" 中控台 "}', PROJECTS).project, '中控台');
});

test('检查回答：body、reason、report 缺了当空串；太长的截断（标题 60、内容 500、理由 200、汇报 1000）', () => {
  const r = parseSortReply(JSON.stringify({ kind: 'note', title: '长'.repeat(80), body: '内'.repeat(600), reason: '理'.repeat(300), report: '报'.repeat(1200) }));
  assert.equal(r.title.length, 60);
  assert.equal(r.body.length, 500);
  assert.equal(r.reason.length, 200);
  assert.equal(r.report.length, 1000);
  assert.deepEqual(parseSortReply('{"kind":"note","title":"x"}'), { kind: 'note', title: 'x', body: '', reason: '', project: '', report: '' });
  assert.equal(parseSortReply('{"kind":"note","title":"x","report":null}').report, '');
});

test('检查回答：不合格的一律抛错，错误带 code BAD_REPLY', () => {
  for (const bad of ['', '   ', 'not json', '[]', 'null', '{"kind":"maybe","title":"x"}', '{"kind":"todo","title":"  "}', '{"kind":"todo"}', '{"kind":"todo","title":5}', '{"kind":"note","title":"x","report":5}', '{"kind":"todo","title":"x","report":[]}']) {
    assert.throws(() => parseSortReply(bad, PROJECTS), err => err.code === 'BAD_REPLY', bad);
  }
});

test('追问：最多 5 次、每次最多 500 字；追问提示带上用户的原话和 json 字样', () => {
  assert.equal(FOLLOWUP_MAX, 5);
  assert.equal(FOLLOWUP_MAX_CHARS, 500);
  assert.equal(followupPrompt(' 标题再短一点 '), '用户的补充意见：标题再短一点\n按这个意见重新分拣，输出完整的 json 对象（格式同上）。');
});

test('追问消息：原来的两条 + 之前的对话 + 这次的意见；坏的对话记录跳过', () => {
  const chat = [
    { role: 'assistant', content: '{"kind":"todo","title":"A"}' },
    { role: 'user', content: '改成汇报' },
    { role: 'assistant', content: '{"kind":"note","title":"B"}' },
    { role: 'system', content: '坏的一条' },
    { role: 'user', content: 5 },
    null,
  ];
  const msgs = buildFollowupMessages('灵感原文内容', ['主线'], PROJECTS, chat, '标题再短一点');
  assert.deepEqual(msgs.slice(0, 2), buildSortMessages('灵感原文内容', ['主线'], PROJECTS));
  assert.deepEqual(msgs.slice(2), [
    { role: 'assistant', content: '{"kind":"todo","title":"A"}' },
    { role: 'user', content: followupPrompt('改成汇报') },
    { role: 'assistant', content: '{"kind":"note","title":"B"}' },
    { role: 'user', content: followupPrompt('标题再短一点') },
  ]);
  assert.ok(!JSON.stringify(msgs).includes('坏的一条'));
  assert.equal(buildFollowupMessages('x', ['主线'], [], undefined, '再想想').length, 3);
});

test('parseDecision：只有 decide==="auto" 才算自动处理，其余一律留给决定', () => {
  assert.deepEqual(parseDecision('{"decide":"auto","ask_why":"不该留"}'), { auto: true, askWhy: '' });
  assert.deepEqual(parseDecision('{"decide":"ask","ask_why":" 涉及花钱，要你定 "}'), { auto: false, askWhy: '涉及花钱，要你定' });
  assert.deepEqual(parseDecision('{"decide":"ask"}'), { auto: false, askWhy: 'DeepSeek 拿不准，留给你定' });
  assert.deepEqual(parseDecision('{}'), { auto: false, askWhy: 'DeepSeek 拿不准，留给你定' });
  assert.deepEqual(parseDecision('bad json'), { auto: false, askWhy: 'DeepSeek 拿不准，留给你定' });
});

test('sensitiveWhy：花钱、对外、删除、账号、健康、改主线这几类，DeepSeek 判 auto 也不算数；普通小事不拦', () => {
  const cases = {
    '给房东转账三千': /转账.*花钱/,
    '续费 Claude 订阅': /续费.*花钱/,
    '把简历投递给这家公司': /投递.*对外/,
    '发给导师看看': /发给.*对外/,
    '清空旧的备份': /清空.*删除/,
    '换一个邮箱账号登录': /账号.*账号/,
    '最近要不要停药': /停药.*健康/,
    '放弃量化这条线': /放弃.*主线/,
  };
  for (const [text, want] of Object.entries(cases)) assert.match(sensitiveWhy(text), want, text);
  for (const text of ['给中控台加个夜间模式开关', '今天天气不错', '买牛奶', '诊断学第三章看完了', '把手术学笔记整理一下']) {
    assert.equal(sensitiveWhy(text), null, text);
  }
  assert.match(sensitiveWhy('整理一下', '', '顺便删掉旧文件'), /删掉/, '建议里提到的也算');
  assert.equal(sensitiveWhy('', null, undefined), null);
});


test('sensitiveWhy：打钱、几百块钱、带金额的也算花钱；汇报（report）里提到的也算', () => {
  assert.match(sensitiveWhy('给同学打钱'), /打钱.*花钱/);
  assert.match(sensitiveWhy('还他五百块钱'), /花钱/);
  assert.match(sensitiveWhy('给他转 300 元'), /花钱/);
  assert.equal(sensitiveWhy('元素周期表背一下'), null);
  assert.match(sensitiveWhy('随便记记', '想法', '', '这条要先付款给对方'), /付款/);
});

test('privateWhy：身份证号、手机号、住院号、床号、「姓名：」、密钥一律拦下，只说是哪一类；普通医学笔记不拦', () => {
  const cases = {
    '患者 110101199003071234 复诊': /身份证号/,
    '回电话 13812345678': /手机号/,
    '住院号：A12345 明天出院': /病历编号/,
    '3床患者明早抽血': /床号/,
    '姓名：张三 男 45岁': /姓名/,
    // 假钥匙拆开拼，免得发版前的隐私扫描把测试里的假数据当成真钥匙
    [`key 是 sk-${'a'.repeat(30)}`]: /密钥/,
    [`群机器人 https://open.feishu.cn/open-apis/bot/v2/hook/${'0123abcd-ef'}`]: /密钥/,
  };
  for (const [text, want] of Object.entries(cases)) {
    const why = privateWhy(text);
    assert.match(why, want, text);
    assert.ok(!/\d{4}|sk-|张三|A12345/.test(why), '不把命中的原文再念一遍');
  }
  for (const text of ['诊断学第三章看完了', '临床技能考试 12-06', '买 2 床被子', '病人教育材料怎么写', '整理 2026-11-30 的笔记', '订单号 20261130123456789', '3 号床位紧张这件事写进周报']) {
    assert.equal(privateWhy(text), null, text);
  }
  assert.match(privateWhy('普通一句', '追问里有 13912345678'), /手机号/);
  assert.equal(privateWhy('', null, undefined), null);
});

test('preSendSensitiveWhy：只在前置拦账号密码与健康用药，不误拦普通医学笔记或常规小事', () => {
  assert.match(preSendSensitiveWhy('我的邮箱密码临时改一下'), /账号密码/);
  assert.match(preSendSensitiveWhy('今晚记得吃药并测血压'), /健康或用药/);
  assert.equal(preSendSensitiveWhy('给房东转账三千'), null);
  assert.equal(preSendSensitiveWhy('诊断学第三章看完了'), null);
  assert.equal(preSendSensitiveWhy('', null, undefined), null);
});
