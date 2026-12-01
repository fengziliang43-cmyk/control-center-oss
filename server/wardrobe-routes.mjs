// 穿搭接口（三期第 6 件）：衣橱增删改、照片存读、穿过记录（只认 Mac 本机，照片只存 .local/wardrobe/）。
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readCalendar } from './apple.mjs';
import { config } from './config.mjs';
import { nowIn } from './lib/clock.mjs';
import { isLoopback } from './lib/net.mjs';
import { recommend } from './lib/outfit.mjs';
import { readJson, updateJson, writeJson } from './lib/store.mjs';
import { checkNewItem, checkPatch, isId, sortWardrobeItems } from './lib/wardrobe.mjs';
import { getWeather } from './weather-routes.mjs';

const ITEMS_FILE = () => path.join(config.wardrobeDir, 'items.json');
const IMG_DIR = () => path.join(config.wardrobeDir, 'img');
const TRASH_DIR = () => path.join(config.wardrobeDir, 'trash');

async function ensureDirs() {
  await mkdir(config.localDir, { recursive: true });
  for (const d of [config.wardrobeDir, IMG_DIR(), TRASH_DIR()]) {
    await mkdir(d, { recursive: true, mode: 0o700 });
    await chmod(d, 0o700);
  }
}

export function bjToday(date = new Date()) {
  const n = nowIn(config.timeZone, date);
  return `${n.year}-${String(n.month).padStart(2, '0')}-${String(n.day).padStart(2, '0')}`;
}

function addDaysIso(dateStr, days) {
  const dt = new Date(`${dateStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function handleWardrobe(req, res, p, { send, readBody }) {
  if (!p.startsWith('/api/wardrobe') && p !== '/api/outfit') return false;

  if (!isLoopback(req.socket?.remoteAddress)) {
    send(res, 403, { error: '只能在 Mac 上操作' });
    return true;
  }

  if (p === '/api/outfit') {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const rawOffset = Number(url.searchParams.get('offset'));
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 && rawOffset <= 99 ? rawOffset : 0;

    const wx = await getWeather();
    if (!wx.place) {
      send(res, 200, { place: null });
      return true;
    }
    if (!wx.weather) {
      send(res, 200, { place: wx.place, weather: null, error: wx.error || '读不到天气' });
      return true;
    }

    const [rawItems, cal] = await Promise.all([readJson(ITEMS_FILE(), []), readCalendar()]);
    const items = sortWardrobeItems(Array.isArray(rawItems) ? rawItems : []);
    const events = cal?.status === 'ok' && cal.calendar?.status === 'ok'
      ? cal.calendar.today.map(e => String(e.title ?? ''))
      : [];
    const today = bjToday();
    const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay() || 7;
    const rec = recommend({ items, weather: wx.weather, events, today, weekday, offset });

    const byId = new Map(items.map(it => [it.id, it]));
    const pickedItems = Object.values(rec.pick)
      .filter(Boolean)
      .map(id => byId.get(id))
      .filter(Boolean)
      .map(({ id, name, cat, warm, occ, waterproof }) => ({
        id, name, cat, warm, occ, waterproof: Boolean(waterproof),
      }));

    send(res, 200, {
      place: wx.place,
      weather: wx.weather,
      weatherAt: wx.weatherAt,
      ...(wx.error ? { weatherError: wx.error } : {}),
      wardrobeCount: items.length,
      outfit: rec,
      items: pickedItems,
    });
    return true;
  }

  if (p === '/api/wardrobe') {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const items = await readJson(ITEMS_FILE(), []);
    send(res, 200, { items: sortWardrobeItems(Array.isArray(items) ? items : []) });
    return true;
  }

  if (p === '/api/wardrobe/items') {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const body = await readBody(req, 2.5 * 1024 * 1024);
    let parsed;
    try {
      parsed = checkNewItem(body);
    } catch (err) {
      send(res, 400, { error: err.message });
      return true;
    }
    const id = randomUUID();
    await ensureDirs();
    const imgFile = path.join(IMG_DIR(), `${id}.jpg`);
    await writeFile(imgFile, parsed.bytes, { mode: 0o600 });
    await chmod(imgFile, 0o600);
    const item = {
      id,
      ...parsed.item,
      createdAt: new Date().toISOString(),
      skipUntil: null,
      worn: [],
    };
    await updateJson(ITEMS_FILE(), [], items => [item, ...(Array.isArray(items) ? items : [])], { mode: 0o600 });
    send(res, 201, { item });
    return true;
  }

  const patchOrDelete = p.match(/^\/api\/wardrobe\/items\/([^/]+)$/);
  if (patchOrDelete) {
    const id = patchOrDelete[1];
    if (!isId(id)) {
      send(res, 404, { error: '找不到这件衣服' });
      return true;
    }

    if (req.method === 'PATCH') {
      const body = await readBody(req);
      let patch;
      try {
        patch = checkPatch(body);
      } catch (err) {
        send(res, 400, { error: err.message });
        return true;
      }

      let updated = null;
      let bad = null;
      await ensureDirs();
      await updateJson(ITEMS_FILE(), [], items => {
        const list = Array.isArray(items) ? items : [];
        const idx = list.findIndex(x => x.id === id);
        if (idx === -1) return undefined;
        const cur = list[idx];
        const nextCat = patch.cat ?? cur.cat;
        const canWp = nextCat === '外套' || nextCat === '鞋';
        if (patch.waterproof === true && !canWp) {
          bad = '只有外套或鞋才能标防水';
          return undefined;
        }
        const { skipDays, ...rest } = patch;
        const next = {
          ...cur,
          ...rest,
          waterproof: !canWp ? false : ('waterproof' in rest ? rest.waterproof : cur.waterproof),
          ...(skipDays !== undefined ? { skipUntil: skipDays === 0 ? null : addDaysIso(bjToday(), skipDays) } : {}),
        };
        updated = next;
        const out = [...list];
        out[idx] = next;
        return out;
      }, { mode: 0o600 });

      if (bad) {
        send(res, 400, { error: bad });
        return true;
      }
      if (!updated) {
        send(res, 404, { error: '找不到这件衣服' });
        return true;
      }
      send(res, 200, { item: updated });
      return true;
    }

    if (req.method === 'DELETE') {
      await ensureDirs();
      const curList = await readJson(ITEMS_FILE(), []);
      const target = (Array.isArray(curList) ? curList : []).find(x => x.id === id);
      if (!target) {
        send(res, 404, { error: '找不到这件衣服' });
        return true;
      }
      // 先存回收站再从 items.json 移除，避免中途 I/O 失败丢失记录
      await writeJson(path.join(TRASH_DIR(), `${id}.json`), target, { mode: 0o600 });
      await rename(path.join(IMG_DIR(), `${id}.jpg`), path.join(TRASH_DIR(), `${id}.jpg`)).catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      await updateJson(ITEMS_FILE(), [], items => (Array.isArray(items) ? items : []).filter(x => x.id !== id), { mode: 0o600 });
      send(res, 200, { ok: true });
      return true;
    }

    send(res, 405, { error: 'method not allowed' });
    return true;
  }

  if (p === '/api/wardrobe/worn') {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const body = await readBody(req);
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    if (!keys || keys.length !== 1 || keys[0] !== 'ids'
      || !Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 5 || !body.ids.every(isId)) {
      send(res, 400, { error: 'ids 必须是 1–5 个有效编号' });
      return true;
    }
    const want = new Set(body.ids);
    const today = bjToday();
    await ensureDirs();
    await updateJson(ITEMS_FILE(), [], items => {
      const list = Array.isArray(items) ? items : [];
      return list.map(it => {
        if (!want.has(it.id)) return it;
        const prev = Array.isArray(it.worn) ? it.worn : [];
        const next = prev.includes(today) ? prev : [...prev, today];
        return { ...it, worn: next.slice(-30) };
      });
    }, { mode: 0o600 });
    send(res, 200, { ok: true });
    return true;
  }

  const imgMatch = p.match(/^\/api\/wardrobe\/img\/([^/]+)\.jpg$/);
  if (imgMatch) {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const id = imgMatch[1];
    if (!isId(id)) {
      send(res, 404, { error: 'not found' });
      return true;
    }
    let bytes;
    try {
      bytes = await readFile(path.join(IMG_DIR(), `${id}.jpg`));
    } catch (err) {
      if (err.code === 'ENOENT') {
        send(res, 404, { error: 'not found' });
        return true;
      }
      throw err;
    }
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(bytes);
    return true;
  }

  return false;
}
