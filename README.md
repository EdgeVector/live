# Live

**What is happening right now on a shared LastDB database.**

A [LastDB](https://lastdb.com) companion library. [People](https://github.com/EdgeVector/people) decides who is allowed in. Live carries presence and sealed messages for the members who are there now. Nothing here is stored or synced.

LastDB's live channel used to live in the PartiPull embed and in LastDB's browser node. Tom decided on 29 December 2026 that it should sit beside People, because the room keeps none of it.

## What stays in LastDB

The node keeps two capabilities:

- `live_ask` signs one join (`lastdb_wasm/src/social.rs`, browser build).
- `share_link` (or the key already held for a received database) gives the content key.

Live takes those as injected callbacks. It never holds node secrets.

```js
import { openLive } from './index.mjs';

const live = await openLive({
  url: 'wss://lastdb-live-prod.cloud-live.workers.dev',
  database, // 64 lowercase hex
  signJoin: ({ database, nonce, issued_at }) =>
    node.call({ op: 'live_ask', database, nonce, issued_at }).then((reply) => reply.ok),
  readKey: async () => contentKeyHex, // 32 bytes, hex or Uint8Array
});

await live.join();
live.set('cursor', { x: 1, z: 2 });
const { events, open } = await live.next();
live.leave();
```

A hex `signature` from `live_ask` is turned into base64url before the join is sent, matching the current PartiPull client.

## API

| Call | What it does |
| --- | --- |
| `openLive({ url, database, signJoin, readKey, waitMs?, WebSocket? })` | Prepare a room. Nothing is sent yet |
| `join()` | Open the socket and send `t:'join'`. Returns `{ open }` |
| `leave()` | Close the socket and stop reconnecting |
| `set(name, value)` | Newest named value. Names are `[a-z0-9][a-z0-9-]{0,40}`. JSON of `value` is at most 2000 characters |
| `send(name, value)` | One-shot named value, same limits |
| `next()` | Events since the last call. Waits up to `waitMs` (default 20 s) when none have arrived. Returns `{ events, open, live }` |
| `people()` | Who is here now: `{ id, key }` |
| `open`, `live`, `database` | Socket joined; this session still wants the room; the database id |

Events:

- `{ people: [{ id, key }] }` when the list of who is here changes
- `{ from, key, set?, send?, v? }` for a sealed message that opened

`js/live.js` in PartiPull can sit on `join` / `leave` / `set` / `next`. Cursors, pull marks and tie-break numbers stay in the game.

Plain ES modules, no build step, no dependencies. Browser JavaScript is the primary consumer. WebCrypto does the sealing.

## Wire format

The socket is `WebSocket(`${url}/v1/${database}`)`, matching LastDB Cloud `cloud_live`.

Join, renewed at `ms/2` after the room's `in`:

```json
{ "t": "join", "v": 1, "conn": "<32 hex>", "ask": { "signer", "database", "issued_at", "nonce", "body", "signature" } }
```

The room answers `{ "t": "in", "id", "ms", "people": [{ "id", "key", "conn" }] }` and tells the others `{ "t": "came", "id", "key", "conn" }` or `{ "t": "left", "id" }`.

A sealed message:

```json
{ "t": "m", "s": 1, "d": "<base64 iv || ciphertext>" }
```

The room adds `from` and forwards `{ "t": "m", "from", "s", "d" }`. It never sees the key.

Sealing, unchanged from the current PartiPull client:

- HKDF-SHA-256 from the database read key, salt empty, info `'key.live\0' + conn`
- AES-GCM, 12-byte IV, AAD `` `${database}.${conn}.${seq}` ``
- Sequence numbers start at 1 and must strictly increase per connection (`s > last`)
- Newest values go out at most every 100 ms
- Each client frame stays at most 6000 characters, the room's `MOST_CHARS` limit. A batch that would exceed it is split across later frames
- A dropped socket reconnects with backoff `min(30000, 500 * 2^tries)` ms. Close code 4001 means not a member: stop. `leave()` cancels a pending reconnect and a join still waiting on `readKey`

### Protocol version

`v` is `1`. Live writes it on the join and inside the sealed JSON (`{ "v": 1, "set"?, "send"? }`).

Confirmed against `EdgeVector/lastdb-infra` `cloud_live/src/room.js`:

- Join reads only `ask` and `conn`. Extra fields, including `v`, are ignored.
- A message is accepted when `t === 'm'`, `d` is a string and `s` is a safe integer. Extra fields are ignored.
- The room rebuilds the relayed frame as `{ t, from, s, d }`, so a version on the outer `m` would not reach peers. That is why `v` lives on the join and inside the sealed body.

The current PartiPull client (`lastdb/embed/agent.js`) parses JSON and spreads the opened body onto the event. An extra `v` is kept and ignored by `js/live.js`, which reads `people`, `from` and `set`. A missing `v` is treated as version 1, so an old client and a Live client can share one room.

A sealed body whose `v` is present and not `1` is dropped after the sequence is accepted.

## Smoke proof

```sh
node scripts/smoke.mjs
```

Two Live clients and one legacy-protocol client share a local harness of the room: presence, sealed messages both ways, the version field, replay rejection, reconnect, split batches under the 6000-character limit, and leave during backoff or join setup.

## Later: PartiPull switch

Out of scope here. The later change in PartiPull would:

1. Load this library the same way the page already loads `lastdb/embed.js` (plain scripts or a module import; no bundler).
2. Point `lastdb/embed/agent.js` (and the duplicate `spike/lastdb-wasm/extension/agent.js`) at Live, with `signJoin` calling `live_ask` and `readKey` reading `content_key` from `share_link`.
3. Keep `js/live.js` on `live_join`, `live_leave`, `live_set`, `live_next`.
4. Delete the copied live-channel section once the switch is green.

No LastDB or lastdb-infra change is required for Live itself.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
