// Current PartiPull live client protocol, without a version field.
// Used by the smoke proof so a Live client and an old client share one room.

import { b64, fresh, text, unb64, unhex, wireAsk } from '../src/bytes.mjs';
import { importRoot, liveKey, openSealed, seal } from '../src/seal.mjs';

export async function openLegacy({ url, database, signer, readKey, signJoin }) {
  const root = await importRoot(typeof readKey === 'function' ? await readKey() : readKey);
  const people = new Map();
  const events = [];
  let wake = null;
  let open = false;
  let seq = 0;
  let conn = '';
  const socket = new WebSocket(`${url}/v1/${database}`);
  const tell = (event) => { events.push(event); if (wake) wake(); };
  const met = (p) => people.set(p.id, { key: p.key, conn: p.conn, seq: 0, open: liveKey(root, p.conn, 'decrypt') });

  const join = async () => {
    conn = conn || fresh(16);
    const ask = wireAsk(await signJoin({ database, nonce: fresh(32), issued_at: Math.floor(Date.now() / 1000) }));
    if (socket.readyState === 1) socket.send(JSON.stringify({ t: 'join', conn, ask }));
  };

  let turn = Promise.resolve();
  socket.addEventListener('open', () => join().catch(() => socket.close()));
  socket.addEventListener('message', ({ data }) => {
    turn = turn.then(() => heard(JSON.parse(data))).catch(() => {});
  });

  async function heard(m) {
    if (m.t === 'in') {
      open = true;
      people.clear();
      m.people.forEach(met);
      tell({ people: [...people].map(([id, p]) => ({ id, key: p.key })) });
    } else if (m.t === 'came') {
      met(m);
      tell({ people: [...people].map(([id, p]) => ({ id, key: p.key })) });
    } else if (m.t === 'left') {
      people.delete(m.id);
      tell({ people: [...people].map(([id, p]) => ({ id, key: p.key })) });
    } else if (m.t === 'm') {
      const p = people.get(m.from);
      if (!p || !(m.s > p.seq)) return;
      const body = await openSealed(p.open, database, p.conn, m.s, m.d);
      p.seq = m.s;
      tell({ from: m.from, key: p.key, ...body });
    }
  }

  async function publish(body) {
    const s = ++seq;
    const d = await seal(root, database, conn, s, body);
    socket.send(JSON.stringify({ t: 'm', s, d }));
    return { s, d, from: null };
  }

  async function next(waitMs = 5000) {
    if (!events.length) {
      await new Promise((resolve) => {
        const end = setTimeout(resolve, waitMs);
        wake = () => { clearTimeout(end); resolve(); };
      });
      wake = null;
    }
    return events.splice(0);
  }

  return {
    signer,
    get open() { return open; },
    get conn() { return conn; },
    people: () => [...people].map(([id, p]) => ({ id, key: p.key })),
    set: (name, value) => publish({ set: { [name]: value } }),
    next,
    leave() { socket.close(); },
    socket,
  };
}

export { b64, unb64, unhex, text };
