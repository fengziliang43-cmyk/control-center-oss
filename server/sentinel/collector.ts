import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  getStorageSnapshot,
  type StorageSnapshot,
} from "./storage-snapshot.ts";
import {
  scanAntigravityTasks,
  scanClaudeTasks,
  scanControlCenterAutomations,
  scanControlCenterProcesses,
  scanControlCenterTasks,
  type AgentSource,
} from "./other-agents.ts";
import { config } from "../config.mjs";

const ISOLATED_HOST = !config.localIsDefault && !process.env.CC_SENTINEL_FIXTURE;

type Lifecycle = "started" | "completed" | "interrupted" | "unknown";

type ThreadRow = {
  id: string;
  title: string;
  cwd: string;
  rollout_path: string;
  updated_ms: number;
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

type RolloutState = {
  size: number;
  mtimeMs: number;
  lifecycle: Lifecycle;
  startedAtMs: number | null;
  completedAtMs: number | null;
  lastActivityAtMs: number | null;
  lastUserAtMs: number | null;
  waitingAtMs: number | null;
  activity: string;
};

export type DashboardTask = {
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

export type DashboardProcess = {
  id: string;
  pid: number;
  label: string;
  project: string;
  taskId: string | null;
  taskTitle: string | null;
  elapsedSeconds: number;
  cpuPercent: number;
  memoryMb: number;
};

export type DashboardAutomation = {
  id: string;
  name: string;
  enabled: boolean;
  schedule: string;
  kind: string;
};

export type DashboardStatus = {
  generatedAt: string;
  summary: {
    running: number;
    waiting: number;
    quiet: number;
    backgroundProcesses: number;
    automations: number;
  };
  activeTasks: DashboardTask[];
  recentTasks: DashboardTask[];
  backgroundProcesses: DashboardProcess[];
  automations: DashboardAutomation[];
  storage: StorageSnapshot;
  health: {
    codexApp: boolean;
    codexRecords: boolean;
    processScan: boolean;
    automationRegistry: boolean;
    storageSnapshot: boolean;
  };
  privacy: string;
};

const CODEX_ROOT = join(homedir(), ".codex");
const STATE_DATABASE = join(CODEX_ROOT, "state_5.sqlite");
const AUTOMATIONS_ROOT = join(CODEX_ROOT, "automations");
// 中控台工程根目录（server/sentinel/ 往上两级），用来把中控台自己的进程排除在「常驻服务」之外
const DASHBOARD_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_INITIAL_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_INCREMENT_BYTES = 2 * 1024 * 1024;
const rolloutCache = new Map<string, RolloutState>();

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const withoutControls = Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127 ? " " : character;
  }).join("");
  const compact = withoutControls.replace(/\s+/g, " ").trim();
  return compact ? compact.slice(0, 90) : fallback;
}

function toEpochMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readRange(file: string, start: number, length: number): string {
  const descriptor = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(descriptor, buffer, 0, length, start);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    closeSync(descriptor);
  }
}

function initialRolloutState(size: number, mtimeMs: number): RolloutState {
  return {
    size,
    mtimeMs,
    lifecycle: "unknown",
    startedAtMs: null,
    completedAtMs: null,
    lastActivityAtMs: null,
    lastUserAtMs: null,
    waitingAtMs: null,
    activity: "暂无可核验活动",
  };
}

function toolActivity(name: unknown): string {
  if (typeof name !== "string") return "正在调用工具";
  if (name.includes("apply_patch")) return "正在修改文件";
  if (name.includes("web")) return "正在查资料";
  if (name.includes("image")) return "正在生成图片";
  if (name.includes("wait")) return "正在等待后台任务";
  if (name.includes("exec")) return "正在检查或运行命令";
  if (name.includes("view")) return "正在查看文件";
  return "正在调用工具";
}

function applyRecord(state: RolloutState, record: unknown): void {
  if (!record || typeof record !== "object") return;
  const entry = record as {
    timestamp?: unknown;
    type?: unknown;
    payload?: Record<string, unknown>;
  };
  const timestamp = toEpochMs(entry.timestamp);
  if (timestamp) state.lastActivityAtMs = timestamp;

  const payload = entry.payload;
  if (!payload || typeof payload !== "object") return;

  if (entry.type === "event_msg") {
    const eventType = payload.type;
    if (eventType === "task_started") {
      state.lifecycle = "started";
      state.startedAtMs = timestamp;
      state.completedAtMs = null;
      state.waitingAtMs = null;
      state.activity = "任务已开始";
      return;
    }
    if (eventType === "task_complete") {
      state.lifecycle = "completed";
      state.completedAtMs = timestamp;
      state.waitingAtMs = null;
      state.activity = "已完成";
      return;
    }
    if (eventType === "turn_aborted") {
      state.lifecycle = "interrupted";
      state.completedAtMs = timestamp;
      state.waitingAtMs = null;
      state.activity = "已中断";
      return;
    }
    if (eventType === "user_message") {
      state.lastUserAtMs = timestamp;
      state.waitingAtMs = null;
      return;
    }
    if (
      eventType === "request_user_input" ||
      eventType === "exec_approval_request" ||
      eventType === "apply_patch_approval_request" ||
      eventType === "elicitation_request"
    ) {
      state.waitingAtMs = timestamp;
      state.activity = "正在等你确认或补充信息";
      return;
    }
    if (eventType === "agent_reasoning") {
      state.activity = "正在分析";
      return;
    }
    if (eventType === "agent_message") {
      state.activity = "正在整理回复";
      return;
    }
    if (eventType === "patch_apply_end") {
      state.activity = "刚完成文件修改";
      return;
    }
    if (eventType === "error") {
      state.activity = "遇到错误，正在检查是否重试";
    }
    return;
  }

  if (entry.type === "response_item") {
    if (payload.type === "custom_tool_call") {
      state.activity = toolActivity(payload.name);
      return;
    }
    if (payload.type === "custom_tool_call_output") {
      state.activity = "刚收到工具结果";
      return;
    }
    if (payload.type === "reasoning") {
      state.activity = "正在分析";
      return;
    }
    if (payload.type === "message" && payload.role === "assistant") {
      state.activity = "正在整理回复";
    }
  }
}

function parseRecords(text: string, state: RolloutState, startsMidLine: boolean): void {
  const lines = text.split("\n");
  if (startsMidLine) lines.shift();
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      applyRecord(state, JSON.parse(line));
    } catch {
      // A rollout can be appended while it is being read. Ignore only the partial line.
    }
  }
}

function scanRollout(file: string): RolloutState {
  try {
    const details = statSync(file);
    const cached = rolloutCache.get(file);
    if (cached && cached.size === details.size && cached.mtimeMs === details.mtimeMs) {
      return cached;
    }

    let next: RolloutState;
    let start = 0;
    let length = details.size;

    if (cached && details.size >= cached.size) {
      next = { ...cached, size: details.size, mtimeMs: details.mtimeMs };
      start = cached.size;
      length = details.size - cached.size;
      if (length > MAX_INCREMENT_BYTES) {
        start = details.size - MAX_INCREMENT_BYTES;
        length = MAX_INCREMENT_BYTES;
      }
    } else {
      next = initialRolloutState(details.size, details.mtimeMs);
      start = Math.max(0, details.size - MAX_INITIAL_TAIL_BYTES);
      length = details.size - start;
    }

    if (length > 0) {
      parseRecords(readRange(file, start, length), next, start > 0);
    }
    next.size = details.size;
    next.mtimeMs = details.mtimeMs;
    rolloutCache.set(file, next);
    return next;
  } catch {
    return initialRolloutState(0, 0);
  }
}

function getThreadRows(): ThreadRow[] {
  if (ISOLATED_HOST || !existsSync(STATE_DATABASE)) return [];
  const database = new DatabaseSync(STATE_DATABASE, { readOnly: true });
  try {
    return database
      .prepare(`
        SELECT
          id,
          COALESCE(NULLIF(name, ''), NULLIF(title, ''), '未命名任务') AS title,
          cwd,
          rollout_path,
          COALESCE(NULLIF(updated_at_ms, 0), updated_at * 1000) AS updated_ms
        FROM threads
        WHERE archived = 0
        ORDER BY COALESCE(NULLIF(recency_at_ms, 0), NULLIF(updated_at_ms, 0), updated_at * 1000) DESC
        LIMIT 36
      `)
      .all()
      .map((row) => row as unknown as ThreadRow);
  } finally {
    database.close();
  }
}

function elapsedToSeconds(value: string): number {
  const dayParts = value.split("-");
  const clock = (dayParts.length === 2 ? dayParts[1] : dayParts[0]).split(":").map(Number);
  const days = dayParts.length === 2 ? Number(dayParts[0]) : 0;
  if (clock.some((part) => !Number.isFinite(part))) return 0;
  if (clock.length === 3) return days * 86400 + clock[0] * 3600 + clock[1] * 60 + clock[2];
  if (clock.length === 2) return days * 86400 + clock[0] * 60 + clock[1];
  return 0;
}

function getProcessRows(): ProcessRow[] {
  const output = execFileSync(
    "/bin/ps",
    ["-axo", "pid=,ppid=,etime=,%cpu=,rss=,command="],
    { encoding: "utf8", timeout: 2500, maxBuffer: 8 * 1024 * 1024 },
  );
  const rows: ProcessRow[] = [];
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      elapsed: match[3],
      elapsedSeconds: elapsedToSeconds(match[3]),
      cpuPercent: Number(match[4]),
      rssKb: Number(match[5]),
      command: match[6],
    });
  }
  return rows;
}

function findMainAppServerIds(rows: ProcessRow[]): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  return rows
    .filter((row) => {
      if (!/\/codex(?:\s|$).*\bapp-server\b/.test(row.command)) return false;
      const parent = byPid.get(row.ppid);
      return Boolean(parent && /\/ChatGPT(?:\s|$)|ChatGPT\.app/.test(parent.command));
    })
    .map((row) => row.pid);
}

function getLoadedThreadIds(mainServerIds: number[]): Set<string> {
  if (!mainServerIds.length) return new Set();
  try {
    const output = execFileSync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", mainServerIds.join(","), "-Fn"],
      { encoding: "utf8", timeout: 2500, maxBuffer: 4 * 1024 * 1024 },
    );
    const ids = new Set<string>();
    for (const match of output.matchAll(/\/thread-writer-locks\/([0-9a-f-]{36})\.lock/g)) {
      ids.add(match[1]);
    }
    return ids;
  } catch {
    return new Set();
  }
}

function decodeLsofPath(raw: string): string {
  if (!raw.includes("\\x")) return raw;
  return raw.replace(/(?:\\x[0-9a-fA-F]{2})+/g, (match) => {
    const hexes = match.split("\\x").filter(Boolean);
    const buf = Buffer.from(hexes.map((h) => parseInt(h, 16)));
    return buf.toString("utf8");
  });
}

function getProcessCwd(pid: number): string | null {
  try {
    const output = execFileSync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      {
        encoding: "utf8",
        timeout: 1200,
        maxBuffer: 128 * 1024,
        env: {
          ...process.env,
          LANG: "en_US.UTF-8",
          LC_ALL: "en_US.UTF-8",
        },
      },
    );
    const line = output.split("\n").find((entry) => entry.startsWith("n/"));
    return line ? decodeLsofPath(line.slice(1)) : null;
  } catch {
    return null;
  }
}

function isInternalCodexProcess(command: string): boolean {
  return /codex-code-mode-host|node_repl|kernel\.js|SkyComputerUseClient|Codex Computer Use|\bapp-server\b|chrome-extension|browser_crashpad|status-server|collector/.test(
    command,
  );
}

function isVisibleJob(row: ProcessRow): boolean {
  if (row.elapsedSeconds < 5 || isInternalCodexProcess(row.command)) return false;
  if (/\b(ps|lsof|rg|jq|sqlite3)\b/.test(row.command)) return false;
  return /\b(node|pnpm|npm|bun|deno|python\d*|swift|ffmpeg|java|gradle|adb|git|curl|wget|docker|ssh|ruby|go)\b|\/bin\/(?:zsh|bash)\s+-c/.test(
    row.command,
  );
}

function processLabel(command: string): string {
  if (/vinext|vite|next\s+dev|wrangler|workerd|\brun\s+dev\b/.test(command)) return "网站预览服务";
  if (/ffmpeg/.test(command)) return "视频处理";
  if (/python/.test(command)) return "Python 任务";
  if (/swift/.test(command)) return "Swift 本地任务";
  if (/gradle|java/.test(command)) return "应用构建";
  if (/docker/.test(command)) return "本地容器";
  if (/curl|wget/.test(command)) return "下载任务";
  if (/\bgit\b/.test(command)) return "Git 操作";
  if (/node|pnpm|npm|bun|deno/.test(command)) return "Node.js 任务";
  return "后台命令";
}

function cwdMatches(processCwd: string, threadCwd: string): boolean {
  const normalizedProcess = resolve(processCwd);
  const normalizedThread = resolve(threadCwd);
  return (
    normalizedProcess === normalizedThread ||
    normalizedProcess.startsWith(`${normalizedThread}/`) ||
    normalizedThread.startsWith(`${normalizedProcess}/`)
  );
}

function scanBackgroundProcesses(
  rows: ProcessRow[],
  mainServerIds: number[],
  threadRows: ThreadRow[],
  activeTasks: DashboardTask[],
): DashboardProcess[] {
  const mainIds = new Set(mainServerIds);
  const activeById = new Map(activeTasks.map((task) => [task.id, task]));
  return rows
    .filter((row) => mainIds.has(row.ppid) && isVisibleJob(row))
    .map((row) => {
      const cwd = getProcessCwd(row.pid);
      if (!cwd || resolve(cwd).startsWith(DASHBOARD_ROOT)) return null;
      const matchingThread = threadRows.find(
        (thread) => activeById.has(thread.id) && cwdMatches(cwd, thread.cwd),
      );
      const task = matchingThread ? activeById.get(matchingThread.id) ?? null : null;
      return {
        id: `process-${row.pid}`,
        pid: row.pid,
        label: processLabel(row.command),
        project: safeText(basename(cwd), "本地任务"),
        taskId: task?.id ?? null,
        taskTitle: task?.title ?? null,
        elapsedSeconds: row.elapsedSeconds,
        cpuPercent: Number(row.cpuPercent.toFixed(1)),
        memoryMb: Number((row.rssKb / 1024).toFixed(1)),
      } satisfies DashboardProcess;
    })
    .filter((item): item is DashboardProcess => item !== null)
    .sort((a, b) => b.elapsedSeconds - a.elapsedSeconds);
}

function unquoteToml(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, " ");
  }
  return trimmed;
}

function tomlValue(text: string, key: string): string | null {
  const match = text.match(new RegExp(`^${key}\\s*=\\s*(.+)$`, "m"));
  return unquoteToml(match?.[1] ?? null);
}

function describeSchedule(rrule: string | null): string {
  if (!rrule) return "已登记，等待计划时间";
  const upper = rrule.toUpperCase();
  const hour = upper.match(/BYHOUR=(\d{1,2})/)?.[1];
  const minute = upper.match(/BYMINUTE=(\d{1,2})/)?.[1] ?? "0";
  const clock = hour ? `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` : null;
  if (upper.includes("FREQ=HOURLY")) return "按小时运行";
  if (upper.includes("FREQ=DAILY")) return clock ? `每天 ${clock}` : "每天运行";
  if (upper.includes("FREQ=WEEKLY")) return clock ? `每周 · ${clock}` : "每周运行";
  return "按计划运行";
}

function scanAutomations(): DashboardAutomation[] {
  if (ISOLATED_HOST || !existsSync(AUTOMATIONS_ROOT)) return [];
  const entries = readdirSync(AUTOMATIONS_ROOT, { withFileTypes: true });
  const automations: DashboardAutomation[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = join(AUTOMATIONS_ROOT, entry.name, "automation.toml");
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, "utf8");
      const status = tomlValue(text, "status")?.toLowerCase() ?? "active";
      automations.push({
        id: entry.name,
        name: safeText(tomlValue(text, "name"), "未命名自动任务"),
        enabled: !["paused", "disabled", "inactive"].includes(status),
        schedule: describeSchedule(tomlValue(text, "rrule")),
        kind: safeText(tomlValue(text, "kind"), "定时任务"),
      });
    } catch {
      // One malformed automation must not hide the rest of the dashboard.
    }
  }
  return automations.sort((a, b) => Number(b.enabled) - Number(a.enabled));
}

function taskFromRow(row: ThreadRow, loadedIds: Set<string>, now: number): DashboardTask {
  const rollout = scanRollout(row.rollout_path);
  const updatedAtMs = rollout.lastActivityAtMs ?? row.updated_ms ?? now;
  const ageSeconds = Math.max(0, Math.floor((now - updatedAtMs) / 1000));
  const waiting =
    rollout.lifecycle === "started" &&
    rollout.waitingAtMs !== null &&
    (rollout.lastUserAtMs === null || rollout.waitingAtMs > rollout.lastUserAtMs);

  let state: DashboardTask["state"] = "unknown";
  let freshness: DashboardTask["freshness"] = "settled";
  if (rollout.lifecycle === "started") {
    state = waiting ? "waiting" : "running";
    freshness = ageSeconds <= 90 ? "live" : ageSeconds <= 600 ? "quiet" : "stale";
  } else if (rollout.lifecycle === "completed") {
    state = "completed";
  } else if (rollout.lifecycle === "interrupted") {
    state = "interrupted";
  }

  return {
    id: row.id,
    source: "codex",
    title: safeText(row.title, "未命名任务"),
    project: safeText(basename(row.cwd), "未命名项目"),
    state,
    freshness,
    activity:
      freshness === "stale" && state === "running"
        ? "超过 10 分钟没有新记录，可能在等待或卡住"
        : rollout.activity,
    startedAt: rollout.startedAtMs ? new Date(rollout.startedAtMs).toISOString() : null,
    updatedAt: new Date(updatedAtMs).toISOString(),
    elapsedSeconds: rollout.startedAtMs
      ? Math.max(0, Math.floor(((rollout.completedAtMs ?? now) - rollout.startedAtMs) / 1000))
      : null,
    loaded: loadedIds.has(row.id),
  };
}

export function collectStatus(): DashboardStatus {
  const now = Date.now();
  let processScan = true;
  let processRows: ProcessRow[] = [];
  try {
    processRows = getProcessRows();
  } catch {
    processScan = false;
  }

  const mainServerIds = findMainAppServerIds(processRows);
  const loadedIds = getLoadedThreadIds(mainServerIds);
  const threadRows = getThreadRows();
  const codexTasks = threadRows.map((row) => taskFromRow(row, loadedIds, now));
  // Claude、Antigravity 与中控台的会话/任务也进雷达，只读各自的本机记录；某一边读不了不影响其他
  const otherTasks: DashboardTask[] = [];
  for (const scan of [scanClaudeTasks, scanAntigravityTasks, scanControlCenterTasks]) {
    try {
      otherTasks.push(...scan(now));
    } catch {
      // 单个来源失败时只是少显示这一类
    }
  }
  const tasks = [...codexTasks, ...otherTasks];
  const activeTasks = tasks
    .filter((task) => task.state === "running" || task.state === "waiting")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const recentTasks = tasks
    .filter((task) => task.state === "completed" || task.state === "interrupted" || (task.source !== "codex" && task.state === "unknown"))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 16);
  const backgroundProcesses = processScan
    ? [
        ...scanControlCenterProcesses(processRows),
        ...scanBackgroundProcesses(processRows, mainServerIds, threadRows, activeTasks.filter((task) => task.source === "codex")),
      ]
    : [];
  const automations = [...scanControlCenterAutomations(), ...scanAutomations()];
  const storage = getStorageSnapshot();

  return {
    generatedAt: new Date(now).toISOString(),
    summary: {
      running: activeTasks.filter((task) => task.state === "running").length,
      waiting: activeTasks.filter((task) => task.state === "waiting").length,
      quiet: activeTasks.filter((task) => task.freshness === "quiet" || task.freshness === "stale").length,
      backgroundProcesses: backgroundProcesses.length,
      automations: automations.filter((automation) => automation.enabled).length,
    },
    activeTasks,
    recentTasks,
    backgroundProcesses,
    automations,
    storage,
    health: {
      codexApp: mainServerIds.length > 0,
      codexRecords: existsSync(STATE_DATABASE),
      processScan,
      automationRegistry: true,
      storageSnapshot: storage.available,
    },
    privacy: "只读取本机任务状态、时间、任务名称与存储统计，不返回任务正文、完整命令、环境变量、配置、凭证或账户资料。存储只读，不提供清理操作。",
  };
}
