import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rotate, teeConsole } from '../server/lib/logs.mjs';

test('rotate：目录里有 up.log（内容 a）→ 调一次后 up.1.log 是 a、up.log 不在；再写 up.log（b）调一次 → up.1.log 是 b、up.2.log 是 a；keep = 2 时第三次调用后最旧的那份没了，文件数不超过 2', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-test-rotate-'));
  try {
    writeFileSync(path.join(dir, 'up.log'), 'a');
    rotate(dir, 'up', 2);
    assert.equal(existsSync(path.join(dir, 'up.log')), false);
    assert.equal(readFileSync(path.join(dir, 'up.1.log'), 'utf8'), 'a');

    writeFileSync(path.join(dir, 'up.log'), 'b');
    rotate(dir, 'up', 2);
    assert.equal(existsSync(path.join(dir, 'up.log')), false);
    assert.equal(readFileSync(path.join(dir, 'up.1.log'), 'utf8'), 'b');
    assert.equal(readFileSync(path.join(dir, 'up.2.log'), 'utf8'), 'a');

    writeFileSync(path.join(dir, 'up.log'), 'c');
    rotate(dir, 'up', 2);
    assert.equal(existsSync(path.join(dir, 'up.log')), false);
    assert.equal(readFileSync(path.join(dir, 'up.1.log'), 'utf8'), 'c');
    assert.equal(readFileSync(path.join(dir, 'up.2.log'), 'utf8'), 'b');
    assert.equal(existsSync(path.join(dir, 'up.3.log')), false);
    const files = readdirSync(dir);
    assert.ok(files.length <= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rotate 对空目录不报错', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-test-rotate-empty-'));
  try {
    assert.doesNotThrow(() => {
      rotate(dir, 'up', 3);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('teeConsole：调一次，console.log(\'x %s\', \'y\') → 文件里有 x y 和一行 ===== 启动；restore() 后再调一次 teeConsole → 文件里有两行 ===== 启动，第一次的 x y 还在（是追加，不是清空）。每次用完都 restore()', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-test-tee-'));
  try {
    const { file, restore } = teeConsole(dir, 'test-log');
    try {
      console.log('x %s', 'y');
      const content = readFileSync(file, 'utf8');
      assert.ok(content.includes('x y'));
      assert.ok(content.includes('===== 启动'));
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    } finally {
      restore();
    }

    const second = teeConsole(dir, 'test-log');
    try {
      const content2 = readFileSync(second.file, 'utf8');
      const startMatches = content2.match(/===== 启动/g);
      assert.equal(startMatches?.length, 2);
      assert.ok(content2.includes('x y'));
    } finally {
      second.restore();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('teeConsole 遇到超过 maxBytes 的旧文件（先写一个 100 字节的，传 maxBytes: 10）→ 旧内容到了 <name>.1.log', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-test-tee-rotate-'));
  try {
    const file = path.join(dir, 'test-log.log');
    writeFileSync(file, 'a'.repeat(100));
    const { restore } = teeConsole(dir, 'test-log', { maxBytes: 10, keep: 3 });
    try {
      assert.equal(readFileSync(path.join(dir, 'test-log.1.log'), 'utf8'), 'a'.repeat(100));
      const newContent = readFileSync(file, 'utf8');
      assert.ok(newContent.includes('===== 启动'));
    } finally {
      restore();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
