import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkillMd, buildSkillsView } from '../server/lib/skills.mjs';
import { scanSkills, handleSkills } from '../server/skills-routes.mjs';

test('parseSkillMd: 单行、折叠块、保留块、普通续行与无 frontmatter', () => {
  for (const description of ['"第一句 第二句"', '>\n  第一句\n  第二句', '>-\n  第一句\n  第二句', '|\n  第一句\n  第二句', '|-\n  第一句\n  第二句', '第一句\n  第二句']) {
    assert.deepEqual(parseSkillMd(`---\nname: 'demo'\ndescription: ${description}\nother: ignored\n---\n正文`, 'fallback'), { name: 'demo', description: '第一句 第二句' });
  }
  assert.deepEqual(parseSkillMd('没有 frontmatter', 'folder'), { name: 'folder', description: '' });
  assert.deepEqual(parseSkillMd('---\ndescription: 简介\n---', 'folder'), { name: 'folder', description: '简介' });
  assert.deepEqual(parseSkillMd('---\nname: demo\n---', 'folder'), { name: 'demo', description: '' });
});

test('buildSkillsView: 同名合并、工具计数、配置分级排序、独立条目、兜底与插件', () => {
  const entries = [
    { tool: 'Antigravity', name: 'WRITING-HELPER' }, { tool: 'Codex', name: 'writing-helper' },
    { tool: 'Claude', name: 'task-helper' }, { tool: 'Codex', name: 'sample-score' },
    { tool: 'Codex', name: 'sample-review' }, { tool: 'OpenClaw', name: 'text-helper' },
    { tool: 'Codex', name: 'learning-helper' }, { tool: 'OpenClaw', name: 'win-mouse-native', description: 'Windows 操作。下句' },
    { tool: 'Codex', name: 'pdf' }, { tool: 'Codex', name: 'new', description: '第一句；第二句' },
    { tool: 'Codex', name: 'long', description: '字'.repeat(45) }, { tool: 'Codex', name: 'empty' },
  ];
  const settings = { tiers: [{ name: 'task-helper', tier: 'core', note: '委派任务' }, { name: 'writing-helper', tier: 'some', note: '选择方法' }], favorites: ['writing-helper'] };
  const v = buildSkillsView(entries, [{ name: 'z' }, { name: 'a' }, { name: 'a' }], settings);
  assert.equal(v.total, 11);
  assert.deepEqual(v.byTool, { Claude: 1, Codex: 8, OpenClaw: 2, Antigravity: 1 });
  assert.deepEqual(v.skills.find(s => s.name === 'writing-helper').tools, ['Codex', 'Antigravity']);
  assert.deepEqual(v.skills.slice(0, 2).map(s => s.name), ['task-helper', 'writing-helper']);
  assert.ok(v.skills.filter(s => s.name.startsWith('sample-')).every(s => s.tier === 'rare' && s.group === null));
  assert.equal(v.skills.find(s => s.name === 'new').tier, 'rare');
  assert.equal(v.skills.find(s => s.name === 'new').note, '第一句');
  assert.equal(v.skills.find(s => s.name === 'long').note, '字'.repeat(40) + '…');
  assert.equal(v.skills.find(s => s.name === 'empty').note, '（没写简介）');
  assert.equal(v.skills.find(s => s.name === 'win-mouse-native').macUnusable, true);
  assert.deepEqual(v.favorites.map(s => s.name), ['writing-helper']);
  assert.equal(v.favorites[0].note, '选择方法');
  const defaults = buildSkillsView(entries, [], { tiers: [], favorites: [] });
  assert.ok(defaults.skills.every(s => s.tier === 'rare'));
  assert.deepEqual(defaults.favorites, []);
  assert.deepEqual(v.plugins, { count: 2, names: ['a', 'z'] });
  assert.equal(buildSkillsView([], Array.from({ length: 25 }, (_, i) => ({ name: `plugin-${i}` }))).plugins.names.length, 20);
  assert.deepEqual(Object.keys(v.skills[0]), ['name', 'tools', 'tier', 'note', 'group', 'macUnusable']);
});

test('scanSkills: 只用假目录，去重计数且回应不带路径、文件名和 description 字段', async () => {
  const v = await scanSkills('tests/fixtures/skills-home', { fresh: true });
  assert.equal(v.total, 9);
  assert.deepEqual(v.byTool, { Claude: 1, Codex: 5, OpenClaw: 4, Antigravity: 1 });
  assert.deepEqual(v.plugins, { count: 1, names: ['demo_plugin_skill'] });
  assert.equal(v.skills.find(s => s.name === 'demo-new-skill').note, '假的新技能 用来演示多行简介');
  assert.deepEqual(v.skills.find(s => s.name === 'pdf').tools, ['Codex', 'OpenClaw']);
  const text = JSON.stringify(v);
  for (const forbidden of ['SKILL.md', '/Users', 'skills-home', 'description']) assert.ok(!text.includes(forbidden));
  assert.equal(await scanSkills('tests/fixtures/skills-home'), v);
  assert.equal((await scanSkills('tests/fixtures/skills-home/missing', { fresh: true })).total, 0);
});

test('handleSkills: 不匹配返回 false，非 GET 回 405', async () => {
  const calls = [];
  const send = (...args) => calls.push(args);
  assert.equal(await handleSkills({ method: 'GET' }, null, '/else', { send }), false);
  assert.equal(await handleSkills({ method: 'POST' }, null, '/api/skills', { send }), true);
  assert.deepEqual(calls, [[null, 405, { error: 'GET only' }]]);
});

test('buildSkillsView: 显示原名（比较用小写），简介里的路径不往外带', () => {
  const v = buildSkillsView([
    { tool: 'OpenClaw', name: 'ppt-maker', description: '医学教学 PPT 助手' },
    { tool: 'OpenClaw', name: 'skill-tree-generator', description: '将所有 Skill 输出到 C:/Users/demo/Desktop/x.md 文件中。后面不要' },
    { tool: 'Codex', name: 'demo-path', description: '读 ~/Documents/a.md 和 /Users/demo/b.md 两个文件' },
  ], []);
  const byName = name => v.skills.find(s => s.name === name);
  assert.equal(byName('ppt-maker').tier, 'rare');
  assert.ok(byName('skill-tree-generator').macUnusable);
  const text = JSON.stringify(v);
  for (const forbidden of ['C:/Users', '~/Documents', '/Users' + '/']) assert.ok(!text.includes(forbidden), forbidden);
  assert.match(byName('skill-tree-generator').note, /（路径略）/);
  assert.match(byName('demo-path').note, /（路径略）/);
});
