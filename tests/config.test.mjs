import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

function read(env = {}) {
  const code = `
    import { config } from './server/config.mjs';
    import { DOMAIN_BY_CARD } from './server/lib/todo.mjs';
    import { buildSkillsView } from './server/lib/skills.mjs';
    console.log(JSON.stringify({ todo: config.todoPath, vault: config.vaultDir,
      local: config.localDir, name: config.name, zone: config.timeZone,
      domains: DOMAIN_BY_CARD, skills: buildSkillsView([{ tool: 'Codex', name: 'writing-helper', description: '默认简介。第二句' }], []) }));
  `;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', env: { ...process.env, CC_TODO: '', CC_VAULT: '', CC_LOCAL: 'tests/fixtures/missing-local', CC_NAME: '', CC_TZ: '', ...env },
  }));
}

test('通用默认路径、时区、空称呼及缺少配置时的回退', () => {
  const value = read();
  assert.equal(value.todo, path.join(os.homedir(), 'Documents', 'TODO.md'));
  assert.equal(value.vault, path.dirname(value.todo));
  assert.equal(value.zone, 'Asia/Shanghai');
  assert.equal(value.name, '');
  assert.deepEqual(value.domains, {});
  assert.equal(value.skills.skills[0].tier, 'rare');
  assert.equal(value.skills.skills[0].note, '默认简介');
  assert.deepEqual(value.skills.favorites, []);
  assert.equal(read({ CC_LOCAL: '' }).local, path.resolve('.local'));
});

test('路径展开、称呼和时区覆盖，以及项目颜色和 Skill 本地配置', () => {
  const value = read({ CC_TODO: '~/demo/TODO.md', CC_VAULT: '~/notes', CC_LOCAL: 'tests/fixtures/configured-local', CC_NAME: '示例用户', CC_TZ: 'UTC' });
  assert.equal(value.todo, path.join(os.homedir(), 'demo', 'TODO.md'));
  assert.equal(value.vault, path.join(os.homedir(), 'notes'));
  assert.equal(read({ CC_LOCAL: '~/demo-state' }).local, path.join(os.homedir(), 'demo-state'));
  assert.equal(value.name, '示例用户');
  assert.equal(value.zone, 'UTC');
  assert.deepEqual(value.domains['projects/示例项目甲'], { name: '配置标签', rgb: '12 34 56' });
  assert.equal(value.skills.skills[0].tier, 'core');
  assert.deepEqual(value.skills.favorites, [{ name: 'writing-helper', note: '配置说明' }]);
});

test('格式错误的项目颜色和 Skill 配置当作未配置', () => {
  const value = read({ CC_LOCAL: 'tests/fixtures/invalid-local' });
  assert.deepEqual(value.domains, {});
  assert.equal(value.skills.skills[0].tier, 'rare');
  assert.deepEqual(value.skills.favorites, []);
});
