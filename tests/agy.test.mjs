// agy 公共部分：每一步可以单独限时，超时后交回看得懂的原因。用假的 agy，不花额度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanAgyEnv, LOGS } from '../server/lib/agy.mjs';
import { hubEnv } from '../server/autoloop.mjs';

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

test('cleanAgyEnv 与 hubEnv：清理继承的 agent 临时代理、失效证书与 PATH 片段，保留正常环境与白名单配置', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cc-agy-env-'));
  const validCert = path.join(tmp, 'corp.pem');
  writeFileSync(validCert, 'cert');
  try {
    const cleaned = cleanAgyEnv({
      PATH: '/usr/bin:/var/folders/x/T/agy-plugin-cli-123:/opt/homebrew/bin',
      HTTP_PROXY: 'http://127.0.0.1:54443',
      HTTPS_PROXY: 'http://127.0.0.1:54443',
      http_proxy: 'http://127.0.0.1:54443',
      https_proxy: 'http://127.0.0.1:54443',
      SSL_CERT_FILE: '/var/folders/x/T/proxy_cert_999.pem',
      NODE_EXTRA_CA_CERTS: path.join(tmp, 'missing.pem'),
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
      JETSKI_APP_DATA_DIR: '/tmp/jetski',
      AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP: '1',
      CHROME_DEVTOOLS_MCP_JS: '/tmp/x.js',
      HOME: '/home/demo',
    });
    assert.equal(cleaned.PATH, '/usr/bin:/opt/homebrew/bin');
    assert.equal(cleaned.HOME, '/home/demo');
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'ANTIGRAVITY_LS_ADDRESS', 'JETSKI_APP_DATA_DIR', 'AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP', 'CHROME_DEVTOOLS_MCP_JS']) {
      assert.equal(Object.hasOwn(cleaned, k), false, k);
    }

    const normal = cleanAgyEnv({
      PATH: '/usr/bin:/opt/homebrew/bin',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      SSL_CERT_FILE: validCert,
    });
    assert.equal(normal.HTTP_PROXY, 'http://127.0.0.1:7897');
    assert.equal(normal.SSL_CERT_FILE, validCert);

    const hub = hubEnv({
      PATH: '/usr/bin:/tmp/agy-plugin-cli-456',
      HTTP_PROXY: 'http://127.0.0.1:54443',
      ANTIGRAVITY_AGENT: '1',
      CC_TODO: '/tmp/todo.md',
      CC_DEEPSEEK_KEY: 'secret',
      HOME: '/home/demo',
    });
    assert.equal(hub.PATH, '/usr/bin');
    assert.equal(hub.CC_TODO, '/tmp/todo.md');
    assert.equal(Object.hasOwn(hub, 'HTTP_PROXY'), false);
    assert.equal(Object.hasOwn(hub, 'ANTIGRAVITY_AGENT'), false);
    assert.equal(Object.hasOwn(hub, 'CC_DEEPSEEK_KEY'), false);
    assert.ok(hub.AGENT_AUTOLOOP_HOME);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
