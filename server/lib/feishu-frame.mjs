// 飞书长连接的数据帧（pbbp2.Frame）：手写 protobuf 编解码，不装依赖。
// 字段编号照飞书官方 Node SDK（larksuite/node-sdk 的 ws-client/proto-buf/pbbp2.js）：
//   Header { 1 key: string, 2 value: string }
//   Frame  { 1 SeqID: uint64, 2 LogID: uint64, 3 service: int32, 4 method: int32, 5 headers: Header[],
//            6 payloadEncoding: string, 7 payloadType: string, 8 payload: bytes, 9 LogIDNew: string }
// method：0 = 控制帧（ping / pong），1 = 数据帧（事件）。SeqID、LogID 可能超过 2^53，用 BigInt 存。

export const FRAME_CONTROL = 0;
export const FRAME_DATA = 1;

const te = new TextEncoder();
const td = new TextDecoder();

function varint(value) {
  let v = BigInt.asUintN(64, BigInt(value)); // int32 负数照 protobuf 规矩写成 64 位补码
  const out = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

const field = (no, bytes) => [...varint((no << 3) | 2), ...varint(bytes.length), ...bytes];
const varintField = (no, value) => [...varint(no << 3), ...varint(value)];

export function encodeFrame(f) {
  const out = [
    ...varintField(1, f.SeqID ?? 0), ...varintField(2, f.LogID ?? 0),
    ...varintField(3, f.service ?? 0), ...varintField(4, f.method ?? 0),
  ];
  for (const h of f.headers ?? []) out.push(...field(5, [...field(1, te.encode(h.key)), ...field(2, te.encode(h.value))]));
  if (f.payloadEncoding) out.push(...field(6, te.encode(f.payloadEncoding)));
  if (f.payloadType) out.push(...field(7, te.encode(f.payloadType)));
  if (f.payload) out.push(...field(8, f.payload));
  if (f.LogIDNew) out.push(...field(9, te.encode(f.LogIDNew)));
  return Uint8Array.from(out);
}

function readVarint(buf, pos) {
  let value = 0n, shift = 0n, byte;
  do {
    if (pos >= buf.length || shift > 63n) throw new Error('飞书帧不完整');
    byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  return [value, pos];
}

// 逐个字段读；认识的放进对象，不认识的按类型跳过（以后飞书加字段也不会读坏）
function readFields(buf, onVarint, onBytes) {
  let pos = 0;
  while (pos < buf.length) {
    let tag;
    [tag, pos] = readVarint(buf, pos);
    const no = Number(tag >> 3n), wire = Number(tag & 7n);
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(buf, pos);
      onVarint(no, v);
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      const end = pos + Number(len);
      if (end > buf.length) throw new Error('飞书帧不完整');
      onBytes(no, buf.subarray(pos, end));
      pos = end;
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4;
    } else {
      throw new Error(`飞书帧里有不认识的字段类型 ${wire}`);
    }
  }
}

export function decodeFrame(buf) {
  const f = { SeqID: 0n, LogID: 0n, service: 0, method: 0, headers: [], payloadEncoding: '', payloadType: '', payload: new Uint8Array(0), LogIDNew: '' };
  readFields(buf, (no, v) => {
    if (no === 1) f.SeqID = v;
    else if (no === 2) f.LogID = v;
    else if (no === 3) f.service = Number(BigInt.asIntN(32, v));
    else if (no === 4) f.method = Number(BigInt.asIntN(32, v));
  }, (no, bytes) => {
    if (no === 5) {
      const h = { key: '', value: '' };
      readFields(bytes, () => {}, (hn, hb) => {
        if (hn === 1) h.key = td.decode(hb);
        else if (hn === 2) h.value = td.decode(hb);
      });
      f.headers.push(h);
    } else if (no === 6) f.payloadEncoding = td.decode(bytes);
    else if (no === 7) f.payloadType = td.decode(bytes);
    else if (no === 8) f.payload = Uint8Array.from(bytes);
    else if (no === 9) f.LogIDNew = td.decode(bytes);
  });
  return f;
}

export const headerOf = (frame, key) => frame.headers.find(h => h.key === key)?.value;
