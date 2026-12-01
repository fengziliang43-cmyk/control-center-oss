// vault projects/ 下的项目卡名字：只读文件名，不读卡片内容。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listProjectNames, PROJECTS_MAX } from '../server/lib/projects.mjs';

const dirs = [];
const vault = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'control-center-projects-'));
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('只要 projects/ 下的 .md 名字和带 README.md 的子文件夹；按字符串排序；去掉隐藏、草稿、非 .md、太长的', async () => {
  const v = vault();
  const p = path.join(v, 'projects');
  mkdirSync(path.join(p, 'gamma'), { recursive: true });
  mkdirSync(path.join(p, 'delta'));
  for (const f of ['beta.md', 'alpha.md', '中控台.md', '.hidden.md', '_draft.md', 'notes.txt', `${'长'.repeat(41)}.md`]) {
    writeFileSync(path.join(p, f), '卡片正文');
  }
  writeFileSync(path.join(p, 'gamma', 'README.md'), '卡片正文');
  writeFileSync(path.join(p, 'delta', 'other.md'), '卡片正文');
  assert.deepEqual(await listProjectNames(v), ['alpha', 'beta', 'gamma/README', '中控台']);
});

test('没有 projects/ 文件夹：空数组，不报错', async () => {
  assert.deepEqual(await listProjectNames(vault()), []);
  assert.deepEqual(await listProjectNames(path.join(tmpdir(), 'no-such-vault-control-center')), []);
});

test('最多 80 个（排序后取前 80）', async () => {
  const v = vault();
  mkdirSync(path.join(v, 'projects'));
  for (let i = 84; i >= 0; i--) writeFileSync(path.join(v, 'projects', `p${String(i).padStart(2, '0')}.md`), '');
  const names = await listProjectNames(v);
  assert.equal(PROJECTS_MAX, 80);
  assert.equal(names.length, 80);
  assert.equal(names[0], 'p00');
  assert.equal(names[79], 'p79');
});
