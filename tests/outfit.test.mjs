// 穿搭推荐纯函数单测（server/lib/outfit.mjs）：温度档、温差挑外套、下雨防水、场合隐私、三天内去重、亮色互斥、offset 翻套与空类提示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommend } from '../server/lib/outfit.mjs';

const TODAY = '2026-11-18'; // 星期三（weekday = 3）

const ITEM = (id, name, cat, warm, occ, color, extra = {}) => ({
  id, name, cat, warm, occ, waterproof: false, color, colorName: '', createdAt: '2026-11-01T00:00:00Z', skipUntil: null, worn: [],
  ...extra,
});

const WARDROBE = [
  ITEM('o-navy', '深蓝夹克', '外套', '中', '通勤', '#2c3e66'),
  ITEM('o-thin', '灰色抓绒', '外套', '薄', '休闲', '#8e8e93'),
  ITEM('o-thick', '黑色羽绒服', '外套', '厚', '休闲', '#1c1c1e'),
  ITEM('o-formal', '卡其风衣', '外套', '中', '正式', '#c2ab7f'),
  ITEM('t-thin', '白 T 恤', '上衣', '薄', '休闲', '#f5f5f7'),
  ITEM('t-mid', '米色针织衫', '上衣', '中', '通勤', '#e9e4da'),
  ITEM('t-formal', '浅蓝衬衫', '上衣', '薄', '正式', '#9fb8d8'),
  ITEM('t-formal-mid', '黑衬衫', '上衣', '中', '正式', '#1c1c1e'),
  ITEM('t-thick', '厚毛衣', '上衣', '厚', '休闲', '#8e8e93'),
  ITEM('t-bright', '亮红针织', '上衣', '中', '休闲', '#d0312d'), // 亮色 S~0.64 L~0.50
  ITEM('b-jeans', '深色牛仔裤', '裤子', '中', '休闲', '#2c3e66'),
  ITEM('b-chinos', '卡其休闲裤', '裤子', '中', '通勤', '#c2ab7f'),
  ITEM('b-formal', '黑色西裤', '裤子', '中', '正式', '#1c1c1e'),
  ITEM('b-bright', '亮橙工装裤', '裤子', '中', '休闲', '#f28c28'), // 亮色 S~0.88 L~0.55
  ITEM('s-sneakers', '白球鞋', '鞋', '薄', '休闲', '#f5f5f7'),
  ITEM('s-boots', '黑色防水鞋', '鞋', '中', '通勤', '#1c1c1e', { waterproof: true }),
  ITEM('s-oxford', '棕色皮鞋', '鞋', '中', '正式', '#6b4a2b'),
];

const wx = (over = {}) => ({
  date: TODAY, min: 9, max: 17, morning: 9, afternoon: 17, evening: 11,
  dayFeel: 14, morningFeel: 9, rainMax: 10, rainWhen: null, windLevel: 2, windDir: '北风',
  ...over,
});

test('recommend：真实标签衣橱（不强改通勤）下五个体感档位与 26/20/14/8 边界都先保厚薄', () => {
  const byId = new Map(WARDROBE.map(i => [i.id, i]));
  const pickAt = (feel, mFeel = feel) => recommend({
    items: WARDROBE,
    weather: wx({ morning: 15, afternoon: 18, dayFeel: feel, morningFeel: mFeel }),
    events: [], today: TODAY, weekday: 3, // 工作日（通勤），验证休闲厚衣在 5° 仍胜过通勤中衣
  });

  // ≥26 (26 与 28): 不要外套，上衣薄
  for (const feel of [28, 26]) {
    const r = pickAt(feel);
    assert.equal(r.pick.outer, null);
    assert.equal(r.need.outer, null);
    assert.equal(byId.get(r.pick.top).warm, '薄');
  }

  // 20–25 (25 与 20): 不要外套，上衣中
  for (const feel of [25, 20]) {
    const r = pickAt(feel);
    assert.equal(r.pick.outer, null);
    assert.equal(byId.get(r.pick.top).warm, '中');
  }

  // 14–19 (19, 17, 14): 外套薄、上衣中（灰色抓绒是休闲，仍胜过通勤的深蓝夹克）
  for (const feel of [19, 17, 14]) {
    const r = pickAt(feel);
    assert.equal(byId.get(r.pick.outer).warm, '薄');
    assert.equal(byId.get(r.pick.top).warm, '中');
  }

  // 8–13 (13, 10, 8): 外套中、上衣中
  for (const feel of [13, 10, 8]) {
    const r = pickAt(feel);
    assert.equal(byId.get(r.pick.outer).warm, '中');
    assert.equal(byId.get(r.pick.top).warm, '中');
  }

  // <8 (7 与 5): 外套厚、上衣厚（黑色羽绒服与厚毛衣都是休闲，仍绝不输给中厚通勤夹克/针织衫）
  for (const feel of [7, 5]) {
    const r = pickAt(feel);
    assert.equal(byId.get(r.pick.outer).warm, '厚');
    assert.equal(byId.get(r.pick.top).warm, '厚');
  }
});

test('recommend：早晚温差 ≥ 8° 按早上的体感挑外套、白天体感挑上衣并写清理由', () => {
  const byId = new Map(WARDROBE.map(i => [i.id, i]));
  const res = recommend({
    items: WARDROBE,
    weather: wx({ morning: 9, afternoon: 17, morningFeel: 9, dayFeel: 14 }),
    events: [], today: TODAY, weekday: 3,
  });
  assert.equal(res.need.outer, '中');
  assert.equal(res.need.top, '中');
  assert.equal(byId.get(res.pick.outer).warm, '中');
  assert.equal(res.reasons[0], '早上 9°、下午 17°，差了 8°：按早上挑中等厚的外套，里面穿长袖，中午热了能脱。');
});

test('recommend：下雨挑防水鞋、换一套也不换掉防水鞋，没防水鞋时给出提示', () => {
  const rRain = recommend({
    items: WARDROBE,
    weather: wx({ rainMax: 60, rainWhen: '下午' }),
    events: [], today: TODAY, weekday: 3,
  });
  assert.equal(rRain.pick.shoes, 's-boots');
  assert.match(rRain.reasons[1], /^下午有 60% 的可能下雨：穿防水鞋，记得带伞。$/);

  // 遍历所有「换一套」方案，始终穿防水鞋，不误报「没有标了防水的鞋」
  for (let offset = 0; offset < rRain.total; offset++) {
    const alt = recommend({
      items: WARDROBE,
      weather: wx({ rainMax: 60, rainWhen: '下午' }),
      events: [], today: TODAY, weekday: 3, offset,
    });
    assert.equal(alt.pick.shoes, 's-boots');
    assert.match(alt.reasons[1], /穿防水鞋/);
  }

  const noBoots = WARDROBE.filter(i => i.id !== 's-boots');
  const rNoBoots = recommend({
    items: noBoots,
    weather: wx({ rainMax: 60, rainWhen: '下午' }),
    events: [], today: TODAY, weekday: 3,
  });
  assert.match(rNoBoots.reasons[1], /^下午有 60% 的可能下雨：衣橱里没有标了防水的鞋，记得带伞。$/);
});

test('recommend：日程带正式词挑正式且不泄密标题；周末挑休闲', () => {
  const formal = recommend({
    items: WARDROBE,
    weather: wx(),
    events: ['三面复盘会议'],
    today: TODAY, weekday: 3,
  });
  assert.equal(formal.occ, '正式');
  assert.ok(formal.reasons.some(r => r.includes('今天的日程里有「会议」，挑的是正式的。')));
  assert.ok(!JSON.stringify(formal).includes('三面复盘会议'));

  const wknd = recommend({
    items: WARDROBE,
    weather: wx(),
    events: [],
    today: '2026-11-21', weekday: 6,
  });
  assert.equal(wknd.occ, '休闲');
  assert.ok(wknd.reasons.some(r => r.includes('今天是周末，挑的是休闲的。')));
});

test('recommend：skipUntil 精确边界、近3天边界（2天避让/3天放行）、亮色惩罚生效、offset 轮换与空类/全跳过提示', () => {
  // skipUntil：等于今天恢复推荐，大于今天跳过；近3天穿过：2天前（11-16）避让、3天前（11-15）放行
  const testItems = [
    ITEM('o-2d', '甲外套', '外套', '中', '通勤', '#2c3e66', { worn: ['2026-11-16'] }), // 2 天前：避让
    ITEM('o-skip', '乙外套', '外套', '中', '通勤', '#2c3e66', { skipUntil: '2026-11-19' }), // > today：跳过
    ITEM('o-3d', '丙外套', '外套', '中', '通勤', '#2c3e66', { worn: ['2026-11-15'], skipUntil: TODAY }), // 3 天前 + skipUntil==today：放行
    ITEM('t1', '甲上衣', '上衣', '中', '通勤', '#e9e4da'),
    ITEM('b1', '甲裤子', '裤子', '中', '通勤', '#1c1c1e'),
    ITEM('s1', '甲鞋', '鞋', '中', '通勤', '#1c1c1e'),
  ];
  const rSkip = recommend({ items: testItems, weather: wx(), today: TODAY, weekday: 3 });
  assert.equal(rSkip.pick.outer, 'o-3d');
  // 只有 o-2d 和 o-3d 两个候选（o-skip 被过滤掉）
  assert.equal(rSkip.total, 2);

  // 亮色互斥真实生效：亮浅黄（L≈0.70）+ 深亮蓝（L≈0.40）亮度差 ΔL≈0.30≥0.2，若无 -3 惩罚本应凭明暗对比 +2 胜出
  const brightSet = [
    ITEM('t-bright', '亮黄上衣', '上衣', '中', '休闲', '#f7dc6f'),
    ITEM('t-gray', '中灰上衣', '上衣', '中', '休闲', '#7c7c7c'),
    ITEM('b-bright', '亮蓝裤子', '裤子', '中', '休闲', '#1a45b0'),
    ITEM('b-gray', '中灰裤子', '裤子', '中', '休闲', '#828282'),
    ITEM('s-plain', '黑鞋', '鞋', '中', '休闲', '#1c1c1e'),
  ];
  const rBright = recommend({ items: brightSet, weather: wx({ morning: 18, afternoon: 21, dayFeel: 21 }), today: TODAY, weekday: 6 });
  assert.ok(!(rBright.pick.top === 't-bright' && rBright.pick.bottom === 'b-bright'));
  // 两亮色组合因 -3 惩罚应垫底排在最后
  const rLast = recommend({ items: brightSet, weather: wx({ morning: 18, afternoon: 21, dayFeel: 21 }), today: TODAY, weekday: 6, offset: rBright.total - 1 });
  assert.equal(rLast.pick.top, 't-bright');
  assert.equal(rLast.pick.bottom, 'b-bright');

  // offset 翻套（p0、p1、p2 互不相同）与回到第 0 个
  const p0 = recommend({ items: WARDROBE, weather: wx(), today: TODAY, weekday: 3, offset: 0 });
  const p1 = recommend({ items: WARDROBE, weather: wx(), today: TODAY, weekday: 3, offset: 1 });
  const p2 = recommend({ items: WARDROBE, weather: wx(), today: TODAY, weekday: 3, offset: 2 });
  assert.notEqual(JSON.stringify(p0.pick), JSON.stringify(p1.pick));
  assert.notEqual(JSON.stringify(p1.pick), JSON.stringify(p2.pick));
  assert.notEqual(JSON.stringify(p0.pick), JSON.stringify(p2.pick));
  const wrapped = recommend({ items: WARDROBE, weather: wx(), today: TODAY, weekday: 3, offset: p0.total });
  assert.deepEqual(wrapped.pick, p0.pick);

  // 缺鞋 vs 鞋全标了别推荐
  const noShoes = recommend({ items: WARDROBE.filter(i => i.cat !== '鞋'), weather: wx(), today: TODAY, weekday: 3 });
  assert.equal(noShoes.pick.shoes, null);
  assert.ok(noShoes.reasons.some(r => r.includes('衣橱里还没有鞋')));

  const allShoesSkipped = recommend({
    items: WARDROBE.map(i => (i.cat === '鞋' ? { ...i, skipUntil: '2026-11-25' } : i)),
    weather: wx(), today: TODAY, weekday: 3,
  });
  assert.equal(allShoesSkipped.pick.shoes, null);
  assert.ok(allShoesSkipped.reasons.some(r => r.includes('鞋暂时都标了别推荐')));
  assert.ok(!allShoesSkipped.reasons.some(r => r.includes('衣橱里还没有鞋')));
});
