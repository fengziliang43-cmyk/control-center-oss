// 引擎和它启动的脚本拿到的环境变量：看板、笔记库这些设置要跟网页一致，钥匙一律不给。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubEnv } from '../server/autoloop.mjs';

test('hubEnv：放过 CC_TODO、CC_VAULT、CC_LOCAL、CC_TZ、CC_NAME，去掉钥匙和测试用的变量', () => {
  const env = hubEnv({
    PATH: '/bin', CC_TODO: '/x/TODO.md', CC_VAULT: '/x', CC_LOCAL: '/l', CC_TZ: 'Asia/Tokyo', CC_NAME: '小明',
    CC_DEEPSEEK_KEY: 'k1', CC_FEISHU_APP_ID: 'a', CC_FEISHU_APP_SECRET: 's', CC_AUTOLOOP_OWNER_KEY: 'k2', CC_NOW: '2026-01-01',
  });
  assert.deepEqual(Object.keys(env).filter(k => k.startsWith('CC_')).sort(), ['CC_LOCAL', 'CC_NAME', 'CC_TODO', 'CC_TZ', 'CC_VAULT']);
  assert.equal(env.CC_TODO, '/x/TODO.md');
  assert.equal(env.PATH, '/bin');
  assert.ok(env.AGENT_AUTOLOOP_HOME);
});
