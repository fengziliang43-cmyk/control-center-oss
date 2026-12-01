// DeepSeek 分拣灵感：只在用户点按钮时调用，调用和记账走 deepseek-call.mjs，拿到建议再存到灵感上。
// 建议只供用户参考；真正改 TODO.md 仍走 todo-routes.mjs 的「预览改动 → 用户点确认」。
import path from 'node:path';
import { config } from './config.mjs';
import { isLoopback } from './lib/net.mjs';
import { readJson, updateJson } from './lib/store.mjs';
import {
  SORT_MAX_TOKENS,
  FOLLOWUP_MAX,
  FOLLOWUP_MAX_CHARS,
  buildSortMessages,
  buildFollowupMessages,
  parseSortReply,
  privateWhy,
} from './lib/deepseek.mjs';
import { listProjectNames } from './lib/projects.mjs';
import { DeepseekError, callDeepseek, readUsageSummary } from './deepseek-call.mjs';

const IDEAS = path.join(config.localDir, 'ideas.json');
const TIERS = ['主线', '顺手小事', '不用盯', '冻结', '备选'];

export async function handleDeepseek(req, res, p, { send, readBody }) {
  if (p === '/api/deepseek/usage' && (req.method === 'GET' || req.method === 'HEAD')) {
    send(res, 200, await readUsageSummary());
    return true;
  }

  const m = p.match(/^\/api\/ideas\/([\w-]{1,64})\/sort$/);
  if (!m || req.method !== 'POST') return false;

  if (!isLoopback(req.socket?.remoteAddress)) {
    send(res, 403, { error: '只能在 Mac 上操作' });
    return true;
  }

  const b = await readBody(req);
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => k !== 'followup')) {
    send(res, 400, { error: '只收 followup 一个字段', code: 'BAD_FIELD' });
    return true;
  }

  let followup = null;
  if (Object.hasOwn(b, 'followup')) {
    if (typeof b.followup !== 'string' || !b.followup.trim() || b.followup.trim().length > FOLLOWUP_MAX_CHARS) {
      send(res, 400, { error: '追问要写 1–500 个字', code: 'BAD_FOLLOWUP' });
      return true;
    }
    followup = b.followup.trim();
  }

  const id = m[1];
  const ideas = await readJson(IDEAS, []);
  const idea = ideas.find(i => i.id === id);
  if (!idea) {
    send(res, 404, { error: '找不到这条灵感', code: 'NOT_FOUND' });
    return true;
  }

  let chat;
  if (Array.isArray(idea.chat) && idea.chat.length > 0) {
    chat = idea.chat;
  } else if (idea.suggestion) {
    const { at, ...rest } = idea.suggestion;
    chat = [{ role: 'assistant', content: JSON.stringify(rest) }];
  } else {
    chat = [];
  }

  if (followup !== null) {
    if (!idea.suggestion) {
      send(res, 400, { error: '先分拣一次再追问', code: 'NO_SUGGESTION' });
      return true;
    }
    const userRounds = chat.filter(c => c?.role === 'user').length;
    if (userRounds >= FOLLOWUP_MAX) {
      send(res, 400, { error: '这条已经追问 5 次了，可以重新分拣', code: 'CHAT_LIMIT' });
      return true;
    }
  }

  // 像是有身份证号、病历编号或钥匙的，灵感原文和追问都不发给 DeepSeek
  const blocked = privateWhy(idea.text, followup);
  if (blocked) {
    send(res, 422, { error: `${blocked}，不发给 DeepSeek；去掉之后再分拣`, code: 'PRIVATE' });
    return true;
  }

  const projects = await listProjectNames(config.vaultDir);
  const messages = followup === null
    ? buildSortMessages(idea.text, TIERS, projects)
    : buildFollowupMessages(idea.text, TIERS, projects, chat, followup);

  let reply;
  try {
    reply = await callDeepseek(messages, { maxTokens: SORT_MAX_TOKENS });
  } catch (err) {
    if (!(err instanceof DeepseekError)) throw err;
    send(res, err.status, { error: err.message, code: err.code });
    return true;
  }

  let parsed;
  try {
    parsed = parseSortReply(reply.content, projects);
  } catch (err) {
    send(res, 502, { error: 'DeepSeek 这次返回的格式不对，稍后再试', code: err.code || 'BAD_REPLY' });
    return true;
  }

  const answer = { role: 'assistant', content: JSON.stringify(parsed) };
  const nextChat = followup === null
    ? [answer]
    : [...chat, { role: 'user', content: followup }, answer];

  const suggestion = { ...parsed, at: new Date().toISOString() };
  await updateJson(IDEAS, [], latestIdeas => {
    const target = latestIdeas.find(i => i.id === id);
    if (!target) return undefined;
    target.suggestion = suggestion;
    target.chat = nextChat;
    return latestIdeas;
  });

  const rounds = nextChat.filter(c => c?.role === 'user').length;
  send(res, 200, { suggestion, rounds, roundsMax: FOLLOWUP_MAX, usage: reply.usage });
  return true;
}
