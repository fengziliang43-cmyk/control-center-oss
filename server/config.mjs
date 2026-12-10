// 本机配置：路径、称呼和时区都能用环境变量改。
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readDeepseekKey() {
  if (Object.hasOwn(process.env, 'CC_DEEPSEEK_KEY')) {
    return Promise.resolve(String(process.env.CC_DEEPSEEK_KEY).trim());
  }
  return new Promise(resolve => {
    execFile('/usr/bin/security', ['find-generic-password', '-s', 'control-center-deepseek', '-w'], { timeout: 3000 }, (err, out) => {
      resolve(err ? '' : String(out || '').trim());
    });
  });
}

// 飞书机器人：钥匙串里服务名 control-center-feishu，「账户」是 App ID，密码是 App Secret。
// 测试时设了 CC_FEISHU_APP_ID 或 CC_FEISHU_APP_SECRET（哪怕空串）就只用环境变量，不碰钥匙串
export function readFeishuCreds() {
  if (Object.hasOwn(process.env, 'CC_FEISHU_APP_ID') || Object.hasOwn(process.env, 'CC_FEISHU_APP_SECRET')) {
    const appId = String(process.env.CC_FEISHU_APP_ID || '').trim(), appSecret = String(process.env.CC_FEISHU_APP_SECRET || '').trim();
    return Promise.resolve(appId && appSecret ? { appId, appSecret, fromEnv: true } : null);
  }
  const security = args => new Promise(resolve => {
    execFile('/usr/bin/security', ['find-generic-password', '-s', 'control-center-feishu', ...args], { timeout: 3000 }, (err, out) => {
      resolve(err ? '' : String(out || ''));
    });
  });
  return security([]).then(async info => {
    const appId = /"acct"<blob>="([^"]+)"/.exec(info)?.[1];
    const appSecret = appId ? (await security(['-w'])).trim() : '';
    return appId && appSecret ? { appId, appSecret, fromEnv: false } : null;
  });
}

const expandHome = value => value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;
const todoPath = expandHome(process.env.CC_TODO || '~/Documents/TODO.md');
const localDir = path.resolve(expandHome(process.env.CC_LOCAL || path.join(root, '.local')));
const localIsDefault = path.resolve(localDir) === path.join(root, '.local');

export const config = {
  root,
  host: process.env.CC_HOST || '127.0.0.1',
  port: Number(process.env.CC_PORT || 4800),
  // vault 里的行动看板
  todoPath,
  vaultDir: expandHome(process.env.CC_VAULT || path.dirname(todoPath)),
  // 真实数据和缓存，不进 Git
  localDir,
  wardrobeDir: path.join(localDir, 'wardrobe'),
  // Apple 数据：「中控台数据助手」（mac/AppleData.swift）把日历、提醒事项、屏幕使用时间和 iPhone 导出的健康数据写在这里，服务只读；测试时指向假数据
  appleDir: process.env.CC_APPLE || path.join(os.homedir(), 'Library/Application Support/local.control-center/apple'),
  // 服务自己留的历史日志（追加，超过 1 MB 轮换）：中控台.app 每次启动会清空 server.log，这份不清。
  // 用临时 .local 的服务（测试、预览）不写，除非设了 CC_LOG_DIR
  logDir: process.env.CC_LOG_DIR || (localIsDefault ? path.join(os.homedir(), 'Library/Logs/中控台') : null),
  // 是不是正式的 .local（不是测试、预览指过去的临时目录）：只有它能拿钥匙串里的飞书凭证去连飞书
  localIsDefault,
  webDir: path.join(root, 'web'),
  // 天气与地名搜索（Open-Meteo，只发经纬度）；测试和演示指向假服务
  weatherBase: (process.env.CC_WEATHER_BASE || 'https://api.open-meteo.com').replace(/\/+$/, ''),
  geoBase: (process.env.CC_GEO_BASE || 'https://geocoding-api.open-meteo.com').replace(/\/+$/, ''),
  // DeepSeek：分拣灵感和翻译白话；测试时 CC_DEEPSEEK_KEY 设了（哪怕空串）就不碰钥匙串
  deepseekBase: process.env.CC_DEEPSEEK_BASE || 'https://api.deepseek.com',
  deepseekModel: process.env.CC_DEEPSEEK_MODEL || 'deepseek-v4-pro',
  deepseekCapYuan: Number(process.env.CC_DEEPSEEK_CAP || 30),
  readDeepseekKey,
  // 新灵感自动交给 DeepSeek 分拣；CC_AUTO_SORT=0 关掉（不测它的用例都关）
  autoSort: process.env.CC_AUTO_SORT !== '0',
  // 飞书机器人：手机上记灵感、看待办；CC_FEISHU=0 关掉（测试时关），测试时 CC_FEISHU_BASE 指向假飞书
  feishu: process.env.CC_FEISHU !== '0',
  feishuBase: process.env.CC_FEISHU_BASE || 'https://open.feishu.cn',
  readFeishuCreds,
  // 二期引擎 agent-autoloop：npm run autoloop:install 装在这里，跟着服务起停；CC_AUTOLOOP=0 关掉。
  // 测试时 CC_AUTOLOOP_URL 指向假引擎（钥匙也从环境变量来），CC_AUTOLOOP_HOME 指向临时目录里的真引擎
  autoloop: process.env.CC_AUTOLOOP !== '0',
  autoloopHome: process.env.CC_AUTOLOOP_HOME || path.join(os.homedir(), 'Library/Application Support/local.control-center/autoloop'),
  autoloopHomeIsDefault: !process.env.CC_AUTOLOOP_HOME,
  autoloopUrl: process.env.CC_AUTOLOOP_URL || null,
  // 日程默认按北京时间算
  timeZone: process.env.CC_TZ || 'Asia/Shanghai',
  name: process.env.CC_NAME || '',
};

