// agy 公共部分：每一步可以单独限时，超时后交回看得懂的原因。用假的 agy，不花额度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOGS } from '../server/lib/agy.mjs';

test('runAgy：按步传入 timeoutMs，超时后返回可读的超时原因和错误输出最后一行', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cc-agy-timeout-'));
  const fakeAgy = path.join(tmp, 'fake-agy.mjs');
  const logName = `test-timeout-${process.pid}`;
  const libUrl = new URL('../server/lib/agy.mjs', import.meta.url).href;
  try {
    writeFileSync(fakeAgy, `#!${process.execPath}\nconsole.error('root agent idle; waiting for 1 background task(s) to finish');\nsetTimeout(() => {}, 10_000);\n`);
    chmodSync(fakeAgy, 0o755);
    const code = `import { runAgy } from ${JSON.stringify(libUrl)}; const r = runAgy({ prompt: '打分吧。', cwd: ${JSON.stringify(tmp)}, logName: ${JSON.stringify(logName)}, timeoutMs: 3000 }); console.log(JSON.stringify(r));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CC_AGY_BIN: fakeAgy }, encoding: 'utf8', timeout: 15_000 });
    assert.equal(r.status, 0, r.stderr);
    const res = JSON.parse(r.stdout.trim());
    assert.equal(res.ok, false);
    assert.match(res.why, /agy 超时（超过 1 分钟）：root agent idle; waiting for 1 background task\(s\) to finish/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(path.join(LOGS, `${logName}.log`), { force: true });
  }
});
