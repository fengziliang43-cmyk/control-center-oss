// 平移演示假数据里的日期，只改年月日，保留时刻、时区和其余文本。
export function shiftDates(text, days) {
  return text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, date => {
    const ms = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return date;
    return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
  });
}
