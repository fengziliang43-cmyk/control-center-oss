import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseSkillMd, buildSkillsView } from './lib/skills.mjs';

const cache = new Map();
async function directories(dir) {
  let items;
  try { items = await readdir(dir, { withFileTypes: true }); }
  catch { return []; }
  const result = [];
  for (const item of items) {
    if (item.isDirectory()) result.push(item.name);
    else if (item.isSymbolicLink()) {
      try { if ((await stat(path.join(dir, item.name))).isDirectory()) result.push(item.name); }
      catch { /* 断开的软链接跳过 */ }
    }
  }
  return result;
}
async function readSkill(dir, fallbackName) {
  try { return parseSkillMd((await readFile(path.join(dir, 'SKILL.md'), 'utf8')).slice(0, 8000), fallbackName); }
  catch { return null; }
}

export async function scanSkills(home = process.env.CC_SKILLS_HOME || os.homedir(), { fresh } = {}) {
  const key = path.resolve(home), previous = cache.get(key);
  if (!fresh && previous && Date.now() - previous.at < 600_000) return previous.view;
  const entries = [], plugins = [];
  for (const [tool, folder] of [['Claude', '.claude/skills'], ['Codex', '.codex/skills'], ['OpenClaw', '.openclaw/workspace/skills'], ['Antigravity', '.gemini/config/skills']]) {
    const root = path.join(key, folder);
    for (const name of await directories(root)) {
      const skill = await readSkill(path.join(root, name), name);
      if (skill) entries.push({ tool, ...skill });
    }
  }
  async function walk(dir, depth) {
    if (plugins.length >= 500) return;
    const skill = await readSkill(dir, path.basename(dir));
    if (skill) plugins.push({ name: skill.name });
    if (depth >= 6) return;
    for (const name of await directories(dir)) {
      if (plugins.length >= 500) break;
      // 插件自带的依赖和版本库里不会有 Skill，钻进去只会拖慢
      if (name === 'node_modules' || name.startsWith('.')) continue;
      await walk(path.join(dir, name), depth + 1);
    }
  }
  await walk(path.join(key, '.gemini/config/plugins'), 0);
  const view = buildSkillsView(entries, plugins);
  cache.set(key, { at: Date.now(), view });
  return view;
}

export async function handleSkills(req, res, p, { send }) {
  if (p !== '/api/skills') return false;
  if (req.method !== 'GET') { send(res, 405, { error: 'GET only' }); return true; }
  send(res, 200, await scanSkills());
  return true;
}
