// 衣橱接口测试（端口 14880）：增删改查、权限 0700/0600、路径穿越拦截、worn 去重、Host 校验。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bjToday } from '../server/wardrobe-routes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 14880;
const WEATHER_PORT = 14879;
const base = `http://127.0.0.1:${PORT}`;
const weatherSample = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'weather-sample.json'), 'utf8'));
const dir = mkdtempSync(path.join(tmpdir(), 'cc-wardrobe-'));
const appleDir = path.join(dir, 'apple');
const jacketBytes = readFileSync(path.join(root, 'tests', 'fixtures', 'wardrobe', 'jacket-navy.jpg'));
const jacketUrl = `data:image/jpeg;base64,${jacketBytes.toString('base64')}`;
let server, weatherSrv, forecastHits = 0, lastForecastQuery = null, weatherDelayMs = 0;

before(async () => {
  mkdirSync(appleDir, { recursive: true });
  writeFileSync(path.join(dir, 'TODO.md'), '# 主线任务\n');
  weatherSrv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/v1/search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        results: Array.from({ length: 7 }, (_, i) => ({
          id: i + 1, name: `示例城市${i + 1}`, admin1: '示例省', country: '中国', latitude: 30 + i * 0.1, longitude: 120, elevation: 50,
        })),
      }));
      return;
    }
    if (u.pathname === '/v1/forecast') {
      forecastHits++;
      lastForecastQuery = u.searchParams.toString();
      if (weatherDelayMs > 0) await new Promise(r => setTimeout(r, weatherDelayMs));
      const payload = structuredClone(weatherSample);
      if (u.searchParams.get('latitude') === '40') {
        payload.daily.temperature_2m_max = [25];
        payload.daily.temperature_2m_min = [18];
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => {
    weatherSrv.once('error', reject);
    weatherSrv.listen(WEATHER_PORT, '127.0.0.1', resolve);
  });

  server = spawn(process.execPath, [path.join(root, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      CC_PORT: String(PORT),
      CC_FEISHU: '0',
      CC_AUTOLOOP: '0',
      CC_AUTO_SORT: '0',
      CC_LOCAL: path.join(dir, '.local'),
      CC_APPLE: appleDir,
      CC_VAULT: dir,
      CC_TODO: path.join(dir, 'TODO.md'),
      CC_DEEPSEEK_KEY: '',
      CC_WEATHER_BASE: `http://127.0.0.1:${WEATHER_PORT}`,
      CC_GEO_BASE: `http://127.0.0.1:${WEATHER_PORT}`,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/health`).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('wardrobe test server failed to start');
});

after(() => {
  server?.kill();
  weatherSrv?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('衣橱 CRUD、照片读取与权限、路径穿越拦截、worn 去重与 Host 校验', async () => {
  // 上传
  const createRes = await fetch(`${base}/api/wardrobe/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image: jacketUrl, cat: '外套', warm: '中', occ: '通勤', waterproof: false, color: '#2b3d68',
    }),
  });
  assert.equal(createRes.status, 201);
  const { item } = await createRes.json();
  assert.equal(item.name, '深蓝外套');

  // 列表里有它
  const listRes = await fetch(`${base}/api/wardrobe`).then(r => r.json());
  assert.equal(listRes.items.length, 1);
  assert.equal(listRes.items[0].id, item.id);

  // 图片字节一致 & header 对
  const imgRes = await fetch(`${base}/api/wardrobe/img/${item.id}.jpg`);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
  assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
  const gotBytes = Buffer.from(await imgRes.arrayBuffer());
  assert.equal(gotBytes.equals(jacketBytes), true);

  // 权限 0700 / 0600（含 trash 目录）
  const wDir = path.join(dir, '.local', 'wardrobe');
  assert.equal(statSync(wDir).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(wDir, 'img')).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(wDir, 'trash')).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(wDir, 'img', `${item.id}.jpg`)).mode & 0o777, 0o600);
  assert.equal(statSync(path.join(wDir, 'items.json')).mode & 0o777, 0o600);

  // 路径穿越（含命中 img .jpg 路由与畸形 % 编码）和坏 ID -> 404，不 500
  assert.equal((await fetch(`${base}/api/wardrobe/img/..%2F..%2Fitems.json`)).status, 404);
  assert.equal((await fetch(`${base}/api/wardrobe/img/..%2Ftrash%2F${item.id}.jpg`)).status, 404);
  assert.equal((await fetch(`${base}/api/wardrobe/img/%E0%A4%A.jpg`)).status, 404);
  assert.equal((await fetch(`${base}/api/wardrobe/items/%E0%A4%A`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } })).status, 404);
  assert.equal((await fetch(`${base}/api/wardrobe/img/abc.jpg`)).status, 404);

  // worn 同一天调两次只记 1 次
  for (let i = 0; i < 2; i++) {
    const wornRes = await fetch(`${base}/api/wardrobe/worn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [item.id] }),
    });
    assert.equal(wornRes.status, 200);
  }
  const afterWorn = await fetch(`${base}/api/wardrobe`).then(r => r.json());
  assert.equal(afterWorn.items[0].worn.length, 1);

  // PATCH 改标签 + skipDays: 3 精确等于北京时间今天 + 3 天
  const expectedSkipUntil = (() => {
    const dt = new Date(`${bjToday()}T00:00:00.000Z`);
    dt.setUTCDate(dt.getUTCDate() + 3);
    return dt.toISOString().slice(0, 10);
  })();
  const patchRes = await fetch(`${base}/api/wardrobe/items/${item.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '深蓝夹克', warm: '厚', skipDays: 3 }),
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()).item;
  assert.equal(patched.name, '深蓝夹克');
  assert.equal(patched.warm, '厚');
  assert.equal(patched.skipUntil, expectedSkipUntil);

  // 坏 Host -> 403
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/wardrobe', headers: { host: 'evil.example' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 403);

  // DELETE 挪进 trash/
  const delRes = await fetch(`${base}/api/wardrobe/items/${item.id}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(delRes.status, 200);
  assert.equal((await fetch(`${base}/api/wardrobe`).then(r => r.json())).items.length, 0);
  assert.equal(existsSync(path.join(wDir, 'img', `${item.id}.jpg`)), false);
  assert.equal(existsSync(path.join(wDir, 'trash', `${item.id}.jpg`)), true);
  assert.equal(existsSync(path.join(wDir, 'trash', `${item.id}.json`)), true);
});

test('天气搜城、保存经纬度、60 分钟缓存及日程标题脱敏推荐', async () => {
  // 没设城市 -> place: null
  const initOutfit = await fetch(`${base}/api/outfit`).then(r => r.json());
  assert.deepEqual(initOutfit, { place: null });
  assert.equal(forecastHits, 0);

  // 搜城多字段 -> 400
  const badSearch = await fetch(`${base}/api/weather/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: '示例', extra: 1 }),
  });
  assert.equal(badSearch.status, 400);

  // 正常搜城 -> 最多 5 个，只留指定字段
  const searchRes = await fetch(`${base}/api/weather/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: '示例' }),
  }).then(r => r.json());
  assert.equal(searchRes.results.length, 5);
  assert.deepEqual(Object.keys(searchRes.results[0]).sort(), ['admin1', 'country', 'latitude', 'longitude', 'name']);

  // 放几件衣服（外套、上衣、裤子、鞋）
  const addItem = body => fetch(`${base}/api/wardrobe/items`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  await addItem({ image: jacketUrl, name: '西装外套', cat: '外套', warm: '中', occ: '正式', waterproof: false, color: '#2c3e66' });
  await addItem({ image: jacketUrl, name: '浅蓝衬衫', cat: '上衣', warm: '中', occ: '正式', waterproof: false, color: '#9fb8d8' });
  await addItem({ image: jacketUrl, name: '黑西裤', cat: '裤子', warm: '中', occ: '正式', waterproof: false, color: '#1c1c1e' });
  await addItem({ image: jacketUrl, name: '防水皮鞋', cat: '鞋', warm: '中', occ: '正式', waterproof: true, color: '#1c1c1e' });

  // 放今天北京时间中午的假日程（固定落在今天，不会在 23:30–24:00 跨零点失效），测试只回「面试」不回原标题
  const todayStr = bjToday();
  const start = `${todayStr}T12:00:00+08:00`;
  const end = `${todayStr}T13:00:00+08:00`;
  writeFileSync(path.join(appleDir, 'calendar.json'), JSON.stringify({
    version: 1,
    generatedAt: new Date().toISOString(),
    calendar: {
      status: 'ok',
      events: [{ title: '秘密终面技术面试日程', allDay: false, start, end, color: '#1BADF8' }],
      days: [],
    },
    reminders: { status: 'ok', items: [], open: 0, doneToday: 0 },
  }));

  // 设城市 -> 读取 /api/outfit
  const putPlace = await fetch(`${base}/api/weather/place`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '示例城市', latitude: 30, longitude: 120 }),
  });
  assert.equal(putPlace.status, 200);
  assert.equal(statSync(path.join(dir, '.local', 'weather.json')).mode & 0o777, 0o600);

  const out1Res = await fetch(`${base}/api/outfit`);
  assert.equal(out1Res.status, 200);
  const out1Text = await out1Res.text();
  const out1 = JSON.parse(out1Text);
  assert.equal(out1.place.name, '示例城市');
  assert.equal(out1.wardrobeCount, 4);
  assert.equal(out1.outfit.occ, '正式');
  assert.ok(out1.outfit.reasons.some(r => r.includes('今天的日程里有「面试」')));
  assert.ok(!out1Text.includes('秘密终面技术面试日程'), '日程原题绝不能进接口回应');
  assert.equal(forecastHits, 1);

  // 核对发给 Open-Meteo 的查询串只有经纬度和固定参数，没有城市名或隐私
  const qs = new URLSearchParams(lastForecastQuery);
  assert.equal(qs.get('latitude'), '30');
  assert.equal(qs.get('longitude'), '120');
  assert.ok(!lastForecastQuery.includes('示例城市'));
  assert.deepEqual([...qs.keys()].sort(), ['daily', 'forecast_days', 'hourly', 'latitude', 'longitude', 'timezone']);

  // 再取一次走 60 分钟缓存，不再打预报接口
  await fetch(`${base}/api/outfit`);
  assert.equal(forecastHits, 1);

  // 切换城市时若有旧城市天气请求在飞行中，不污染新城市天气
  await fetch(`${base}/api/weather/place`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '慢城市', latitude: 31, longitude: 121 }),
  });
  weatherDelayMs = 200;
  const slowOld = fetch(`${base}/api/outfit`).then(r => r.json());
  await new Promise(r => setTimeout(r, 40));
  weatherDelayMs = 0;
  await fetch(`${base}/api/weather/place`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '新城市', latitude: 40, longitude: 116 }),
  });
  const freshNew = await fetch(`${base}/api/outfit`).then(r => r.json());
  await slowOld;
  assert.equal(freshNew.place.name, '新城市');
  assert.equal(freshNew.weather.max, 25);
  const afterSlow = await fetch(`${base}/api/outfit`).then(r => r.json());
  assert.equal(afterSlow.place.name, '新城市');
  assert.equal(afterSlow.weather.max, 25);
});
