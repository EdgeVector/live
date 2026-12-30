// Executable proof: two Live clients and one legacy client share a local room.
// Run: node scripts/smoke.mjs

import { openLive, PROTOCOL_VERSION } from '../index.mjs';
import { openLegacy } from './legacy.mjs';
import { startRoom } from './room.mjs';
import { hex } from '../src/bytes.mjs';

const results = [];
const note = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) throw new Error(name + (detail ? ': ' + detail : ''));
};

const hex64 = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const deadline = (ms, label) => new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms));

async function waitFor(label, read, pred, ms = 8000) {
  const start = Date.now();
  const seen = [];
  while (Date.now() - start < ms) {
    const batch = await Promise.race([read(), deadline(Math.max(1, ms - (Date.now() - start)), label)]);
    seen.push(...(batch.events || batch));
    if (pred(seen, batch)) return { seen, batch };
  }
  throw new Error(label);
}

function signer(key) {
  return async ({ database, nonce, issued_at }) => ({
    signer: key, database, issued_at, nonce, body: '{}', signature: '11'.repeat(64),
  });
}

async function main() {
  const room = await startRoom();
  const database = hex64();
  const readKey = hex64();
  const keys = { a: hex64(), b: hex64(), c: hex64() };

  const a = await openLive({ url: room.url, database, signJoin: signer(keys.a), readKey, waitMs: 4000 });
  const b = await openLive({ url: room.url, database, signJoin: signer(keys.b), readKey, waitMs: 4000 });
  await a.join();
  await waitFor('A joined', () => a.next(), (_e, batch) => batch.open);
  await b.join();
  await waitFor('B joined', () => b.next(), (seen) => seen.some((e) => e.people && e.people.length === 1));
  await waitFor('A sees B', () => a.next(), (seen) => seen.some((e) => e.people && e.people.some((p) => p.key === keys.b)));
  note('presence: two Live clients see each other', a.people().some((p) => p.key === keys.b) && b.people().some((p) => p.key === keys.a));

  const joins = room.seen.filter((row) => row.text.includes('"t":"join"')).map((row) => JSON.parse(row.text));
  note('Live join carries protocol version', joins.length >= 2 && joins.every((j) => j.v === PROTOCOL_VERSION), `v=${PROTOCOL_VERSION}`);
  note('room.js-style join ignores unknown fields', joins.every((j) => j.ask && j.conn));

  a.set('cursor', { x: 1, z: 2 });
  const heardB = await waitFor('B hears A', () => b.next(), (seen) => seen.some((e) => e.set && e.set.cursor && e.set.cursor.x === 1));
  const liveEvent = heardB.seen.find((e) => e.set && e.set.cursor);
  note('sealed Live message opens on the other Live client', liveEvent.set.cursor.z === 2);
  note('sealed payload carries protocol version', liveEvent.v === PROTOCOL_VERSION);

  const legacy = await openLegacy({
    url: room.url, database, signer: keys.c, readKey, signJoin: signer(keys.c),
  });
  await waitFor('legacy joined', () => legacy.next().then((events) => ({ events, open: legacy.open })), (_e, batch) => batch.open);
  await waitFor('A sees legacy', () => a.next(), (seen) => seen.some((e) => e.people && e.people.some((p) => p.key === keys.c)));
  note('legacy client joins the same room', a.people().some((p) => p.key === keys.c));

  const legacyJoins = room.seen.filter((row) => row.text.includes('"t":"join"')).map((row) => JSON.parse(row.text));
  note('legacy join has no version field', legacyJoins.some((j) => j.v === undefined && j.ask.signer === keys.c));

  await legacy.set('who', 'old-peer');
  const fromLegacy = await waitFor('Live hears legacy', () => a.next(), (seen) => seen.some((e) => e.set && e.set.who === 'old-peer'));
  const legacyEvent = fromLegacy.seen.find((e) => e.set && e.set.who === 'old-peer');
  note('Live opens a legacy sealed message with no version field', legacyEvent.v === undefined);

  b.set('mark', 'from-live');
  const legacyHeard = await waitFor('legacy hears Live', () => legacy.next().then((events) => ({ events })), (seen) => seen.some((e) => e.set && e.set.mark === 'from-live'));
  const liveToLegacy = legacyHeard.seen.find((e) => e.set && e.set.mark === 'from-live');
  note('legacy client opens a Live sealed message and ignores v', liveToLegacy.v === PROTOCOL_VERSION);

  const relayed = room.seen.filter((row) => row.dir === 'in' && row.text.includes('"t":"m"')).map((row) => JSON.parse(row.text));
  const lastM = relayed.at(-1);
  note('client m frames stay t/s/d', lastM && lastM.t === 'm' && typeof lastM.d === 'string' && Number.isSafeInteger(lastM.s));

  const aPeer = [...room.members()].find((m) => m.key === keys.a);
  const bPeer = [...room.members()].find((m) => m.key === keys.b);
  const captured = relayed.find((m) => m.s === 1) || lastM;
  room.inject(bPeer.id, { t: 'm', from: aPeer.id, s: 1, d: captured.d });
  a.set('cursor', { x: 3, z: 4 });
  const afterReplay = await waitFor('B hears the next cursor, not the replay', () => b.next(), (seen) => seen.some((e) => e.set && e.set.cursor && e.set.cursor.x === 3));
  note('replay of an old sequence is rejected', !afterReplay.seen.some((e) => e.set && e.set.cursor && e.set.cursor.x === 1));

  const aId = [...room.members()].find((m) => m.key === keys.a).id;
  room.drop(aId);
  await waitFor('A dropped', () => a.next(), (_e, batch) => batch.live && !batch.open);
  await waitFor('A reconnected', () => a.next(), (_e, batch) => batch.open);
  await waitFor('B sees A again', () => b.next(), (seen) => seen.some((e) => e.people && e.people.some((p) => p.key === keys.a)));
  a.set('cursor', { x: 9, z: 8 });
  await waitFor('message after reconnect', () => b.next(), (seen) => seen.some((e) => e.set && e.set.cursor && e.set.cursor.x === 9));
  note('reconnect restores presence and sealed messages', true);

  const big = 'x'.repeat(1900);
  a.set('a1', big);
  a.set('a2', big);
  a.set('a3', big);
  const heardBig = await waitFor('B hears the split batch', () => b.next(), (seen) => {
    const got = Object.assign({}, ...seen.filter((e) => e.set).map((e) => e.set));
    return got.a1 === big && got.a2 === big && got.a3 === big;
  });
  const aFrames = room.seen.filter((row) => row.dir === 'in' && row.text.includes('"t":"m"'));
  note('batched values stay inside the 6000-character room limit', aFrames.every((row) => row.text.length <= 6000) && a.open);
  note('split batch still delivers every named value', heardBig.seen.some((e) => e.set && e.set.a3 === big));

  const dropId = [...room.members()].find((m) => m.key === keys.a).id;
  const droppedAt = Date.now();
  room.drop(dropId);
  await waitFor('A dropped before leave', () => a.next(), (_e, batch) => batch.live && !batch.open);
  a.leave();
  await a.join();
  await waitFor('A rejoined after leave during backoff', () => a.next(), (_e, batch) => batch.open);
  await waitFor('B sees the rejoined A', () => b.next(), (seen) => seen.some((e) => e.people && e.people.some((p) => p.key === keys.a)));
  while (Date.now() - droppedAt < 1500) await a.next();
  note('leave during reconnect backoff leaves one membership', [...room.members()].filter((m) => m.key === keys.a).length === 1 && a.open);

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const lateKey = hex64();
  const late = await openLive({
    url: room.url, database, signJoin: signer(lateKey), readKey: () => pending, waitMs: 4000,
  });
  const joining = late.join();
  late.leave();
  release(readKey);
  await joining;
  note('leave during join setup does not open a socket', !late.live && !late.open && ![...room.members()].some((m) => m.key === lateKey));

  a.leave();
  b.leave();
  legacy.leave();
  room.close();
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
}

main().catch((error) => {
  console.error('SMOKE FAILED', error);
  process.exitCode = 1;
});
