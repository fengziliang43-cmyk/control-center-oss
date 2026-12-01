// 假飞书：令牌、长连接地址、长连接、发消息、改消息、回复、历史消息。全是假数据，不碰真飞书。
// 帧的格式照 server/lib/feishu-frame.mjs；回执里的 data 是 base64 的 JSON（照官方 Node SDK 的 ws-client）。
import http from 'node:http';
import { createHash } from 'node:crypto';
import { FRAME_DATA, decodeFrame, encodeFrame } from '../../server/lib/feishu-frame.mjs';

// groupHistory：群聊的历史消息，{ 群 ID: [消息] }，测试中途可以往里加
export function createFakeFeishu({ app, owner, chat, history = [], groupHistory = {} }) {
  const replies = []; // 中控台回复了什么：{ messageId, text, content, msgType }
  const pushed = []; // 中控台主动发的消息：{ messageId, receiveId, idType, msgType, card, uuid }
  const patches = []; // 中控台改过的消息：{ messageId, card }
  const frames = []; // 中控台经长连接发来的帧
  const historyQueries = [];
  let site, ws = null, wsBuf = Buffer.alloc(0), seq = 100n, upgrades = 0, clicks = 0;
  const fake = { failPush: false };

  // WebSocket：握手、发不带掩码的二进制帧、读客户端带掩码的帧
  function wsSend(payload) {
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x82, len]) : Buffer.from([0x82, 126, len >> 8, len & 255]);
    ws.write(Buffer.concat([head, Buffer.from(payload)]));
  }
  function onWsData(chunk) {
    wsBuf = Buffer.concat([wsBuf, chunk]);
    while (wsBuf.length >= 2) {
      const opcode = wsBuf[0] & 0x0f, masked = wsBuf[1] & 0x80;
      let len = wsBuf[1] & 0x7f, off = 2;
      if (len === 126) { if (wsBuf.length < 4) return; len = wsBuf.readUInt16BE(2); off = 4; }
      if (len === 127) { if (wsBuf.length < 10) return; len = Number(wsBuf.readBigUInt64BE(2)); off = 10; }
      const mask = masked ? wsBuf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      if (wsBuf.length < off + len) return;
      const data = Buffer.from(wsBuf.subarray(off, off + len));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      wsBuf = wsBuf.subarray(off + len);
      if (opcode === 2) frames.push(decodeFrame(data));
    }
  }

  function route(req, res, body) {
    const json = data => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const url = new URL(req.url, 'http://feishu.test');
    if (url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      const b = JSON.parse(body);
      return json(b.app_id === app.id && b.app_secret === app.secret ? { code: 0, tenant_access_token: 't-test', expire: 7200 } : { code: 10014, msg: 'app secret invalid' });
    }
    if (url.pathname === '/callback/ws/endpoint') {
      const b = JSON.parse(body);
      if (b.AppID !== app.id || b.AppSecret !== app.secret) return json({ code: 514, msg: 'auth failed' });
      return json({ code: 0, data: { URL: `ws://127.0.0.1:${site.address().port}/ws?device_id=d1&service_id=42`, ClientConfig: { PingInterval: 120, ReconnectCount: -1, ReconnectInterval: 120, ReconnectNonce: 30 } } });
    }
    if (req.headers.authorization !== 'Bearer t-test') return json({ code: 99991663, msg: 'token invalid' });
    if (url.pathname === '/open-apis/im/v1/messages' && req.method === 'POST') {
      if (fake.failPush) return json({ code: 230001, msg: 'card is invalid' });
      const b = JSON.parse(body);
      // 飞书按 uuid 去重：同一个 uuid 再发一次，拿回原来那条
      const same = pushed.find(p => p.uuid === b.uuid);
      if (same) return json({ code: 0, data: { message_id: same.messageId } });
      const messageId = `om_p${pushed.length + 1}`;
      pushed.push({ messageId, receiveId: b.receive_id, idType: url.searchParams.get('receive_id_type'), msgType: b.msg_type, card: JSON.parse(b.content), uuid: b.uuid });
      return json({ code: 0, data: { message_id: messageId } });
    }
    const patch = url.pathname.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)$/);
    if (patch && req.method === 'PATCH') {
      patches.push({ messageId: decodeURIComponent(patch[1]), card: JSON.parse(JSON.parse(body).content) });
      return json({ code: 0, data: {} });
    }
    const reply = url.pathname.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/);
    if (reply && req.method === 'POST') {
      const b = JSON.parse(body);
      replies.push({ messageId: decodeURIComponent(reply[1]), text: JSON.parse(b.content).text, content: JSON.parse(b.content), msgType: b.msg_type });
      return json({ code: 0, data: { message_id: `om_r${replies.length}` } });
    }
    if (url.pathname === '/open-apis/im/v1/messages' && req.method === 'GET') {
      historyQueries.push(Object.fromEntries(url.searchParams));
      return json({ code: 0, data: { items: groupHistory[url.searchParams.get('container_id')] ?? history, has_more: false } });
    }
    json({ code: 404, msg: 'unknown' });
  }

  Object.defineProperties(fake, {
    connected: { get: () => ws !== null },
    upgrades: { get: () => upgrades },
    url: { get: () => `http://127.0.0.1:${site.address().port}` },
  });
  return Object.assign(fake, {
    replies, pushed, patches, frames, historyQueries,
    async listen() {
      site = http.createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => route(req, res, body));
      });
      site.on('upgrade', (req, socket) => {
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        ws = socket;
        upgrades += 1;
        socket.on('data', onWsData);
        socket.on('error', () => {});
      });
      await new Promise(r => site.listen(0, '127.0.0.1', r));
    },
    close() {
      ws?.destroy();
      site?.close();
    },
    event: (messageId, { text, openId = owner, type = 'text', content } = {}) => ({
      schema: '2.0', header: { event_id: `ev_${messageId}`, event_type: 'im.message.receive_v1', create_time: String(Date.now()) },
      event: {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: { message_id: messageId, chat_id: chat, chat_type: 'p2p', message_type: type, content: content ?? JSON.stringify({ text }), create_time: String(Date.now()) },
      },
    }),
    // 群里的消息。自定义机器人发的 senderType 不是 user（官方文档：用 sender_type 区分人和机器人）
    groupEvent: (messageId, { text, chatId = 'oc_group', senderType = 'app', type = 'text', content } = {}) => ({
      schema: '2.0', header: { event_id: `ev_${messageId}`, event_type: 'im.message.receive_v1', create_time: String(Date.now()) },
      event: {
        sender: { sender_id: {}, sender_type: senderType },
        message: { message_id: messageId, chat_id: chatId, chat_type: 'group', message_type: type, content: content ?? JSON.stringify({ text }), create_time: String(Date.now()) },
      },
    }),
    // 断开长连接，服务会自己重连，重连后补拉
    dropConnection() {
      ws?.destroy();
      ws = null;
    },
    clickEvent: ({ openId = owner, chatId = chat, value, messageId = 'om_sent_card', eventId } = {}) => ({
      schema: '2.0', header: { event_id: eventId ?? `ev_click_${++clicks}`, event_type: 'card.action.trigger', create_time: String(Date.now()) },
      event: { operator: { open_id: openId }, token: 'c-token', action: { tag: 'interactive_container', value }, context: { open_message_id: messageId, open_chat_id: chatId } },
    }),
    // 推一个事件；parts > 1 时拆成几片发，模拟飞书的分片
    push(ev, parts = 1) {
      const bytes = Buffer.from(JSON.stringify(ev));
      const size = Math.ceil(bytes.length / parts), id = seq++;
      for (let i = 0; i < parts; i++) {
        wsSend(encodeFrame({
          SeqID: id, LogID: 7n, service: 42, method: FRAME_DATA, payload: bytes.subarray(i * size, (i + 1) * size),
          headers: [{ key: 'type', value: 'event' }, { key: 'message_id', value: `msg-${id}` }, { key: 'sum', value: String(parts) }, { key: 'seq', value: String(i) }, { key: 'trace_id', value: 't' }],
        }));
      }
      return id;
    },
    acksFor: id => frames.filter(f => f.method === FRAME_DATA && f.SeqID === id),
    ackBody(ack) {
      const b = JSON.parse(Buffer.from(ack.payload).toString());
      return { code: b.code, result: b.data ? JSON.parse(Buffer.from(b.data, 'base64').toString()) : null };
    },
  });
}
