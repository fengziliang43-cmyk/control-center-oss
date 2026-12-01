// vault 里 projects/ 下的项目卡名字（只看文件名，不读卡片内容），分拣灵感时给 DeepSeek 挑「属于哪个项目」。
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const PROJECTS_MAX = 80;

export async function listProjectNames(vaultDir) {
  const dir = path.join(vaultDir, 'projects');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const names = [];
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.') || name.startsWith('_')) continue;

    if (entry.isFile() && name.endsWith('.md')) {
      names.push(name.slice(0, -3));
    } else if (entry.isDirectory()) {
      try {
        const s = await stat(path.join(dir, name, 'README.md'));
        if (s.isFile()) {
          names.push(`${name}/README`);
        }
      } catch {
        // stat 出错当没有
      }
    }
  }

  return names
    .filter(n => n.length <= 40)
    .sort()
    .slice(0, PROJECTS_MAX);
}
