import { DurableObject } from 'cloudflare:workers';

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
  MATCHMAKER: DurableObjectNamespace<Matchmaker>;
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function genRoomCode(len = 6): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return out;
}

function safeSend(ws: WebSocket, data: unknown): void {
  try {
    ws.send(typeof data === 'string' ? data : JSON.stringify(data));
  } catch {
    // ignore closed socket
  }
}

export class GameRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    const role = url.searchParams.get('role') === 'guest' ? 'guest' : 'host';
    const roomCode = (url.searchParams.get('code') || '').toUpperCase();
    const isQuickMatch = url.searchParams.get('qm') === '1';

    const existingHosts = this.ctx.getWebSockets('host');
    const existingGuests = this.ctx.getWebSockets('guest');

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    if (role === 'guest') {
      if (existingHosts.length === 0 && !isQuickMatch) {
        server.accept();
        safeSend(server, { _sys: 'error', message: `未找到房间 ${roomCode}，请确认房主仍在等待界面` });
        server.close(4004, 'room-not-found');
        return new Response(null, { status: 101, webSocket: client });
      }
      if (existingGuests.length > 0) {
        server.accept();
        safeSend(server, { _sys: 'error', message: `房间 ${roomCode} 已满（2/2）` });
        server.close(4009, 'room-full');
        return new Response(null, { status: 101, webSocket: client });
      }
    } else {
      // Replace any stale host socket if host reconnected
      for (const oldHost of existingHosts) {
        try {
          oldHost.close(4000, 'replaced');
        } catch {
          // ignore
        }
      }
    }

    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, roomCode });

    if (role === 'host') {
      safeSend(server, { _sys: 'room_ready', role: 'host', roomCode });
      // If a guest was already attached (e.g. quick-match guest arrived first), pair immediately
      const guests = this.ctx.getWebSockets('guest');
      if (guests.length > 0) {
        safeSend(server, { _sys: 'peer_joined' });
        for (const g of guests) safeSend(g, { _sys: 'peer_joined' });
      }
    } else {
      safeSend(server, { _sys: 'room_ready', role: 'guest', roomCode });
      const hosts = this.ctx.getWebSockets('host');
      if (hosts.length > 0) {
        safeSend(server, { _sys: 'peer_joined' });
        for (const h of hosts) {
          safeSend(h, { _sys: 'peer_joined' });
        }
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (text === '{"_sys":"ping"}') {
      safeSend(ws, '{"_sys":"pong"}');
      return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        safeSend(peer, text);
      }
    }
  }

  webSocketClose(ws: WebSocket): void {
    this.notifyPeerLeft(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.notifyPeerLeft(ws);
  }

  private notifyPeerLeft(closedWs: WebSocket): void {
    const att = (closedWs.deserializeAttachment() as { role?: string } | null) ?? {};
    const reason = att.role === 'host' ? '蓝队房主已离开房间' : '红队对手已离开房间';
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== closedWs) {
        safeSend(peer, { _sys: 'peer_left', reason });
      }
    }
  }
}

export class Matchmaker extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // Find an existing waiting player before accepting the new one
    const waiting = this.ctx.getWebSockets('waiting');
    let matchedPeer: WebSocket | null = null;
    for (const candidate of waiting) {
      if (candidate.readyState === WebSocket.OPEN) {
        matchedPeer = candidate;
        break;
      }
    }

    if (matchedPeer) {
      const roomCode = genRoomCode(6);
      server.accept();
      safeSend(matchedPeer, { _sys: 'matched', role: 'host', roomCode });
      safeSend(server, { _sys: 'matched', role: 'guest', roomCode });
      try {
        matchedPeer.close(1000, 'matched');
      } catch {
        // ignore
      }
      try {
        server.close(1000, 'matched');
      } catch {
        // ignore
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, ['waiting']);
    safeSend(server, { _sys: 'waiting' });
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (text === '{"_sys":"ping"}') {
      safeSend(ws, '{"_sys":"pong"}');
    }
  }

  webSocketClose(): void {
    // Hibernation framework cleans up closed sockets automatically
  }

  webSocketError(): void {
    // ignore
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return new Response(JSON.stringify({ ok: true, service: 'tanshe-lvyin-ws' }), {
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    if (url.pathname === '/ws/quickmatch') {
      const id = env.MATCHMAKER.idFromName('global-quickmatch-v1');
      return env.MATCHMAKER.get(id).fetch(request);
    }

    if (url.pathname.startsWith('/ws/room/')) {
      const rawCode = url.pathname.slice('/ws/room/'.length).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (rawCode.length < 4 || rawCode.length > 8) {
        return new Response('Invalid room code', { status: 400 });
      }
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', rawCode);
      const id = env.GAME_ROOM.idFromName(`room-${rawCode}`);
      return env.GAME_ROOM.get(id).fetch(new Request(forwardUrl.toString(), request));
    }

    return env.ASSETS.fetch(request);
  },
};
