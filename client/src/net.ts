import { DT, Game, type ClientMsg, type ServerMsg } from '@rr/shared';

export interface Connection {
  send(msg: ClientMsg): void;
  close(): void;
  onMessage: (msg: ServerMsg) => void;
  onClose: (reason: string) => void;
  readonly online: boolean;
  readonly code: string | null;
}

/** Simulated latency for testing: add ?lag=150 to the URL (round-trip ms). */
const LAG = Number(new URLSearchParams(location.search).get('lag') ?? 0);
const delay = (fn: () => void) => (LAG > 0 ? setTimeout(fn, LAG / 2) : fn());

export function connectOnline(code: string, name: string): Connection {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/room/${encodeURIComponent(code)}`);
  let closed = false;
  const conn: Connection = {
    online: true,
    code,
    onMessage: () => {},
    onClose: () => {},
    send(msg) { delay(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); }); },
    close() { closed = true; ws.close(); },
  };
  ws.onopen = () => conn.send({ t: 'hello', name });
  ws.onmessage = (e) => { const msg = JSON.parse(e.data) as ServerMsg; delay(() => conn.onMessage(msg)); };
  ws.onclose = () => { if (!closed) conn.onClose('Disconnected from the room.'); };
  ws.onerror = () => { if (!closed) conn.onClose('Could not reach the game server.'); };
  return conn;
}

/** Runs the authoritative Game in the browser for solo play: same code path, no server. */
export function connectLocal(name: string): Connection {
  let myId: string | null = null;
  const conn: Connection = {
    online: false,
    code: null,
    onMessage: () => {},
    onClose: () => {},
    send(msg) { delay(() => { if (myId) game.handle(myId, msg); }); },
    close() { clearInterval(timer); },
  };
  const game = new Game((_to, msg) => { delay(() => conn.onMessage(msg)); }, 1);
  queueMicrotask(() => { myId = game.join(name); });
  const timer = setInterval(() => game.tick(), DT * 1000);
  return conn;
}

export function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
