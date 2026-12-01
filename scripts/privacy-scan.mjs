// 发版前扫一遍仓库的文本和文件路径，找个人信息和钥匙，命中时返回非零退出码。
// 仓库里只放通用规则（本机路径、各家钥匙的写法）。只和你自己有关的词（名字、地名、私人项目名）别写进这里——
// 这个文件本身也会公开。放在仓库外的私人词表里：CC_PRIVATE_PATTERNS 指的文件，或者默认的
// ~/.config/control-center-oss/private-patterns.txt。一行一条，写成 /正则/标志，或者直接写词（不分大小写）；# 开头的行是注释。
// 命中时只说「哪个文件第几行、哪一类」，不把命中的原文再打印一遍（免得进了 CI 日志又公开一次）。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GENERIC = [
  ['本机用户目录', /\/Users\/(?!demo\/)/],
  ['飞书群机器人地址', /open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[0-9a-z-]{8,}/i],
  ['API key', /\bsk-[A-Za-z0-9]{20,}/],
  ['飞书 App ID', /\bcli_[a-z0-9]{16}\b/],
  ['私钥', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
];

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function parsePrivate(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map((line, i) => {
    const m = line.match(/^\/(.+)\/([a-z]*)$/);
    return [`私人词表第 ${i + 1} 条`, m ? new RegExp(m[1], m[2]) : new RegExp(escape(line), 'i')];
  });
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const privateFile = process.env.CC_PRIVATE_PATTERNS || path.join(os.homedir(), '.config', 'control-center-oss', 'private-patterns.txt');
const skip = new Set(['.git', 'node_modules', '.local', 'dist']);
const assets = /\.(?:png|jpe?g|gif|webp|svg|ico|icns|avif|bmp|tiff?|woff2?|ttf|otf|eot)$/i;

export function scan(dir, patterns) {
  const hits = [];
  const walk = (rel = '') => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const relative = path.join(rel, entry.name);
      // 文件名、目录名先查（图片、字体也查名字），再决定要不要读内容
      for (const [label, re] of patterns) if (re.test(relative)) hits.push({ where: `${relative}（路径）`, label });
      if (entry.isDirectory()) { walk(relative); continue; }
      if (!entry.isFile() || assets.test(entry.name)) continue;
      const bytes = readFileSync(path.join(dir, relative));
      if (bytes.includes(0)) continue;
      bytes.toString('utf8').split(/\r?\n/).forEach((line, index) => {
        for (const [label, re] of patterns) if (re.test(line)) hits.push({ where: `${relative}:${index + 1}`, label });
      });
    }
  };
  walk();
  return hits;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = existsSync(privateFile);
  if (!found) console.log(`没找到私人词表（${privateFile.replace(os.homedir(), '~')}），这次只查了通用规则。`);
  const hits = scan(root, [...GENERIC, ...(found ? parsePrivate(readFileSync(privateFile, 'utf8')) : [])]);
  for (const h of hits) console.log(`${h.where}：命中「${h.label}」`);
  if (!hits.length) console.log('没有个人信息');
  process.exitCode = hits.length ? 1 : 0;
}
