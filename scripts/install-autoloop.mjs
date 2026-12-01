// 装二期引擎 agent-autoloop：钉死版本，整个放进 config.autoloopHome，删这个文件夹就卸干净。
// 不用它自带的 install.sh：那个装最新版，还会往 PATH 放命令。这里设了 AGENT_AUTOLOOP_HOME，它也不碰 ~/.claude、~/.codex 的技能目录。
// 不装 launchd（--no-service）：中控台服务跟着起停，开机自启要用户另外同意。规则先写好再 init，它就不会打开桌面通知通道。
// 规则在 autoloop-rules.mjs。不打印钥匙和 open_id。
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { config } from '../server/config.mjs';
import { buildRules } from './autoloop-rules.mjs';

const VERSION = 'v1.4.1';
const COMMIT = 'bf07d8d5f492878b0a84a206e294545b00148275';
const REPO = process.env.CC_AUTOLOOP_REPO || 'https://github.com/KKKKhazix/agent-autoloop.git'; // 测试时指向本地副本
const PORT = process.env.CC_AUTOLOOP_PORT || '3350';
const HOME = config.autoloopHome, APP = path.join(HOME, 'app'), BIN = path.join(APP, 'bin', 'agent-autoloop.ts');

function fail(message) {
  console.error(message);
  process.exit(1);
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.status !== 0) fail(`${path.basename(cmd)} ${args.slice(0, 3).join(' ')} 没成功：${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
  return r.stdout;
}
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CC_'))), AGENT_AUTOLOOP_HOME: HOME };
const cli = (...args) => run(process.execPath, ['--disable-warning=ExperimentalWarning', BIN, ...args], { env, cwd: HOME });

if (Number(process.versions.node.split('.')[0]) < 24) fail(`引擎要 Node 24 以上，现在是 ${process.version}`);
if (existsSync(path.join(HOME, 'config.json'))) fail(`已经装过了：${HOME}`);
const owner = (() => {
  try {
    return JSON.parse(readFileSync(path.join(config.localDir, 'feishu.json'), 'utf8')).owner;
  } catch {
    return null;
  }
})();
if (!owner) fail('还不知道飞书主人是谁：先在手机上给机器人发一条消息，再来装。');

mkdirSync(HOME, { recursive: true, mode: 0o700 });
chmodSync(HOME, 0o700);
rmSync(APP, { recursive: true, force: true });
run('git', ['-c', 'advice.detachedHead=false', 'clone', '--quiet', '--depth', '1', '--branch', VERSION, '--', REPO, APP]);
const got = run('git', ['-C', APP, 'rev-parse', 'HEAD']).trim();
if (got !== COMMIT) {
  rmSync(APP, { recursive: true, force: true });
  fail(`${VERSION} 的提交不是当初审过的那个（${got.slice(0, 7)}），不装。`);
}

// 接单程序的名字和它 init 时算的一样；对不上的话 init 之后改回来
const workerName = hostname().toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]/g, '-').replace(/^[^a-z]+/, '') || 'this-machine';
const rules = worker => buildRules({ worker, answerers: [owner], home: HOME });
mkdirSync(path.join(HOME, 'work'), { recursive: true });
const RULES = path.join(HOME, 'rules.json');
writeFileSync(RULES, JSON.stringify(rules(workerName), null, 2) + '\n', { mode: 0o600 });
cli('init', '--command', 'true', '--port', PORT, '--no-service');

const cfgFile = path.join(HOME, 'config.json');
const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
if (cfg.worker.name !== workerName) writeFileSync(RULES, JSON.stringify(rules(cfg.worker.name), null, 2) + '\n', { mode: 0o600 });
cfg.worker.capacity = 1; // 这台 Mac 一次只跑一个
writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });

const keyOf = out => out.trim().split(/\s+/).at(-1);
writeFileSync(path.join(HOME, 'control-center.json'), JSON.stringify({ channelKey: keyOf(cli('key', 'new', 'channel', 'feishu')), sourceKey: keyOf(cli('key', 'new', 'source', 'cc')) }, null, 2) + '\n', { mode: 0o600 });

console.log(`引擎 ${VERSION} 装好了：${HOME}\n没有装 launchd，没有往 PATH 放命令。重开中控台.app 后它会跟着起来；手机上发「引擎测试」试一次。`);
