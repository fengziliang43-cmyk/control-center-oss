// 衣橱纯函数单测（server/lib/wardrobe.mjs）：色板匹配、上传校验、修改校验与 ID 规则。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNewItem, checkPatch, colorName, isId } from '../server/lib/wardrobe.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jacketBytes = readFileSync(path.join(root, 'tests', 'fixtures', 'wardrobe', 'jacket-navy.jpg'));
const jacketDataUrl = `data:image/jpeg;base64,${jacketBytes.toString('base64')}`;

test('colorName：调色板就近取中文名', () => {
  assert.equal(colorName('#2b3d68'), '深蓝');
  assert.equal(colorName('#1c1c1e'), '黑');
  assert.equal(colorName('#f5f5f7'), '白');
});

test('checkNewItem：真 JPEG 通过，缺省名字自动起名；假头/超大/多字段/错标签全部拒绝', () => {
  const ok = checkNewItem({
    image: jacketDataUrl,
    cat: '外套',
    warm: '中',
    occ: '通勤',
    waterproof: false,
    color: '#2b3d68',
  });
  assert.equal(ok.item.name, '深蓝外套');
  assert.equal(ok.item.colorName, '深蓝');
  assert.equal(ok.bytes.equals(jacketBytes), true);

  // PNG 文件头哪怕写成 data:image/jpeg 也拒掉
  const fakePng = `data:image/jpeg;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).toString('base64')}`;
  assert.throws(() => checkNewItem({
    image: fakePng, cat: '外套', warm: '中', occ: '通勤', waterproof: false, color: '#2b3d68',
  }));

  // 超过 1.5 MB 拒掉
  const huge = Buffer.alloc(1.5 * 1024 * 1024 + 10, 0);
  huge[0] = 0xff; huge[1] = 0xd8; huge[2] = 0xff;
  assert.throws(() => checkNewItem({
    image: `data:image/jpeg;base64,${huge.toString('base64')}`,
    cat: '外套', warm: '中', occ: '通勤', waterproof: false, color: '#2b3d68',
  }));

  // 多余字段
  assert.throws(() => checkNewItem({
    image: jacketDataUrl, cat: '外套', warm: '中', occ: '通勤', waterproof: false, color: '#2b3d68', path: '/etc/passwd',
  }));

  // 类别不对
  assert.throws(() => checkNewItem({
    image: jacketDataUrl, cat: '帽子', warm: '中', occ: '通勤', waterproof: false, color: '#2b3d68',
  }));

  // 上衣不能标防水
  assert.throws(() => checkNewItem({
    image: jacketDataUrl, cat: '上衣', warm: '中', occ: '通勤', waterproof: true, color: '#2b3d68',
  }));

  // 颜色不对
  assert.throws(() => checkNewItem({
    image: jacketDataUrl, cat: '上衣', warm: '中', occ: '通勤', waterproof: false, color: 'navy',
  }));
});

test('checkPatch 与 isId：skipDays 只认 0/3/7，UUID 才过', () => {
  assert.deepEqual(checkPatch({ skipDays: 3, warm: '厚' }), { skipDays: 3, warm: '厚' });
  assert.deepEqual(checkPatch({ skipDays: 0 }), { skipDays: 0 });
  assert.throws(() => checkPatch({ skipDays: 5 }));
  assert.throws(() => checkPatch({ extra: 1 }));
  assert.throws(() => checkPatch({}));

  assert.equal(isId('123e4567-e89b-12d3-a456-426614174000'), true);
  assert.equal(isId('../../items.json'), false);
  assert.equal(isId('abc'), false);
});
