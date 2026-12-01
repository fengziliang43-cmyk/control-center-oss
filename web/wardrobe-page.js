// 衣橱页（三期第 6 件，样稿 design-demos/wardrobe-v1.html）：只拼字符串，不直接发请求。
import { esc } from './shared.js';

export const CATS = ['外套', '上衣', '裤子', '鞋', '配饰'];
export const WARMS = ['薄', '中', '厚'];
export const OCCS = ['休闲', '通勤', '正式'];
export const PALETTE = [
  ['黑', '#1c1c1e'], ['白', '#f5f5f7'], ['灰', '#8e8e93'], ['深蓝', '#2c3e66'],
  ['浅蓝', '#9fb8d8'], ['蓝', '#2f6fdb'], ['红', '#d0312d'], ['粉', '#f2a7b8'],
  ['橙', '#f28c28'], ['黄', '#f2c94c'], ['绿', '#3a9d5d'], ['橄榄绿', '#7a8b5c'],
  ['卡其', '#c2ab7f'], ['棕', '#6b4a2b'], ['紫', '#7d5ba6'], ['米色', '#e9e4da'],
];

const rgb = hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const PALETTE_RGB = PALETTE.map(([n, h]) => [n, rgb(h)]);

export function colorName(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return '未知';
  const [r, g, b] = rgb(hex);
  let best = PALETTE_RGB[0][0], dist = Infinity;
  for (const [n, [pr, pg, pb]] of PALETTE_RGB) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < dist) { dist = d; best = n; }
  }
  return best;
}

const HANGER_IC = '<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.6V4.8a1.4 1.4 0 1 1 1.4-1.4"/><path d="M8 5.6 1.8 10.4c-.6.5-.3 1.6.6 1.6h11.2c.9 0 1.2-1.1.6-1.6z"/></svg>';
const RAIN_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17.5h10a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.6 1.5A3.3 3.3 0 0 0 7 17.5z"/><path d="M9 20.5l-1 1.8M13 20.5l-1 1.8M17 20.5l-1 1.8"/></svg>';
const SUN_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>';

function bjHM(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600_000).toISOString().slice(11, 16) : '';
}

function addCard(draft) {
  const queue = draft?.queue ?? [];
  const cur = queue[0] ?? null;
  const formState = cur ?? { image: null, color: '#8e8e93', cat: '上衣', warm: '中', occ: '休闲', waterproof: false, name: '' };
  const autoName = cur ? `${colorName(cur.color)}${formState.cat}` : '自动起名';
  const chip = (field, val, active) =>
    `<button type="button" class="chip${active ? ' on' : ''}" aria-pressed="${active}" data-act="wardrobe-tag" data-field="${field}" data-val="${esc(val)}"${!cur ? ' disabled' : ''}>${esc(val)}</button>`;
  const wpRow = (formState.cat === '外套' || formState.cat === '鞋')
    ? `<div><span>防水</span><button type="button" class="chip${formState.waterproof ? ' on' : ''}" aria-pressed="${Boolean(formState.waterproof)}" data-act="wardrobe-tag" data-field="waterproof"${!cur ? ' disabled' : ''}>防水</button></div>`
    : '';
  const colorRow = cur
    ? `<div><span>颜色</span><b class="swatch" style="background:${esc(formState.color)}"></b><small style="font-size:12px;color:var(--ink-2);margin-left:6px">自动取的：${esc(colorName(formState.color))}</small></div>`
    : `<div><span>颜色</span><small style="font-size:12px;color:var(--ink-2)">选照片后自动识别</small></div>`;
  const nameRow = cur
    ? `<div class="nm-row"><span>名字</span><input type="text" id="wardrobeNameInput" maxlength="20" placeholder="${esc(autoName)}" value="${esc(formState.name ?? '')}"></div>`
    : '';
  return `<section class="w add glass" aria-label="加衣服">
    <div class="hd">${HANGER_IC}加衣服<span class="rt">${queue.length > 1 ? `还有 ${queue.length} 张等着认` : '照片只存这台 Mac'}</span></div>
    <label class="drop" id="wardrobeDrop">把照片拖到这里，或点这里选图片（可以一次几张；会先缩小、去掉拍摄地点再存）<input type="file" id="wardrobeFileInput" accept="image/*" multiple hidden></label>
    <div class="new">
      <div class="gx">${cur?.image ? `<img src="${esc(cur.image)}" alt="待保存衣服预览">` : '<small style="font-size:11px;color:var(--ink-2)">待选照片</small>'}</div>
      <div class="rows">
        <div><span>类别</span>${CATS.map(c => chip('cat', c, formState.cat === c)).join('')}</div>
        <div><span>厚薄</span>${WARMS.map(w => chip('warm', w, formState.warm === w)).join('')}</div>
        <div><span>场合</span>${OCCS.map(o => chip('occ', o, formState.occ === o)).join('')}</div>
        ${wpRow}
        ${colorRow}
        ${nameRow}
      </div>
    </div>
    <div class="save"><button type="button" class="pill" data-act="wardrobe-skip"${!cur || draft?.saving ? ' disabled' : ''}>跳过</button><button type="button" class="pill blue" data-act="wardrobe-save"${!cur || draft?.saving ? ' disabled' : ''}>${draft?.saving ? '在存…' : '存进衣橱'}</button></div>
  </section>`;
}

function cityCard(searchState, canCancel) {
  const q = searchState?.query ?? '';
  const results = searchState?.results ?? [];
  const resHtml = results.length
    ? `<div class="city-results">${results.map((r, i) => `<button type="button" class="city-opt" data-act="weather-pick" data-idx="${i}"><b>${esc(r.name)}</b><span>${esc([r.admin1, r.country].filter(Boolean).join(' · '))}</span></button>`).join('')}</div>`
    : (searchState?.searched ? '<p class="cap2">没搜到匹配的地点，换个名字试试。</p>' : '');
  return `<section class="w rec glass tint" style="--tc:0 122 255;--ta:.1" aria-label="设置城市">
    <div class="hd">${HANGER_IC}今天的推荐<span class="rt">${canCancel ? '<button type="button" class="lnk sm" data-act="weather-cancel">取消</button>' : '设一下城市才能查天气'}</span></div>
    <p class="cap2">输入城市或区名，只把经纬度存在本机，用来从 Open-Meteo 查 1 天预报。</p>
    <div class="city-search"><input type="text" id="wardrobeCityInput" maxlength="20" placeholder="例如：北京、杭州、上海" value="${esc(q)}"><button type="button" class="pill blue" data-act="weather-search"${searchState?.searching ? ' disabled' : ''}>${searchState?.searching ? '在查…' : '查'}</button></div>
    ${searchState?.error ? `<p class="cap2" style="color:#d70015">${esc(searchState.error)}</p>` : ''}
    ${resHtml}
  </section>`;
}

function recCard(outfitRes, weatherSearch) {
  if (!outfitRes) {
    return `<section class="w rec glass tint" style="--tc:0 122 255;--ta:.1" aria-label="今天的推荐">
      <div class="hd">${HANGER_IC}今天的推荐</div>
      <div class="ttl setup">正在看天气和衣橱…</div>
    </section>`;
  }
  if (!outfitRes.place || weatherSearch?.changing) {
    return cityCard(weatherSearch, Boolean(outfitRes.place));
  }
  const w = outfitRes.weather;
  if (!w) {
    return `<section class="w rec glass tint" style="--tc:0 122 255;--ta:.1" aria-label="今天的推荐">
      <div class="hd">${HANGER_IC}今天的推荐<span class="rt">${esc(outfitRes.place.name)} · <button type="button" class="lnk sm" data-act="weather-change">换城市</button></span></div>
      <div class="ttl setup">${esc(outfitRes.error || '读不到天气')}</div>
      <p class="cap2">连不上 Open-Meteo，或者这台 Mac 刚醒，稍后再刷新看看。</p>
    </section>`;
  }

  const out = outfitRes.outfit;
  const byId = new Map((outfitRes.items ?? []).map(i => [i.id, i]));
  const slots = [
    out.need?.outer ? ['outer', '外套'] : null,
    ['top', '上衣'],
    ['bottom', '裤子'],
    ['shoes', '鞋'],
  ].filter(Boolean);
  const figs = slots.map(([k, catName]) => {
    const id = out.pick?.[k];
    const it = id ? byId.get(id) : null;
    if (!it) return `<figure><div class="gx"></div><figcaption style="color:var(--ink-2)">还没有${esc(catName)}</figcaption></figure>`;
    return `<figure><div class="gx"><img src="/api/wardrobe/img/${esc(it.id)}.jpg" alt="${esc(it.name)}"></div><figcaption>${esc(it.name)}</figcaption></figure>`;
  }).join('');

  const rainLine = w.rainMax >= 50 ? `${esc(w.rainWhen || '白天')} ${w.rainMax}% 会下雨 · ` : '';
  const hasPick = Object.values(out.pick ?? {}).some(Boolean);
  const rt = `${esc(outfitRes.place.name)} · ${bjHM(outfitRes.weatherAt)} 的天气 · <button type="button" class="lnk sm" data-act="weather-change">换城市</button>`;
  return `<section class="w rec glass tint" style="--tc:0 122 255;--ta:.1" aria-label="今天的推荐">
    <div class="hd">${HANGER_IC}今天的推荐<span class="rt">${rt}</span></div>
    <div class="wx">${w.rainMax >= 50 ? RAIN_IC : SUN_IC}<span class="num">${w.min}° / ${w.max}°</span><p>早上 ${w.morning}°，下午 ${w.afternoon}°，晚上 ${w.evening}°<br>${rainLine}${esc(w.windDir)} ${w.windLevel} 级${outfitRes.weatherError ? ' · 上次天气' : ''}</p><div class="acts"><button type="button" class="pill" data-act="outfit-next"${out.total > 1 ? '' : ' disabled'}>换一套</button><button type="button" class="pill blue" data-act="outfit-wear"${hasPick ? '' : ' disabled'}>穿了这套</button></div></div>
    <div class="fit${slots.length === 3 ? ' n3' : ''}">${figs}</div>
    <ul>${(out.reasons ?? []).map(r => `<li>${esc(r)}</li>`).join('')}</ul>
  </section>`;
}

function itemCard(item, today) {
  const skip = item.skipUntil && item.skipUntil > today;
  const lastWorn = Array.isArray(item.worn) && item.worn.length ? item.worn[item.worn.length - 1] : null;
  const wnText = skip ? '这几天别推荐' : lastWorn ? `${lastWorn.slice(5)} 穿过` : '还没穿过';
  const tags = `${item.warm} · ${item.occ}${item.waterproof ? ' · 防水' : ''}`;
  return `<section class="w s glass item${skip ? ' off' : ''}" data-act="wardrobe-item" data-id="${esc(item.id)}" tabindex="0" role="button" aria-label="${esc(item.name)}">
    <div class="gx big"><img src="/api/wardrobe/img/${esc(item.id)}.jpg" alt="${esc(item.name)}"></div>
    <b class="nm">${esc(item.name)}</b>
    <span class="tg">${esc(tags)}</span>
    <span class="wn">${esc(wnText)}</span>
  </section>`;
}

export function wardrobePage(items = [], draft = {}, tools = {}) {
  const today = tools.today ?? '0000-00-00';
  const list = Array.isArray(items) ? items : [];
  const counts = CATS.map(c => `${c} ${list.filter(i => i.cat === c).length}`).join(' · ');
  const skipN = list.filter(i => i.skipUntil && i.skipUntil > today).length;
  const brief = `${counts}${skipN ? `；${skipN} 件标了这几天别推荐` : ''}。把照片拖进来就能加。`;

  const topBoard = `<div class="board">${recCard(tools.outfit, tools.weatherSearch)}${addCard(draft)}</div>`;
  const catBoards = CATS.map(cat => {
    const group = list.filter(i => i.cat === cat);
    if (!group.length) return '';
    return `<div class="cat-h"><b>${esc(cat)}</b><small>${group.length} 件</small></div><div class="board items">${group.map(it => itemCard(it, today)).join('')}</div>`;
  }).join('');

  return {
    title: `衣橱 <span>· ${list.length} 件</span>`,
    brief,
    board: topBoard + (catBoards || '<p class="cap2" style="margin-top:16px">衣橱里还没有衣服，上面拖一张照片进来。</p>'),
    notes: '<p>天气来自 Open-Meteo，只发城市的经纬度，每小时最多查一次。照片只存这台 Mac，不进 Git、vault、对话和飞书；推荐按写死的规则算，不调模型。</p>',
  };
}

export function wardrobeItemSheet(item, draft, tools = {}) {
  const today = tools.today ?? '0000-00-00';
  const cur = draft ?? item;
  const skip = item.skipUntil && item.skipUntil > today;
  const chip = (field, val, active) =>
    `<button type="button" class="chip${active ? ' on' : ''}" aria-pressed="${active}" data-act="sheet-wardrobe-tag" data-field="${field}" data-val="${esc(val)}">${esc(val)}</button>`;
  const canWp = cur.cat === '外套' || cur.cat === '鞋';
  return `<span class="st">衣橱 · ${esc(item.cat)}</span>
    <h3>${esc(item.name)}</h3>
    <div class="row wardrobe-sheet-top">
      <div class="gx sheet-img"><img src="/api/wardrobe/img/${esc(item.id)}.jpg" alt="${esc(item.name)}"></div>
      <div class="wardrobe-sheet-meta">
        <label class="field-label">名字<input type="text" id="sheetItemName" maxlength="20" value="${esc(cur.name)}"></label>
        <p class="why">颜色：${esc(item.colorName)}（${esc(item.color)}）${item.worn?.length ? ` · 最近穿过 ${esc(item.worn.at(-1))}` : ''}</p>
      </div>
    </div>
    <div class="row add"><div class="rows">
      <div><span>类别</span>${CATS.map(c => chip('cat', c, cur.cat === c)).join('')}</div>
      <div><span>厚薄</span>${WARMS.map(w => chip('warm', w, cur.warm === w)).join('')}</div>
      <div><span>场合</span>${OCCS.map(o => chip('occ', o, cur.occ === o)).join('')}</div>
      ${canWp ? `<div><span>防水</span><button type="button" class="chip${cur.waterproof ? ' on' : ''}" aria-pressed="${Boolean(cur.waterproof)}" data-act="sheet-wardrobe-tag" data-field="waterproof">防水</button></div>` : ''}
    </div></div>
    <div class="row"><span class="k">这几天别推荐</span>
      <div class="actions" style="margin-top:6px">
        <button type="button" class="lnk" data-act="sheet-wardrobe-skip" data-days="3">别推荐 3 天</button>
        <button type="button" class="lnk" data-act="sheet-wardrobe-skip" data-days="7">别推荐 7 天</button>
        ${skip ? '<button type="button" class="lnk" data-act="sheet-wardrobe-skip" data-days="0">恢复推荐</button>' : ''}
      </div>
      ${skip ? `<p class="note">${esc(item.skipUntil)} 起恢复推荐</p>` : ''}
    </div>
    <div class="actions">
      <button type="button" class="btn" data-act="sheet-wardrobe-save" data-id="${esc(item.id)}">保存改动</button>
      <button type="button" class="btn danger" data-act="sheet-wardrobe-delete" data-id="${esc(item.id)}">删掉</button>
    </div>`;
}
