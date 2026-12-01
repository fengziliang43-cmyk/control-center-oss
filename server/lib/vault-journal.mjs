// 中控台自己写 vault 的记账（.local/vault-writes.jsonl）：每次写 vault 里的文件，记下写之前、之后的「大小:修改时间」。
// 每周整理、宏观核验叫 agy 前后给 vault 拍快照比对（server/lib/agy.mjs 的 snapshot）；中间有文件变了，先拿这本账核一遍：
// 从快照时的样子起，一步一步都接得上中控台自己写的（比如 agy 跑着时用户在飞书上点卡片加了一条待办），这个文件就不算 agy 改的。
// 中间有一步接不上（别的程序、用户手动、agy 改过），照旧算「vault 里有文件变了」。
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.mjs';
import { writeAtomic } from './store.mjs';
import { recordCompletion } from './todo-edit.mjs';

const KEEP_MS = 3 * 86_400_000;
const MAX_BYTES = 256 * 1024;
const journalOf = localDir => path.join(localDir, 'vault-writes.jsonl');
// 和 agy.mjs 的 snapshot 同一个写法，才对得上
export const statSig = s => (s ? `${s.size}:${s.mtimeMs}` : null);

async function statOrNull(file) {
  try {
    return await stat(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// 用法同 writeAtomic；文件在 vault 里才记账。记账失败不影响写入（最多是之后被当成「有文件变了」）
export async function writeVault(file, text, opts = {}, { vaultDir = config.vaultDir, localDir = config.localDir } = {}) {
  const rel = path.relative(vaultDir, file);
  const inVault = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  const before = inVault ? await statOrNull(file).catch(() => null) : null;
  await writeAtomic(file, text, opts);
  if (!inVault) return;
  try {
    const after = await statOrNull(file);
    const journal = journalOf(localDir);
    await appendFile(journal, JSON.stringify({ at: Date.now(), file: rel, from: statSig(before), to: statSig(after) }) + '\n', { mode: 0o600 });
    if ((await stat(journal)).size > MAX_BYTES) {
      const keep = (await readJournal({ localDir, since: Date.now() - KEEP_MS })).map(e => JSON.stringify(e) + '\n').join('');
      await writeFile(journal, keep, { mode: 0o600 });
    }
  } catch (err) {
    console.error('vault 写入记账没记上：', err.message);
  }
}

export async function readJournal({ localDir = config.localDir, since = 0 } = {}) {
  let text = '';
  try {
    text = await readFile(journalOf(localDir), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').flatMap(line => {
    try {
      const e = JSON.parse(line);
      return e && typeof e.file === 'string' && Number(e.at) >= since ? [e] : [];
    } catch {
      return [];
    }
  });
}

// before、after 是 snapshot() 拍的两张；files 是两张之间新建或改了的文件。返回其中能用记账一步步接上的那些
export function selfWritten({ before, after, files, entries }) {
  const out = new Set();
  for (const file of files) {
    let cur = before.has(file) ? before.get(file) : null;
    for (const e of entries) if (e.file === file && e.from === cur && e.to) cur = e.to;
    if (after.has(file) && cur === after.get(file)) out.add(file);
  }
  return out;
}

// 给两个脚本用：拍完第二张快照后调，返回去掉中控台自己写的之后还剩哪些变了的文件，以及去掉了哪些
export async function agyChanges({ before, after, changes, since, localDir = config.localDir }) {
  const touched = [...changes.added, ...changes.changed];
  const self = selfWritten({ before, after, files: touched, entries: await readJournal({ localDir, since }) });
  return { files: [...touched.filter(f => !self.has(f)), ...changes.removed], self: [...self] };
}

async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

// 行动记录只是在最上面加一行（recordCompletion）：看板写好之后、写这一行之前被别处改了，照最新的内容重新加一次（最多 3 次），
// 免得看板上已经勾掉、记录里却没有。text 是按 before 算好的新内容，entry 是这一行的内容
export async function prependRecord(file, text, before, entry, where = {}) {
  let next = text, base = before;
  for (let n = 0; n < 3; n++) {
    try {
      await writeVault(file, next, { expect: base }, where);
      return;
    } catch (err) {
      if (err.code !== 'CHANGED') throw err;
    }
    base = await readOptional(file);
    next = recordCompletion(base, entry);
  }
  throw new Error('行动记录一直在被别处改');
}
