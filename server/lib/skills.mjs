export function parseSkillMd(text, fallbackName) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { name: fallbackName, description: '' };
  const lines = match[1].split(/\r?\n/);
  const unquote = value => value.replace(/^(['"])([\s\S]*)\1$/, '$2');
  let name = fallbackName, description = '';
  for (let i = 0; i < lines.length; i++) {
    const field = lines[i].match(/^(name|description):\s*(.*)$/);
    if (!field) continue;
    if (field[1] === 'name') { name = unquote(field[2].trim()) || fallbackName; continue; }
    const parts = /^[>|]-?$/.test(field[2].trim()) ? [] : [field[2].trim()];
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
    description = unquote(parts.join(' ').trim());
  }
  return { name, description };
}

// 可选分级和常用列表只从本机配置读取。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.mjs';

export function readSkillTiers() {
  try {
    const value = JSON.parse(readFileSync(path.join(config.localDir, 'skill-tiers.json'), 'utf8'));
    if (!Array.isArray(value?.tiers) || !Array.isArray(value?.favorites)
      || !value.tiers.every(row => row && typeof row.name === 'string' && ['core', 'some'].includes(row.tier) && typeof row.note === 'string')
      || !value.favorites.every(name => typeof name === 'string')) return { tiers: [], favorites: [] };
    return value;
  } catch { return { tiers: [], favorites: [] }; }
}

export const MAC_UNUSABLE = ['win-mouse-native', 'windows-screenshot', 'skill-tree-generator'];
const TOOLS = ['Claude', 'Codex', 'OpenClaw', 'Antigravity'];
const scrubPaths = text => text.replace(/(?:[A-Za-z]:[\\/]|~\/|\/(?:Users|home|private|var|tmp|opt|Volumes)\/)[^\s，。；、（）()「」]*/g, '（路径略）');

export function buildSkillsView(entries, plugins, settings = readSkillTiers()) {
  const tiers = settings.tiers;
  const merged = new Map(), nameRank = new Map();
  const byTool = Object.fromEntries(TOOLS.map(tool => [tool, new Set()]));
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (!byTool[entry.tool]) continue;
    byTool[entry.tool].add(name);
    if (!merged.has(name)) {
      const known = tiers.find(row => row.name.toLowerCase() === name);
      // 简介里写着的路径（别人电脑的、本机的）不往外带
      const first = scrubPaths((entry.description ?? '').split(/。|；|\. |\r?\n/)[0].trim());
      // 比较用小写，显示和复制用原名（比如 pblPPT汇报助手）
      merged.set(name, { name: entry.name, tools: [], tier: known?.tier ?? 'rare', note: known?.note ?? (first ? first.slice(0, 40) + (first.length > 40 ? '…' : '') : '（没写简介）'), group: null, macUnusable: MAC_UNUSABLE.includes(name) });
    }
    const skill = merged.get(name);
    if (!skill.tools.includes(entry.tool)) skill.tools.push(entry.tool);
    // 几个工具里大小写写得不一样时，按 Claude、Codex、OpenClaw、Antigravity 的顺序取名字，结果不随读取顺序变
    const toolRank = TOOLS.indexOf(entry.tool);
    if (toolRank < (nameRank.get(name) ?? Infinity)) { skill.name = entry.name; nameRank.set(name, toolRank); }
  }
  const rank = skill => tiers.findIndex(row => row.name.toLowerCase() === skill.name.toLowerCase());
  const skills = [...merged.values()].sort((a, b) => ['core', 'some', 'rare'].indexOf(a.tier) - ['core', 'some', 'rare'].indexOf(b.tier) || (a.tier !== 'rare' ? rank(a) - rank(b) : 0) || a.name.localeCompare(b.name));
  for (const skill of skills) skill.tools.sort((a, b) => TOOLS.indexOf(a) - TOOLS.indexOf(b));
  const favorites = settings.favorites.map(name => merged.get(name.toLowerCase())).filter(Boolean).map(skill => ({ name: skill.name, note: skill.note }));
  const names = [...new Set(plugins.map(plugin => plugin.name))].sort();
  return { total: skills.length, byTool: Object.fromEntries(TOOLS.map(tool => [tool, byTool[tool].size])), plugins: { count: names.length, names: names.slice(0, 20) }, favorites, skills };
}
