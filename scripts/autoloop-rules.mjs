// 引擎的规则都写在这里（装的目录里的 rules.json 不进 Git），装引擎时用它生成。
// 加了规则跑 npm run autoloop:rules：写进已经装好的引擎，中台看到文件变了自己换上；写错了旧规则继续跑，它会推一张卡片说错在哪。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../server/config.mjs';
import { writeJson } from '../server/lib/store.mjs';

export function buildRules({ worker, answerers, home }) {
  const work = path.join(home, 'work');
  const script = (name, ...args) => [process.execPath, path.join(config.root, 'scripts', name), ...args];
  return {
    timezone: 'Asia/Shanghai',
    sources: { cc: { name: '中控台' } },
    agents: {
      selftest: { name: '引擎自检（不调模型）', worker, use: 'command', command: script('autoloop-selftest.mjs'), timeout: 2 },
      // 每周整理（用户 11-15 定）：每周日北京 20:00 查看板和长项目卡，agy 出建议，用户在飞书上批；限时 90 分钟
      weekly: { name: '每周整理（agy 出建议，用户在飞书上批）', worker, use: 'command', command: script('weekly-tidy.mjs'), timeout: 90 },
    },
    channels: { feishu: { name: '飞书', answerers } },
    rules: [
      { name: '引擎自检', when: { source: 'cc', types: ['cc.selftest'] }, to: 'selftest', cwd: work },
      { name: '每周整理', when: { cron: '0 20 * * 0' }, to: 'weekly', cwd: work },
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const home = config.autoloopHome, file = path.join(home, 'rules.json');
  // 这两样是这台 Mac 自己的（接单程序的名字、飞书主人），从现在的规则里接着用
  const current = JSON.parse(readFileSync(file, 'utf8'));
  await writeJson(file, buildRules({ worker: current.agents.selftest.worker, answerers: current.channels.feishu.answerers, home }), { mode: 0o600 });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CC_'))), AGENT_AUTOLOOP_HOME: home };
  const bin = path.join(home, 'app', 'bin', 'agent-autoloop.ts');
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', bin, 'check'], { env, cwd: home, encoding: 'utf8' });
  process.stdout.write(r.stdout || r.stderr);
  process.exit(r.status ?? 1);
}
