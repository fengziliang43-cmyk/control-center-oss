// 本机任务和存储只读接口；手动深度扫描只认回环地址。
import { readFileSync } from 'node:fs';
import { collectStatus } from './sentinel/collector.ts';
import { getStorageSnapshot, startStorageScan } from './sentinel/storage-snapshot.ts';
import { isLoopback } from './lib/net.mjs';

function onlyFields(payload, allowed) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('请求格式错误');
  if (Object.keys(payload).some(field => !allowed.includes(field))) throw new Error('请求包含未授权字段');
  return payload;
}

// 处理了就返回 true；不是哨塔的路径返回 false，交给外层
export async function handleSentinel(req, res, p, { send, readBody }) {
  if (!p.startsWith('/api/sentinel/')) return false;
  const get = req.method === 'GET' || req.method === 'HEAD';
  const post = req.method === 'POST';
  const fixture = process.env.CC_SENTINEL_FIXTURE;
  if (fixture && ((get && ['/api/sentinel/status', '/api/sentinel/storage-scan'].includes(p)) || (post && p === '/api/sentinel/storage-scan'))) {
    if (post) { send(res, 400, { error: '演示里不能扫描' }); return true; }
    try {
      const status = JSON.parse(readFileSync(fixture, 'utf8'));
      send(res, 200, p === '/api/sentinel/status' ? status : { storage: status.storage });
    } catch {
      send(res, 503, { error: '读不到演示本机数据' });
    }
    return true;
  }
  // 手动扫描只认本机；看状态不受影响
  if (!get && !isLoopback(req.socket?.remoteAddress)) {
    send(res, 403, { error: '只能在 Mac 上操作' });
    return true;
  }

  if (p === '/api/sentinel/status' && get) {
    try {
      send(res, 200, collectStatus());
    } catch {
      send(res, 503, { error: '暂时无法读取本机任务状态' });
    }
    return true;
  }

  if (p === '/api/sentinel/storage-scan' && (get || post)) {
    if (get) {
      send(res, 200, { storage: getStorageSnapshot() });
      return true;
    }
    try {
      onlyFields(await readBody(req, 256), []);
      const storage = startStorageScan();
      send(res, storage.scanState === 'running' ? 202 : 200, { storage });
    } catch (err) {
      send(res, 400, { error: err instanceof Error ? err.message : '无法启动只读存储扫描' });
    }
    return true;
  }

  send(res, 404, { error: 'not found' });
  return true;
}
