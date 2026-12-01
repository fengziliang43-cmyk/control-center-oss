import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleSentinel } from '../../server/sentinel-routes.mjs';

test('演示哨塔直接返回假数据，拒绝扫描且不回退到本机', async () => {
  const previous = process.env.CC_SENTINEL_FIXTURE;
  process.env.CC_SENTINEL_FIXTURE = 'tests/fixtures/sentinel-status.json';
  const fixture = JSON.parse(readFileSync(process.env.CC_SENTINEL_FIXTURE, 'utf8'));
  const request = async (method, route, address = '127.0.0.1') => {
    const res = {};
    const handled = await handleSentinel({ method, socket: { remoteAddress: address } }, res, route, {
      send(target, code, body) { Object.assign(target, { code, body }); },
      readBody() { assert.fail('演示请求不应读取扫描请求正文'); },
    });
    assert.equal(handled, true);
    return res;
  };
  try {
    assert.deepEqual(await request('GET', '/api/sentinel/status'), { code: 200, body: fixture });
    assert.deepEqual(await request('GET', '/api/sentinel/storage-scan'), { code: 200, body: { storage: fixture.storage } });
    assert.deepEqual(await request('POST', '/api/sentinel/storage-scan'), { code: 400, body: { error: '演示里不能扫描' } });
    process.env.CC_SENTINEL_FIXTURE = 'tests/fixtures/missing-sentinel.json';
    assert.deepEqual(await request('GET', '/api/sentinel/status'), { code: 503, body: { error: '读不到演示本机数据' } });
    assert.deepEqual(await request('GET', '/api/sentinel/storage-scan'), { code: 503, body: { error: '读不到演示本机数据' } });
    delete process.env.CC_SENTINEL_FIXTURE;
    assert.deepEqual(await request('POST', '/api/sentinel/storage-scan', '192.0.2.1'), { code: 403, body: { error: '只能在 Mac 上操作' } });
    assert.deepEqual(await request('GET', '/api/sentinel/services/demo'), { code: 404, body: { error: 'not found' } });
    assert.deepEqual(await request('GET', '/api/sentinel/storage-action'), { code: 404, body: { error: 'not found' } });
  } finally {
    if (previous === undefined) delete process.env.CC_SENTINEL_FIXTURE;
    else process.env.CC_SENTINEL_FIXTURE = previous;
  }
});
