// Live: what is happening right now on a shared LastDB database.
// People decides who is allowed in. Live carries presence and sealed messages
// for the members who are there now. Nothing here is stored or synced.
//
// The LastDB node keeps join signing (`live_ask`) and the database read key.
// Live takes those as injected callbacks and never holds node secrets.

import { LiveRoom, PROTOCOL_VERSION } from './src/session.mjs';

export { PROTOCOL_VERSION };

/** Open a live room. Call `join()` to connect. */
export async function openLive(options) {
  return new LiveRoom(options);
}
