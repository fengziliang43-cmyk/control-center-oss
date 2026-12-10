// 身体页（2026-11-05）：把 Apple 健康的导出画成一屏小组件。数据是 /api/overview 里的 apple.health（server/lib/health.mjs 的 healthView）。
// 这里只拼字符串，不碰页面；切换页面、点击在 app.js。
// 图：每张一个指标一根轴；柱子圆头贴底、线 2px、末端点带一圈底色；历史淡、最新浓；数字用文字色，不用数据色；悬停看每天的数，点开有逐日列表。
// 医学参考值只引 server/lib/explain.mjs REFS 里有的依据；只做记录和对比，不做诊断。

const ic = paths => `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
// up / down：和平均比的时候怎么说；digits：平均值和差值保留几位小数
export const BODY_METRICS = [
  { key: 'restingHeartRate', name: '静息心率', unit: '次/分', hex: '#ff3b30', tc: '255 59 48', kind: 'line', up: '高', down: '低', digits: 0, foot: '成人安静时 60–100²', icon: ic('<path d="M8 13.5S2.5 10.2 2.5 6.2A3 3 0 0 1 8 4.6a3 3 0 0 1 5.5 1.6c0 4-5.5 7.3-5.5 7.3z"/>') },
  { key: 'hrv', name: '心率变异性', unit: '毫秒', hex: '#af52de', tc: '175 82 222', kind: 'line', up: '高', down: '低', digits: 0, foot: '个人差异大，看自己的趋势', icon: ic('<path d="M1.5 8.5h3l1.5-4 2.5 7 1.7-3h4.3"/>') },
  { key: 'activeEnergy', name: '活动能量', unit: '千卡', hex: '#ff9500', tc: '255 149 0', kind: 'bar', up: '多', down: '少', digits: 0, icon: ic('<path d="M8.5 1.5c.5 2.5 3.5 4 3.5 7.5a4 4 0 0 1-8 0c0-1.5.7-2.5 1.5-3.3.2 1.2.8 1.8 1.5 2 .2-2.2.2-4.2 1.5-6.2z"/>') },
  { key: 'standHours', name: '站立时长', unit: '小时', hex: '#34c759', tc: '52 199 89', kind: 'bar', up: '多', down: '少', digits: 1, icon: ic('<circle cx="8" cy="3" r="1.5"/><path d="M8 5v5M5 6.5h6M8 10l-2 4.5M8 10l2 4.5"/>') },
  { key: 'distance', name: '步行跑步距离', unit: '公里', hex: '#5856d6', tc: '88 86 214', kind: 'bar', up: '多', down: '少', digits: 1, icon: ic('<path d="M8 14s4.5-4.2 4.5-8A4.5 4.5 0 0 0 3.5 6c0 3.8 4.5 8 4.5 8z"/><circle cx="8" cy="6" r="1.5"/>') },
  { key: 'respiratoryRate', name: '睡眠呼吸率', unit: '次/分', hex: '#00c7be', tc: '0 199 190', kind: 'line', up: '高', down: '低', digits: 1, icon: ic('<path d="M2 6.5h7a2 2 0 1 0-2-2M2 9.5h10a2 2 0 1 1-2 2"/>') },
];
const STEPS = { key: 'steps', name: '步数', unit: '步', hex: '#ff375f', tc: '255 55 95', digits: 0 };
// 睡眠阶段的颜色：validate_palette 在白天和夜间底色上都通过；对比度不足 3:1 的那档靠图例、悬停提示和逐晚列表补足
const STAGES = [['deep', '深睡', '#4f46c8'], ['core', '核心', '#2f8fe8'], ['rem', '快速动眼', '#1da89d']];
const SLEEP_HEX = '#32ade6';

const num = (v, digits = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: digits }));
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;
const niceMax = v => {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
  return [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].map(k => k * p).find(c => c >= v) ?? 10 * p;
};

function barPath(x, top, w, base, r) {
  const rr = Math.min(r, (base - top) / 2, w / 2);
  return `M${x},${base}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + w - rr}Q${x + w},${top} ${x + w},${top + rr}V${base}Z`;
}

// 柱状趋势。axis 时左边带刻度、底下标首尾日期；不带时是小组件里的迷你图
function bars(series, { hex, W, H, label, tipOf, axis, line }) {
  const L = axis ? 44 : 0, B = axis ? 20 : 2, T = axis ? 10 : 6, R = line ? 32 : 0; // 参考线的字放在右边留白里，不压柱子
  const values = series.map(d => d.value).filter(v => v !== null);
  const max = niceMax(Math.max(...values, line?.value ?? 0, 1));
  const y = v => T + (H - T - B) * (1 - v / max), base = H - B;
  const n = series.length, slot = (W - L - R) / n, bw = Math.max(2, Math.min(24, slot - 2));
  const lastAt = series.map(d => d.value !== null).lastIndexOf(true);
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">`;
  if (axis) {
    for (const t of [0, max / 2, max]) {
      out += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="var(--track)"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" font-size="12" fill="currentColor" fill-opacity=".62">${num(t)}</text>`;
    }
  }
  series.forEach((d, i) => {
    const x = L + i * slot + (slot - bw) / 2, tip = tipOf(d);
    out += d.value === null || d.value === 0
      ? `<rect x="${x}" y="${base - 2}" width="${bw}" height="2" rx="1" fill="var(--track)"/>`
      : `<path d="${barPath(x, Math.min(y(d.value), base - 3), bw, base, 4)}" fill="${hex}" fill-opacity="${i === lastAt ? 1 : .42}"/>`;
    out += `<rect x="${L + i * slot}" y="0" width="${slot}" height="${H}" fill="transparent" data-tip="${tip}"/>`;
  });
  if (line) {
    out += `<line x1="${L}" x2="${W - R}" y1="${y(line.value)}" y2="${y(line.value)}" stroke="currentColor" stroke-opacity=".55"/><text x="${W - R + 5}" y="${y(line.value) + 4}" font-size="12" fill="currentColor" fill-opacity=".72">${line.label}</text>`;
  }
  if (axis) {
    out += `<text x="${L}" y="${H - 3}" font-size="12" fill="currentColor" fill-opacity=".62">${series[0].label}</text><text x="${W - R}" y="${H - 3}" text-anchor="end" font-size="12" fill="currentColor" fill-opacity=".62">${series.at(-1).label}</text>`;
  }
  return `${out}</svg>`;
}

// 折线趋势：体征看的是自己的变化，所以纵轴跟着数据走，不从 0 开始
function lineChart(series, { hex, W, H, label, tipOf }) {
  const values = series.map(d => d.value).filter(v => v !== null);
  const lo = Math.min(...values), hi = Math.max(...values), pad = Math.max((hi - lo) * .18, 1);
  const T = 8, B = 8, x = i => 6 + (W - 12) * (i / (series.length - 1 || 1));
  const y = v => T + (H - T - B) * (1 - (v - (lo - pad)) / (hi - lo + 2 * pad));
  const runs = [];
  series.forEach((d, i) => {
    if (d.value === null) return;
    const prev = i > 0 && series[i - 1].value !== null;
    if (prev) runs.at(-1).push([x(i), y(d.value)]);
    else runs.push([[x(i), y(d.value)]]);
  });
  const lastAt = series.map(d => d.value !== null).lastIndexOf(true);
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">`;
  for (const run of runs) {
    const d = run.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
    if (run.length > 1) out += `<path d="${d}L${run.at(-1)[0].toFixed(1)},${H}L${run[0][0].toFixed(1)},${H}Z" fill="${hex}" fill-opacity=".1"/>`;
    out += `<path d="${d}" fill="none" stroke="${hex}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const slot = W / series.length;
  series.forEach((d, i) => { out += `<rect x="${i * slot}" y="0" width="${slot}" height="${H}" fill="transparent" data-tip="${tipOf(d)}"/>`; });
  if (lastAt >= 0) out += `<circle cx="${x(lastAt)}" cy="${y(series[lastAt].value)}" r="4.5" fill="${hex}" stroke="var(--fill-strong)" stroke-width="2" pointer-events="none"/>`;
  return `${out}</svg>`;
}

// 最近 7 晚：有阶段就按深睡、核心、快速动眼叠起来，没有就一整根；7 小时那条线是成人建议¹
function sleepChart(h, { W, H, keyMD, hmText }) {
  const nights = h.sleep.nights, L = 28, B = 20, T = 10, R = 46;
  const hours = nights.map(n => (n.asleep ?? 0) / 60);
  const max = Math.max(9, Math.ceil(Math.max(...hours)));
  const y = v => T + (H - T - B) * (1 - v / max), base = H - B;
  const slot = (W - L - R) / nights.length, bw = Math.min(24, slot - 2);
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="最近 ${nights.length} 晚睡眠时长">`;
  for (const t of [0, 4, 8]) {
    out += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="var(--track)"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" font-size="12" fill="currentColor" fill-opacity=".62">${t}</text>`;
  }
  nights.forEach((n, i) => {
    const x = L + i * slot + (slot - bw) / 2;
    const known = n.deep + n.core + n.rem;
    const parts = n.asleep === null ? [] : known
      ? [...STAGES.map(([k, , hex]) => [n[k], hex]), [Math.max(0, n.asleep - known), SLEEP_HEX]].filter(([m]) => m > 0)
      : [[n.asleep, SLEEP_HEX]];
    let top = base;
    parts.forEach(([minutes, hex], j) => {
      const next = top - (minutes / 60) * (base - y(1));
      const last = j === parts.length - 1;
      out += last
        ? `<path d="${barPath(x, next, bw, top, 4)}" fill="${hex}"/>`
        : `<rect x="${x}" y="${next + 1}" width="${bw}" height="${Math.max(0, top - next - 1)}" fill="${hex}"/>`;
      top = next;
    });
    if (n.asleep === null) out += `<rect x="${x}" y="${base - 2}" width="${bw}" height="2" rx="1" fill="var(--track)"/>`;
    const tip = n.asleep === null ? `${keyMD(n.night)}早上 · 没有记录` : `${keyMD(n.night)}早上 · ${hmText(n.asleep)}${n.deep + n.rem ? `（深睡 ${hmText(n.deep)}，快速动眼 ${hmText(n.rem)}）` : ''}`;
    out += `<rect x="${L + i * slot}" y="0" width="${slot}" height="${H}" fill="transparent" data-tip="${tip}"/>`;
    out += `<text x="${L + i * slot + slot / 2}" y="${H - 3}" text-anchor="middle" font-size="12" fill="currentColor" fill-opacity=".62">${Number(n.night.slice(8, 10))}日</text>`;
  });
  out += `<line x1="${L}" x2="${W - R}" y1="${y(7)}" y2="${y(7)}" stroke="currentColor" stroke-opacity=".55"/><text x="${W - R + 5}" y="${y(7) + 4}" font-size="12" fill="currentColor" fill-opacity=".72">7 小时¹</text>`;
  return `${out}</svg>`;
}

function compare(m, value, avg) {
  if (value === null || avg === null || avg === undefined) return null;
  const diff = round(value - avg, m.digits), small = Math.abs(diff) <= Math.max(avg * .03, m.digits ? .1 : 1);
  return small ? '和 30 天平均差不多' : `比 30 天平均${diff > 0 ? m.up : m.down} ${num(Math.abs(diff), m.digits)} ${m.unit}`;
}

function metricW(m, h, t) {
  const stat = h[m.key];
  if (!stat) {
    if (!h.empty?.includes(m.name)) return ''; // 没导出这一项：不占地方
    return `<section class="w m glass tint" style="--tc:${m.tc};--ta:.08" data-act="health-setup" tabindex="0" role="button" aria-label="${m.name}，这次没读到，点开看怎么设置">
      <div class="hd">${m.icon}${m.name}</div><div class="ttl setup">这次没读到</div><p class="cap2">点开看怎么设置</p></section>`;
  }
  const series = h.trends[m.key];
  const lastKnown = [...series].reverse().find(d => d.value !== null) ?? null;
  const value = lastKnown?.value ?? null;
  const when = lastKnown ? (lastKnown.date === h.steps.week.at(-1).date ? t.yesterdayText(h) : t.keyMD(lastKnown.date)) : '';
  const tipOf = d => `${t.keyMD(d.date)} · ${d.value === null ? '没有记录' : `${num(d.value, m.digits)} ${m.unit}`}`;
  const chart = series.some(d => d.value !== null)
    ? (m.kind === 'line' ? lineChart : bars)(series, { hex: m.hex, W: 200, H: 104, label: `${m.name}最近 30 天`, tipOf })
    : '';
  const note = compare(m, value, stat.avg30) ?? (stat.counted30 < 7 ? '30 天里有 7 天以上的记录才算平均' : '');
  return `<section class="w m glass tint metric" style="--tc:${m.tc};--ta:.16" data-act="body-metric" data-key="${m.key}" tabindex="0" role="button" aria-label="${m.name}，点开看每天的数">
    <div class="hd">${m.icon}${m.name}<span class="rt">${t.esc(when)}</span></div>
    <div class="mrow"><div class="lft"><div class="vbig num">${num(value, m.digits)}<small> ${m.unit}</small></div><p class="cap2">${t.esc(note)}${m.foot ? `${note ? '<br>' : ''}${t.esc(m.foot)}` : ''}</p></div><div class="chart">${chart}</div></div>
  </section>`;
}

function sleepCard(h, t, size) {
  const s = h.sleep, last = s.nights.at(-1);
  if (!s.counted) {
    const unread = h.empty?.includes('睡眠');
    return `<section class="w bigcard glass tint" id="body-sleep" style="--tc:50 173 230;--ta:.14" data-act="health-setup" tabindex="0" role="button" aria-label="睡眠，还没有数据，点开看怎么设置">
      <div class="hd">${t.IC.sleep}睡眠</div>
      <div class="ttl setup">${unread ? '这次导出没读到睡眠' : '最近 7 晚没有睡眠记录'}</div>
      <p class="cap2">${unread ? '多半是快捷指令的设置：先看 iPhone「设置 → 隐私与安全性 → 健康 → 快捷指令」开了睡眠没有；开了就看快捷指令里查睡眠那一步，开头的蓝字不能是上一步的名字（点它选「清除」）。' : '戴着手表或开了「睡眠」才有记录。'}点开看设置步骤。</p>
      <p class="cap2">成人建议每晚 ≥7 小时¹</p></section>`;
  }
  const hero = last.asleep !== null ? `${Math.floor(last.asleep / 60)}<small> 时 </small>${last.asleep % 60}<small> 分</small>` : '—';
  const staged = s.nights.some(n => n.deep + n.core + n.rem > 0);
  return `<section class="w bigcard glass tint metric" id="body-sleep" style="--tc:50 173 230;--ta:.2" data-act="health-detail" tabindex="0" role="button" aria-label="睡眠，点开看每一晚">
    <div class="hd">${t.IC.sleep}睡眠<span class="rt">最近 7 晚（小时）</span></div>
    <div class="bodyrow"><div class="lft">
      <div class="vbig num">${hero}</div>
      <p class="cap2">${t.esc(t.sleepNote(h))}</p>
      <div class="kvs">
        <div><span>7 晚平均</span><b class="num">${s.avg === null ? '—' : t.esc(t.hmText(s.avg))}</b></div>
        <div><span>再往前 7 晚</span><b class="num">${s.prevAvg === null ? '—' : t.esc(t.hmText(s.prevAvg))}</b></div>
        ${s.avgDeep === null ? '' : `<div><span>平均深睡</span><b class="num">${t.esc(t.hmText(s.avgDeep))}</b></div>`}
        ${s.avgRem === null ? '' : `<div><span>平均快速动眼</span><b class="num">${t.esc(t.hmText(s.avgRem))}</b></div>`}
      </div>
      ${staged ? `<p class="keys">${STAGES.map(([, name, hex]) => `<span><i style="background:${hex}"></i>${name}</span>`).join('')}</p>` : ''}
    </div><div class="bigchart">${sleepChart(h, { W: size.W, H: size.H, keyMD: t.keyMD, hmText: t.hmText })}</div></div>
  </section>`;
}

function stepsCard(h, t, size) {
  const st = h.steps, day = t.yesterdayText(h);
  const series = h.trends.steps.map((d, i, all) => ({ ...d, label: i === all.length - 1 ? day : t.keyMD(d.date) }));
  const m = STEPS;
  const note = compare({ ...m, up: '多', down: '少' }, st.yesterday, st.avg30) ?? (st.yesterday === null ? `${day}没有步数记录` : '30 天里有 7 天以上的记录才算平均');
  const chart = series.some(d => d.value !== null)
    ? bars(series, {
      hex: m.hex, W: size.W, H: size.H, axis: true, label: '步数最近 30 天',
      tipOf: d => `${t.keyMD(d.date)} · ${d.value === null ? '没有记录' : `${num(d.value)} 步`}`,
      line: st.avg30 === null ? null : { value: st.avg30, label: '平均' },
    })
    : '';
  return `<section class="w bigcard glass tint metric" id="body-steps" style="--tc:${m.tc};--ta:.18" data-act="body-metric" data-key="steps" tabindex="0" role="button" aria-label="步数，点开看每天的数">
    <div class="hd">${t.IC.move}活动<span class="rt">最近 30 天（步）</span></div>
    <div class="bodyrow"><div class="lft">
      <div class="vbig num">${num(st.yesterday)}<small> 步</small></div>
      <p class="cap2">${t.esc(day)}。${t.esc(note)}</p>
      <div class="kvs">
        <div><span>30 天平均</span><b class="num">${num(st.avg30)} 步</b></div>
        <div><span>${h.anchor === t.todayKey() ? '今天' : t.esc(t.keyMD(h.anchor))}（到导出时）</span><b class="num">${num(st.today)} 步</b></div>
      </div>
    </div><div class="bigchart">${chart}</div></div>
  </section>`;
}

// 整页：标题、一句话状态、小组件、脚注。t 是 app.js 传进来的小工具；h 是 healthView 的结果，没数据时是 null
export function bodyPage(h, raw, t) {
  const title = '身体 <span>· Apple 健康</span>';
  const notes = '<p>¹ 成人每晚建议睡眠 7 小时或以上。依据：美国睡眠医学会（AASM）与睡眠研究学会（SRS）2015 年联合共识。</p><p>² 正常成人安静时心率 60–100 次/分。依据：《诊断学》第 9 版（人民卫生出版社）。</p><p>这里只做记录和对比，不做诊断。数据读自 iPhone 健康的导出，汇总只在这台 Mac 上算，交给 DeepSeek 的只有汇总数字。</p>';
  if (!h) {
    const [head, line] = raw?.status === 'bad' ? ['iPhone 导出的格式不对', raw.message] : raw?.status === 'error' ? ['读不到健康数据', raw.message] : ['还没收到 iPhone 的健康数据', '点开看怎么在 iPhone 上设置快捷指令'];
    return {
      title, notes, brief: head,
      board: `<section class="w bigcard glass tint" id="body-sleep" style="--tc:50 173 230;--ta:.14" data-act="health-setup" tabindex="0" role="button" aria-label="${t.esc(head)}，点开看怎么设置">
        <div class="hd">${t.IC.sleep}身体</div><div class="ttl setup">${t.esc(head)}</div><p class="cap2">${t.esc(line)}</p></section>`,
    };
  }
  const size = t.chartSize;
  const brief = [
    `iPhone ${t.ago(h.exportedAt)}导出${h.stale ? '，超过一天半没更新' : ''}`,
    h.empty?.length ? `这次没读到${h.empty.join('、')}` : '',
  ].filter(Boolean).join('；');
  const ready = t.explain && !/data-act="explain"/.test(t.explain);
  const warnCard = h.warning
    ? `<section class="w err glass" style="grid-row:auto;grid-column:1/-1" aria-label="健康导出提示"><div class="hd">最新健康导出未更新</div><p class="t">${t.esc(h.warning)}。下面继续展示已保存的历史数据。</p></section>`
    : '';
  const board = warnCard + sleepCard(h, t, size) + stepsCard(h, t, size)
    + BODY_METRICS.map(m => metricW(m, h, t)).join('')
    + (t.explain ? `<section class="w explainc glass${ready ? ' full' : ''}" id="body-explain">${t.explain}</section>` : '')
    + `<section class="w m glass clear" id="body-later"><div class="hd">以后接进来</div><div class="ttl setup">每日运动、饮食</div><p class="cap2">现在还没有数据来源，接上以后放这里。</p></section>`;
  return { title, brief: `${brief}。`, board, notes };
}

// 点开某个指标：逐日列表，新的在上面
export function metricSheet(key, h, t) {
  const m = key === 'steps' ? STEPS : BODY_METRICS.find(x => x.key === key);
  const series = h?.trends?.[key];
  if (!m || !series) return null;
  const rows = [...series].reverse().map(d => `<li${d.value === null ? ' class="dim"' : ''}><div class="li-h"><b>${t.esc(t.keyMD(d.date))} · 周${t.esc(t.keyWeek(d.date))}</b><span class="tag">${d.value === null ? '没有记录' : `${num(d.value, m.digits)} ${m.unit}`}</span></div></li>`).join('');
  return `<span class="st">身体 · ${m.name}</span><h3>最近 30 天</h3>
    <p class="why">iPhone ${t.esc(t.ago(h.exportedAt))}导出的。悬停在图上也能看每天的数。</p>
    <div class="row"><ul class="list">${rows}</ul></div>
    <p class="note">${m.key === 'restingHeartRate' ? '² 正常成人安静时心率 60–100 次/分（《诊断学》第 9 版）。' : ''}这里只做记录和对比，不做诊断。</p>`;
}
