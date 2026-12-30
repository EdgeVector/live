/** Protocol version Live writes. Missing `v` on a peer is treated as 1. */
export const PROTOCOL_VERSION: 1;

export interface LiveAsk {
  signer: string;
  database: string;
  issued_at: number;
  nonce: string;
  body: string;
  signature: string;
}

export interface LivePerson {
  id: string;
  key: string;
}

export interface LiveEvent {
  people?: LivePerson[];
  from?: string;
  key?: string;
  v?: number;
  set?: Record<string, unknown>;
  send?: [string, unknown][];
}

export interface LiveNext {
  events: LiveEvent[];
  open: boolean;
  live: boolean;
}

export interface OpenLiveOptions {
  /** Live room origin, for example `wss://lastdb-live-prod.cloud-live.workers.dev`. */
  url: string;
  /** Hex32 database id (64 lowercase hex). */
  database: string;
  /**
   * Sign one join. The LastDB node does this with `live_ask`. Live never holds
   * the node secret. A hex `signature` is turned into base64url for the room.
   */
  signJoin: (ask: { database: string; nonce: string; issued_at: number }) => Promise<LiveAsk>;
  /** Database content key: 64 hex chars or 32 bytes. Live never stores node secrets. */
  readKey: () => Promise<string | Uint8Array> | string | Uint8Array;
  waitMs?: number;
  WebSocket?: typeof WebSocket;
}

export interface LiveRoom {
  readonly database: string;
  readonly open: boolean;
  readonly live: boolean;
  people(): LivePerson[];
  join(): Promise<{ open: boolean }>;
  leave(): void;
  set(name: string, value: unknown): { open: boolean; people: number };
  send(name: string, value: unknown): { open: boolean; people: number };
  next(): Promise<LiveNext>;
}

/** Open a live room. Nothing is sent until `join()`. */
export function openLive(options: OpenLiveOptions): Promise<LiveRoom>;
