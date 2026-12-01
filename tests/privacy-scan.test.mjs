// 发版前的隐私扫描：私人词表从仓库外读；图片、字体也查文件名；命中只报位置和类别，不把原文再打印一遍。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePrivate, scan } from '../scripts/privacy-scan.mjs';

test('私人词表：/正则/标志 和普通词两种写法，# 开头是注释', () => {
  const list = parsePrivate('# 注释\n/张三|李四/i\n某某医院\n\n');
  assert.equal(list.length, 2);
  assert.ok(list[0][1].test('李四'));
  assert.ok(list[1][1].test('在某某医院'));
  assert.match(list[1][0], /私人词表第 2 条/);
});

test('扫描：图片也查文件名，文本逐行查；结果里只有位置和类别', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-privacy-'));
  try {
    mkdirSync(path.join(dir, 'docs'));
    writeFileSync(path.join(dir, 'docs', '张三的截图.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(path.join(dir, 'a.md'), '第一行\n这里有张三\n');
    writeFileSync(path.join(dir, 'b.md'), '没有问题\n');
    const hits = scan(dir, parsePrivate('张三'));
    assert.deepEqual(hits.map(h => h.where).sort(), ['a.md:2', 'docs/张三的截图.png（路径）']);
    assert.ok(hits.every(h => !JSON.stringify(h).includes('这里有')), '不带命中的原文');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
