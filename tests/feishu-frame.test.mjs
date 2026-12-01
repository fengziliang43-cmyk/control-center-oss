// 飞书长连接的帧：字节照 protobuf 规则和官方 SDK 的字段编号、顺序；读回来字段不丢，坏帧要报错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_CONTROL, FRAME_DATA, decodeFrame, encodeFrame, headerOf } from '../server/lib/feishu-frame.mjs';

const bytesOf = s => [...Buffer.from(s)];

test('心跳帧的字节：SeqID、LogID、service、method 总是写，header 是 type=ping', () => {
  const bytes = encodeFrame({ service: 1, method: FRAME_CONTROL, headers: [{ key: 'type', value: 'ping' }] });
  assert.deepEqual([...bytes], [
    0x08, 0x00, 0x10, 0x00, 0x18, 0x01, 0x20, 0x00,
    0x2a, 0x0c, 0x0a, 0x04, ...bytesOf('type'), 0x12, 0x04, ...bytesOf('ping'),
  ]);
});

test('数据帧来回一趟：大的 SeqID、几个 header、payload 都原样读回来', () => {
  const frame = {
    SeqID: 2n ** 63n + 5n, LogID: 300n, service: 42, method: FRAME_DATA,
    headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: 'm-1' }, { key: 'sum', value: '2' }],
    payload: Buffer.from('{"中文":"可以"}'), LogIDNew: 'log-1',
  };
  const back = decodeFrame(encodeFrame(frame));
  assert.equal(back.SeqID, frame.SeqID);
  assert.equal(back.LogID, 300n);
  assert.deepEqual([back.service, back.method, back.LogIDNew], [42, FRAME_DATA, 'log-1']);
  assert.deepEqual(back.headers, frame.headers);
  assert.equal(headerOf(back, 'message_id'), 'm-1');
  assert.equal(Buffer.from(back.payload).toString(), '{"中文":"可以"}');
});

test('负数 service 按 int32 读回来；不认识的字段跳过；截断的帧报错', () => {
  assert.equal(decodeFrame(encodeFrame({ service: -3, method: 0 })).service, -3);
  const withExtra = Uint8Array.from([...encodeFrame({ service: 7, method: 1 }), 0x78, 0x05, 0x85, 0x01, 1, 2, 3, 4]);
  assert.equal(decodeFrame(withExtra).service, 7);
  const full = encodeFrame({ service: 1, method: 1, payload: Buffer.from('abcdef') });
  assert.throws(() => decodeFrame(full.subarray(0, full.length - 2)), /不完整/);
});
