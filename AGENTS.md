# Live

Live is the LastDB companion for what is happening right now on a shared
database. It moved out of PartiPull's embed and LastDB's browser node on
2026-12-29. People handles who is allowed in. Live handles presence and sealed
messages for the members who are there now. Nothing here is stored or synced.

- The LastDB node keeps `live_ask` and key access (`share_link`). Live takes
  `signJoin` and `readKey`. Never hold node secrets, recovery words or mailbox
  keys in this repo.
- Wire format stays byte-compatible with `cloud_live` and the current PartiPull
  client. Protocol version `v: 1` is written on join and inside the sealed
  body. Do not put `v` only on the outer `m` frame: the room rebuilds that
  frame as `{ t, from, s, d }`.
- Game-specific logic (cursors, pull marks, tie-break numbers) stays in
  PartiPull.
- Primary consumer is browser JavaScript: ES modules, no build step, WebCrypto,
  no dependencies.
- No unit-test suite. `node scripts/smoke.mjs` is the proof. CI runs syntax
  checks and that smoke. Keep CI free of intentional waits or sleeps.
- Public repo: no secrets, keys, tokens or personal data in code, fixtures or
  CI. Smoke keys are generated at run time.
- Source file: 400 lines. Function: 100 lines.
