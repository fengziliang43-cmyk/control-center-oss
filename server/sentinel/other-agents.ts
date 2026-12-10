// 后台雷达的外部与本机任务扫描：只读 Claude、Antigravity 与中控台引擎的本机记录，
// 只取标题、项目/分类、时间和粗粒度状态；不返回正文、命令、密钥。
// 状态按文件修改时间或数据库状态汇总，不逐行解析整份历史日志。
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DashboardAutomation, DashboardProcess } from "./collector.ts";
import { config } from "../config.mjs";

export type AgentSource = "codex" | "claude" | "antigravity" | "control-center";

export type AgentTask = {
  id: string;
  source: AgentSource;
  title: string;
  project: string;
  state: "running" | "waiting" | "completed" | "interrupted" | "unknown";
  freshness: "live" | "quiet" | "stale" | "settled";
  activity: string;
  startedAt: string | null;
  updatedAt: string;
  elapsedSeconds: number | null;
  loaded: boolean;
};

type ProcessRow = {
  pid: number;
  ppid: number;
  elapsed: string;
  elapsedSeconds: number;
  cpuPercent: number;
  rssKb: number;
  command: string;
};

const CLAUDE_ROOT = join(homedir(), ".claude", "projects");
const ANTIGRAVITY_ROOT = join(homedir(), ".gemini", "antigravity", "brain");
const AUTOLOOP_HOME = config.autoloopHome;
const AUTOLOOP_DB = join(AUTOLOOP_HOME, "hub.db");
const AUTOLOOP_RULES = join(AUTOLOOP_HOME, "rules.json");
const ISOLATED = !config.localIsDefault && !process.env.CC_SENTINEL_FIXTURE;

const RECENT_WINDOW_MS = 24 * 3600 * 1000;
const TAIL_BYTES = 256 * 1024;
const HEAD_BYTES = 128 * 1024;
const MAX_PER_SOURCE = 24;

function clean(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const compact = Array.from(value, (c) => ((c.codePointAt(0) ?? 0) <= 31 ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return compact ? compact.slice(0, 90) : fallback;
}

function readRange(file: string, start: number, length: number): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const n = readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function tailLines(file: string, size: number): string[] {
  const start = Math.max(0, size - TAIL_BYTES);
  const lines = readRange(file, start, size - start).split("\n");
  if (start > 0) lines.shift();
  return lines.filter((line) => line.trim());
}

function headLines(file: string, size: number): string[] {
  const lines = readRange(file, 0, Math.min(size, HEAD_BYTES)).split("\n");
  if (size > HEAD_BYTES) lines.pop();
  return lines.filter((line) => line.trim());
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function freshnessOf(ageSeconds: number): AgentTask["freshness"] {
  return ageSeconds <= 90 ? "live" : ageSeconds <= 600 ? "quiet" : "stale";
}

// 最后一条记录说明这一轮已经收尾，就算已结束；否则看多久没动静：10 分钟内算在跑
function build(
  base: { id: string; source: AgentSource; title: string; project: string; mtimeMs: number; startedAtMs: number | null },
  turnEnded: boolean,
  runningActivity: string,
  now: number,
): AgentTask {
  const ageSeconds = Math.max(0, Math.floor((now - base.mtimeMs) / 1000));
  const running = !turnEnded && ageSeconds <= 600;
  return {
    id: `${base.source}-${base.id}`,
    source: base.source,
    title: base.title,
    project: base.project,
    state: running ? "running" : turnEnded ? "completed" : "unknown",
    freshness: running ? freshnessOf(ageSeconds) : "settled",
    activity: running
      ? runningActivity
      : turnEnded
        ? "已完成"
        : "超过 10 分钟没有新记录，可能中断或在等你",
    startedAt: base.startedAtMs ? new Date(base.startedAtMs).toISOString() : null,
    updatedAt: new Date(base.mtimeMs).toISOString(),
    elapsedSeconds: running && base.startedAtMs ? Math.max(0, Math.floor((now - base.startedAtMs) / 1000)) : null,
    loaded: running,
  };
}

function scanClaudeFile(file: string, id: string, mtimeMs: number, size: number, now: number): AgentTask | null {
  let title = "";
  let cwd = "";
  let turnEnded = false;
  let lastActivity = "正在分析";
  for (const line of tailLines(file, size)) {
    const rec = parse(line);
    if (!rec) continue;
    if (rec.type === "custom-title" && typeof rec.customTitle === "string") title = rec.customTitle;
    if (!title && rec.type === "last-prompt" && typeof rec.lastPrompt === "string") title = rec.lastPrompt;
    if (typeof rec.cwd === "string") cwd = rec.cwd;
    const message = rec.message as { stop_reason?: unknown } | undefined;
    if (rec.type === "assistant") {
      const stop = message?.stop_reason;
      turnEnded = stop === "end_turn" || stop === "stop_sequence" || stop === "max_tokens";
      lastActivity = stop === "tool_use" ? "正在调用工具" : "正在整理回复";
    } else if (rec.type === "user") {
      turnEnded = false;
      lastActivity = "刚收到工具结果或新指令";
    }
  }
  if (!title) {
    for (const line of headLines(file, size)) {
      const rec = parse(line);
      if (rec?.type === "custom-title" && typeof rec.customTitle === "string") {
        title = rec.customTitle;
        break;
      }
    }
  }
  const project = cwd ? basename(cwd) : "";
  return build(
    { id, source: "claude", title: clean(title, "未命名 Claude 会话"), project: clean(project, "未命名项目"), mtimeMs, startedAtMs: null },
    turnEnded,
    lastActivity,
    now,
  );
}

export function scanClaudeTasks(now: number, root?: string): AgentTask[] {
  if (root === undefined && ISOLATED) return [];
  const baseRoot = root ?? CLAUDE_ROOT;
  if (!existsSync(baseRoot)) return [];
  const found: Array<{ file: string; id: string; mtimeMs: number; size: number }> = [];
  for (const dir of readdirSync(baseRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const dirPath = join(baseRoot, dir.name);
    let names: string[] = [];
    try {
      names = readdirSync(dirPath);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      try {
        const file = join(dirPath, name);
        const info = statSync(file);
        if (now - info.mtimeMs <= RECENT_WINDOW_MS) {
          found.push({ file, id: name.slice(0, -6), mtimeMs: info.mtimeMs, size: info.size });
        }
      } catch {
        // 单个文件读不了不影响其他
      }
    }
  }
  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_PER_SOURCE)
    .flatMap((item) => {
      try {
        const task = scanClaudeFile(item.file, item.id, item.mtimeMs, item.size, now);
        return task ? [task] : [];
      } catch {
        return [];
      }
    });
}

function userRequestTitle(content: unknown): string {
  if (typeof content !== "string") return "";
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return match ? match[1] : content;
}

function scanAntigravityFile(file: string, id: string, mtimeMs: number, size: number, now: number): AgentTask | null {
  let title = "";
  let startedAtMs: number | null = null;
  for (const line of headLines(file, size)) {
    const rec = parse(line);
    if (rec?.type === "USER_INPUT") {
      title = userRequestTitle(rec.content);
      const created = typeof rec.created_at === "string" ? Date.parse(rec.created_at) : NaN;
      startedAtMs = Number.isFinite(created) ? created : null;
      break;
    }
  }
  let turnEnded = false;
  let lastActivity = "正在分析";
  const lines = tailLines(file, size);
  for (let i = lines.length - 1; i >= 0; i--) {
    const rec = parse(lines[i]);
    if (!rec) continue;
    if (rec.type === "PLANNER_RESPONSE") {
      const calls = rec.tool_calls;
      const hasCalls = Array.isArray(calls) && calls.length > 0;
      turnEnded = !hasCalls && rec.status === "DONE";
      lastActivity = hasCalls ? "正在调用工具" : "正在整理回复";
    } else if (rec.type === "USER_INPUT") {
      lastActivity = "刚收到新指令";
    } else {
      lastActivity = "刚收到工具结果";
    }
    break;
  }
  return build(
    { id, source: "antigravity", title: clean(title, "未命名 Antigravity 会话"), project: "Antigravity", mtimeMs, startedAtMs },
    turnEnded,
    lastActivity,
    now,
  );
}

export function scanAntigravityTasks(now: number, root?: string): AgentTask[] {
  if (root === undefined && ISOLATED) return [];
  const baseRoot = root ?? ANTIGRAVITY_ROOT;
  if (!existsSync(baseRoot)) return [];
  const found: Array<{ file: string; id: string; mtimeMs: number; size: number }> = [];
  for (const dir of readdirSync(baseRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const file = join(baseRoot, dir.name, ".system_generated", "logs", "transcript.jsonl");
    try {
      const info = statSync(file);
      if (now - info.mtimeMs <= RECENT_WINDOW_MS) {
        found.push({ file, id: dir.name, mtimeMs: info.mtimeMs, size: info.size });
      }
    } catch {
      // 没有记录的对话跳过
    }
  }
  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_PER_SOURCE)
    .flatMap((item) => {
      try {
        const task = scanAntigravityFile(item.file, item.id, item.mtimeMs, item.size, now);
        return task ? [task] : [];
      } catch {
        return [];
      }
    });
}

// 中控台二期调度引擎（agent-autoloop）的任务扫描：读取 hub.db 的 runs 记录
export function scanControlCenterTasks(now: number, dbPath = AUTOLOOP_DB): AgentTask[] {
  if (!existsSync(dbPath)) return [];
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT id, rule, agent, state, attempts, created_at, finished_at, summary, error
           FROM runs
           ORDER BY id DESC
           LIMIT 24`,
        )
        .all() as unknown as Array<{
        id: number;
        rule: string;
        agent: string;
        state: string;
        attempts: number | null;
        created_at: string;
        finished_at: string | null;
        summary: string | null;
        error: string | null;
      }>;

      const tasks: AgentTask[] = [];
      const seenNothingRules = new Set<string>();

      for (const row of rows) {
        // 频繁定时检查若没有新事件（state = nothing），只保留最新一条，避免刷屏
        if (row.state === "nothing") {
          if (seenNothingRules.has(row.rule)) continue;
          seenNothingRules.add(row.rule);
        }

        // 引擎的轮次状态：queued 排队（attempts > 0 是没跑成、等重试）、claimed / running 在跑、done / nothing 结束、cancelled 连续失败或被停掉
        const isRunning = row.state === "running" || row.state === "claimed";
        const isQueued = row.state === "queued";
        const isFailed = row.state === "cancelled" || row.state === "failed" || row.state === "error";
        const attempts = Number(row.attempts) || 0;
        const startedAtMs = Date.parse(row.created_at);
        const finishedAtMs = row.finished_at ? Date.parse(row.finished_at) : NaN;
        const updatedAtMs = Number.isFinite(finishedAtMs)
          ? finishedAtMs
          : Number.isFinite(startedAtMs)
            ? startedAtMs
            : now;

        const ageSeconds = Math.max(0, Math.floor((now - updatedAtMs) / 1000));
        const elapsedSeconds = Number.isFinite(startedAtMs)
          ? Math.max(
              0,
              Math.floor(
                ((Number.isFinite(finishedAtMs) ? finishedAtMs : now) - startedAtMs) / 1000,
              ),
            )
          : null;

        const activity = isRunning
          ? (row.summary || "正在执行")
          : isQueued
            ? (attempts > 0 ? `没跑成，等重试（已试 ${attempts} 次）${row.error ? `：${row.error}` : ""}` : "排队中")
            : isFailed
              ? (row.error || row.summary || "没跑成，已停下")
              : (row.summary || "已完成");

        tasks.push({
          id: `control-center-run-${row.id}`,
          source: "control-center",
          title: clean(row.rule, "中控台任务"),
          project: "中控台",
          state: isRunning ? "running" : isQueued ? "waiting" : isFailed ? "interrupted" : "completed",
          freshness: isRunning ? (ageSeconds <= 90 ? "live" : "quiet") : isQueued ? "quiet" : "settled",
          activity: clean(activity, "已完成"),
          startedAt: Number.isFinite(startedAtMs) ? new Date(startedAtMs).toISOString() : null,
          updatedAt: new Date(updatedAtMs).toISOString(),
          elapsedSeconds,
          loaded: isRunning,
        });
      }
      return tasks;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

// 中控台二期引擎的规则与定时任务：读取 hub.db schedules 与 rules.json
export function scanControlCenterAutomations(
  dbPath = AUTOLOOP_DB,
  rulesPath = AUTOLOOP_RULES,
): DashboardAutomation[] {
  const result: DashboardAutomation[] = [];

  // 1. 从 schedules 查定时任务
  if (existsSync(dbPath)) {
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const schedules = db.prepare(`SELECT rule, cron, next_at FROM schedules`).all() as unknown as Array<{
          rule: string;
          cron: string;
          next_at: string;
        }>;
        for (const item of schedules) {
          result.push({
            id: `cc-schedule-${item.rule}`,
            name: clean(item.rule, "未命名定时规则"),
            enabled: true,
            schedule: item.cron === "*/30 * * * *" ? "每 30 分钟" : item.cron,
            kind: "中控台定时",
          });
        }
      } finally {
        db.close();
      }
    } catch {
      // 读失败跳过
    }
  }

  // 2. 从 rules.json 查事件驱动的规则
  if (existsSync(rulesPath)) {
    try {
      const content = JSON.parse(readFileSync(rulesPath, "utf8"));
      const rules = Array.isArray(content?.rules) ? content.rules : [];
      for (const rule of rules) {
        const name = clean(rule?.name, "");
        if (!name) continue;
        if (result.some((r) => r.name === name)) continue;
        const trigger = rule.when?.cron
          ? `Cron: ${rule.when.cron}`
          : Array.isArray(rule.when?.types)
            ? `事件: ${rule.when.types.join(", ")}`
            : "事件触发";
        result.push({
          id: `cc-rule-${name}`,
          name,
          enabled: true,
          schedule: trigger,
          kind: "中控台规则",
        });
      }
    } catch {
      // 读失败跳过
    }
  }

  return result;
}

// 中控台常驻进程与工作任务检测
export function scanControlCenterProcesses(rows: ProcessRow[]): DashboardProcess[] {
  const list: DashboardProcess[] = [];
  for (const row of rows) {
    const cmd = row.command;
    let label = "";
    let project = "中控台";

    if (/\/control-center\/server\/server\.mjs\b/.test(cmd)) {
      label = "中控台主服务 (127.0.0.1:4800)";
      project = "中控台";
    } else if (/\/agent-autoloop\.ts\s+up\b/.test(cmd)) {
      label = "中控台调度引擎 (agent-autoloop)";
      project = "中控台";
    } else if (/\/scripts\/weekly-tidy\.mjs\b/.test(cmd)) {
      label = "每周整理";
      project = "中控台";
    } else if (/\/scripts\/autoloop-selftest\.mjs\b/.test(cmd)) {
      label = "引擎自检";
      project = "中控台";
    } else if (/^\/Applications\/中控台\.app\/Contents\/MacOS\/ControlCenter\b/.test(cmd)) {
      label = "中控台应用窗口";
      project = "中控台";
    }

    if (label) {
      list.push({
        id: `process-${row.pid}`,
        pid: row.pid,
        label,
        project,
        taskId: null,
        taskTitle: null,
        elapsedSeconds: row.elapsedSeconds,
        cpuPercent: Number(row.cpuPercent.toFixed(1)),
        memoryMb: Number((row.rssKb / 1024).toFixed(1)),
      });
    }
  }
  return list;
}
