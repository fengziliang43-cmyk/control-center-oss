// 白话解读要的「只含汇总数字」的 summary 从这里取。Apple 健康、日程、屏幕时间各模块接上后，调用 provideSummary 登记取数函数。
// 测试时 CC_SUMMARY_FIXTURE 指向一个 { 类别: summary } 的 JSON 文件，每次都重新读。
import { readFile } from 'node:fs/promises';

const providers = new Map();

export function provideSummary(kind, fn) {
  providers.set(kind, fn);
}

export async function getSummary(kind) {
  if (process.env.CC_SUMMARY_FIXTURE) {
    const all = JSON.parse(await readFile(process.env.CC_SUMMARY_FIXTURE, 'utf8'));
    return Object.hasOwn(all, kind) ? (all[kind] ?? null) : null;
  }
  const fn = providers.get(kind);
  if (!fn) return null;
  return (await fn()) ?? null;
}
