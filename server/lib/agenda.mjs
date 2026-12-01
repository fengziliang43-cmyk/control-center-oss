const DAY = 24 * 60 * 60 * 1000;
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function cleanSentence(text) {
  const pairs = { '（': '）', '(': ')', '「': '」', '“': '”', '《': '》' };
  const stacks = Object.fromEntries(Object.keys(pairs).map(x => [x, []]));
  const remove = new Set();
  const chars = [...text.trim()];
  chars.forEach((char, i) => {
    if (pairs[char]) stacks[char].push(i);
    else {
      const open = Object.keys(pairs).find(x => pairs[x] === char);
      if (open && !stacks[open].length) remove.add(i);
      else if (open) stacks[open].pop();
    }
  });
  for (const stack of Object.values(stacks)) for (const i of stack) remove.add(i);
  // 句首的「下一步：」是看板的格式词，日程里不用再写一遍
  return chars.filter((_, i) => !remove.has(i)).join('').trim().replace(/^下一步[：:]\s*/, '');
}

export function agendaFrom(items, now, { days = 30, max = 40 } = {}) {
  const today = Date.UTC(now.year, now.month - 1, now.day);
  const result = [];
  items.forEach((item, order) => {
    if (item.checked || ['frozen', 'backup'].includes(item.tier)) return;
    const seen = new Set();
    // 顿号也切：「11-21 14:58 甲、11-25 22:00 乙」里每个日子只带自己那一小段
    for (const sentence of (item.body || '').split(/[。；;，,、\n]/)) {
      // 「已于 01-05 提交」是做过的事：年底时它会被当成明年的日子混进日程（和 todo.mjs 一样不算）
      if (/已于/.test(sentence)) continue;
      const dates = [...sentence.matchAll(/(?<![\w.\-])(\d{2})-(\d{2})(?![\d\-])/g)];
      const rangeEnds = new Set();
      for (const match of dates) {
        if (rangeEnds.has(match.index)) continue;
        // 日期贴着路径分隔符时，宁可不显示，也不把文件名当成日程。
        if (/[\/\\]/.test(sentence[match.index - 1] || '') || /[\/\\]/.test(sentence[match.index + 5] || '')) continue;
        const range = sentence.slice(match.index).match(/^\d{2}-\d{2}\s*[—–~]\s*(\d{2}-\d{2})(?![\d\-])/);
        if (range) rangeEnds.add(match.index + range[0].length - 5);
        const month = Number(match[1]), day = Number(match[2]);
        let year = now.year;
        if (Date.UTC(year, month - 1, day) < today) year++;
        const dateMs = Date.UTC(year, month - 1, day), date = new Date(dateMs);
        if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
        const inDays = (dateMs - today) / DAY;
        if (inDays < 1 || inDays > days || seen.has(dateMs)) continue;
        seen.add(dateMs);
        const text = cleanSentence(sentence);
        // 时刻取紧跟在这个日子后面的（到下一个日子为止），一句里有两个日子时不会串
        const next = dates.find(m => m.index > match.index);
        const tm = sentence.slice(match.index + 5, next ? next.index : undefined).match(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/);
        const chars = [...text];
        result.push({
          date: date.toISOString().slice(0, 10), md: match[0], weekday: WEEK[date.getUTCDay()], inDays,
          time: tm ? `${tm[1].padStart(2, '0')}:${tm[2]}` : null,
          until: range ? range[1] : null, key: item.key ?? item.title, title: item.title,
          text: chars.length > 60 ? `${chars.slice(0, 60).join('')}…` : text,
          tier: item.tier, watch: item.tier === 'watch', order,
        });
      }
    }
  });
  return result.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.order - b.order)
    .slice(0, Math.max(0, max)).map(({ order, ...entry }) => entry);
}
