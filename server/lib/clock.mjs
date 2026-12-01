// 按指定时区取「现在」：日期、时刻、星期。
export function nowIn(timeZone, date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(date).map(p => [p.type, p.value]),
  );
  return {
    iso: date.toISOString(),
    timeZone,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'long' }).format(date),
  };
}
