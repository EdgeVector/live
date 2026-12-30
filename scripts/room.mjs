// Faithful local harness of cloud_live's room: join, presence, sealed relay.
// It does not call LastDB Cloud. A join is accepted when the ask names this
// database and a 64-hex signer. Unknown JSON fields are ignored, matching room.js.

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { acceptKey, encodeClose, encodeText, FrameReader } from './ws.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const JOIN_MS = 5_000;
const PASS_MS = 10 * 60_000;
const MOST_PEOPLE = 16;
const MOST_CHARS = 6000;
const PER_SECOND = 20;

export async function startRoom({ passMs = PASS_MS } = {}) {
  const sockets = new Set();
  const seen = [];
  const server = createServer((_req, res) => { res.writeHead(426); res.end('websocket only'); });

  server.on('upgrade', (req, socket) => {
    const found = /^\/v1\/([0-9a-f]{64})$/.exec(new URL(req.url, 'http://127.0.0.1').pathname);
    if (!found || req.headers.upgrade !== 'websocket') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    attach(socket, found[1]);
  });

  function members() {
    const now = Date.now();
    return [...sockets].filter((s) => s.open && s.until > now);
  }

  function tell(message, except) {
    const text = JSON.stringify(message);
    for (const m of members()) if (m !== except) m.send(text);
  }

  function attach(socket, database) {
    const peer = {
      socket, database, until: 0, by: Date.now() + JOIN_MS, id: '', key: '', conn: '',
      open: true, sent: { at: Date.now(), left: PER_SECOND * 2 }, reader: new FrameReader(),
      send(text) { if (this.open) socket.write(encodeText(text)); },
      close(code, reason) {
        if (!this.open) return;
        this.open = false;
        try { socket.write(encodeClose(code, reason)); } catch { /* gone */ }
        socket.end();
        gone(this);
      },
    };
    sockets.add(peer);
    socket.on('data', (chunk) => {
      for (const frame of peer.reader.push(chunk)) onFrame(peer, frame);
    });
    socket.on('close', () => gone(peer));
    socket.on('error', () => gone(peer));
  }

  function onFrame(peer, frame) {
    if (frame.opcode === 0x8) { peer.close(1000, ''); return; }
    if (frame.opcode === 0x9) { peer.socket.write(Buffer.concat([Buffer.from([0x8a, frame.payload.length]), frame.payload])); return; }
    if (frame.opcode !== 0x1) return;
    const text = frame.payload.toString();
    seen.push({ dir: 'in', text });
    onMessage(peer, text);
  }

  function may(peer) {
    const now = Date.now();
    const left = Math.min(PER_SECOND * 2, peer.sent.left + ((now - peer.sent.at) / 1000) * PER_SECOND) - 1;
    peer.sent = { at: now, left };
    return left >= 0;
  }

  function onMessage(peer, text) {
    if (typeof text !== 'string' || text.length > MOST_CHARS) return peer.close(1009, 'too big');
    if (!may(peer)) return peer.close(1008, 'too many messages');
    let message;
    try { message = JSON.parse(text); } catch { return peer.close(1007, 'not a message'); }
    if (message.t === 'join') return join(peer, message);
    if (message.t !== 'm' || typeof message.d !== 'string' || !Number.isSafeInteger(message.s)) {
      return peer.close(1008, 'not a message');
    }
    if (peer.until <= Date.now()) return peer.close(4003, 'join first');
    tell({ t: 'm', from: peer.id, s: message.s, d: message.d }, peer);
  }

  function join(peer, message) {
    const { ask, conn } = message;
    if (!ask || typeof ask !== 'object' || !HEX64.test(ask.signer) || ask.database !== peer.database || !HEX32.test(conn)) {
      return peer.close(1008, 'not a join');
    }
    if (peer.id && (peer.key !== ask.signer || peer.conn !== conn)) return peer.close(1008, 'someone else');
    const others = members().filter((m) => m !== peer);
    const again = !!peer.id;
    if (!again && (others.length >= MOST_PEOPLE || others.some((m) => m.conn === conn))) return peer.close(4008, 'full');
    peer.id = peer.id || randomUUID().slice(0, 8);
    peer.key = ask.signer;
    peer.conn = conn;
    peer.until = Date.now() + passMs;
    const who = (m) => ({ id: m.id, key: m.key, conn: m.conn });
    peer.send(JSON.stringify({ t: 'in', id: peer.id, ms: passMs, people: others.map(who) }));
    if (!again) tell({ t: 'came', ...who(peer) }, peer);
  }

  function gone(peer) {
    if (!peer.open && !sockets.has(peer)) return;
    peer.open = false;
    sockets.delete(peer);
    if (!peer.id) return;
    const id = peer.id;
    peer.id = '';
    peer.until = 0;
    tell({ t: 'left', id }, peer);
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `ws://127.0.0.1:${port}`,
    seen,
    members: () => members().map((m) => ({ id: m.id, key: m.key, conn: m.conn })),
    drop(id) {
      const peer = [...sockets].find((s) => s.id === id);
      if (peer) { peer.open = false; peer.socket.destroy(); gone(peer); }
    },
    inject(id, message) {
      const peer = [...sockets].find((s) => s.id === id);
      if (peer) peer.send(JSON.stringify(message));
    },
    lastFrom(id) {
      const peer = [...sockets].find((s) => s.id === id);
      return peer;
    },
    close() {
      for (const peer of [...sockets]) peer.close(1001, 'bye');
      server.close();
    },
  };
}
