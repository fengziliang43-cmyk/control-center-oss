import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.mjs";

export type StorageTier = "green" | "yellow" | "red";

export type StorageItem = {
  id: string;
  name: string;
  displayPath: string;
  sizeBytes: number;
  tier: StorageTier;
  category: string;
  note: string;
};

export type StorageSnapshot = {
  available: boolean;
  generatedAt: string;
  diskName: string;
  mountPoint: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  scanState: "never" | "running" | "ready" | "error" | "unavailable";
  scanGeneratedAt: string | null;
  scanStartedAt: string | null;
  scanSeconds: number | null;
  scanItemCount: number;
  deniedCount: number;
  tierBytes: {
    green: number;
    yellow: number;
    red: number;
    identified: number;
    systemOther: number;
  };
  topItems: StorageItem[];
  source: string;
  scope: string;
  error: string | null;
};

type RawScanEntry = {
  name?: unknown;
  path?: unknown;
  size_kb?: unknown;
  denied?: unknown;
};

type RawScan = {
  generated_at?: unknown;
  scan_seconds?: unknown;
  system?: unknown;
  groups?: unknown;
};

type ActiveScan = {
  pid: number;
  startedAt: string;
};

const HERE = dirname(fileURLToPath(import.meta.url));
// 扫描缓存写进 config.localDir；非默认 .local（隔离/测试）不跑宿主磁盘扫描
const LOCAL_ROOT = config.localDir;
const ISOLATED = !config.localIsDefault && !process.env.CC_SENTINEL_FIXTURE;
const SCAN_CACHE = join(LOCAL_ROOT, "storage-scan.json");
const SCAN_PENDING = join(LOCAL_ROOT, "storage-scan.pending.json");
const STORAGE_VOLUME = "/System/Volumes/Data";
const STORAGE_SKILL_ROOT = join(homedir(), ".codex", "skills", "storage-analyzer");
const STORAGE_SCAN_SCRIPT = join(STORAGE_SKILL_ROOT, "scripts", "scan.py");
const HOME = resolve(homedir());
const DISK_CACHE_MS = 15_000;

let activeScan: ActiveScan | null = null;
let lastScanError: string | null = null;
let diskCache:
  | {
      expiresAt: number;
      value: Pick<
        StorageSnapshot,
        "available" | "diskName" | "mountPoint" | "totalBytes" | "usedBytes" | "freeBytes" | "usedPercent" | "error"
      >;
    }
  | null = null;

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const compact = [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127 ? " " : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return compact ? compact.slice(0, 120) : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function readDiskUsage(): NonNullable<typeof diskCache>["value"] {
  const now = Date.now();
  if (diskCache && diskCache.expiresAt > now) return diskCache.value;

  try {
    const output = execFileSync("/bin/df", ["-kP", STORAGE_VOLUME], {
      encoding: "utf8",
      timeout: 1500,
      maxBuffer: 64 * 1024,
    });
    const lines = output.trim().split("\n");
    const columns = lines.at(-1)?.trim().split(/\s+/) ?? [];
    if (columns.length < 6) throw new Error("df 返回格式异常");
    const totalBytes = finiteNumber(Number(columns[1])) * 1024;
    const usedBytes = finiteNumber(Number(columns[2])) * 1024;
    const freeBytes = finiteNumber(Number(columns[3])) * 1024;
    if (totalBytes <= 0) throw new Error("磁盘总容量不可用");
    const value = {
      available: true,
      diskName: "Macintosh HD",
      mountPoint: columns.slice(5).join(" ") || STORAGE_VOLUME,
      totalBytes,
      usedBytes,
      freeBytes,
      usedPercent: finiteNumber(Number(columns[4]?.replace("%", "")), Number(((usedBytes / totalBytes) * 100).toFixed(1))),
      error: null,
    };
    diskCache = { expiresAt: now + DISK_CACHE_MS, value };
    return value;
  } catch (error) {
    const value = {
      available: false,
      diskName: "Macintosh HD",
      mountPoint: STORAGE_VOLUME,
      totalBytes: 0,
      usedBytes: 0,
      freeBytes: 0,
      usedPercent: 0,
      error: error instanceof Error ? error.message : "无法读取磁盘容量",
    };
    diskCache = { expiresAt: now + 3_000, value };
    return value;
  }
}

function readRawScan(): RawScan | null {
  if (ISOLATED || !existsSync(SCAN_CACHE)) return null;
  try {
    const parsed = JSON.parse(readFileSync(SCAN_CACHE, "utf8")) as RawScan;
    const record = asRecord(parsed);
    if (!Object.keys(asRecord(record.system)).length || !Object.keys(asRecord(record.groups)).length) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function displayPath(path: string): string {
  const resolvedPath = resolve(path);
  if (resolvedPath === HOME) return "~";
  if (resolvedPath.startsWith(`${HOME}/`)) return `~${resolvedPath.slice(HOME.length)}`;
  if (resolvedPath.startsWith("/Applications/")) return resolvedPath;
  return basename(resolvedPath);
}

function tierFor(group: string, path: string, name: string): StorageTier {
  if (group === "applications") return "red";
  if (group === "caches") return "green";
  if (group === "dev_caches") {
    return /CoreSimulator|iOS DeviceSupport/i.test(path) ? "yellow" : "green";
  }
  if (group === "downloads" && /\.(?:dmg|pkg|mpkg|zip|iso)$/i.test(name)) return "green";
  return "yellow";
}

function categoryFor(group: string, tier: StorageTier): string {
  if (group === "applications") return "应用本体";
  if (group === "caches") return "应用缓存";
  if (group === "dev_caches") return tier === "green" ? "开发缓存" : "开发环境数据";
  if (group === "containers" || group === "group_containers") return "沙盒应用数据";
  if (group === "app_support") return "应用支持数据";
  if (group === "downloads") return tier === "green" ? "安装包残留" : "下载内容";
  if (group === "library") return "系统与应用资料";
  return "用户文件";
}

function noteFor(tier: StorageTier): string {
  if (tier === "green") return "可再生缓存或安装残留；这里只做估算，不会自动清理。";
  if (tier === "red") return "应用本体；如需释放空间，应走正规卸载流程。";
  return "可能包含用户内容或应用状态，需要到对应应用或访达中人工判断。";
}

function entriesForGroup(groups: Record<string, unknown>, group: string): RawScanEntry[] {
  const value = groups[group];
  return Array.isArray(value) ? (value as RawScanEntry[]) : [];
}

function scanItems(raw: RawScan | null): { items: StorageItem[]; deniedCount: number } {
  if (!raw) return { items: [], deniedCount: 0 };
  const groups = asRecord(raw.groups);
  const selectedGroups = [
    "home",
    "library",
    "caches",
    "containers",
    "group_containers",
    "app_support",
    "applications",
    "downloads",
    "dev_caches",
  ];
  const excludedHome = new Set(["Library", "Downloads", ".cache", ".npm", ".pnpm-store", ".cargo", ".gradle", ".m2"]);
  const excludedLibrary = new Set(["Caches", "Containers", "Group Containers", "Application Support", "Developer"]);
  const byPath = new Map<string, StorageItem>();
  let deniedCount = 0;

  for (const group of selectedGroups) {
    for (const entry of entriesForGroup(groups, group)) {
      if (entry.denied === true) {
        deniedCount += 1;
        continue;
      }
      const name = safeText(entry.name, "未命名项目");
      const path = typeof entry.path === "string" ? entry.path : "";
      const sizeKb = finiteNumber(entry.size_kb);
      if (!path || sizeKb <= 0) continue;
      if (group === "home" && excludedHome.has(name)) continue;
      if (group === "library" && excludedLibrary.has(name)) continue;
      const resolvedPath = resolve(path);
      if (!(resolvedPath === HOME || resolvedPath.startsWith(`${HOME}/`) || resolvedPath.startsWith("/Applications/"))) {
        continue;
      }
      const tier = tierFor(group, resolvedPath, name);
      const item: StorageItem = {
        id: createStableId(resolvedPath),
        name,
        displayPath: displayPath(resolvedPath),
        sizeBytes: Math.round(sizeKb * 1024),
        tier,
        category: categoryFor(group, tier),
        note: noteFor(tier),
      };
      const current = byPath.get(resolvedPath);
      if (!current || item.sizeBytes > current.sizeBytes) byPath.set(resolvedPath, item);
    }
  }

  return {
    items: [...byPath.values()].sort((a, b) => b.sizeBytes - a.sizeBytes),
    deniedCount,
  };
}

function createStableId(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `storage-${(hash >>> 0).toString(16)}`;
}

function scanTimestamp(raw: RawScan | null): string | null {
  if (!raw || typeof raw.generated_at !== "string") return null;
  const parsed = Date.parse(raw.generated_at.replace(" ", "T"));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export function getStorageSnapshot(): StorageSnapshot {
  const disk = readDiskUsage();
  const raw = readRawScan();
  const { items, deniedCount } = scanItems(raw);
  const green = items.filter((item) => item.tier === "green").reduce((sum, item) => sum + item.sizeBytes, 0);
  const yellow = items.filter((item) => item.tier === "yellow").reduce((sum, item) => sum + item.sizeBytes, 0);
  const red = items.filter((item) => item.tier === "red").reduce((sum, item) => sum + item.sizeBytes, 0);
  const identified = green + yellow + red;
  const scanGeneratedAt = scanTimestamp(raw);
  const scanState: StorageSnapshot["scanState"] = (ISOLATED || !existsSync(STORAGE_SCAN_SCRIPT))
    ? "unavailable"
    : activeScan
      ? "running"
      : raw
        ? "ready"
        : lastScanError
          ? "error"
          : "never";
  const error = disk.error ?? lastScanError ?? (!ISOLATED && scanState === "unavailable" ? "没装存储分析工具" : null);

  return {
    ...disk,
    generatedAt: new Date().toISOString(),
    scanState,
    scanGeneratedAt,
    scanStartedAt: activeScan?.startedAt ?? null,
    scanSeconds: raw ? finiteNumber(raw.scan_seconds, 0) : null,
    scanItemCount: items.length,
    deniedCount,
    tierBytes: {
      green,
      yellow,
      red,
      identified,
      systemOther: Math.max(0, disk.usedBytes - identified),
    },
    topItems: items.slice(0, 10),
    source: raw
      ? "本机 df 容量 + storage-analyzer 只读深度扫描缓存"
      : "本机 df 容量；尚无深度扫描缓存",
    scope: "只读存储统计和扫描结果",
    error,
  };
}

function finishScan(code: number | null, stderr: string): void {
  try {
    if (code !== 0) throw new Error(stderr.trim() || `扫描进程退出码 ${code ?? "未知"}`);
    const parsed = JSON.parse(readFileSync(SCAN_PENDING, "utf8")) as RawScan;
    if (!Object.keys(asRecord(parsed.system)).length || !Object.keys(asRecord(parsed.groups)).length) {
      throw new Error("扫描结果缺少 system 或 groups");
    }
    renameSync(SCAN_PENDING, SCAN_CACHE);
    lastScanError = null;
  } catch (error) {
    lastScanError = error instanceof Error ? error.message.slice(0, 180) : "存储扫描失败";
  } finally {
    activeScan = null;
  }
}

export function startStorageScan(): StorageSnapshot {
  if (ISOLATED) throw new Error("隔离模式下不运行宿主磁盘扫描");
  if (activeScan) return getStorageSnapshot();
  if (process.platform !== "darwin") throw new Error("当前总控台只在这台 Mac 上启用存储扫描");
  if (!existsSync(STORAGE_SCAN_SCRIPT)) throw new Error("没装存储分析工具");

  mkdirSync(LOCAL_ROOT, { recursive: true, mode: 0o700 });
  const outputFd = openSync(SCAN_PENDING, "w", 0o600);
  const child = spawn("/usr/bin/python3", [STORAGE_SCAN_SCRIPT], {
    cwd: STORAGE_SKILL_ROOT,
    stdio: ["ignore", outputFd, "pipe"],
  });
  closeSync(outputFd);

  activeScan = { pid: child.pid ?? -1, startedAt: new Date().toISOString() };
  lastScanError = null;
  let stderr = "";
  let settled = false;
  child.stderr?.on("data", (chunk) => {
    stderr = `${stderr}${chunk.toString("utf8")}`.slice(-16_384);
  });
  child.once("error", (error) => {
    if (settled) return;
    settled = true;
    finishScan(null, error.message);
  });
  child.once("close", (code) => {
    if (settled) return;
    settled = true;
    finishScan(code, stderr);
  });

  return getStorageSnapshot();
}
