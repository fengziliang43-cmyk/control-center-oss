import { esc, pad, toMin } from './shared.js';

const HM = '(?:[01]\\d|2[0-3]):[0-5]\\d';
const minuteOf = time => typeof time === 'string' && new RegExp(`^${HM}$`).test(time) ? toMin(time) : null;
const clockText = min => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const durationText = min => min >= 60 ? `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分` : ''}` : `${min} 分钟`;

export function spanOf(ev) {
  if (ev.allDay || typeof ev.time !== 'string') return null;
  const match = ev.time.match(new RegExp(`^(\\d{2}-\\d{2} )?(${HM})[–—-](次日 |\\d{2}-\\d{2} )?(${HM})$`));
  if (!match) return null;
  const start = match[1] ? 0 : toMin(match[2]);
  const end = match[3] ? 24 * 60 : toMin(match[4]);
  return end > start ? { start, end } : null;
}

export function dayPlan({ events = [], todos = [], nowMin, endMin = 23 * 60, todoMinutes = 60, minGap = 30 }) {
  const occupied = [];
  for (const ev of events) {
    const span = spanOf(ev);
    if (span) occupied.push({ kind: 'event', ...span, title: ev.title, past: span.end <= nowMin });
  }
  for (const todo of todos) {
    const start = minuteOf(todo.time);
    if (start === null) continue;
    const end = start + todoMinutes;
    occupied.push({ kind: 'todo', start, end, title: todo.title, past: end <= nowMin });
  }
  occupied.sort((a, b) => a.start - b.start);
  const gaps = [];
  let cursor = nowMin;
  const addGap = end => {
    if (end - cursor >= minGap) gaps.push({ kind: 'gap', start: cursor, end, title: '空档', past: false });
  };
  if (nowMin < endMin) {
    for (const block of occupied) {
      if (block.end <= cursor) continue;
      addGap(Math.min(block.start, endMin));
      cursor = Math.max(cursor, block.end);
      if (cursor >= endMin) break;
    }
    if (cursor < endMin) addGap(endMin);
  }
  const blocks = [...occupied, ...gaps, { kind: 'now', start: nowMin }]
    .sort((a, b) => a.start - b.start || (a.kind === 'now' ? -1 : b.kind === 'now' ? 1 : 0));
  return { blocks, freeMin: gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0), count: occupied.length };
}

export function dayLabel(entry) {
  return `${entry.inDays === 1 ? '明天' : entry.inDays === 2 ? '后天' : entry.md} ${entry.weekday}`;
}

export function planHtml(plan) {
  return `<div class="ag-day">${plan.blocks.map(block => {
    if (block.kind === 'now') return `<div class="ag-block ag-now"><span>${clockText(block.start)} 现在</span><i></i></div>`;
    const time = `${clockText(block.start)}–${clockText(block.end)}`;
    if (block.kind === 'gap') return `<div class="ag-block ag-gap"><time>${time}</time><span>空 <b>${durationText(block.end - block.start)}</b></span><span></span></div>`;
    return `<div class="ag-block ag-${block.kind}${block.past ? ' ag-past' : ''}"><time>${time}</time><b>${esc(block.title)}</b><span class="ag-src">${block.kind === 'todo' ? '待办' : '日历'}</span></div>`;
  }).join('')}</div>`;
}

export function upcomingHtml(agenda, { tomorrow = false } = {}) {
  return `<div class="ag-dates">${agenda.map(entry => `<div class="ag-date"><div class="ag-dd"><b>${esc(tomorrow ? entry.time || '全天' : `${entry.md} ${entry.weekday}`)}</b><span>${tomorrow ? '看板' : `${entry.inDays} 天后${entry.time ? ` · ${esc(entry.time)}` : ''}`}</span></div><div class="ag-what"><b>${esc(entry.title)}</b>${entry.watch ? '<span class="ag-watch">不用盯</span>' : ''}<p>${esc(entry.text)}${entry.until ? `（到 ${esc(entry.until)}）` : ''}</p></div></div>`).join('')}</div>`;
}

export function unscheduledHtml(entries) {
  return `<div class="ag-dates">${entries.map(e => `<button type="button" class="ag-date ag-date-btn" data-act="open" data-key="${esc(e.key)}"><div class="ag-dd"><b>${esc(e.overdue ? '过期' : '今天')}</b><span>看板</span></div><div class="ag-what"><b>${esc(e.title)}</b>${e.overdue ? '<span class="ag-watch ag-overdue">过期待核</span>' : ''}${e.text ? `<p>${esc(e.text)}</p>` : ''}</div></button>`).join('')}</div>`;
}
