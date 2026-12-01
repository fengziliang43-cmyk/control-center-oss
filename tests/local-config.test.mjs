// 本机的两份可选配置：<CC_LOCAL>/domains.json（按项目卡上色）、<CC_LOCAL>/skill-tiers.json（Skill 分级和常用）。
// 配置在模块加载时按 CC_LOCAL 定下来，所以每种情况起一个子进程，免得和别的测试共用同一份 config。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TODO = new URL('../server/lib/todo.mjs', import.meta.url).href;
const SKILLS = new URL('../server/lib/skills.mjs', import.meta.url).href;

function localWith(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cc-local-config-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  return dir;
}

function run(local, code) {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CC_LOCAL: local }, encoding: 'utf8' });
  return JSON.parse(out);
}

const MD = '## 主线\n\n- [ ] **示例事**：下一步：写初稿。[[projects/示例项目甲]]\n- [ ] **别的事**：下一步：看一眼。[[projects/示例项目乙]]\n';
const domainsOf = local => run(local, `
  const { parseTodo, buildView, DOMAIN_BY_CARD } = await import(${JSON.stringify(TODO)});
  const view = buildView(parseTodo(${JSON.stringify(MD)}), { today: '2026-11-22' });
  console.log(JSON.stringify({ map: DOMAIN_BY_CARD, domains: view.map(v => v.domain) }));
`);

test('domains.json：格式对就按项目卡给标签和颜色，没配的卡照旧自动上色', () => {
  const entry = { name: '甲', rgb: '0 122 255' };
  const got = domainsOf(localWith({ 'domains.json': JSON.stringify({ 'projects/示例项目甲': entry }) }));
  assert.deepEqual(got.map, { 'projects/示例项目甲': entry });
  assert.deepEqual(got.domains, [entry, 'other']);
});

test('domains.json：没有文件、不是 JSON、有一条格式不对，都当没配', () => {
  for (const files of [{}, { 'domains.json': '{不是 JSON' }, { 'domains.json': JSON.stringify({ 'projects/示例项目甲': { name: '甲', rgb: '0 122 300' } }) }]) {
    const got = domainsOf(localWith(files));
    assert.deepEqual(got.map, {});
    assert.deepEqual(got.domains, ['other', 'other']);
  }
});

const tiersOf = local => run(local, `
  const { readSkillTiers } = await import(${JSON.stringify(SKILLS)});
  console.log(JSON.stringify(readSkillTiers()));
`);

test('skill-tiers.json：格式对就照它分级；示例文件本身能用', async () => {
  const { readFileSync } = await import('node:fs');
  const example = readFileSync(new URL('../docs/examples/skill-tiers.json', import.meta.url), 'utf8');
  assert.deepEqual(tiersOf(localWith({ 'skill-tiers.json': example })), JSON.parse(example));
});

test('skill-tiers.json：没有文件、不是 JSON、tier 写错，都当没配', () => {
  const badTier = JSON.stringify({ tiers: [{ name: 'writing-helper', tier: 'top', note: '' }], favorites: [] });
  for (const files of [{}, { 'skill-tiers.json': '[' }, { 'skill-tiers.json': badTier }]) {
    assert.deepEqual(tiersOf(localWith(files)), { tiers: [], favorites: [] });
  }
});
