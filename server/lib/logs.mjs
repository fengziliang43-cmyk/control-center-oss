// 日志留历史。两样：
// · rotate：把上一份日志留下来（name.log → name.1.log → … 最多 keep 份），再写新的；
// · teeConsole：console.log / console.error 照常输出，同时追加到一个历史文件，超过 maxBytes 就轮换。
// 只是多留一份，不多记内容：原来不进日志的（消息内容、凭证）现在也不进。
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

export function rotate(dir, name, keep = 3) {
  const file = n => path.join(dir, n === 0 ? `${name}.log` : `${name}.${n}.log`);
  rmSync(file(keep), { force: true });
  for (let n = keep - 1; n >= 0; n--) if (existsSync(file(n))) renameSync(file(n), file(n + 1));
}

// 返回 { file, restore }：restore 把 console 换回去（测试用）
export function teeConsole(dir, name, { maxBytes = 1_000_000, keep = 3 } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* ignore */ }
  const file = path.join(dir, `${name}.log`);
  try {
    if (statSync(file).size > maxBytes) rotate(dir, name, keep);
  } catch { /* 还没有这个文件 */ }
  const write = line => {
    try {
      const fresh = !existsSync(file);
      appendFileSync(file, line + '\n', { mode: 0o600 });
      if (fresh) try { chmodSync(file, 0o600); } catch { /* ignore */ }
    } catch { /* 历史写不了不能影响服务 */ }
  };
  write(`===== 启动 ${new Date().toISOString()} pid ${process.pid} =====`);
  const originals = { log: console.log, error: console.error };
  for (const level of ['log', 'error']) {
    console[level] = (...args) => {
      originals[level].apply(console, args);
      write(format(...args));
    };
  }
  return { file, restore: () => Object.assign(console, originals) };
}
