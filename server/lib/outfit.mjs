// 穿搭推荐纯函数（三期第 6 件第二批）：按天气（体感/温差/下雨）、日程场合和近 3 天历史算今天穿什么。
import { WARMS } from './wardrobe.mjs';

const FORMAL_RE = /(面试|答辩|汇报|会议|开会|面谈|演讲|典礼)/;
const THICK_WORD = { 薄: '薄', 中: '中等厚', 厚: '厚' };
const TOP_WORD = { 薄: '短袖或薄上衣', 中: '长袖', 厚: '厚上衣' };

function dayDiff(a, b) {
  const ta = Date.parse(`${a}T00:00:00.000Z`);
  const tb = Date.parse(`${b}T00:00:00.000Z`);
  return Math.round((ta - tb) / 86_400_000);
}

function band(feel) {
  if (feel >= 26) return { top: '薄', outer: null };
  if (feel >= 20) return { top: '中', outer: null };
  if (feel >= 14) return { top: '中', outer: '薄' };
  if (feel >= 8) return { top: '中', outer: '中' };
  return { top: '厚', outer: '厚' };
}

function hsl(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

const isBright = hex => {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return false;
  const { s, l } = hsl(hex);
  return s >= 0.55 && l >= 0.35 && l <= 0.75;
};

function isRecent(item, today) {
  return Array.isArray(item.worn) && item.worn.some(d => {
    const diff = dayDiff(today, d);
    return diff >= 0 && diff < 3;
  });
}

function occScore(itemOcc, targetOcc) {
  if (itemOcc === targetOcc) return 3;
  if ((itemOcc === '通勤' && targetOcc === '正式') || (itemOcc === '正式' && targetOcc === '通勤')) return 1;
  return 0;
}

function warmScore(cat, itemWarm, needWarm, dayFeel) {
  if (cat === '外套' || cat === '上衣') {
    const diff = Math.abs(WARMS.indexOf(itemWarm) - WARMS.indexOf(needWarm));
    return diff === 0 ? 3 : diff === 1 ? 1 : 0;
  }
  return dayFeel < 8 && itemWarm === '厚' ? 1 : 0;
}

function filterByWarmth(pool, cat, needWarm) {
  if (cat !== '外套' && cat !== '上衣') return pool;
  const needIdx = WARMS.indexOf(needWarm);
  const exact = pool.filter(it => it.warm === needWarm);
  if (exact.length) return exact;
  const near = pool.filter(it => Math.abs(WARMS.indexOf(it.warm) - needIdx) === 1);
  if (near.length) return near;
  return pool;
}

function topCandidates(items, cat, { needWarm, dayFeel, targetOcc, rain, today }) {
  // skipUntil：这天起恢复推荐（今天 < skipUntil 时跳过，正好藏 N 天）
  let pool = items.filter(it => it.cat === cat && (!it.skipUntil || it.skipUntil <= today));
  // 外套与上衣先按厚薄过滤（精确厚薄优先，没有再放宽一档），场合只在同厚薄档内决胜负
  pool = filterByWarmth(pool, cat, needWarm);
  // 下雨且衣橱里有可用的防水鞋时，只在防水鞋里挑（点「换一套」也不会把防水鞋换掉）
  if (rain && cat === '鞋') {
    const wp = pool.filter(it => it.waterproof);
    if (wp.length) pool = wp;
  }
  return pool
    .map(it => {
      let score = warmScore(cat, it.warm, needWarm, dayFeel) + occScore(it.occ, targetOcc);
      if (!isRecent(it, today)) score += 2;
      if (rain) {
        if (cat === '鞋' && it.waterproof) score += 4;
        if (cat === '外套' && it.waterproof) score += 1;
      }
      return { item: it, score };
    })
    .sort((a, b) => b.score - a.score || String(a.item.name).localeCompare(String(b.item.name), 'zh-CN'))
    .slice(0, 3);
}

export function recommend({ items = [], weather, events = [], today, weekday = 1, offset = 0 }) {
  const diff = weather.afternoon - weather.morning;
  const needTop = band(weather.dayFeel).top;
  const outerFeel = diff >= 8 ? weather.morningFeel : weather.dayFeel;
  const needOuter = band(outerFeel).outer;

  let matchedWord = null;
  for (const title of events ?? []) {
    const m = FORMAL_RE.exec(String(title));
    if (m) {
      matchedWord = m[1];
      break;
    }
  }
  const occ = matchedWord ? '正式' : (weekday >= 1 && weekday <= 5 ? '通勤' : '休闲');
  const rain = weather.rainMax >= 50;

  const opts = { dayFeel: weather.dayFeel, targetOcc: occ, rain, today };
  const outerList = needOuter ? topCandidates(items, '外套', { ...opts, needWarm: needOuter }) : [];
  const topList = topCandidates(items, '上衣', { ...opts, needWarm: needTop });
  const bottomList = topCandidates(items, '裤子', { ...opts, needWarm: needTop });
  const shoesList = topCandidates(items, '鞋', { ...opts, needWarm: needTop });

  const slotLists = [
    needOuter ? (outerList.length ? outerList : [null]) : [null],
    topList.length ? topList : [null],
    bottomList.length ? bottomList : [null],
    shoesList.length ? shoesList : [null],
  ];

  const combos = [];
  for (const o of slotLists[0]) {
    for (const t of slotLists[1]) {
      for (const b of slotLists[2]) {
        for (const s of slotLists[3]) {
          const picked = [o, t, b, s].filter(Boolean);
          if (!picked.length) continue;
          let totalScore = picked.reduce((acc, c) => acc + c.score, 0);
          if (t && b) {
            const lt = hsl(t.item.color).l;
            const lb = hsl(b.item.color).l;
            if (Math.abs(lt - lb) >= 0.2) totalScore += 2;
          }
          const brightCount = picked.filter(c => isBright(c.item.color)).length;
          totalScore += brightCount <= 1 ? 1 : -3;
          const idKey = [o?.item.id ?? '', t?.item.id ?? '', b?.item.id ?? '', s?.item.id ?? ''].join(',');
          combos.push({ outer: o?.item ?? null, top: t?.item ?? null, bottom: b?.item ?? null, shoes: s?.item ?? null, totalScore, idKey });
        }
      }
    }
  }

  combos.sort((a, b) => b.totalScore - a.totalScore || a.idKey.localeCompare(b.idKey));
  const total = combos.length;
  const index = total ? ((offset % total) + total) % total : 0;
  const chosen = total ? combos[index] : { outer: null, top: null, bottom: null, shoes: null };

  const hasCat = cat => items.some(it => it.cat === cat);
  const hasWaterproofShoe = shoesList.some(c => c.item.waterproof);

  const reasons = [];
  if (needOuter && diff >= 8) {
    reasons.push(`早上 ${weather.morning}°、下午 ${weather.afternoon}°，差了 ${diff}°：按早上挑${THICK_WORD[needOuter]}的外套，里面穿${TOP_WORD[needTop]}，中午热了能脱。`);
  } else if (needOuter) {
    reasons.push(`今天体感 ${weather.dayFeel}° 左右：${TOP_WORD[needTop]}加${THICK_WORD[needOuter]}外套。`);
  } else {
    reasons.push(`今天体感 ${weather.dayFeel}° 左右，${weather.dayFeel >= 26 ? '穿短袖就够' : '一件长袖就够，不用外套'}。`);
  }
  if (rain) {
    reasons.push(`${weather.rainWhen || '白天'}有 ${weather.rainMax}% 的可能下雨：${hasWaterproofShoe ? '穿防水鞋，' : '衣橱里没有标了防水的鞋，'}记得带伞。`);
  }
  if (matchedWord) {
    reasons.push(`今天的日程里有「${matchedWord}」，挑的是正式的。`);
  } else {
    reasons.push(`今天${weekday >= 6 ? '是周末' : '是工作日'}，挑的是${occ}的。`);
  }
  if (needOuter && !outerList.length) reasons.push(hasCat('外套') ? '外套暂时都标了别推荐' : '衣橱里还没有外套');
  if (!topList.length) reasons.push(hasCat('上衣') ? '上衣暂时都标了别推荐' : '衣橱里还没有上衣');
  if (!bottomList.length) reasons.push(hasCat('裤子') ? '裤子暂时都标了别推荐' : '衣橱里还没有裤子');
  if (!shoesList.length) reasons.push(hasCat('鞋') ? '鞋暂时都标了别推荐' : '衣橱里还没有鞋');

  return {
    pick: {
      outer: chosen.outer?.id ?? null,
      top: chosen.top?.id ?? null,
      bottom: chosen.bottom?.id ?? null,
      shoes: chosen.shoes?.id ?? null,
    },
    reasons,
    need: { top: needTop, outer: needOuter },
    occ,
    rain,
    total,
    index,
  };
}
