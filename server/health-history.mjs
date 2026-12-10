// 健康历史：把每份健康导出并进 config.appleDir/health-history.json（只有自己能读）。怎么并见 lib/health.mjs 的 mergeHealth。
// 不管导出从哪条路来（飞书群、飞书单聊、iCloud），都经过这里；同一份并两次不会变，所以看数据时顺手并一次也没关系。
// 这个文件坏了、写不了，也不能耽误看最新这份，所以出错就只用这一份。
import path from 'node:path';
import { config } from './config.mjs';
import { mergeHealth } from './lib/health.mjs';
import { readJson, updateJson } from './lib/store.mjs';

const HISTORY = path.join(config.appleDir, 'health-history.json');

export async function readHealthHistory() {
  const h = await readJson(HISTORY, null);
  return h && typeof h === 'object' && Array.isArray(h.steps) ? h : null;
}

export async function absorbHealth(parsed) {
  let merged = parsed;
  try {
    await updateJson(HISTORY, null, history => {
      merged = mergeHealth(history, parsed);
      return JSON.stringify(merged) === JSON.stringify(history) ? undefined : merged;
    }, { mode: 0o600 });
  } catch (err) {
    console.log(new Date().toISOString(), `健康历史没写成：${err.code ?? err.name}`); // 不记内容
  }
  return merged;
}
