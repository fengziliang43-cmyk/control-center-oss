// 天气纯函数（三期第 6 件第二批）：把 Open-Meteo 的 1 天预报整成穿搭需要的气温、体感、降雨概率和风力。

const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function windBeaufort(kmh) {
  if (kmh < 1) return 0;
  if (kmh < 6) return 1;
  if (kmh < 12) return 2;
  if (kmh < 20) return 3;
  if (kmh < 29) return 4;
  if (kmh < 39) return 5;
  if (kmh < 50) return 6;
  if (kmh < 62) return 7;
  return 8;
}

function compassDir(deg) {
  const norm = ((deg % 360) + 360) % 360;
  return `${DIRS[Math.floor((norm + 22.5) / 45) % 8]}风`;
}

export function weatherView(raw) {
  const fail = () => { throw new Error('bad weather'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail();
  const daily = raw.daily, hourly = raw.hourly;
  if (!daily || !hourly) fail();
  if (!Array.isArray(daily.time) || !daily.time.length || typeof daily.time[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(daily.time[0])) fail();
  const date = daily.time[0];
  if (!Array.isArray(daily.temperature_2m_min) || !Array.isArray(daily.temperature_2m_max)) fail();
  const dMin = daily.temperature_2m_min[0], dMax = daily.temperature_2m_max[0];
  if (!Number.isFinite(dMin) || !Number.isFinite(dMax)) fail();

  const hKeys = ['time', 'temperature_2m', 'apparent_temperature', 'precipitation_probability', 'wind_speed_10m', 'wind_direction_10m'];
  if (!Array.isArray(hourly.time) || hourly.time.length < 24) fail();
  const n = hourly.time.length;
  for (const k of hKeys) {
    if (!Array.isArray(hourly[k]) || hourly[k].length !== n) fail();
    if (k !== 'time' && !hourly[k].every(Number.isFinite)) fail();
  }

  const byHour = new Map();
  for (let i = 0; i < n; i++) {
    const ts = hourly.time[i];
    if (typeof ts !== 'string' || !ts.startsWith(`${date}T`)) continue;
    const h = Number(ts.slice(11, 13));
    if (Number.isInteger(h)) byHour.set(h, i);
  }
  const idx = h => {
    const i = byHour.get(h);
    if (i === undefined) fail();
    return i;
  };

  const morning = Math.round(hourly.temperature_2m[idx(8)]);
  const afternoon = Math.round(hourly.temperature_2m[idx(15)]);
  const evening = Math.round(hourly.temperature_2m[idx(21)]);
  const morningFeel = Math.round(hourly.apparent_temperature[idx(8)]);

  let daySum = 0, dayCount = 0;
  for (let h = 9; h <= 18; h++) {
    daySum += hourly.apparent_temperature[idx(h)];
    dayCount++;
  }
  const dayFeel = Math.round(daySum / dayCount);

  let rainMax = 0;
  let rainWhen = null;
  let maxWind = -Infinity;
  let maxWindDeg = 0;
  for (let h = 7; h <= 22; h++) {
    const i = idx(h);
    const p = hourly.precipitation_probability[i];
    if (p > rainMax) rainMax = p;
    if (rainWhen === null && p >= 50) {
      rainWhen = h <= 11 ? '上午' : h <= 17 ? '下午' : '晚上';
    }
    const ws = hourly.wind_speed_10m[i];
    if (ws > maxWind) {
      maxWind = ws;
      maxWindDeg = hourly.wind_direction_10m[i];
    }
  }

  return {
    date,
    min: Math.round(dMin),
    max: Math.round(dMax),
    morning,
    afternoon,
    evening,
    dayFeel,
    morningFeel,
    rainMax: Math.round(rainMax),
    rainWhen,
    windLevel: windBeaufort(maxWind),
    windDir: compassDir(maxWindDeg),
  };
}
