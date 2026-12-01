// 自动化总图（三期第 5 件）：引擎的 /v1/state + 本机页已经算好的几样 → 每周整理每一步的状态。只读，不转卡片正文。
import { bjShort, clean, scheduleStats } from './schedule.mjs';

const DAY = 86_400_000;
const RULE_WEEKLY = '每周整理';

const newest = runs => [...runs].sort((a, b) => b.id - a.id);
const cut = (s, max) => {
  const t = clean(s, max * 2);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const firstLine = s => String(s ?? '').split(/\r?\n/)[0].trim();
const safeShort = (iso, now) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? bjShort(ms, now) : null;
};

// 只认周日定时触发的每周整理轮次：排除用户点卡片后由 card.answered 再起的执行轮次
function isWeeklyTickRun(run) {
  if (run?.rule !== RULE_WEEKLY) return false;
  const evs = Array.isArray(run.events) ? run.events : [];
  if (evs.some(e => e?.type === 'schedule.tick')) return true;
  if (evs.length > 0) return false;
  return true;
}

// 只认需要用户点的 ask 卡片：排除 weekly-tidy 发出即关闭的周报/处理结果通知卡（kind === 'fyi' / 'notice'）
const isAskCard = card => Boolean(card && (!card.kind || card.kind === 'ask'));

function lineNext(state, name, now) {
  const iso = (state?.lines ?? []).find(l => l?.name === name)?.next;
  return safeShort(iso, now);
}

function weeklyLane({ state, runs, recentCards, openCards, dayStats, schedules, since, coverFrom, now }) {
  const weeklyTickRuns = (runs ?? []).filter(isWeeklyTickRun);
  const w = newest(weeklyTickRuns)[0] ?? null;
  const askOpen = openCards.filter(isAskCard);
  const o = askOpen[0] ?? null;
  const c = [...(recentCards ?? [])]
    .filter(card => card?.rule === RULE_WEEKLY && isAskCard(card))
    .map(card => ({ card, ts: Date.parse(card.decidedAt ?? card.closedAt) }))
    .filter(x => Number.isFinite(x.ts) && x.ts >= now - 8 * DAY && x.ts <= now + 60_000)
    .sort((a, b) => b.ts - a.ts)[0]?.card ?? null;
  const next = lineNext(state, RULE_WEEKLY, now);

  const wAt = w ? safeShort(w.createdAt, now) : null;
  const step1 = w
    ? { label: '到点', who: '定时', state: 'ok', text: wAt ? `${wAt} 跑了` : '跑过了', wait: false }
    : { label: '到点', who: '定时', state: 'off', text: '还没跑过', wait: false };

  let step2;
  if (!w) step2 = { label: '出建议', who: 'agy', state: 'off', text: '—', wait: false };
  else if ((w.state === 'queued' && (w.attempts ?? 0) === 0) || w.state === 'claimed' || w.state === 'unknown') {
    step2 = { label: '出建议', who: 'agy', state: 'run', text: '正在出建议', wait: false };
  } else if (w.state === 'cancelled' || (w.state === 'queued' && (w.attempts ?? 0) > 0)) {
    const why = cut(firstLine(w.error) || '原因没有记录', 20);
    step2 = { label: '出建议', who: 'agy', state: 'bad', text: cut(`没跑成：${why}`, 24), wait: false };
  } else {
    const sum = firstLine(w.summary).replace(/^(做完了|没事可做)：/, '');
    step2 = { label: '出建议', who: 'agy', state: 'ok', text: cut(sum || '做完了', 20), wait: false };
  }

  let step3;
  if (o) {
    const oAt = safeShort(o.createdAt, now);
    step3 = { label: '飞书卡片', who: '你点「同意 / 不改」', state: 'off', text: oAt ? `${oAt} 发了` : '已发出', wait: true };
  } else if (c) {
    const cAt = safeShort(c.decidedAt ?? c.closedAt, now);
    step3 = { label: '飞书卡片', who: '你点「同意 / 不改」', state: 'ok', text: cAt ? `${cAt} 你回过了` : '你回过了', wait: false };
  } else {
    step3 = { label: '飞书卡片', who: '你点「同意 / 不改」', state: 'off', text: '—', wait: false };
  }

  let step4;
  if (o) step4 = { label: '写 vault', who: '脚本', state: 'off', text: '等你点了再写', wait: false };
  else if (c && c.choice !== null && c.choice !== undefined) step4 = { label: '写 vault', who: '脚本', state: 'ok', text: '照你点的办了', wait: false };
  else step4 = { label: '写 vault', who: '脚本', state: 'off', text: '—', wait: false };

  const foot = [];
  if (!w) {
    foot.push({ text: next ? `还没跑过；第一次是 ${next}` : '还没跑过', warn: false });
  } else {
    const weekStats = scheduleStats({ schedules, runs: weeklyTickRuns, from: now - 8 * DAY, to: now, since, coverFrom, now });
    const ws = weekStats.find(s => s.rule === RULE_WEEKLY);
    if (ws) {
      if (!ws.missed && !ws.late) {
        foot.push({ text: '近 8 天按时跑了', warn: false });
      } else {
        if (ws.missed > 0) foot.push({ text: `没跑 ${ws.missed} 次`, warn: true });
        if (ws.late > 0) foot.push({ text: `晚跑 ${ws.late} 次`, warn: false, bold: true });
      }
    }
  }
  if (o) {
    const oMs = Date.parse(o.createdAt);
    if (Number.isFinite(oMs)) {
      const mins = Math.max(0, Math.round((now - oMs) / 60_000));
      foot.push({ text: `卡片发出 ${mins} 分钟`, warn: false, br: foot.length > 0 });
    }
    foot.push({ text: '等你回答', warn: false, bold: true });
  }

  const dayStat = dayStats.find(s => s.rule === RULE_WEEKLY);
  return {
    id: 'weekly',
    name: '每周整理',
    when: '周日 20:00',
    next,
    steps: [step1, step2, step3, step4],
    foot,
    waiting: askOpen.length,
    missed: dayStat?.missed ?? 0,
  };
}

export function buildFlows({ state, runs = [], schedules = [], since = null, coverFrom = null, now }) {
  const open = (Array.isArray(state?.cards) ? state.cards : []).filter(c => c && (!c.state || c.state === 'open'));
  const weeklyCards = open.filter(c => c.rule === RULE_WEEKLY);

  const dayStats = scheduleStats({ schedules, runs, from: now - DAY, to: now, since, coverFrom, now });

  return [
    weeklyLane({ state, runs, recentCards: state?.recentCards, openCards: weeklyCards, dayStats, schedules, since, coverFrom, now }),
  ];
}
