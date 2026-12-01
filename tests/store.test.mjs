// 写文件的公共部分：同一个文件同时改很多次，要一次一次排队做，谁也不覆盖谁；写一半不留残局。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inVaultQueue, readJson, updateJson, writeAtomic, writeJson } from '../server/lib/store.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'control-center-store-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('同时追加 20 条，一条不少；返回 undefined 的那次不写', async () => {
  const file = path.join(dir, 'ideas.json');
  await Promise.all(Array.from({ length: 20 }, (_, i) => updateJson(file, [], list => [...list, i])));
  assert.deepEqual((await readJson(file, [])).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i));
  await updateJson(file, [], () => undefined);
  assert.equal((await readJson(file, [])).length, 20);
});

test('前一次改的时候出错，不挡后面的', async () => {
  const file = path.join(dir, 'other.json');
  const bad = updateJson(file, [], () => { throw new Error('坏了'); });
  const good = updateJson(file, [], list => [...list, 'ok']);
  await assert.rejects(bad, /坏了/);
  await good;
  assert.deepEqual(await readJson(file, []), ['ok']);
});

test('writeAtomic：文件被别处改过就不写，抛 CHANGED；对得上才换；文件不存在当空串；不留临时文件', async () => {
  const file = path.join(dir, 'todo.md');
  writeFileSync(file, '别人刚改的\n');
  await assert.rejects(writeAtomic(file, '我的内容\n', { expect: '原来的\n' }), err => err.code === 'CHANGED');
  assert.equal(readFileSync(file, 'utf8'), '别人刚改的\n');
  await writeAtomic(file, '我的内容\n', { expect: '别人刚改的\n' });
  assert.equal(readFileSync(file, 'utf8'), '我的内容\n');
  const fresh = path.join(dir, 'fresh.md');
  await writeAtomic(fresh, '第一次\n', { expect: '' });
  assert.equal(readFileSync(fresh, 'utf8'), '第一次\n');
  await assert.rejects(writeAtomic(path.join(dir, 'gone.md'), 'x', { expect: '应该有内容' }), err => err.code === 'CHANGED');
  assert.deepEqual(readdirSync(dir).filter(n => n.endsWith('.tmp')), []);
});

test('writeAtomic：只给自己读写的文件权限对；同时写同一个文件不会撞临时文件', async () => {
  const secret = path.join(dir, 'secret.txt');
  await writeAtomic(secret, 'x', { mode: 0o600 });
  assert.equal(statSync(secret).mode & 0o777, 0o600);
  const file = path.join(dir, 'race.json');
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeJson(file, { i })));
  assert.ok(Number.isInteger((await readJson(file, null)).i));
  assert.deepEqual(readdirSync(dir).filter(n => n.endsWith('.tmp')), []);
});

test('inVaultQueue：一个做完才轮到下一个；前一个出错不挡后面的', async () => {
  const order = [];
  const slow = inVaultQueue(async () => {
    order.push('慢的开始');
    await new Promise(r => setTimeout(r, 20));
    order.push('慢的结束');
  });
  const bad = inVaultQueue(async () => { throw new Error('坏了'); });
  const last = inVaultQueue(async () => { order.push('后一个'); return 7; });
  await slow;
  await assert.rejects(bad, /坏了/);
  assert.equal(await last, 7);
  assert.deepEqual(order, ['慢的开始', '慢的结束', '后一个']);
});
