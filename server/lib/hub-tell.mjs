// 让引擎（agent-autoloop）直接告诉用户一件事：POST /v1/tell，用中控台的来源钥匙，引擎生成一张「仅告知」的卡片，经现有飞书通道发出去。
// 同一个 key 只发一次。钥匙只从装的目录里读，不打印、不写日志；测试时 CC_AUTOLOOP_URL、CC_AUTOLOOP_SOURCE_KEY 指向假引擎。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';

function hub() {
  if (config.autoloopUrl) return { url: config.autoloopUrl, key: process.env.CC_AUTOLOOP_SOURCE_KEY };
  const read = name => JSON.parse(readFileSync(path.join(config.autoloopHome, name), 'utf8'));
  return { url: read('config.json').url, key: read('control-center.json').sourceKey };
}

export async function tellHub(key, text) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(key)) throw new Error(`卡片编号不对：${key}`);
  const { url, key: secret } = hub();
  if (!url || !secret) throw new Error('引擎还没装好');
  const res = await fetch(`${url}/v1/tell`, {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key, text: text.slice(0, 20_000) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `引擎返回 ${res.status}`);
  return data; // { card, duplicate }
}
