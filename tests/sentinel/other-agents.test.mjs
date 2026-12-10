import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  scanClaudeTasks,
  scanAntigravityTasks,
  scanControlCenterTasks,
  scanControlCenterAutomations,
  scanControlCenterProcesses,
} from '../../server/sentinel/other-agents.ts';

const j = (...rows) => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

test('Claude 会话：收尾的算已结束，调工具中的算在跑，不带正文', () => {
  const root = mkdtempSync(join(tmpdir(), 'cl-'));
  mkdirSync(join(root, '-p-proj'));
  writeFileSync(join(root, '-p-proj', 'a.jsonl'), j(
    { type: 'user', cwd: '/x/proj', message: { content: '秘密正文' } },
    { type: 'assistant', message: { stop_reason: 'end_turn' } },
    { type: 'custom-title', customTitle: '标题A' }));
  writeFileSync(join(root, '-p-proj', 'b.jsonl'), j(
    { type: 'user', cwd: '/x/proj', message: {} },
    { type: 'assistant', message: { stop_reason: 'tool_use' } }));
  const tasks = scanClaudeTasks(Date.now(), root);
  const a = tasks.find(t => t.id === 'claude-a');
  const b = tasks.find(t => t.id === 'claude-b');
  assert.equal(a.state, 'completed');
  assert.equal(a.title, '标题A');
  assert.equal(a.project, 'proj');
  assert.equal(b.state, 'running');
  assert.ok(!JSON.stringify(tasks).includes('秘密正文'));
});

test('Antigravity 会话：标题取 USER_REQUEST，最后是带工具调用的回复算在跑', () => {
  const root = mkdtempSync(join(tmpdir(), 'ag-'));
  for (const [id, last] of [['c1', { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'ok' }], ['c2', { type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'x' }] }]]) {
    const dir = join(root, id, '.system_generated', 'logs');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'transcript.jsonl'), j(
      { type: 'USER_INPUT', content: '<USER_REQUEST>\n做个雷达\n</USER_REQUEST>', created_at: '2026-11-11T00:00:00Z' }, last));
  }
  const tasks = scanAntigravityTasks(Date.now(), root);
  assert.equal(tasks.find(t => t.id === 'antigravity-c1').state, 'completed');
  assert.equal(tasks.find(t => t.id === 'antigravity-c2').state, 'running');
  assert.equal(tasks[0].title, '做个雷达');
});

test('中控台任务：读取 hub.db runs 表，区分 running、nothing 和 completed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-hub-'));
  const dbPath = join(dir, 'hub.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE runs(id INTEGER PRIMARY KEY, rule TEXT, agent TEXT, state TEXT, attempts INTEGER, created_at TEXT, finished_at TEXT, summary TEXT, error TEXT);
    INSERT INTO runs VALUES (1, '每周整理', 'weekly', 'nothing', 0, '2026-11-11T01:00:00Z', '2026-11-11T01:00:01Z', '没有待处理的任务', NULL);
    INSERT INTO runs VALUES (2, '每周整理', 'weekly', 'nothing', 0, '2026-11-11T01:30:00Z', '2026-11-11T01:30:01Z', '没有待处理的任务', NULL);
    INSERT INTO runs VALUES (3, '引擎自检', 'selftest', 'running', 0, '2026-11-11T02:00:00Z', NULL, '正在自检', NULL);
  `);
  db.close();

  const tasks = scanControlCenterTasks(Date.now(), dbPath);
  assert.equal(tasks.length, 2); // 连续的 nothing 去重只留最新一条
  const runTask = tasks.find(t => t.id === 'control-center-run-3');
  const checkTask = tasks.find(t => t.id === 'control-center-run-2');
  assert.equal(runTask.state, 'running');
  assert.equal(runTask.source, 'control-center');
  assert.equal(runTask.project, '中控台');
  assert.equal(checkTask.state, 'completed');
  assert.equal(checkTask.activity, '没有待处理的任务');
});

test('中控台任务：引擎连续失败停下的（cancelled）算没跑成，等重试的（queued 且试过）算等待，不显示成已完成', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-hub-'));
  const dbPath = join(dir, 'hub.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE runs(id INTEGER PRIMARY KEY, rule TEXT, agent TEXT, state TEXT, attempts INTEGER, created_at TEXT, finished_at TEXT, summary TEXT, error TEXT);
    INSERT INTO runs VALUES (1, '每周整理', 'weekly', 'cancelled', 10, '2026-11-11T01:00:00Z', '2026-11-11T09:00:00Z', NULL, 'agy 超时');
    INSERT INTO runs VALUES (2, '引擎自检', 'selftest', 'queued', 2, '2026-11-11T02:00:00Z', NULL, NULL, '读不到看板');
    INSERT INTO runs VALUES (3, '每周整理', 'weekly', 'done', 1, '2026-11-11T03:00:00Z', '2026-11-11T03:00:05Z', '周报发了', NULL);
  `);
  db.close();
  const tasks = scanControlCenterTasks(Date.now(), dbPath);
  const of = id => tasks.find(t => t.id === `control-center-run-${id}`);
  assert.deepEqual([of(1).state, of(1).activity], ['interrupted', 'agy 超时']);
  assert.equal(of(2).state, 'waiting');
  assert.match(of(2).activity, /等重试（已试 2 次）：读不到看板/);
  assert.equal(of(3).state, 'completed');
});

test('中控台规则：读取 schedules 与 rules.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-rules-'));
  const dbPath = join(dir, 'hub.db');
  const rulesPath = join(dir, 'rules.json');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE schedules(rule TEXT, cron TEXT, next_at TEXT);
    INSERT INTO schedules VALUES ('每周整理', '0 20 * * 0', '2026-11-11T03:00:00Z');
  `);
  db.close();

  writeFileSync(rulesPath, JSON.stringify({
    rules: [
      { name: '每周整理', when: { cron: '0 20 * * 0' } },
      { name: '引擎自检', when: { types: ['cc.selftest'] } }
    ]
  }));

  const automations = scanControlCenterAutomations(dbPath, rulesPath);
  assert.equal(automations.length, 2);
  assert.equal(automations[0].name, '每周整理');
  assert.equal(automations[0].schedule, '0 20 * * 0');
  assert.equal(automations[0].kind, '中控台定时');
  assert.equal(automations[1].name, '引擎自检');
  assert.equal(automations[1].kind, '中控台规则');
});

test('中控台常驻进程识别', () => {
  const rows = [
    { pid: 101, ppid: 1, elapsed: '10:00', elapsedSeconds: 600, cpuPercent: 0.1, rssKb: 40000, command: '/usr/local/bin/node /Users/demo/Documents/control-center/server/server.mjs' },
    { pid: 102, ppid: 101, elapsed: '10:00', elapsedSeconds: 600, cpuPercent: 0.2, rssKb: 45000, command: '/usr/local/bin/node /path/agent-autoloop.ts up' },
    { pid: 103, ppid: 1, elapsed: '05:00', elapsedSeconds: 300, cpuPercent: 0.5, rssKb: 30000, command: '/Applications/中控台.app/Contents/MacOS/ControlCenter' },
    { pid: 999, ppid: 1, elapsed: '01:00', elapsedSeconds: 60, cpuPercent: 0.0, rssKb: 5000, command: '/bin/ps -axo' },
  ];
  const procs = scanControlCenterProcesses(rows);
  assert.equal(procs.length, 3);
  assert.equal(procs[0].label, '中控台主服务 (127.0.0.1:4800)');
  assert.equal(procs[1].label, '中控台调度引擎 (agent-autoloop)');
  assert.equal(procs[2].label, '中控台应用窗口');
});

test('目录不存在时返回空，隔离模式下不扫描默认宿主对话目录', () => {
  assert.deepEqual(scanClaudeTasks(Date.now(), '/nonexistent/x'), []);
  assert.deepEqual(scanAntigravityTasks(Date.now(), '/nonexistent/y'), []);
  assert.deepEqual(scanControlCenterTasks(Date.now(), '/nonexistent/z.db'), []);
  assert.deepEqual(scanControlCenterAutomations('/nonexistent/a.db', '/nonexistent/b.json'), []);

  const isolated = mkdtempSync(join(tmpdir(), 'cc-isolated-'));
  const probe = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import assert from 'node:assert/strict';
     import { scanClaudeTasks, scanAntigravityTasks } from './server/sentinel/other-agents.ts';
     assert.deepEqual(scanClaudeTasks(Date.now()), []);
     assert.deepEqual(scanAntigravityTasks(Date.now()), []);`,
  ], { env: { ...process.env, CC_LOCAL: isolated }, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});
