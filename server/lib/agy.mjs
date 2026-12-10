// 叫 agy（Antigravity 命令行）的公共部分：按 JSON 读回结果，拍文件快照、比出新建和改动的文件。
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 这个进程活着的时候，不让 Mac 因为没人碰而睡着（agy 一轮 20 分钟到几小时；用电池时系统空闲 1 分钟就睡）。
// 用系统自带的 caffeinate 盯着本进程：进程一结束它自己退出，不改系统设置。合盖照样会睡，它管不了。
const CAFFEINATE = '/usr/bin/caffeinate';
export const keepAwakeCommand = pid => ({ file: CAFFEINATE, args: ['-i', '-w', String(pid)] });
let awake = false;
export function keepAwake() {
  if (awake || !existsSync(CAFFEINATE)) return;
  awake = true;
  const { file, args } = keepAwakeCommand(process.pid);
  spawn(file, args, { stdio: 'ignore' }).unref();
}

// 测试时换成假的 agy（引擎会去掉 CC_ 开头的环境变量，所以正式运行碰不到）
export const AGY = process.env.CC_AGY_BIN || 'agy';
// 照用户在 Antigravity 里的习惯：写稿用 Argon，复盘、打分、预测和额度兜底用 Gemini 4 Hydrogen Extra（2026-11-13 决定统一从 gemini-3.8-flash-high 换过来）
export const MODELS = { write: 'gemini-4-argon-high', fast: 'gemini-4-hydrogen-xhigh' };
export const MODEL = MODELS.write;
// 每一步单独限时（默认 90 分钟），要比引擎给这条规则的时限短，超时时才来得及交回说明
export const DEFAULT_TIMEOUT_MS = 90 * 60_000;
export const NO_BG_GUARD = '不要用 find ~ 或跨目录慢扫描，也不要把命令或子任务留在后台运行；结束汇报前确认所有命令都已执行完成。';
export const LOGS = process.env.CC_LOG_DIR ? path.join(process.env.CC_LOG_DIR, 'agy') : path.join(os.homedir(), 'Library', 'Logs', '中控台', 'agy');

export function agyCommand({ prompt, conversation = null, logName, model = MODEL }) {
  const args = ['-p', prompt, '--model', model, '--output-format', 'json', '--print-timeout', '0', '--log-file', path.join(LOGS, `${logName}.log`)];
  if (conversation) args.push('--conversation', conversation);
  return { file: AGY, args };
}

// 清理从 Antigravity/agent 会话继承的临时沙箱代理、失效 CA 证书和前缀环境变量
const AGENT_ENV_PREFIX = /^(?:ANTIGRAVITY_|JETSKI_|AGY_|CHROME_DEVTOOLS_MCP_)/;
const CA_CERT_ENVS = [
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'AWS_CA_BUNDLE',
  'PIP_CERT',
  'GIT_SSL_CAINFO',
  'GRPC_DEFAULT_SSL_ROOTS_FILE_PATH',
  'npm_config_cafile',
];
const PROXY_ENVS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

export function cleanAgyEnv(baseEnv = process.env) {
  const out = {};
  let hasAgentEnv = false;
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined) continue;
    if (AGENT_ENV_PREFIX.test(k)) {
      hasAgentEnv = true;
      continue;
    }
    out[k] = v;
  }
  for (const key of CA_CERT_ENVS) {
    const val = out[key];
    if (!val) continue;
    if (String(val).includes('proxy_cert_')) {
      hasAgentEnv = true;
      delete out[key];
    } else if (!existsSync(val)) {
      delete out[key];
    }
  }
  const pathVal = out.PATH ?? out.Path;
  if (typeof pathVal === 'string' && pathVal.includes('agy-plugin-cli-')) {
    hasAgentEnv = true;
    const pathKey = Object.hasOwn(out, 'PATH') ? 'PATH' : 'Path';
    out[pathKey] = pathVal.split(path.delimiter).filter(seg => seg && !seg.includes('agy-plugin-cli-')).join(path.delimiter);
  }
  if (hasAgentEnv) {
    for (const key of PROXY_ENVS) delete out[key];
  }
  return out;
}

// 跑一轮，返回 { ok, answer, conversation, usage, minutes }
export function runAgy({ prompt, conversation = null, cwd, logName, model = MODEL, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  keepAwake();
  mkdirSync(LOGS, { recursive: true, mode: 0o700 });
  const logFile = path.join(LOGS, `${logName}.log`);
  closeSync(openSync(logFile, 'a', 0o600));
  chmodSync(logFile, 0o600);
  const { file, args } = agyCommand({ prompt, conversation, logName, model });
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const started = Date.now();
  const r = spawnSync(file, args, { cwd, env: cleanAgyEnv(process.env), encoding: 'utf8', maxBuffer: 64 << 20, timeout: limit });
  let result = null;
  try {
    result = JSON.parse(r.stdout);
  } catch {}
  const answer = String(result?.response ?? '').trim();
  const ok = r.status === 0 && result?.status === 'SUCCESS' && Boolean(answer) && !/^jetski: no output/.test(answer);
  // 没跑成的原因：agy 自己报的错误（比如额度上限）优先，其次回复的第一行、超时说明、错误输出的最后一行
  const stderrTail = String(r.stderr ?? '').trim().split('\n').at(-1);
  const timeoutWhy = r.error?.code === 'ETIMEDOUT'
    ? `agy 超时（超过 ${Math.max(1, Math.round(limit / 60_000))} 分钟）${stderrTail ? `：${stderrTail}` : ''}`
    : '';
  const why = ok ? null : String(result?.error ?? '').trim() || answer.split('\n')[0] || timeoutWhy || stderrTail || `agy 退出码 ${r.status}`;
  return { ok, why, answer, conversation: result?.conversation_id ?? conversation, usage: result?.usage ?? {}, minutes: Math.round((Date.now() - started) / 60_000), raw: r.stdout ?? '' };
}

// 文件快照：路径 → 大小和修改时间（不读内容）
export function snapshot(root) {
  const out = new Map();
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const s = statSync(p);
        out.set(path.relative(root, p), `${s.size}:${s.mtimeMs}`);
      }
    }
  };
  walk(root);
  return out;
}
export function changes(before, after) {
  return {
    added: [...after.keys()].filter(k => !before.has(k)),
    changed: [...after.keys()].filter(k => before.has(k) && before.get(k) !== after.get(k)),
    removed: [...before.keys()].filter(k => !after.has(k)),
  };
}
