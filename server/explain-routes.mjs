// 白话解读：把某类数据的汇总数字交给 DeepSeek 写成白话。同一份汇总只花一次钱：按指纹存在 .local/deepseek-explain.json。
// 只在 Mac 本机用；汇总数字从 lib/summaries.mjs 取，浏览器只给类别，不给数据。
import path from 'node:path';
import { config } from './config.mjs';
import { isLoopback } from './lib/net.mjs';
import { readJson, updateJson } from './lib/store.mjs';
import {
  EXPLAIN_KINDS,
  EXPLAIN_MAX_TOKENS,
  buildExplainMessages,
  checkSummary,
  parseExplainReply,
  summaryHash,
} from './lib/explain.mjs';
import { getSummary } from './lib/summaries.mjs';
import { DeepseekError, callDeepseek } from './deepseek-call.mjs';

const CACHE = path.join(config.localDir, 'deepseek-explain.json');

export async function handleExplain(req, res, p, { send, readBody }) {
  const m = p.match(/^\/api\/explain\/([a-z]{1,20})$/);
  if (!m || (req.method !== 'GET' && req.method !== 'POST')) return false;

  if (!isLoopback(req.socket?.remoteAddress)) {
    send(res, 403, { error: '只能在 Mac 上操作' });
    return true;
  }

  if (req.method === 'POST') {
    const b = await readBody(req);
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length > 0) {
      send(res, 400, { error: '这个接口不收任何字段', code: 'BAD_FIELD' });
      return true;
    }
  }

  const kind = m[1];
  if (!Object.hasOwn(EXPLAIN_KINDS, kind)) {
    send(res, 404, { error: '没有这类数据', code: 'UNKNOWN_KIND' });
    return true;
  }

  const raw = await getSummary(kind);
  if (!raw) {
    send(res, 404, { error: '这类数据还没接上', code: 'NO_DATA' });
    return true;
  }

  let summary;
  try {
    summary = checkSummary(kind, raw);
  } catch {
    send(res, 500, { error: '汇总数字的格式不对', code: 'BAD_SUMMARY' });
    return true;
  }

  const hash = summaryHash(kind, summary);
  const cache = await readJson(CACHE, {});
  const cached = cache[kind];
  if (cached && cached.hash === hash && cached.explain) {
    send(res, 200, { explain: cached.explain, cached: true });
    return true;
  }

  if (req.method === 'GET') {
    send(res, 404, { error: '这份数据还没解读过', code: 'NOT_YET' });
    return true;
  }

  let reply;
  try {
    reply = await callDeepseek(buildExplainMessages(kind, summary), { maxTokens: EXPLAIN_MAX_TOKENS });
  } catch (err) {
    if (!(err instanceof DeepseekError)) throw err;
    send(res, err.status, { error: err.message, code: err.code });
    return true;
  }

  let parsed;
  try {
    parsed = parseExplainReply(reply.content);
  } catch {
    send(res, 502, { error: 'DeepSeek 这次返回的格式不对，稍后再试', code: 'BAD_REPLY' });
    return true;
  }

  const explain = { ...parsed, period: summary.period, at: new Date().toISOString() };
  await updateJson(CACHE, {}, all => ({ ...all, [kind]: { hash, explain } }));

  send(res, 200, { explain, cached: false, usage: reply.usage });
  return true;
}
