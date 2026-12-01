// 只让一份服务拿到锁：用「文件不存在才建」（wx）抢锁，两份同时抢也只有一份建得成；
// 抢不到再看锁里的进程还在不在，不在了（比如被强制退出）就删掉旧锁再抢一次。
// 锁文件是空的：多半是另一份刚建出来、还没写进进程号，别删；空着放了 10 秒以上才算坏锁。
// 删旧锁也要先抢一把「接管锁」（同样用 wx）：两份同时发现同一把旧锁时，只有一份去删，免得后来的那份把先到的那份刚建好的新锁删掉、两边都以为拿到了。
// isAlive 可以是普通函数，也可以返回 Promise。
import { readFile, rm, stat, writeFile } from 'node:fs/promises';

const readHolder = async file => Number((await readFile(file, 'utf8').catch(() => '')).trim()) || 0;
const ageOf = async (file, now) => now() - ((await stat(file).catch(() => null))?.mtimeMs ?? now());

export async function takeLock(file, pid, isAlive, now = Date.now) {
  for (let i = 0; i < 2; i++) {
    try {
      await writeFile(file, `${pid}\n`, { flag: 'wx' });
      return { ok: true, holder: pid };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const held = await readHolder(file);
    if (held === pid) return { ok: true, holder: pid };
    if (held > 0 && await isAlive(held)) return { ok: false, holder: held };
    if (held === 0 && await ageOf(file, now) < 10_000) return { ok: false, holder: null };
    const takeover = `${file}.takeover`;
    try {
      await writeFile(takeover, `${pid}\n`, { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      // 接管锁放了 10 秒以上：多半是接管到一半退出了，清掉，下次再来
      if (await ageOf(takeover, now) > 10_000) await rm(takeover, { force: true });
      return { ok: false, holder: null };
    }
    try {
      // 拿到接管锁后再核一次：还是刚才那把旧锁才删（另一份可能已经接管完、建好了自己的新锁）
      if (await readHolder(file) === held) await rm(file, { force: true });
    } finally {
      await rm(takeover, { force: true });
    }
  }
  return { ok: false, holder: null };
}

// 退出时放锁：锁里还是自己的进程号才删，不删别人接管后的新锁
export async function releaseLock(file, pid) {
  if (await readHolder(file) === pid) await rm(file, { force: true });
}
