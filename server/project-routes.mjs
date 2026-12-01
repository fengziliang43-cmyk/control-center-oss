// 项目页（三期第 2 件，方案 docs/三期后五件方案-2026-11-17.md）：GET /api/projects。
// 只读 vault 的 projects/ 和 TODO.md；只交回卡片要显示的摘要，不带项目卡全文。
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { nowIn } from './lib/clock.mjs';
import { buildProjects, parseCard } from './lib/project-cards.mjs';
import { buildView, parseTodo } from './lib/todo.mjs';

export async function readCards(vaultDir) {
  const dir = path.join(vaultDir, 'projects');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const cards = [];
  for (const entry of entries) {
    const fname = entry.name;
    if (fname.startsWith('.') || fname.startsWith('_')) continue;
    if (entry.isFile() && fname.endsWith('.md')) {
      const name = fname.slice(0, -3);
      const file = path.join(dir, fname);
      try {
        const [text, info] = await Promise.all([readFile(file, 'utf8'), lstat(file)]);
        const { title, doing, cardNext } = parseCard(text);
        cards.push({ name, rel: `projects/${name}`, title, doing, cardNext, mtimeMs: info.mtimeMs });
      } catch { /* 一张卡读不了就跳过 */ }
    } else if (entry.isDirectory()) {
      const file = path.join(dir, fname, 'README.md');
      try {
        // lstat：README.md 是指到别处的软链接就不读（顶层的软链接上面已经跳过了）
        const info = await lstat(file);
        if (!info.isFile()) continue;
        const text = await readFile(file, 'utf8');
        const { title, doing, cardNext } = parseCard(text);
        cards.push({ name: fname, rel: `projects/${fname}/README`, title, doing, cardNext, mtimeMs: info.mtimeMs });
      } catch { /* 文件夹没有 README.md 或读不了就跳过 */ }
    }
  }
  return cards;
}

async function readTodoItems() {
  try {
    const text = await readFile(config.todoPath, 'utf8');
    const now = nowIn(config.timeZone);
    return { items: buildView(parseTodo(text), { today: { month: now.month, day: now.day } }), error: null };
  } catch {
    return { items: [], error: '读不到 TODO.md' };
  }
}

export async function handleProjects(req, res, p, { send }) {
  if (p !== '/api/projects') return false;
  if (req.method !== 'GET') {
    send(res, 405, { error: 'method not allowed' });
    return true;
  }
  const [cards, todo] = await Promise.all([readCards(config.vaultDir), readTodoItems()]);
  const view = buildProjects({ cards, todoItems: todo.items, now: Date.now() });
  send(res, 200, {
    ...view,
    ...(todo.error ? { todoError: todo.error } : {}),
    vaultDir: config.vaultDir,
    generatedAt: new Date().toISOString(),
  });
  return true;
}
