// 城市和天气接口（三期第 6 件第二批）：只认 Mac 本机；搜城市名后只把经纬度存进 .local/weather.json 并去 Open-Meteo 查天气，60 分钟缓存。
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { isLoopback } from './lib/net.mjs';
import { readJson, writeJson } from './lib/store.mjs';
import { weatherView } from './lib/weather.mjs';

const PLACE_FILE = () => path.join(config.localDir, 'weather.json');
const TTL = 60 * 60_000;
const RETRY_TTL = 30_000;
const MAX_BYTES = 512 * 1024;

let cache = null; // { key, at, ok, body }
let lastGood = null; // { key, weather, at }
let inflight = null; // { key, promise }
let gen = 0; // 切换城市时递增，防止飞行中的旧城市请求覆盖新城市结果

async function fetchJsonRetry(url) {
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error('too large');
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function getWeather() {
  const place = await readJson(PLACE_FILE(), null).catch(() => null);
  if (!place || typeof place.name !== 'string' || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) {
    return { place: null };
  }
  const key = `${config.weatherBase}|${place.latitude},${place.longitude}`;
  const age = cache && cache.key === key ? Date.now() - cache.at : Infinity;
  if (age < (cache?.ok ? TTL : RETRY_TTL)) return cache.body;

  if (inflight && inflight.key === key) return inflight.promise;
  const myGen = gen;
  const promise = (async () => {
    const at = new Date().toISOString();
    const url = `${config.weatherBase}/v1/forecast?latitude=${encodeURIComponent(place.latitude)}&longitude=${encodeURIComponent(place.longitude)}&hourly=temperature_2m,apparent_temperature,precipitation_probability,wind_speed_10m,wind_direction_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
    try {
      const weather = weatherView(await fetchJsonRetry(url));
      const body = { place: { name: place.name }, weather, weatherAt: at };
      if (myGen === gen) {
        lastGood = { key, weather, at };
        cache = { key, at: Date.now(), ok: true, body };
      }
      return body;
    } catch (err) {
      console.error('读天气出错', err.code || err.name || 'Error');
      const fallback = lastGood && lastGood.key === key ? lastGood : null;
      const body = {
        place: { name: place.name },
        weather: fallback?.weather ?? null,
        weatherAt: fallback?.at ?? null,
        error: '读不到天气',
      };
      if (myGen === gen) cache = { key, at: Date.now(), ok: false, body };
      return body;
    } finally {
      if (inflight?.promise === promise) inflight = null;
    }
  })();
  inflight = { key, promise };
  return promise;
}

export async function handleWeather(req, res, p, { send, readBody }) {
  if (!p.startsWith('/api/weather/')) return false;

  if (!isLoopback(req.socket?.remoteAddress)) {
    send(res, 403, { error: '只能在 Mac 上操作' });
    return true;
  }

  if (p === '/api/weather/search') {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const body = await readBody(req, 1024);
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    const q = typeof body?.q === 'string' ? body.q.trim() : '';
    if (!keys || keys.length !== 1 || keys[0] !== 'q' || !q || q.length > 20) {
      send(res, 400, { error: '请输入 1–20 个字的城市名' });
      return true;
    }
    try {
      const url = `${config.geoBase}/v1/search?name=${encodeURIComponent(q)}&count=5&language=zh&format=json`;
      const data = await fetchJsonRetry(url);
      const results = (Array.isArray(data?.results) ? data.results : []).slice(0, 5).map(r => ({
        name: String(r.name ?? ''),
        admin1: r.admin1 ? String(r.admin1) : null,
        country: r.country ? String(r.country) : null,
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
      })).filter(r => r.name && Number.isFinite(r.latitude) && Number.isFinite(r.longitude));
      send(res, 200, { results });
    } catch {
      send(res, 502, { error: '查不到城市，稍后再试' });
    }
    return true;
  }

  if (p === '/api/weather/place') {
    if (req.method !== 'PUT') {
      send(res, 405, { error: 'method not allowed' });
      return true;
    }
    const body = await readBody(req, 1024);
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    const allowed = new Set(['name', 'latitude', 'longitude']);
    const name = typeof body?.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    if (!keys || keys.length !== 3 || !keys.every(k => allowed.has(k))
      || !name || name.length > 30
      || !Number.isFinite(body.latitude) || body.latitude < -90 || body.latitude > 90
      || !Number.isFinite(body.longitude) || body.longitude < -180 || body.longitude > 180) {
      send(res, 400, { error: '城市名称或经纬度格式不对' });
      return true;
    }
    await mkdir(config.localDir, { recursive: true });
    await writeJson(PLACE_FILE(), { name, latitude: body.latitude, longitude: body.longitude }, { mode: 0o600 });
    gen += 1;
    cache = null;
    lastGood = null;
    inflight = null;
    send(res, 200, { ok: true });
    return true;
  }

  return false;
}
