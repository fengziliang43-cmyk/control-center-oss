import { toMin } from './shared.js';

export function pickToday(items, limit = 5) {
  const rank = t => {
    if (t.status === 'today' || t.status === 'overdue') return 0;
    if (t.status === 'done') return 4;
    if (t.status === 'assist') return 3;
    if (t.tier === 'main') return 1;
    if (t.tier === 'side' && t.status === 'you') return 2;
    return 5;
  };
  const seen = new Set();
  return items.filter(t => {
    if (['frozen', 'backup', 'watch'].includes(t.tier) || rank(t) === 5) return false;
    const key = t.key ?? t;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => rank(a) - rank(b) || (rank(a) === 0
    ? (a.time ? toMin(a.time) : Infinity) - (b.time ? toMin(b.time) : Infinity) : 0))
    .slice(0, Math.max(0, limit));
}

export function todayHeadline(items, now, name = '') {
  const n = items.filter(t => t.status === 'today' || t.status === 'overdue').length;
  const h = now.hour;
  const greeting = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  return { title: n ? `今天有 ${n} 件要你动手` : `${greeting}${name ? `，${name}` : ''}`, brief: '' };
}

export function projectCounts(view) {
  const { active = [], waiting = [], none = [] } = view?.groups ?? {};
  const latest = [...active, ...waiting, ...none].sort((a, b) => (a.daysIdle ?? Infinity) - (b.daysIdle ?? Infinity))[0];
  return {
    active: active.length, waiting: waiting.length, none: none.length,
    total: active.length + waiting.length + none.length,
    latest: latest ? { name: latest.title || latest.name, line: latest.daysIdle === 0 ? '今天动过' : `${latest.daysIdle} 天前动过` } : null,
  };
}
