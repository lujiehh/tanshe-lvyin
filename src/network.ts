import { ConnectionStatus, NetMessage, NetworkRole, OnlineLobbyState } from './types';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_WS_ORIGIN = 'wss://tanshe-lvyin.isspiderya.workers.dev';

function getWsOrigins(): string[] {
  const list: string[] = [];
  try {
    const loc = window.location;
    if (loc.protocol === 'https:' && loc.hostname.endsWith('.workers.dev')) {
      list.push(`wss://${loc.host}`);
    }
  } catch {
    // ignore
  }
  if (!list.includes(DEFAULT_WS_ORIGIN)) {
    list.push(DEFAULT_WS_ORIGIN);
  }
  return list;
}

export interface NetworkCallbacks {
  onLobbyChange: (state: OnlineLobbyState) => void;
  onMessage: (msg: NetMessage) => void;
  onPeerConnected: (role: 'host' | 'guest') => void;
  onPeerDisconnected: (reason: string) => void;
}

interface BroadcastPacket {
  from: string;
  kind: 'bc_join' | 'bc_accept' | 'bc_msg';
  payload?: NetMessage;
}

interface SysPacket {
  _sys?: 'room_ready' | 'peer_joined' | 'peer_left' | 'waiting' | 'matched' | 'error' | 'pong';
  role?: 'host' | 'guest';
  roomCode?: string;
  reason?: string;
  message?: string;
}

export function generateRoomCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return out;
}

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function buildInviteLink(roomCode: string): string {
  try {
    const loc = window.location;
    if (loc.protocol === 'http:' || loc.protocol === 'https:') {
      const url = new URL(loc.href);
      url.searchParams.set('room', roomCode);
      return url.toString();
    }
  } catch {
    // Fallback to raw room code
  }
  return roomCode;
}

/**
 * Dedicated Port-443 WebSocket Room & Quick-Match Manager
 * backed by Cloudflare Workers + Durable Objects, with same-browser BroadcastChannel fast path.
 */
export class RoomNetworkManager {
  private role: NetworkRole = 'none';
  private status: ConnectionStatus = 'idle';
  private roomCode = '';
  private statusMessage = '';
  private transport: 'none' | 'ws' | 'webrtc' | 'local' = 'none';
  private peerConnected = false;
  private signalingState: 'connecting' | 'online' | 'blocked' = 'connecting';
  private signalingBackend = '';

  private localClientId = `ts_${Math.random().toString(36).slice(2, 10)}`;
  private sessionSeq = 0;

  private ws: WebSocket | null = null;
  private qmWs: WebSocket | null = null;
  private bc: BroadcastChannel | null = null;

  private wsKeepaliveTimer: number | null = null;
  private pingTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private retryTimer: number | null = null;
  private lastPeerSeenAt = 0;

  private beforeUnloadHandler: () => void;

  constructor(private callbacks: NetworkCallbacks) {
    this.beforeUnloadHandler = () => {
      if (this.peerConnected) {
        this.send({ type: 'bye' });
      }
    };
    window.addEventListener('beforeunload', this.beforeUnloadHandler);
  }

  public getState(): OnlineLobbyState {
    return {
      role: this.role,
      status: this.status,
      roomCode: this.roomCode,
      statusMessage: this.statusMessage,
      transport: this.transport,
      peerConnected: this.peerConnected,
      signalingState: this.signalingState,
      signalingBackend: this.signalingBackend,
    };
  }

  public isConnected(): boolean {
    return this.peerConnected;
  }

  public getRole(): NetworkRole {
    return this.role;
  }

  public getRoomCode(): string {
    return this.roomCode;
  }

  private emitState(): void {
    this.callbacks.onLobbyChange(this.getState());
  }

  private setStatus(status: ConnectionStatus, statusMessage: string): void {
    this.status = status;
    this.statusMessage = statusMessage;
    this.emitState();
  }

  // ---- Quick Match ----

  public startQuickMatch(): void {
    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    this.role = 'none';
    this.roomCode = '';
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = 'WSS';
    this.setStatus('matching', '正在连接全网匹配大厅...');

    const origins = getWsOrigins();
    const tryOrigin = (idx: number) => {
      if (seq !== this.sessionSeq || this.status !== 'matching') return;
      const origin = origins[idx];
      if (!origin) {
        this.signalingState = 'blocked';
        this.setStatus('error', '无法连接匹配大厅，请检查网络或重试');
        return;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(`${origin}/ws/quickmatch`);
      } catch {
        tryOrigin(idx + 1);
        return;
      }
      this.qmWs = ws;
      let opened = false;

      ws.onopen = () => {
        if (seq !== this.sessionSeq) {
          ws.close();
          return;
        }
        opened = true;
        this.signalingState = 'online';
        this.setStatus('matching', '正在全网寻找在线对手...（也可让同学同时点「快速匹配」）');
        this.startWsKeepalive(ws, seq);
      };

      ws.onmessage = (ev) => {
        if (seq !== this.sessionSeq) return;
        let pkt: SysPacket;
        try {
          pkt = JSON.parse(String(ev.data)) as SysPacket;
        } catch {
          return;
        }
        if (pkt._sys === 'waiting') {
          this.setStatus('matching', '正在全网寻找在线对手...（也可让同学同时点「快速匹配」）');
        } else if (pkt._sys === 'matched' && pkt.roomCode && (pkt.role === 'host' || pkt.role === 'guest')) {
          const matchedCode = sanitizeRoomCode(pkt.roomCode);
          const matchedRole = pkt.role;
          this.closeQmSocket();
          if (matchedRole === 'host') {
            this.createRoom(matchedCode, idx);
            this.setStatus('connecting', `已匹配到在线对手（房间 ${matchedCode}），正在建立对战通道...`);
          } else {
            this.joinRoom(matchedCode, 2, true, idx);
          }
        }
      };

      ws.onerror = () => {
        // handled in onclose
      };

      ws.onclose = () => {
        if (seq !== this.sessionSeq) return;
        this.qmWs = null;
        this.clearWsKeepalive();
        if (this.status === 'matching') {
          if (!opened && idx + 1 < origins.length) {
            tryOrigin(idx + 1);
          } else {
            this.signalingState = 'blocked';
            this.setStatus('error', '与匹配大厅连接中断，请重试（或直接创建房间发房间码）');
          }
        }
      };
    };

    tryOrigin(0);
  }

  public cancelQuickMatch(): void {
    this.leaveRoom();
  }

  // ---- Create / Join Room ----

  public createRoom(preferredCode?: string, originIdx = 0): string {
    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    const code = preferredCode ? sanitizeRoomCode(preferredCode) : generateRoomCode(6);
    this.role = 'host';
    this.roomCode = code;
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = 'WSS';
    this.setStatus('creating', '正在创建云端房间...');

    // 1. Same-origin BroadcastChannel fast path
    this.openBroadcastChannel(code, seq);

    // 2. Port-443 WebSocket Room Relay (same-origin EdgeOne proxy -> Cloudflare fallback)
    this.openRoomSocket(code, 'host', seq, 0, false, originIdx);

    return code;
  }

  public joinRoom(rawCode: string, retriesLeft = 0, isQuickMatch = false, originIdx = 0): boolean {
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 4) {
      this.setStatus('error', '请输入有效的房间码（至少 4 位）');
      return false;
    }

    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    this.role = 'guest';
    this.roomCode = code;
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = 'WSS';
    this.setStatus('connecting', `正在加入房间 ${code}...`);

    // 1. Same-origin BroadcastChannel fast path
    this.openBroadcastChannel(code, seq);
    if (this.bc) {
      this.postBc({ from: this.localClientId, kind: 'bc_join' });
    }

    // 2. Port-443 WebSocket Room Relay
    this.openRoomSocket(code, 'guest', seq, retriesLeft, isQuickMatch, originIdx);

    // 3. Connection timeout guard (15s)
    this.connectTimeoutTimer = window.setTimeout(() => {
      if (seq !== this.sessionSeq || this.peerConnected) return;
      this.cleanupInternal(false);
      this.role = 'none';
      this.roomCode = code;
      this.setStatus('error', `连接房间 ${code} 超时，请确认房间码无误并重试`);
    }, 15000);

    return true;
  }

  public reconnect(): void {
    if (!this.roomCode) return;
    if (this.role === 'host') {
      this.createRoom(this.roomCode);
    } else if (this.role === 'guest') {
      this.joinRoom(this.roomCode, 1);
    }
  }

  public leaveRoom(): void {
    if (this.peerConnected) {
      this.send({ type: 'bye' });
    }
    this.cleanupInternal(false);
    this.role = 'none';
    this.roomCode = '';
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = '';
    this.setStatus('idle', '');
  }

  public send(msg: NetMessage): boolean {
    if (!this.peerConnected) return false;
    if (this.transport === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
        return true;
      } catch {
        return false;
      }
    }
    if (this.transport === 'local' && this.bc) {
      this.postBc({ from: this.localClientId, kind: 'bc_msg', payload: msg });
      return true;
    }
    return false;
  }

  public dispose(): void {
    window.removeEventListener('beforeunload', this.beforeUnloadHandler);
    this.leaveRoom();
  }

  // ---- Port-443 WebSocket Room Relay ----

  private openRoomSocket(
    code: string,
    role: 'host' | 'guest',
    seq: number,
    retriesLeft: number,
    isQuickMatch = false,
    originIdx = 0
  ): void {
    if (typeof WebSocket === 'undefined') {
      if (role === 'host') {
        this.signalingState = 'blocked';
        this.setStatus('waiting', '当前浏览器不支持 WebSocket，仅支持同浏览器联机');
      }
      return;
    }

    const origins = getWsOrigins();
    const origin = origins[originIdx];
    if (!origin) {
      if (role === 'guest' && !this.peerConnected) {
        this.role = 'none';
        this.setStatus('error', '无法连接联机服务器，请检查网络后重试');
      }
      return;
    }

    const qmFlag = isQuickMatch ? '&qm=1' : '';
    const url = `${origin}/ws/room/${encodeURIComponent(code)}?role=${role}${qmFlag}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      if (originIdx + 1 < origins.length) {
        this.openRoomSocket(code, role, seq, retriesLeft, isQuickMatch, originIdx + 1);
      } else if (role === 'guest' && !this.peerConnected) {
        this.role = 'none';
        this.setStatus('error', '无法连接联机服务器，请检查网络后重试');
      }
      return;
    }
    this.ws = ws;

    let opened = false;
    let handledExplicitError = false;

    ws.onopen = () => {
      if (seq !== this.sessionSeq) {
        ws.close();
        return;
      }
      opened = true;
      this.signalingState = 'online';
      this.startWsKeepalive(ws, seq);
    };

    ws.onmessage = (ev) => {
      if (seq !== this.sessionSeq) return;
      let parsed: SysPacket & NetMessage;
      try {
        parsed = JSON.parse(String(ev.data)) as SysPacket & NetMessage;
      } catch {
        return;
      }

      if (parsed._sys) {
        if (parsed._sys === 'pong') {
          return;
        }
        if (parsed._sys === 'room_ready' && role === 'host' && !this.peerConnected) {
          this.setStatus('waiting', '房间已就绪（云端专线已连通），等待红队对手加入...');
          return;
        }
        if (parsed._sys === 'peer_joined') {
          this.markConnected('ws', seq);
          return;
        }
        if (parsed._sys === 'peer_left') {
          if (this.peerConnected && this.transport === 'ws') {
            this.handleDisconnect(parsed.reason || '对手已断开连接', seq);
          }
          return;
        }
        if (parsed._sys === 'error') {
          handledExplicitError = true;
          if (role === 'guest' && !this.peerConnected && retriesLeft > 0) {
            // Host might still be opening room right after quick-match; retry shortly
            this.retryTimer = window.setTimeout(() => {
              if (seq !== this.sessionSeq || this.peerConnected) return;
              this.joinRoom(code, retriesLeft - 1);
            }, 600);
            return;
          }
          if (!this.peerConnected) {
            const msg = parsed.message || `无法加入房间 ${code}`;
            this.cleanupInternal(false);
            this.role = 'none';
            this.roomCode = code;
            this.setStatus('error', msg);
          }
          return;
        }
        return;
      }

      if (this.transport === 'ws' || this.peerConnected) {
        this.handleIncomingMessage(parsed as NetMessage, seq);
      }
    };

    ws.onerror = () => {
      // handled in onclose
    };

    ws.onclose = () => {
      if (seq !== this.sessionSeq) return;
      this.ws = null;
      this.clearWsKeepalive();

      if (this.peerConnected && this.transport === 'ws') {
        this.handleDisconnect('网络连接已中断', seq);
        return;
      }

      if (!handledExplicitError && !this.peerConnected) {
        if (!opened && originIdx + 1 < origins.length) {
          this.openRoomSocket(code, role, seq, retriesLeft, isQuickMatch, originIdx + 1);
          return;
        }
        if (role === 'host') {
          // Auto-reconnect host room socket after brief delay
          this.setStatus('creating', '云端连接波动，正在自动重连房间...');
          this.retryTimer = window.setTimeout(() => {
            if (seq !== this.sessionSeq || this.peerConnected || this.role !== 'host') return;
            this.openRoomSocket(code, 'host', seq, 0, isQuickMatch, originIdx);
          }, 1800);
        } else if (retriesLeft > 0) {
          this.retryTimer = window.setTimeout(() => {
            if (seq !== this.sessionSeq || this.peerConnected) return;
            this.joinRoom(code, retriesLeft - 1, isQuickMatch, originIdx);
          }, 700);
        } else {
          this.signalingState = 'blocked';
          this.role = 'none';
          this.setStatus('error', '无法连接云端联机服务器，请检查网络后重试');
        }
      }
    };
  }

  private startWsKeepalive(ws: WebSocket, seq: number): void {
    this.clearWsKeepalive();
    this.wsKeepaliveTimer = window.setInterval(() => {
      if (seq !== this.sessionSeq || ws.readyState !== WebSocket.OPEN) {
        this.clearWsKeepalive();
        return;
      }
      try {
        ws.send('{"_sys":"ping"}');
      } catch {
        // ignore
      }
    }, 15000);
  }

  private clearWsKeepalive(): void {
    if (this.wsKeepaliveTimer !== null) {
      clearInterval(this.wsKeepaliveTimer);
      this.wsKeepaliveTimer = null;
    }
  }

  // ---- BroadcastChannel (same-browser fast path) ----

  private openBroadcastChannel(code: string, seq: number): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const bc = new BroadcastChannel(`tanshe-lvyin-room-${code}`);
      this.bc = bc;
      bc.onmessage = (ev: MessageEvent<BroadcastPacket>) => {
        if (seq !== this.sessionSeq) return;
        const data = ev.data;
        if (!data || data.from === this.localClientId) return;

        if (this.role === 'host' && data.kind === 'bc_join' && !this.peerConnected) {
          this.postBc({ from: this.localClientId, kind: 'bc_accept' });
          this.markConnected('local', seq);
        } else if (this.role === 'guest' && data.kind === 'bc_accept' && !this.peerConnected) {
          this.markConnected('local', seq);
        } else if (data.kind === 'bc_msg' && data.payload && this.transport === 'local') {
          this.handleIncomingMessage(data.payload, seq);
        }
      };
    } catch {
      this.bc = null;
    }
  }

  private postBc(pkt: BroadcastPacket): void {
    try {
      this.bc?.postMessage(pkt);
    } catch {
      // ignore
    }
  }

  // ---- Connected Lifecycle & Heartbeat ----

  private markConnected(transport: 'ws' | 'local', seq: number): void {
    if (seq !== this.sessionSeq || this.peerConnected) return;

    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    this.transport = transport;
    this.peerConnected = true;
    this.lastPeerSeenAt = Date.now();

    const modeTag = transport === 'ws' ? '云端专线' : '本地通道';
    const msg =
      this.role === 'host'
        ? `红队对手已加入（${modeTag}），点击下方按钮开始比赛！`
        : `已连接蓝队房主（${modeTag}），等待房主开始比赛...`;
    this.setStatus('connected', msg);

    // Start keepalive ping loop
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = window.setInterval(() => {
      if (seq !== this.sessionSeq || !this.peerConnected) return;
      const now = Date.now();
      if (now - this.lastPeerSeenAt > 15000) {
        this.handleDisconnect('对手响应超时，连接已断开', seq);
        return;
      }
      this.send({ type: 'ping', t: now });
    }, 3000);

    if (this.role === 'host' || this.role === 'guest') {
      this.callbacks.onPeerConnected(this.role);
    }
  }

  private handleIncomingMessage(msg: NetMessage, seq: number): void {
    if (seq !== this.sessionSeq) return;
    this.lastPeerSeenAt = Date.now();

    if (msg.type === 'ping') {
      this.send({ type: 'pong', t: msg.t });
      return;
    }
    if (msg.type === 'pong') {
      return;
    }
    if (msg.type === 'bye') {
      const reason = this.role === 'host' ? '红队对手已离开房间' : '蓝队房主已离开房间';
      this.handleDisconnect(reason, seq);
      return;
    }

    this.callbacks.onMessage(msg);
  }

  private handleDisconnect(reason: string, seq: number): void {
    if (seq !== this.sessionSeq) return;
    const wasConnected = this.peerConnected;
    this.cleanupInternal(false);
    this.peerConnected = false;
    this.transport = 'none';
    this.setStatus('disconnected', reason);
    if (wasConnected) {
      this.callbacks.onPeerDisconnected(reason);
    }
  }

  private closeQmSocket(): void {
    if (this.qmWs) {
      try {
        this.qmWs.onopen = null;
        this.qmWs.onmessage = null;
        this.qmWs.onerror = null;
        this.qmWs.onclose = null;
        this.qmWs.close();
      } catch {
        // ignore
      }
      this.qmWs = null;
    }
  }

  private cleanupInternal(bumpSeq: boolean): void {
    if (bumpSeq) this.sessionSeq++;
    this.clearWsKeepalive();
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.closeQmSocket();
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.bc) {
      try {
        this.bc.onmessage = null;
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
  }
}
