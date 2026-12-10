// 调 DeepSeek 的公共部分：读 key、查本月预算、同一时间只跑一个、发请求、拿到回应就记账。
// 分拣灵感和白话解读都走这里。成功返回模型回答的文字和本月用量；失败抛 DeepseekError（带要回给网页的状态码和 code）。
import path from 'node:path';
import { config } from './config.mjs';
import { nowIn } from './lib/clock.mjs';
import { readJson, updateJson } from './lib/store.mjs';
import { PRICE, canSpend, costYuan, estimateMaxYuan, monthKey } from './lib/deepseek.mjs';

const USAGE = path.join(config.localDir, 'deepseek-usage.json');

export class DeepseekError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let inflight = false;

export async function readUsageSummary() {
  const month = monthKey(nowIn(config.timeZone));
  const [all, key] = await Promise.all([readJson(USAGE, {}), config.readDeepseekKey()]);
  const cur = all[month] || { yuan: 0, calls: 0 };
  return {
    month,
    spentYuan: Number(cur.yuan) || 0,
    capYuan: config.deepseekCapYuan,
    calls: Number(cur.calls) || 0,
    keyConfigured: Boolean(key),
    model: config.deepseekModel,
    priceCheckedAt: PRICE.checkedAt,
  };
}

// messages：[{ role, content }]。回答按 json 对象要（response_format），思考模式打开。
export async function callDeepseek(messages, { maxTokens }) {
  // 先占住「同一时间只跑一个」，再读 key 和账本：不然两条同时进来，都按记账前的旧余额过了预算检查
  if (inflight) throw new DeepseekError(409, 'BUSY', 'DeepSeek 还在处理上一条，等一下再试');
  inflight = true;
  try {
    const key = await config.readDeepseekKey();
    if (!key) throw new DeepseekError(503, 'NO_KEY', '还没把 DeepSeek key 放进钥匙串');

    const month = monthKey(nowIn(config.timeZone));
    const cur = (await readJson(USAGE, {}))[month] || { yuan: 0, calls: 0 };
    const inputChars = messages.reduce((sum, x) => sum + x.content.length, 0);
    const est = estimateMaxYuan(inputChars, maxTokens);
    if (!canSpend(Number(cur.yuan) || 0, est, config.deepseekCapYuan)) {
      throw new DeepseekError(402, 'BUDGET', `本月 DeepSeek 花费已到上限（¥${config.deepseekCapYuan}）`);
    }
    return await send(messages, { key, month, est, maxTokens });
  } finally {
    inflight = false;
  }
}

async function charge(month, spent) {
  let entry;
  await updateJson(USAGE, {}, all => {
    const prev = all[month] || { yuan: 0, calls: 0 };
    entry = {
      yuan: Number(((Number(prev.yuan) || 0) + spent).toFixed(8)),
      calls: (Number(prev.calls) || 0) + 1,
    };
    all[month] = entry;
    return all;
  });
  return entry;
}

async function send(messages, { key, month, est, maxTokens }) {
  let upstream;
  try {
    upstream = await fetch(`${config.deepseekBase.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: config.deepseekModel,
        messages,
        thinking: { type: 'enabled' },
        response_format: { type: 'json_object' },
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new DeepseekError(504, 'TIMEOUT', 'DeepSeek 思考超时（超过 90 秒），稍后再试');
    }
    throw new DeepseekError(502, 'UPSTREAM', '连不上 DeepSeek，稍后再试');
  }

  if (upstream.status === 401 || upstream.status === 403) throw new DeepseekError(502, 'BAD_KEY', 'DeepSeek 说 API key 不对');
  if (!upstream.ok) throw new DeepseekError(502, 'UPSTREAM', 'DeepSeek 没有正常回应，稍后再试');

  let payload;
  try {
    payload = await upstream.json();
  } catch {
    // 回了 200，钱多半已经花了，只是正文没读全：按这次最多可能花的记一笔，宁可多记
    await charge(month, est).catch(() => {});
    throw new DeepseekError(502, 'UPSTREAM', 'DeepSeek 没有正常回应，稍后再试');
  }

  // 已经拿到 200 回应，token 已经花了，先记账
  const entry = await charge(month, costYuan(payload?.usage) ?? est);
  return {
    content: payload?.choices?.[0]?.message?.content,
    usage: { month, spentYuan: entry.yuan, capYuan: config.deepseekCapYuan },
  };
}
