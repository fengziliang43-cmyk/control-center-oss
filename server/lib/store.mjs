// 写文件的公共部分：.local/ 里的小 JSON、vault 里的 TODO.md 和记录，都是先写临时文件再改名，避免写一半。
import { randomUUID } from 'node:crypto';
import { chmod, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

// 临时文件放同一个目录、点开头（Obsidian 不会把它当笔记）、名字带随机串（同时写也不会撞在一起），改名这一步是原子的。
// mode：只给自己读写的文件（比如网站密码、健康导出）传 0o600。
// expect：写之前最后看一眼，文件内容还是 expect 才换（文件不存在当空串）；被别的程序改过就抛 code 为 CHANGED 的错。
// 普通文件系统没有「比较并替换」，看一眼和改名之间还有极小的空当，只能尽量缩短：所以先写好临时文件，最后才看。
export async function writeAtomic(file, text, { mode, expect, createOnly = false } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, text, mode ? { mode } : undefined);
    if (mode) await chmod(tmp, mode);
    if (expect !== undefined) {
      const now = await readFile(file, 'utf8').catch(err => {
        if (err.code === 'ENOENT') return '';
        throw err;
      });
      if (now !== expect) throw Object.assign(new Error('文件刚被别处改过'), { code: 'CHANGED' });
    }
    if (createOnly) {
      await link(tmp, file); // 原子创建，目标在预览后出现时保留已有文件。
      await rm(tmp, { force: true }).catch(() => {});
    } else {
      await rename(tmp, file);
    }
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// .local 里的 JSON 都是只给自己看的状态（灵感原文、飞书主人、卡片记录……）：默认只给自己读写（0600）
export function writeJson(file, data, opts = {}) {
  return writeAtomic(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, ...opts });
}

// 同一个文件的「读 → 改 → 写」排队做：Mac 上记灵感、飞书来一条、DeepSeek 存建议撞在一起时，谁也不覆盖谁。
// change 拿到当前内容，返回新内容；返回 undefined 表示不用写。opts 同 writeJson（比如 mode）。
const queues = new Map();
export function updateJson(file, fallback, change, opts) {
  const run = (queues.get(file) ?? Promise.resolve()).then(async () => {
    const next = await change(await readJson(file, fallback));
    if (next !== undefined) await writeJson(file, next, opts);
  });
  queues.set(file, run.catch(() => {}));
  return run;
}

// 中控台自己写 vault（TODO.md、行动记录、灵感记录）都排这一队：手动确认和自动分拣同时写时，后一个看得到前一个的结果，
// 不会拿旧内容把新内容盖掉。只管这一个进程；Obsidian 同步、Codex 这些别的程序靠 writeAtomic 的 expect 发现。
let vaultTail = Promise.resolve();
export function inVaultQueue(task) {
  const run = vaultTail.then(task);
  vaultTail = run.catch(() => {});
  return run;
}
