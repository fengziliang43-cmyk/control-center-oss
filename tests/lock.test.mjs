// 飞书锁测试（server/lib/lock.mjs）：临时目录，不占端口。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseLock, takeLock } from '../server/lib/lock.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'cc-lock-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('takeLock：首次抢锁、活着让出、死掉接手、空锁防删与超时接手', async () => {
  const file = path.join(dir, 'basic.lock');

  const first = await takeLock(file, 1001, () => true);
  assert.deepEqual(first, { ok: true, holder: 1001 });
  assert.equal(readFileSync(file, 'utf8'), '1001\n');

  const blocked = await takeLock(file, 1002, pid => pid === 1001);
  assert.deepEqual(blocked, { ok: false, holder: 1001 });
  assert.equal(readFileSync(file, 'utf8'), '1001\n');

  const takeover = await takeLock(file, 1002, () => false);
  assert.deepEqual(takeover, { ok: true, holder: 1002 });
  assert.equal(readFileSync(file, 'utf8'), '1002\n');

  const same = await takeLock(file, 1002, () => true);
  assert.deepEqual(same, { ok: true, holder: 1002 });

  const emptyFresh = path.join(dir, 'empty-fresh.lock');
  writeFileSync(emptyFresh, '');
  const wait = await takeLock(emptyFresh, 1003, () => true);
  assert.deepEqual(wait, { ok: false, holder: null });
  assert.equal(statSync(emptyFresh).size, 0);

  const emptyStale = path.join(dir, 'empty-stale.lock');
  writeFileSync(emptyStale, '');
  const old = new Date(Date.now() - 60_000);
  utimesSync(emptyStale, old, old);
  const stolen = await takeLock(emptyStale, 1003, () => true);
  assert.deepEqual(stolen, { ok: true, holder: 1003 });
  assert.equal(readFileSync(emptyStale, 'utf8'), '1003\n');
});

test('takeLock：两个进程号并发抢锁，20 轮每次都只有一方拿到', async () => {
  for (let i = 0; i < 20; i++) {
    const file = path.join(dir, `race-${i}.lock`);
    const [a, b] = await Promise.all([
      takeLock(file, 2001, () => true),
      takeLock(file, 2002, () => true),
    ]);
    const winners = [a, b].filter(r => r.ok);
    assert.equal(winners.length, 1, `第 ${i} 轮应该恰有一个拿到锁`);
    const loser = [a, b].find(r => !r.ok);
    assert.equal(loser.holder, winners[0].holder);
  }
});

test('takeLock：两份服务同时发现同一把死锁，20 轮每次都只有一方接管成功（不会把对方刚建的新锁删掉）', async () => {
  for (let i = 0; i < 20; i++) {
    const file = path.join(dir, `stale-race-${i}.lock`);
    writeFileSync(file, '999999\n');
    const alive = pid => pid !== 999999; // 旧锁的进程死了，两方彼此都活着
    const [a, b] = await Promise.all([takeLock(file, 3001, alive), takeLock(file, 3002, alive)]);
    const winners = [a, b].filter(r => r.ok);
    assert.equal(winners.length, 1, `第 ${i} 轮应该恰有一个接管`);
    assert.equal(readFileSync(file, 'utf8'), `${winners[0].holder}\n`);
  }
});

test('takeLock：isAlive 可以是异步的；releaseLock 只删自己的锁', async () => {
  const file = path.join(dir, 'async.lock');
  writeFileSync(file, '4001\n');
  assert.deepEqual(await takeLock(file, 4002, async () => true), { ok: false, holder: 4001 });
  assert.deepEqual(await takeLock(file, 4002, async () => false), { ok: true, holder: 4002 });
  await releaseLock(file, 4001);
  assert.equal(readFileSync(file, 'utf8'), '4002\n', '不是自己的锁不删');
  await releaseLock(file, 4002);
  assert.ok(!existsSync(file));
});
