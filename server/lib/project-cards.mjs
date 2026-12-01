// 项目页（三期第 2 件）：项目卡 + 看板 → 每个项目一张卡要显示的几样。只读，不改项目卡和看板。
import { DOMAIN_BY_CARD } from './todo.mjs';

export const STATUS_HEADINGS = ['当前要记住', '当前状态', '现状', '目标与当前状态', '状态', '已知状态'];
export const NEXT_HEADINGS = ['下一步', '继续工作与边界', '下一步与边界', '候选下一步', '后续可选动作'];
export const TIER_ORDER = ['main', 'side', 'inbox', 'other', 'watch', 'frozen', 'backup'];
export const SECTION_TEXT = {
  main: '主线',
  side: '顺手',
  inbox: '收件箱',
  other: '看板',
  watch: '不用盯',
  frozen: '冻结',
  backup: '备选',
};

export function plain(text, max = 60) {
  const s = String(text ?? '')
    .replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
      const pipe = inner.indexOf('|');
      if (pipe !== -1) return inner.slice(pipe + 1).trim();
      const target = inner.split('#')[0].trim();
      return target.split('/').pop().trim();
    })
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : s;
}

function firstEntry(lines) {
  for (const line of lines) {
    const m = line.match(/^(?:[-*]|\d+\.) +(.*)$/);
    if (m) {
      const text = plain(m[1]);
      if (text) return text;
    }
  }
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('|')) continue;
    const text = plain(t.replace(/^(?:[-*]|\d+\.) +/, ''));
    if (text) return text;
  }
  return null;
}

export function parseCard(markdown) {
  const rawLines = String(markdown ?? '').split('\n').map(l => l.replace(/\r$/, ''));
  // 跳过开头的 YAML frontmatter（--- ... ---），避免无一级标题时把分隔符当正文
  let start = 0;
  if (rawLines[0]?.trim() === '---') {
    const end = rawLines.findIndex((l, i) => i > 0 && l.trim() === '---');
    if (end !== -1) start = end + 1;
  }
  const lines = rawLines.slice(start);
  const h1Idx = lines.findIndex(l => l.startsWith('# '));
  const title = h1Idx !== -1 ? (lines[h1Idx].slice(2).trim() || null) : null;

  const sections = [];
  let cur = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      cur = { heading: line.slice(3).trim(), lines: [] };
      sections.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    }
  }

  const statusSec = sections.find(s => STATUS_HEADINGS.some(h => s.heading.startsWith(h)));
  const nextSec = sections.find(s => NEXT_HEADINGS.some(h => s.heading.startsWith(h)));
  const afterH1 = h1Idx !== -1 ? lines.slice(h1Idx + 1) : lines;
  const doing = statusSec ? firstEntry(statusSec.lines) : firstEntry(afterH1);
  const cardNext = nextSec ? firstEntry(nextSec.lines) : null;
  return { title, doing, cardNext };
}

export const bjDay = ms => Math.floor((ms + 8 * 3600_000) / 86_400_000);

function cardDomain(rel) {
  if (Object.hasOwn(DOMAIN_BY_CARD, rel)) return DOMAIN_BY_CARD[rel];
  if (rel.endsWith('/README')) {
    const base = rel.slice(0, -'/README'.length);
    if (Object.hasOwn(DOMAIN_BY_CARD, base)) return DOMAIN_BY_CARD[base];
  }
  return rel.startsWith('research/') ? 'res' : 'other';
}

function tierRank(tier) {
  const idx = TIER_ORDER.indexOf(tier);
  return idx === -1 ? TIER_ORDER.length : idx;
}

function pickTodo(rel, bestByCard) {
  const exact = bestByCard.get(rel);
  if (!rel.endsWith('/README')) return exact ?? null;
  const folder = bestByCard.get(rel.slice(0, -'/README'.length));
  if (!exact) return folder ?? null;
  if (!folder) return exact;
  return tierRank(exact.tier) <= tierRank(folder.tier) ? exact : folder;
}

function trailingCards(item) {
  const out = [];
  const raw = typeof item?.raw === 'string' ? item.raw : '';
  const tail = raw.match(/(?:\s*(?:·\s*)?\[\[[^\]]+\]\])+\s*[。.]?\s*$/);
  if (tail) {
    const re = /\[\[([^\]]+)\]\]/g;
    let m;
    while ((m = re.exec(tail[0])) !== null) {
      const inner = m[1];
      const pipe = inner.indexOf('|');
      const head = (pipe !== -1 ? inner.slice(0, pipe) : inner).trim();
      const hash = head.indexOf('#');
      const target = (hash !== -1 ? head.slice(0, hash) : head).trim();
      if (target && !out.includes(target)) out.push(target);
    }
  }
  if (!out.length && item?.card) out.push(item.card);
  return out;
}

function resolveCardTarget(target, knownCards, folderPrefixes) {
  if (knownCards.has(target)) return target;
  for (const prefix of folderPrefixes) {
    if (target.startsWith(prefix + '/')) return prefix;
  }
  return target;
}

export function buildProjects({ cards, todoItems, now }) {
  const cardList = Array.isArray(cards) ? cards : [];
  const openItems = (Array.isArray(todoItems) ? todoItems : []).filter(t => t && t.checked !== true);

  const knownCards = new Set();
  const folderPrefixes = [];
  for (const c of cardList) {
    knownCards.add(c.rel);
    if (c.rel.endsWith('/README')) {
      const base = c.rel.slice(0, -'/README'.length);
      knownCards.add(base);
      folderPrefixes.push(base);
    }
  }

  const bestByCard = new Map();
  const missing = [];
  const seenMissing = new Set();
  for (const t of openItems) {
    for (const rawTarget of trailingCards(t)) {
      const target = resolveCardTarget(rawTarget, knownCards, folderPrefixes);
      const prev = bestByCard.get(target);
      if (!prev || tierRank(t.tier) < tierRank(prev.tier)) bestByCard.set(target, t);
      if (target.startsWith('projects/') && !knownCards.has(target)) {
        const short = target.slice('projects/'.length);
        if (!seenMissing.has(short)) {
          seenMissing.add(short);
          missing.push(short);
        }
      }
    }
  }

  const groups = { active: [], waiting: [], none: [] };
  let stale = 0;
  for (const c of cardList) {
    const todo = pickTodo(c.rel, bestByCard);
    const tier = todo?.tier ?? null;
    const group = !todo ? 'none' : ['main', 'side', 'inbox', 'other'].includes(tier) ? 'active' : 'waiting';
    const section = todo ? (SECTION_TEXT[tier] ?? '看板') : '没入口';
    const next = todo?.next ? todo.next : (c.cardNext || null);
    const nextFrom = todo?.next ? 'todo' : (c.cardNext ? 'card' : null);
    const daysIdle = Number.isFinite(c.mtimeMs) ? Math.max(0, bjDay(now) - bjDay(c.mtimeMs)) : 0;
    if (daysIdle > 14) stale++;
    groups[group].push({
      name: c.name,
      title: c.title || c.name,
      rel: c.rel,
      domain: cardDomain(c.rel),
      group,
      section,
      doing: c.doing ?? null,
      next,
      nextFrom,
      daysIdle,
    });
  }

  for (const list of Object.values(groups)) {
    list.sort((a, b) => a.daysIdle - b.daysIdle || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  return { total: cardList.length, groups, stale, missing };
}
