// One live room: socket, join, presence, sealing, replay checks, throttle, reconnect.

import { HEX64, LABEL, fresh, jsonSize, wireAsk } from './bytes.mjs';
import { saidFits } from './pack.mjs';
import { importRoot, liveKey, openSealed, seal } from './seal.mjs';

export const PROTOCOL_VERSION = 1;
const LIVE_EVERY = 100;
const LIVE_WAIT = 20000;
const MOST_EVENTS = 500;
const MOST_ONCE = 20;

export class LiveRoom {
  #url; #database; #signJoin; #readKey; #waitMs; #WebSocket;
  #root = null; #wanted = false; #socket = null; #conn = ''; #seq = 0;
  #open = false; #people = new Map(); #values = {}; #dirty = new Set(); #once = [];
  #events = []; #wake = null; #tries = 0; #last = 0; #timer = 0; #renew = 0; #retry = 0;
  #gen = 0; #turn = Promise.resolve();

  constructor({ url, database, signJoin, readKey, waitMs = LIVE_WAIT, WebSocket: Socket = globalThis.WebSocket }) {
    if (!url || typeof url !== 'string') throw new Error('live needs a room address');
    if (!HEX64.test(database)) throw new Error('database is 64 lowercase hex');
    if (typeof signJoin !== 'function') throw new Error('live needs signJoin');
    if (typeof readKey !== 'function' && readKey == null) throw new Error('live needs readKey');
    if (typeof Socket !== 'function') throw new Error('live needs WebSocket');
    this.#url = url.replace(/\/+$/, '');
    this.#database = database;
    this.#signJoin = signJoin;
    this.#readKey = typeof readKey === 'function' ? readKey : async () => readKey;
    this.#waitMs = waitMs;
    this.#WebSocket = Socket;
  }

  get database() { return this.#database; }
  get open() { return this.#open; }
  get live() { return this.#wanted; }
  people() { return [...this.#people].map(([id, p]) => ({ id, key: p.key })); }

  async join() {
    if (this.#wanted && this.#root) return { open: this.#open };
    this.leave();
    const gen = this.#gen;
    const root = await importRoot(await this.#readKey());
    if (gen !== this.#gen) return { open: false };
    this.#root = root;
    this.#wanted = true;
    this.#tries = 0;
    this.#connect();
    return { open: this.#open };
  }

  leave() {
    this.#gen++;
    this.#wanted = false;
    this.#open = false;
    clearTimeout(this.#renew);
    clearTimeout(this.#timer);
    clearTimeout(this.#retry);
    this.#timer = 0;
    this.#retry = 0;
    const socket = this.#socket;
    this.#socket = null;
    if (socket) try { socket.close(); } catch { /* already closed */ }
    this.#people.clear();
    this.#wakeNext();
  }

  set(name, value) {
    this.#check(name, value);
    if (!this.#wanted) throw new Error('not in the live room');
    this.#values[name] = value;
    this.#dirty.add(name);
    this.#flush();
    return { open: this.#open, people: this.#people.size };
  }

  send(name, value) {
    this.#check(name, value);
    if (!this.#wanted) throw new Error('not in the live room');
    if (this.#open && this.#once.length < 100) this.#once.push([name, value]);
    this.#flush();
    return { open: this.#open, people: this.#people.size };
  }

  async next() {
    if (!this.#events.length) {
      await new Promise((resolve) => {
        const end = setTimeout(resolve, this.#waitMs);
        this.#wake = () => { clearTimeout(end); resolve(); };
      });
      this.#wake = null;
    }
    return { events: this.#events.splice(0), open: this.#open, live: this.#wanted };
  }

  #check(name, value) {
    if (!LABEL.test(name) || jsonSize(value) > 2000) throw new Error('not a live message');
  }

  #tell(event) {
    this.#events.push(event);
    if (this.#events.length > MOST_EVENTS) this.#events.splice(0, 250);
    this.#wakeNext();
  }

  #wakeNext() {
    if (this.#wake) this.#wake();
  }

  #list() {
    this.#tell({ people: this.people() });
  }

  #connect() {
    if (!this.#wanted) return;
    const conn = fresh(16);
    const socket = new this.#WebSocket(`${this.#url}/v1/${this.#database}`);
    this.#socket = socket;
    this.#conn = conn;
    this.#seq = 0;
    this.#turn = Promise.resolve();
    socket.onopen = () => this.#join(socket).catch(() => { try { socket.close(); } catch { /* closed */ } });
    socket.onmessage = ({ data }) => {
      this.#turn = this.#turn.then(() => this.#heard(socket, JSON.parse(data))).catch(() => {});
    };
    socket.onclose = ({ code }) => this.#closed(socket, code);
  }

  async #join(socket) {
    const ask = wireAsk(await this.#signJoin({
      database: this.#database,
      nonce: fresh(32),
      issued_at: Math.floor(Date.now() / 1000),
    }));
    if (socket === this.#socket && socket.readyState === 1) {
      socket.send(JSON.stringify({ t: 'join', v: PROTOCOL_VERSION, conn: this.#conn, ask }));
    }
  }

  #met(p) {
    this.#people.set(p.id, { key: p.key, conn: p.conn, seq: 0, open: liveKey(this.#root, p.conn, 'decrypt') });
  }

  async #heard(socket, m) {
    if (!this.#wanted || this.#socket !== socket || !m || typeof m !== 'object') return;
    if (m.t === 'in') return this.#cameIn(m);
    if (m.t === 'came') { this.#met(m); this.#list(); this.#again(); return; }
    if (m.t === 'left') { this.#people.delete(m.id); this.#list(); return; }
    if (m.t !== 'm') return;
    const p = this.#people.get(m.from);
    if (!p || !(m.s > p.seq)) return;
    const body = await openSealed(p.open, this.#database, p.conn, m.s, m.d);
    p.seq = m.s;
    if (body && typeof body === 'object' && body.v !== undefined && body.v !== PROTOCOL_VERSION) return;
    this.#tell({ from: m.from, key: p.key, ...body });
  }

  #cameIn(m) {
    const first = !this.#open;
    this.#open = true;
    this.#tries = 0;
    clearTimeout(this.#renew);
    this.#renew = setTimeout(() => {
      if (this.#socket) this.#join(this.#socket).catch(() => {});
    }, (m.ms || 0) / 2);
    if (!first) return;
    this.#people.clear();
    (m.people || []).forEach((p) => this.#met(p));
    this.#list();
    this.#again();
  }

  #again() {
    for (const name of Object.keys(this.#values)) this.#dirty.add(name);
    this.#flush();
  }

  #flush() {
    if (this.#timer || !this.#open || !this.#people.size || !(this.#dirty.size || this.#once.length)) return;
    this.#timer = setTimeout(() => this.#emit().catch(() => {}), Math.max(0, LIVE_EVERY - (Date.now() - this.#last)));
  }

  #takeBatch() {
    const said = { v: PROTOCOL_VERSION };
    const set = {};
    for (const name of [...this.#dirty]) {
      const trial = { v: PROTOCOL_VERSION, set: { ...set, [name]: this.#values[name] } };
      if (Object.keys(set).length && !saidFits(this.#seq + 1, trial)) break;
      set[name] = this.#values[name];
      this.#dirty.delete(name);
    }
    if (Object.keys(set).length) said.set = set;
    const send = [];
    while (this.#once.length && send.length < MOST_ONCE) {
      const trial = { ...said, send: [...send, this.#once[0]] };
      if ((send.length || said.set) && !saidFits(this.#seq + 1, trial)) break;
      send.push(this.#once.shift());
    }
    if (send.length) said.send = send;
    return said.set || said.send ? said : null;
  }

  async #emit() {
    this.#timer = 0;
    if (!this.#wanted || !this.#open || !this.#people.size) return;
    const said = this.#takeBatch();
    if (!said) return;
    this.#last = Date.now();
    const socket = this.#socket;
    const s = ++this.#seq;
    const packed = await seal(this.#root, this.#database, this.#conn, s, said);
    if (socket && socket.readyState === 1) socket.send(JSON.stringify({ t: 'm', s, d: packed }));
    this.#flush();
  }

  #closed(socket, code) {
    if (!this.#wanted || this.#socket !== socket) return;
    this.#open = false;
    clearTimeout(this.#renew);
    this.#people.clear();
    this.#list();
    if (code === 4001) { this.leave(); return; }
    this.#tries++;
    const gen = this.#gen;
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => {
      this.#retry = 0;
      if (this.#wanted && this.#gen === gen) this.#connect();
    }, Math.min(30000, 500 * 2 ** this.#tries));
  }
}
