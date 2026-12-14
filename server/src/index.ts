import { DurableObject } from 'cloudflare:workers';
import { DT, Game, type ClientMsg, type ServerMsg } from '@rr/shared';

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ASSETS: Fetcher;
}

const ROOM_CODE = /^[A-Z0-9]{4,8}$/;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/api\/room\/([^/]+)$/);
    if (m) {
      const code = m[1].toUpperCase();
      if (!ROOM_CODE.test(code)) return new Response('Bad room code', { status: 400 });
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
    }
    if (url.pathname === '/api/health') return new Response('ok');
    return env.ASSETS.fetch(req);
  },
};

/** One Durable Object per room: holds the sockets and runs the authoritative game loop. */
export class Room extends DurableObject<Env> {
  private sockets = new Map<WebSocket, string | null>();
  private byId = new Map<string, WebSocket>();
  private loop: ReturnType<typeof setInterval> | null = null;
  private game = new Game((to, msg) => this.deliver(to, msg));

  async fetch(_req: Request): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    this.sockets.set(server, null);
    server.addEventListener('message', (ev) => this.onMessage(server, ev.data));
    const drop = () => this.onClose(server);
    server.addEventListener('close', drop);
    server.addEventListener('error', drop);
    return new Response(null, { status: 101, webSocket: client });
  }

  private onMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== 'string' || data.length > 2048) return;
    let msg: ClientMsg;
    try { msg = JSON.parse(data); } catch { return; }
    const id = this.sockets.get(ws);
    if (id == null) {
      if (msg.t !== 'hello') return;
      this.pendingSocket = ws;
      const newId = this.game.join(String(msg.name ?? ''));
      this.pendingSocket = null;
      if (!newId) {
        ws.send(JSON.stringify({ t: 'error', msg: 'Room is full' } satisfies ServerMsg));
        ws.close(1000, 'full');
        return;
      }
      this.sockets.set(ws, newId);
      this.byId.set(newId, ws);
      this.ensureLoop();
      return;
    }
    this.game.handle(id, msg);
  }

  // join() sends 'welcome' before we know the id → route it to the joining socket.
  private pendingSocket: WebSocket | null = null;

  private deliver(to: string | null, msg: ServerMsg) {
    const data = JSON.stringify(msg);
    if (to === null) {
      for (const ws of this.byId.values()) safeSend(ws, data);
      if (this.pendingSocket) safeSend(this.pendingSocket, data);
      return;
    }
    const ws = this.byId.get(to) ?? this.pendingSocket;
    if (ws) safeSend(ws, data);
  }

  private onClose(ws: WebSocket) {
    const id = this.sockets.get(ws);
    this.sockets.delete(ws);
    if (id) { this.byId.delete(id); this.game.leave(id); }
    if (this.game.empty && this.loop) { clearInterval(this.loop); this.loop = null; }
  }

  private ensureLoop() {
    if (!this.loop) this.loop = setInterval(() => this.game.tick(), DT * 1000);
  }
}

function safeSend(ws: WebSocket, data: string) {
  try { ws.send(data); } catch { /* socket closing */ }
}
