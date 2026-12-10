// DeepSeek 分拣灵感的纯函数：价格表、算钱、预算判断、拼提示词、检查回答。不联网、不读写文件。
export const PRICE = {
  model: 'deepseek-v4-pro',
  checkedAt: '2026-11-02',
  inputHit: 0.3,
  inputMiss: 9,
  output: 27,
};

export const SORT_MAX_TOKENS = 4096;
export const FOLLOWUP_MAX = 5;
export const FOLLOWUP_MAX_CHARS = 500;

export function costYuan(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const hasSplit = Number.isFinite(usage.prompt_cache_hit_tokens) || Number.isFinite(usage.prompt_cache_miss_tokens);
  const hasTotal = Number.isFinite(usage.prompt_tokens) || Number.isFinite(usage.completion_tokens);
  if (!hasSplit && !hasTotal) return null;
  const hit = hasSplit ? Number(usage.prompt_cache_hit_tokens) || 0 : 0;
  const miss = hasSplit ? Number(usage.prompt_cache_miss_tokens) || 0 : Number(usage.prompt_tokens) || 0;
  const out = Number(usage.completion_tokens) || 0;
  return (hit * PRICE.inputHit + miss * PRICE.inputMiss + out * PRICE.output) / 1e6;
}

export function estimateMaxYuan(inputChars, maxTokens = SORT_MAX_TOKENS) {
  const chars = Math.max(0, Number(inputChars) || 0);
  const out = Math.max(0, Number(maxTokens) || 0);
  return (chars * PRICE.inputMiss + out * PRICE.output) / 1e6;
}

export function monthKey(now) {
  return `${now.year}-${String(now.month).padStart(2, '0')}`;
}

export function canSpend(spent, estimate, cap) {
  if (spent >= cap) return false;
  return spent + estimate <= cap + 1e-12;
}

export function buildSortMessages(ideaText, tiers = ['主线', '顺手小事', '不用盯', '冻结', '备选'], projects = []) {
  const list = tiers.length ? tiers.join('、') : '主线、顺手小事、不用盯、冻结、备选';
  const names = projects.length ? projects.join('、') : '（暂无）';
  return [
    {
      role: 'system',
      content: [
        `你帮用户分拣随手记下的灵感。待办看板的小节名只有：${list}。`,
        `用户的项目卡（只有名字）：${names}。`,
        '判断这条灵感是「具体要做的事（todo）」还是「只是想法或记录，不用做（note）」，只输出 json 对象，格式如下：',
        '{"kind":"todo","title":"简短标题","body":"补充说明（没有就空串）","reason":"一句话说明为什么这样分","project":"项目卡名字或空串","report":"只有 note 才写的汇报，todo 填空串","decide":"auto 或 ask","ask_why":"decide 是 ask 时写要决定什么，auto 填空串"}',
        'project：这条灵感明显属于上面某个项目卡时，照抄那个名字，一字不差；拿不准就填空串。',
        'report：kind 是 note 且 decide 是 ask 时，把这条想法整理成给用户的一段简短汇报（150–300 字）：说清想法是什么、和哪个项目或哪件事有关、以后什么情况下值得再看；不编造事实，不展开成计划。其余情况填空串。',
        'decide：这条能不能不问用户、直接处理。auto＝直接处理：todo 直接放进待办的收件箱，note 直接从灵感里删掉；ask＝留在灵感里等用户来定。',
        '以下情况一律 ask：意思含糊、能有几种理解，或分不清该做还是不该做；涉及花钱、对外发消息或投递、删除东西、账号密码、健康或用药这类重大或不可逆的事；可能改变现有主线或要排优先级；note 里有以后用得上、删了可惜的信息；你拿不准。只有清楚具体的小事、或明显没有保留价值的随口记录才 auto。',
        'ask_why：decide 是 ask 时，用一句话写清要决定什么；auto 时填空串。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `灵感原文：${String(ideaText || '').trim()}`,
    },
  ];
}

function badReply(msg = 'DeepSeek 返回的格式不对') {
  const err = new Error(msg);
  err.code = 'BAD_REPLY';
  return err;
}

export function parseSortReply(content, projects = []) {
  if (typeof content !== 'string' || !content.trim()) throw badReply();
  let obj;
  try {
    obj = JSON.parse(content);
  } catch {
    throw badReply();
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw badReply();
  if (obj.kind !== 'todo' && obj.kind !== 'note') throw badReply();
  if (typeof obj.title !== 'string' || !obj.title.trim()) throw badReply();
  if (obj.body !== undefined && obj.body !== null && typeof obj.body !== 'string') throw badReply();
  if (obj.reason !== undefined && obj.reason !== null && typeof obj.reason !== 'string') throw badReply();
  if (obj.report !== undefined && obj.report !== null && typeof obj.report !== 'string') throw badReply();

  let project = '';
  if (typeof obj.project === 'string') {
    const trimmed = obj.project.trim();
    if (projects.includes(trimmed)) {
      project = trimmed;
    }
  }

  const report = obj.kind === 'note' ? (obj.report ?? '').trim().slice(0, 1000) : '';

  return {
    kind: obj.kind,
    title: obj.title.trim().slice(0, 60),
    body: (obj.body ?? '').trim().slice(0, 500),
    reason: (obj.reason ?? '').trim().slice(0, 200),
    project,
    report,
  };
}

// 自动分拣用：这条能不能不问用户直接处理。只有明确写了 "auto" 才算，其余（缺字段、写错、读不出）一律当成要问。
export function parseDecision(content) {
  let obj = null;
  try { obj = JSON.parse(content); } catch { /* 当成要问 */ }
  const auto = obj?.decide === 'auto';
  const why = typeof obj?.ask_why === 'string' ? obj.ask_why.trim().slice(0, 200) : '';
  return { auto, askWhy: auto ? '' : (why || 'DeepSeek 拿不准，留给你定') };
}

// 自动分拣的最后一道关：这几类事 DeepSeek 判成 auto 也不算数，留给决定。提示词里也写了，但模型可能看漏，这里是确定的。
// 宁可多问一次；词要具体，免得日常学习笔记里的专业词也被拦下来。
const MUST_ASK = [
  ['花钱', /转账|汇款|付款|付费|支付|充值|续费|订阅|退款|下单|购买|报销|贷款|还款|保险|打钱|打款|借钱|还钱|红包|块钱|\d+(?:\.\d+)?\s*(?:元|块)(?![素状])/],
  ['对外发消息或投递', /发给|发送给|回复|回信|邮件|投递|投简历|群发|发布|发帖|发文/],
  ['删除东西', /删除|删掉|清空|卸载|注销/],
  ['账号密码', /密码|账号|账户|密钥|验证码|token|api.?key/i],
  ['健康或用药', /健康|用药|吃药|停药|药量|体检|挂号|就诊|看病/],
  ['改主线', /主线|换方向|改方向|放弃|辞职/],
];
export function sensitiveWhy(...texts) {
  const all = texts.filter(Boolean).join('\n');
  for (const [name, re] of MUST_ASK) {
    const m = all.match(re);
    if (m) return `提到了「${m[0]}」，${name}这类事要你定`;
  }
  return null;
}

// 发给 DeepSeek 之前的前置守卫：账号密码与健康用药高敏主题不自动外发，留给用户手工拍板
const PRE_SEND_SENSITIVE = MUST_ASK.filter(([name]) => name === '账号密码' || name === '健康或用药');
export function preSendSensitiveWhy(...texts) {
  const all = texts.filter(t => typeof t === 'string' && t).join('\n');
  for (const [name, re] of PRE_SEND_SENSITIVE) {
    const m = all.match(re);
    if (m) return `提到了「${m[0]}」，${name}这类内容不自动发给 DeepSeek，留给你定（确需分拣可手动点按钮）`;
  }
  return null;
}

// 存进灵感收件箱、发给 AI 之前的本地检查：可识别个人身份的编号、病历编号和钥匙不发、不存。
// 只认写法明确的几类，命中就不存、不发，请用户改了再记；返回给用户看的说法（只说是哪一类，不把命中的原文再念一遍），没有就是 null。
const PRIVATE = [
  ['身份证号', /(?<![\dA-Za-z])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dA-Za-z])/],
  ['手机号', /(?<!\d)1[3-9]\d{9}(?!\d)/],
  ['住院号、病案号这类病历编号', /(?:住院号|病案号|病历号|门诊号|就诊卡号|医保卡号|床号)\s*[:：]?\s*[A-Za-z0-9-]{1,}/],
  ['床号', /(?<![\d.])\d{1,3}\s*床(?=[\s，,。；;：:、患病的号]|$)/],
  ['写着「姓名：」的个人信息', /姓名\s*[:：]\s*[^\s，,。；;]/],
  ['密钥或 token', /\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abps]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[0-9a-z-]{8,}/i],
];
export function privateWhy(...texts) {
  const all = texts.filter(t => typeof t === 'string' && t).join('\n');
  for (const [name, re] of PRIVATE) if (re.test(all)) return `像是有${name}`;
  return null;
}

export function followupPrompt(text) {
  return `用户的补充意见：${String(text ?? '').trim()}\n按这个意见重新分拣，输出完整的 json 对象（格式同上）。`;
}

export function buildFollowupMessages(ideaText, tiers, projects, chat, followup) {
  const items = Array.isArray(chat) ? chat : [];
  const history = [];
  for (const item of items) {
    if (item && typeof item === 'object' && typeof item.content === 'string') {
      if (item.role === 'assistant') {
        history.push({ role: 'assistant', content: item.content });
      } else if (item.role === 'user') {
        history.push({ role: 'user', content: followupPrompt(item.content) });
      }
    }
  }
  return [
    ...buildSortMessages(ideaText, tiers, projects),
    ...history,
    { role: 'user', content: followupPrompt(followup) },
  ];
}
