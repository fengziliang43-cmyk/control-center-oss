// 本机保护：Host 只认本机地址；控制类接口只认回环地址，别处来的一律拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed, isLoopback } from '../server/lib/net.mjs';
import { handleSentinel } from '../server/sentinel-routes.mjs';

const OTHER = '192.168.1.8';

test('Host 只认本机地址', () => {
  for (const h of ['127.0.0.1:4800', 'localhost:4800', 'LOCALHOST:4800', '[::1]:4800']) assert.ok(hostAllowed(h, 4800), h);
  for (const h of ['192.168.1.8:4800', '100.80.1.2:4800', 'evil.example:4800', '127.0.0.1:4801', '[::1]:4801', '', undefined]) {
    assert.equal(hostAllowed(h, 4800), false, String(h));
  }
});

test('只有回环地址算在 Mac 本机', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.ok(isLoopback(a), a);
  for (const a of [OTHER, '100.101.102.103', undefined]) assert.equal(isLoopback(a), false, String(a));
});

// 假的请求和回应：记下回了什么；控制类接口必须在读请求内容之前就拒绝
function call(handler, method, path, remoteAddress, body = {}) {
  const sent = [];
  const req = { method, socket: { remoteAddress }, headers: {} };
  const readBody = async () => { if (remoteAddress === OTHER) throw new Error('非本机来的控制请求不该被读'); return body; };
  return handler(req, {}, path, { send: (_res, status, data) => sent.push([status, data]), readBody }).then(handled => ({ handled, sent }));
}

test('非本机来的：启停服务、深度扫描、存储操作都被拒绝', async () => {
  for (const path of ['/api/sentinel/services/career-radar', '/api/sentinel/services/demo-service', '/api/sentinel/storage-scan', '/api/sentinel/storage-action']) {
    const { handled, sent } = await call(handleSentinel, 'POST', path, OTHER);
    assert.equal(handled, true, path);
    assert.deepEqual(sent, [[403, { error: '只能在 Mac 上操作' }]], path);
  }
});

test('在 Mac 本机：扫描请求检查字段，已移除的服务接口返回 404', async () => {
  const { sent } = await call(handleSentinel, 'POST', '/api/sentinel/storage-scan', '127.0.0.1', { action: 'restart' });
  assert.deepEqual(sent, [[400, { error: '请求包含未授权字段' }]]);
  const removed = await call(handleSentinel, 'POST', '/api/sentinel/services/career-radar', '127.0.0.1', { action: 'restart' });
  assert.deepEqual(removed.sent, [[404, { error: 'not found' }]]);
});
