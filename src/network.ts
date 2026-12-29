import { ConnectionStatus, NetMessage, NetworkRole, OnlineLobbyState } from './types';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'tanshe-lvyin-';
const PEERJS_WS_HOST = 'wss://0.peerjs.com/peerjs';
const MQTT_BROKERS = [
  { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
];
const MQTT_TOPIC_PREFIX = 'tanshe-lvyin/v1/r/';
const MQTT_QUICKMATCH_TOPIC = 'tanshe-lvyin/v1/lobby/quickmatch';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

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

interface PeerJsSignalMessage {
  type: string;
  src?: string;
  dst?: string;
  payload?: {
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
    type?: string;
    label?: string;
    connectionId?: string;
    reliable?: boolean;
    serialization?: string;
    msg?: string;
  };
}

interface MqttSignalMessage {
  from: string;
  to?: string;
  kind: 'offer' | 'answer' | 'candidate';
  connId: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface QuickMatchPacket {
  kind: 'seek' | 'match';
  from: string;
  to?: string;
  roomCode: string;
  ts: number;
}

type SignalChannel = 'mqtt' | 'peerjs' | 'manual';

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

// ---- Minimal Zero-Dependency MQTT 3.1.1 over WebSocket Client ----

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeMqttString(str: string): Uint8Array {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeRemainingLength(len: number): number[] {
  const out: number[] = [];
  let x = len;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 0x80;
    out.push(digit);
  } while (x > 0);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildMqttPacket(headerByte: number, body: Uint8Array): Uint8Array {
  const rem = encodeRemainingLength(body.length);
  const out = new Uint8Array(1 + rem.length + body.length);
  out[0] = headerByte;
  for (let i = 0; i < rem.length; i++) out[1 + i] = rem[i];
  out.set(body, 1 + rem.length);
  return out;
}

class MqttWsClient {
  private ws: WebSocket | null = null;
  private pingTimer: number | null = null;
  private packetId = 1;
  private closed = false;
  private connected = false;
  private recvBuf: Uint8Array = new Uint8Array(0);

  constructor(
    private url: string,
    private clientId: string,
    private callbacks: {
      onReady: () => void;
      onMessage: (topic: string, payload: string) => void;
      onClose: (hadConnected: boolean) => void;
    }
  ) {}

  public connect(): boolean {
    if (typeof WebSocket === 'undefined') return false;
    try {
      const ws = new WebSocket(this.url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        if (this.closed) {
          ws.close();
          return;
        }
        const protoName = encodeMqttString('MQTT');
        const varHeader = new Uint8Array([
          ...protoName,
          0x04, // MQTT 3.1.1
          0x02, // Clean Session
          0x00,
          0x3c, // Keep Alive = 60s
        ]);
        const payload = encodeMqttString(this.clientId);
        ws.send(buildMqttPacket(0x10, concatBytes([varHeader, payload])));
      };

      ws.onmessage = (ev) => {
        if (this.closed) return;
        if (ev.data instanceof ArrayBuffer) {
          this.handleBytes(new Uint8Array(ev.data));
        }
      };

      ws.onerror = () => {
        // onclose will handle cleanup and notification
      };

      ws.onclose = () => {
        this.clearPing();
        const wasConnected = this.connected;
        this.connected = false;
        this.ws = null;
        if (!this.closed) {
          this.callbacks.onClose(wasConnected);
        }
      };

      return true;
    } catch {
      return false;
    }
  }

  public isReady(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public subscribe(topic: string): void {
    if (!this.isReady() || !this.ws) return;
    const pid = this.packetId++ & 0xffff || 1;
    const topicBytes = encodeMqttString(topic);
    const body = new Uint8Array(2 + topicBytes.length + 1);
    body[0] = (pid >> 8) & 0xff;
    body[1] = pid & 0xff;
    body.set(topicBytes, 2);
    body[2 + topicBytes.length] = 0x00; // QoS 0
    try {
      this.ws.send(buildMqttPacket(0x82, body));
    } catch {
      // ignore
    }
  }

  public publish(topic: string, payload: string): boolean {
    if (!this.isReady() || !this.ws) return false;
    const topicBytes = encodeMqttString(topic);
    const payloadBytes = textEncoder.encode(payload);
    const body = concatBytes([topicBytes, payloadBytes]);
    try {
      this.ws.send(buildMqttPacket(0x30, body));
      return true;
    } catch {
      return false;
    }
  }

  public close(): void {
    this.closed = true;
    this.connected = false;
    this.clearPing();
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
  }

  private clearPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private handleBytes(chunk: Uint8Array): void {
    this.recvBuf = this.recvBuf.length > 0 ? concatBytes([this.recvBuf, chunk]) : chunk;

    while (this.recvBuf.length >= 2) {
      const header = this.recvBuf[0];
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let complete = false;

      while (idx < this.recvBuf.length && idx <= 4) {
        const b = this.recvBuf[idx++];
        remLen += (b & 0x7f) * multiplier;
        if ((b & 0x80) === 0) {
          complete = true;
          break;
        }
        multiplier *= 128;
      }

      if (!complete || this.recvBuf.length < idx + remLen) {
        break;
      }

      const packetBody = this.recvBuf.subarray(idx, idx + remLen);
      this.recvBuf = this.recvBuf.subarray(idx + remLen);

      const packetType = (header >> 4) & 0x0f;
      if (packetType === 2) {
        // CONNACK
        if (packetBody.length >= 2 && packetBody[1] === 0x00) {
          this.connected = true;
          this.clearPing();
          this.pingTimer = window.setInterval(() => {
            if (this.isReady() && this.ws) {
              try {
                this.ws.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
              } catch {
                // ignore
              }
            }
          }, 25000);
          this.callbacks.onReady();
        } else {
          this.ws?.close();
        }
      } else if (packetType === 3) {
        // PUBLISH
        if (packetBody.length < 2) continue;
        const topicLen = (packetBody[0] << 8) | packetBody[1];
        if (packetBody.length < 2 + topicLen) continue;
        const topic = textDecoder.decode(packetBody.subarray(2, 2 + topicLen));
        const qos = (header >> 1) & 0x03;
        const payloadStart = 2 + topicLen + (qos > 0 ? 2 : 0);
        if (payloadStart <= packetBody.length) {
          const payload = textDecoder.decode(packetBody.subarray(payloadStart));
          this.callbacks.onMessage(topic, payload);
        }
      }
    }
  }
}

// ---- Compact SDP Encoding/Decoding for Serverless Manual Pairing ----

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function compressText(text: string): Promise<string> {
  const raw = textEncoder.encode(text);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      writer.write(raw);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return 'z' + bytesToBase64Url(new Uint8Array(buf));
    } catch {
      // Fallback to raw base64url
    }
  }
  return 'r' + bytesToBase64Url(raw);
}

async function decompressText(encoded: string): Promise<string> {
  const mode = encoded[0];
  const body = encoded.slice(1);
  const bytes = base64UrlToBytes(body);
  if (mode === 'z' && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(new Uint8Array(bytes));
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return textDecoder.decode(buf);
  }
  if (mode === 'r') {
    return textDecoder.decode(bytes);
  }
  throw new Error('unsupported-encoding');
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

/**
 * Self-contained browser WebRTC P2P room manager.
 *
 * Connection layers (automatic & redundant):
 * 1. Same-origin BroadcastChannel fast path (instant same-browser multi-tab).
 * 2. Public MQTT-over-WebSocket signaling (EMQX China/Global -> HiveMQ fallback).
 * 3. PeerJS cloud WebSocket signaling (port 443 fallback).
 * 4. Serverless Manual Pairing Code (compressed SDP offer/answer) when all cloud
 *    signaling servers are blocked by CSP or firewall.
 */
export class RoomNetworkManager {
  private role: NetworkRole = 'none';
  private status: ConnectionStatus = 'idle';
  private roomCode = '';
  private statusMessage = '';
  private transport: 'none' | 'webrtc' | 'local' = 'none';
  private peerConnected = false;
  private signalingState: 'connecting' | 'online' | 'blocked' = 'connecting';
  private signalingBackend = '';

  private localClientId = `ts_${Math.random().toString(36).slice(2, 10)}`;
  private remotePeerId = '';
  private connectionId = '';
  private activeSignalChannel: SignalChannel = 'mqtt';
  private sessionSeq = 0;

  // Signaling transports
  private mqtt: MqttWsClient | null = null;
  private mqttBrokerIndex = 0;
  private mqttReady = false;
  private mqttFailed = false;

  private ws: WebSocket | null = null;
  private wsHeartbeatTimer: number | null = null;
  private peerJsReady = false;
  private peerJsFailed = false;
  private peerJsNotFound = false;

  private bc: BroadcastChannel | null = null;

  // Quick-match lobby state
  private qmMqtt: MqttWsClient | null = null;
  private qmBc: BroadcastChannel | null = null;
  private qmTimer: number | null = null;
  private qmBrokerIndex = 0;
  private qmProposedRoom = '';

  // WebRTC state
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingCandidatesByConn = new Map<string, RTCIceCandidateInit[]>();
  private guestOfferAttempt = 0;
  private gotRemoteAnswer = false;

  // Timers
  private pingTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private guestRetryTimer: number | null = null;
  private hostReconnectTimer: number | null = null;
  private lastPeerSeenAt = 0;

  private beforeUnloadHandler: () => void;
  private visibilityHandler: () => void;
  private onlineHandler: () => void;

  constructor(private callbacks: NetworkCallbacks) {
    this.beforeUnloadHandler = () => {
      if (this.peerConnected) {
        this.send({ type: 'bye' });
      }
    };
    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        this.ensureHostSignalingAlive();
      }
    };
    this.onlineHandler = () => {
      this.ensureHostSignalingAlive();
    };
    window.addEventListener('beforeunload', this.beforeUnloadHandler);
    document.addEventListener('visibilitychange', this.visibilityHandler);
    window.addEventListener('online', this.onlineHandler);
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

  private isAnyCloudSignalingReady(): boolean {
    return this.mqttReady || this.peerJsReady;
  }

  private updateSignalingBannerForHost(seq: number): void {
    if (seq !== this.sessionSeq || this.role !== 'host' || this.peerConnected) return;

    if (this.isAnyCloudSignalingReady()) {
      this.signalingState = 'online';
      const backends: string[] = [];
      if (this.mqttReady) backends.push(MQTT_BROKERS[this.mqttBrokerIndex]?.name ?? 'MQTT');
      if (this.peerJsReady) backends.push('PeerJS');
      this.signalingBackend = backends.join('+');
      this.setStatus('waiting', `房间已就绪（云端信令已连通），等待红队对手输入房间码加入...`);
    } else if (this.mqttFailed && this.peerJsFailed) {
      this.signalingState = 'blocked';
      this.signalingBackend = '';
      this.setStatus(
        'waiting',
        '云端信令受限（当前网络可能拦截了外部连接），同浏览器可直接加入，跨设备请切换网络后重试'
      );
    }
  }

  public startQuickMatch(): void {
    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    this.role = 'none';
    this.roomCode = '';
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = '';
    this.qmBrokerIndex = 0;
    this.qmProposedRoom = generateRoomCode(6);
    this.setStatus('matching', '正在连接匹配大厅，寻找在线对手...');

    const handlePacket = (pkt: QuickMatchPacket) => {
      if (seq !== this.sessionSeq || this.status !== 'matching') return;
      if (!pkt || pkt.from === this.localClientId) return;
      if (pkt.to && pkt.to !== this.localClientId) return;
      if (pkt.kind === 'seek' && Date.now() - (pkt.ts || 0) > 12000) return;

      const iAmHost = this.localClientId < pkt.from;
      const roomCode = iAmHost ? this.qmProposedRoom : sanitizeRoomCode(pkt.roomCode || this.qmProposedRoom);
      if (roomCode.length < 4) return;

      if (pkt.kind === 'seek') {
        const matchPkt: QuickMatchPacket = {
          kind: 'match',
          from: this.localClientId,
          to: pkt.from,
          roomCode,
          ts: Date.now(),
        };
        this.publishQuickMatch(matchPkt);
      }

      this.cleanupQuickMatch();
      if (iAmHost) {
        this.createRoom(roomCode);
        this.setStatus('connecting', `已匹配到在线对手（房间 ${roomCode}），正在建立对战通道...`);
      } else {
        this.setStatus('connecting', `已匹配到在线对手（房间 ${roomCode}），正在加入房间...`);
        window.setTimeout(() => {
          if (seq !== this.sessionSeq) return;
          this.joinRoom(roomCode);
        }, 280);
      }
    };

    // 1. Same-browser fast path for quick match testing
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const bc = new BroadcastChannel('tanshe-lvyin-quickmatch');
        this.qmBc = bc;
        bc.onmessage = (ev: MessageEvent<QuickMatchPacket>) => {
          handlePacket(ev.data);
        };
      } catch {
        this.qmBc = null;
      }
    }

    // 2. Global MQTT quick-match lobby (EMQX -> HiveMQ fallback)
    const connectQmBroker = () => {
      if (seq !== this.sessionSeq || this.status !== 'matching') return;
      const broker = MQTT_BROKERS[this.qmBrokerIndex];
      if (!broker) {
        this.signalingState = 'blocked';
        this.setStatus('matching', '云端匹配大厅受限，仅支持同浏览器匹配（也可改用房间码联机）');
        return;
      }
      const client = new MqttWsClient(
        broker.url,
        `${this.localClientId}_qm_${Math.random().toString(36).slice(2, 5)}`,
        {
          onReady: () => {
            if (seq !== this.sessionSeq || this.status !== 'matching') {
              client.close();
              return;
            }
            this.signalingState = 'online';
            this.signalingBackend = broker.name;
            client.subscribe(MQTT_QUICKMATCH_TOPIC);
            this.setStatus('matching', '正在全网寻找在线对手...（也可让朋友同时点击「快速匹配」）');
            this.publishQuickMatch({
              kind: 'seek',
              from: this.localClientId,
              roomCode: this.qmProposedRoom,
              ts: Date.now(),
            });
          },
          onMessage: (_topic, payload) => {
            try {
              const pkt = JSON.parse(payload) as QuickMatchPacket;
              handlePacket(pkt);
            } catch {
              // ignore
            }
          },
          onClose: (hadConnected) => {
            if (seq !== this.sessionSeq || this.status !== 'matching') return;
            this.qmMqtt = null;
            if (!hadConnected && this.qmBrokerIndex + 1 < MQTT_BROKERS.length) {
              this.qmBrokerIndex++;
              connectQmBroker();
            } else if (hadConnected) {
              window.setTimeout(() => connectQmBroker(), 1800);
            } else {
              this.signalingState = 'blocked';
              this.setStatus('error', '无法连接在线匹配大厅，请检查网络或切换 Wi-Fi / 流量后重试');
            }
          },
        }
      );
      this.qmMqtt = client;
      if (!client.connect()) {
        this.qmMqtt = null;
        this.qmBrokerIndex++;
        connectQmBroker();
      }
    };

    connectQmBroker();

    // Broadcast seek heartbeat every 1.6s
    this.qmTimer = window.setInterval(() => {
      if (seq !== this.sessionSeq || this.status !== 'matching') return;
      this.publishQuickMatch({
        kind: 'seek',
        from: this.localClientId,
        roomCode: this.qmProposedRoom,
        ts: Date.now(),
      });
    }, 1600);
  }

  public cancelQuickMatch(): void {
    this.leaveRoom();
  }

  private publishQuickMatch(pkt: QuickMatchPacket): void {
    try {
      this.qmBc?.postMessage(pkt);
    } catch {
      // ignore
    }
    if (this.qmMqtt?.isReady()) {
      this.qmMqtt.publish(MQTT_QUICKMATCH_TOPIC, JSON.stringify(pkt));
    }
  }

  private cleanupQuickMatch(): void {
    if (this.qmTimer !== null) {
      clearInterval(this.qmTimer);
      this.qmTimer = null;
    }
    if (this.qmMqtt) {
      this.qmMqtt.close();
      this.qmMqtt = null;
    }
    if (this.qmBc) {
      try {
        this.qmBc.onmessage = null;
        this.qmBc.close();
      } catch {
        // ignore
      }
      this.qmBc = null;
    }
  }

  public createRoom(preferredCode?: string): string {
    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    const code = preferredCode ? sanitizeRoomCode(preferredCode) : generateRoomCode(6);
    this.role = 'host';
    this.roomCode = code;
    this.transport = 'none';
    this.peerConnected = false;
    this.signalingState = 'connecting';
    this.signalingBackend = '';
    this.mqttBrokerIndex = 0;
    this.mqttReady = false;
    this.mqttFailed = false;
    this.peerJsReady = false;
    this.peerJsFailed = false;
    this.setStatus('creating', '正在创建房间并连接云端信令...');

    // 1. Same-origin BroadcastChannel fast path
    this.openBroadcastChannel(code, seq);

    // 2. MQTT over WebSocket (EMQX -> HiveMQ fallback)
    this.openMqttSignaling(code, seq, true);

    // 3. PeerJS WebSocket (port 443 fallback)
    this.openPeerJsSocket(`${PEER_PREFIX}${code}`, seq, true);

    return code;
  }

  public joinRoom(rawCode: string): boolean {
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
    this.signalingBackend = '';
    this.mqttBrokerIndex = 0;
    this.mqttReady = false;
    this.mqttFailed = false;
    this.peerJsReady = false;
    this.peerJsFailed = false;
    this.peerJsNotFound = false;
    this.guestOfferAttempt = 0;
    this.gotRemoteAnswer = false;
    this.setStatus('connecting', `正在连接信令并寻找房间 ${code}...`);

    // 1. Same-origin BroadcastChannel fast path
    this.openBroadcastChannel(code, seq);
    if (this.bc) {
      this.postBc({ from: this.localClientId, kind: 'bc_join' });
    }

    // 2. MQTT over WebSocket
    this.openMqttSignaling(code, seq, false);

    // 3. PeerJS WebSocket
    const guestPeerId = `${PEER_PREFIX}g-${Math.random().toString(36).slice(2, 9)}`;
    this.openPeerJsSocket(guestPeerId, seq, false);

    // 4. Connection timeout guard (18s) with diagnostic reason
    this.connectTimeoutTimer = window.setTimeout(() => {
      if (seq !== this.sessionSeq || this.peerConnected) return;
      const reason = this.diagnoseGuestFailure(code);
      this.cleanupInternal(false);
      this.role = 'none';
      this.roomCode = code;
      this.setStatus('error', reason);
    }, 18000);

    return true;
  }

  private diagnoseGuestFailure(code: string): string {
    if (!this.isAnyCloudSignalingReady()) {
      return '无法连接云端信令服务器（可能被当前网络限制），请检查网络或切换 Wi-Fi / 流量后重试';
    }
    if (this.gotRemoteAnswer) {
      return '已找到房间，但 P2P 通道建立超时（受防火墙或对称型 NAT 限制），请重试或切换网络';
    }
    if (this.peerJsNotFound && !this.mqttReady) {
      return `未找到房间 ${code}，请确认房主仍在等待界面且房间码无误`;
    }
    return `未找到房间 ${code} 或房主无响应，请确认房间码无误并重试`;
  }

  public reconnect(): void {
    if (!this.roomCode) return;
    if (this.role === 'host') {
      this.createRoom(this.roomCode);
    } else if (this.role === 'guest') {
      this.joinRoom(this.roomCode);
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
    if (this.transport === 'webrtc' && this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify(msg));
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
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    window.removeEventListener('online', this.onlineHandler);
    this.leaveRoom();
  }

  // ---- Serverless Manual Pairing Code (Zero-Server WebRTC Fallback) ----

  public async createManualOffer(): Promise<string> {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('当前浏览器不支持 WebRTC');
    }
    if (this.role !== 'host' || !this.roomCode) {
      this.createRoom();
    }
    const seq = this.sessionSeq;
    const connId = `man_${Math.random().toString(36).slice(2, 8)}`;
    this.activeSignalChannel = 'manual';
    const pc = this.createPeerConnection('manual-guest', connId, seq, 'manual');
    const dc = pc.createDataChannel('tanshe-lvyin', { ordered: true });
    this.attachDataChannel(dc, seq);

    const offer = await pc.createOffer();
    if (seq !== this.sessionSeq) throw new Error('房间状态已变更');
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 2500);
    if (seq !== this.sessionSeq || !pc.localDescription) throw new Error('生成邀请口令失败');

    const payload = JSON.stringify({ t: 'o', s: pc.localDescription.sdp });
    const compressed = await compressText(payload);
    this.setStatus('waiting', '邀请口令已生成，请复制发给红队好友，并粘贴好友发回的应答口令');
    return `TS1-${compressed}`;
  }

  public async acceptManualOffer(rawCode: string): Promise<string> {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('当前浏览器不支持 WebRTC');
    }
    const trimmed = rawCode.trim();
    if (!trimmed.startsWith('TS1-')) {
      throw new Error('无效的邀请口令（应以 TS1- 开头）');
    }
    const decodedStr = await decompressText(trimmed.slice(4));
    const parsed = JSON.parse(decodedStr) as { t?: string; s?: string };
    if (parsed.t !== 'o' || !parsed.s) {
      throw new Error('邀请口令格式错误');
    }

    this.cleanupInternal(false);
    const seq = ++this.sessionSeq;
    this.role = 'guest';
    this.roomCode = 'DIRECT';
    this.transport = 'none';
    this.peerConnected = false;
    this.activeSignalChannel = 'manual';
    this.setStatus('connecting', '正在生成应答口令...');

    const connId = `man_${Math.random().toString(36).slice(2, 8)}`;
    const pc = this.createPeerConnection('manual-host', connId, seq, 'manual');
    pc.ondatachannel = (ev) => {
      if (seq !== this.sessionSeq) return;
      this.attachDataChannel(ev.channel, seq);
    };

    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: parsed.s }));
    const answer = await pc.createAnswer();
    if (seq !== this.sessionSeq) throw new Error('连接已取消');
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc, 2500);
    if (seq !== this.sessionSeq || !pc.localDescription) throw new Error('生成应答口令失败');

    const payload = JSON.stringify({ t: 'a', s: pc.localDescription.sdp });
    const compressed = await compressText(payload);
    this.setStatus('connecting', '应答口令已生成！请复制发回给蓝队房主，等待房主确认即可连通');
    return `TS2-${compressed}`;
  }

  public async acceptManualAnswer(rawCode: string): Promise<void> {
    const trimmed = rawCode.trim();
    if (!trimmed.startsWith('TS2-')) {
      throw new Error('无效的应答口令（应以 TS2- 开头）');
    }
    if (!this.pc || this.role !== 'host') {
      throw new Error('请先点击「生成邀请口令」后再粘贴好友的应答口令');
    }
    const decodedStr = await decompressText(trimmed.slice(4));
    const parsed = JSON.parse(decodedStr) as { t?: string; s?: string };
    if (parsed.t !== 'a' || !parsed.s) {
      throw new Error('应答口令格式错误');
    }

    this.setStatus('connecting', '正在建立免服务器 P2P 直连...');
    await this.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: parsed.s }));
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
      // Ignore closed channel
    }
  }

  // ---- MQTT over WebSocket Signaling (EMQX -> HiveMQ) ----

  private openMqttSignaling(code: string, seq: number, isHost: boolean): void {
    if (typeof WebSocket === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      this.mqttFailed = true;
      this.updateSignalingBannerForHost(seq);
      return;
    }

    const broker = MQTT_BROKERS[this.mqttBrokerIndex];
    if (!broker) {
      this.mqttFailed = true;
      this.updateSignalingBannerForHost(seq);
      this.checkGuestAllSignalingBlocked(seq);
      return;
    }

    const roomTopic = `${MQTT_TOPIC_PREFIX}${code}`;
    const client = new MqttWsClient(
      broker.url,
      `${this.localClientId}_${Math.random().toString(36).slice(2, 6)}`,
      {
        onReady: () => {
          if (seq !== this.sessionSeq) {
            client.close();
            return;
          }
          this.mqttReady = true;
          this.mqttFailed = false;
          client.subscribe(roomTopic);
          if (isHost) {
            this.updateSignalingBannerForHost(seq);
          } else if (!this.peerConnected) {
            this.signalingState = 'online';
            this.signalingBackend = broker.name;
            this.setStatus('connecting', `已连接信令（${broker.name}），正在寻找房间 ${code}...`);
            this.triggerGuestOfferIfNeeded(seq, 'mqtt');
          }
        },
        onMessage: (_topic, payload) => {
          if (seq !== this.sessionSeq) return;
          let msg: MqttSignalMessage;
          try {
            msg = JSON.parse(payload) as MqttSignalMessage;
          } catch {
            return;
          }
          if (!msg || msg.from === this.localClientId) return;
          if (msg.to && msg.to !== this.localClientId) return;

          if (msg.kind === 'offer' && isHost && msg.sdp && msg.connId) {
            if (this.peerConnected) return;
            this.handleHostOffer(msg.from, msg.sdp, msg.connId, seq, 'mqtt');
          } else if (msg.kind === 'answer' && !isHost && msg.sdp && msg.connId === this.connectionId) {
            this.handleGuestAnswer(msg.sdp, seq);
          } else if (msg.kind === 'candidate' && msg.candidate && msg.connId) {
            this.handleRemoteCandidate(msg.connId, msg.candidate);
          }
        },
        onClose: (hadConnected) => {
          if (seq !== this.sessionSeq) return;
          this.mqttReady = false;
          this.mqtt = null;

          if (this.peerConnected) return;

          if (!hadConnected && this.mqttBrokerIndex + 1 < MQTT_BROKERS.length) {
            // Try next MQTT broker immediately
            this.mqttBrokerIndex++;
            this.openMqttSignaling(code, seq, isHost);
            return;
          }

          if (isHost && hadConnected) {
            // Host dropped while waiting — schedule auto-reconnect
            this.scheduleHostReconnect(seq);
          } else {
            this.mqttFailed = true;
            this.updateSignalingBannerForHost(seq);
            this.checkGuestAllSignalingBlocked(seq);
          }
        },
      }
    );

    this.mqtt = client;
    if (!client.connect()) {
      this.mqtt = null;
      if (this.mqttBrokerIndex + 1 < MQTT_BROKERS.length) {
        this.mqttBrokerIndex++;
        this.openMqttSignaling(code, seq, isHost);
      } else {
        this.mqttFailed = true;
        this.updateSignalingBannerForHost(seq);
        this.checkGuestAllSignalingBlocked(seq);
      }
    }
  }

  // ---- PeerJS Cloud WebSocket Signaling (Port 443 Fallback) ----

  private openPeerJsSocket(peerId: string, seq: number, isHost: boolean): void {
    if (typeof WebSocket === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      this.peerJsFailed = true;
      this.updateSignalingBannerForHost(seq);
      return;
    }

    const token = Math.random().toString(36).slice(2, 12);
    const url = `${PEERJS_WS_HOST}?key=peerjs&id=${encodeURIComponent(peerId)}&token=${encodeURIComponent(token)}`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.peerJsFailed = true;
      this.updateSignalingBannerForHost(seq);
      this.checkGuestAllSignalingBlocked(seq);
      return;
    }

    this.ws = ws;

    ws.onopen = () => {
      if (seq !== this.sessionSeq) {
        ws.close();
        return;
      }
      this.wsHeartbeatTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'HEARTBEAT' }));
          } catch {
            // ignore
          }
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      if (seq !== this.sessionSeq) return;
      let msg: PeerJsSignalMessage;
      try {
        msg = JSON.parse(String(ev.data)) as PeerJsSignalMessage;
      } catch {
        return;
      }

      if (msg.type === 'OPEN') {
        this.peerJsReady = true;
        this.peerJsFailed = false;
        if (isHost) {
          this.updateSignalingBannerForHost(seq);
        } else if (!this.peerConnected) {
          this.signalingState = 'online';
          if (!this.signalingBackend) this.signalingBackend = 'PeerJS';
          this.setStatus('connecting', `已连接信令，正在寻找房间 ${this.roomCode}...`);
          this.triggerGuestOfferIfNeeded(seq, 'peerjs');
        }
      } else if (msg.type === 'OFFER' && isHost && msg.src && msg.payload?.sdp) {
        if (this.peerConnected) return;
        this.handleHostOffer(msg.src, msg.payload.sdp, msg.payload.connectionId ?? 'dc_0', seq, 'peerjs');
      } else if (msg.type === 'ANSWER' && !isHost && msg.payload?.sdp) {
        this.handleGuestAnswer(msg.payload.sdp, seq);
      } else if (msg.type === 'CANDIDATE' && msg.payload?.candidate) {
        const cid = msg.payload.connectionId ?? this.connectionId;
        this.handleRemoteCandidate(cid, msg.payload.candidate);
      } else if (msg.type === 'ID-TAKEN' && isHost) {
        // Ignore if MQTT is already healthy; otherwise regenerate code
        if (!this.mqttReady) {
          const nextCode = generateRoomCode(6);
          this.createRoom(nextCode);
        }
      } else if (msg.type === 'ERROR') {
        if (!isHost && !this.peerConnected) {
          this.peerJsNotFound = true;
          // If MQTT is ready, let MQTT keep trying; otherwise fail fast after brief BC grace period
          if (!this.mqttReady && this.mqttFailed) {
            window.setTimeout(() => {
              if (seq !== this.sessionSeq || this.peerConnected) return;
              const code = this.roomCode;
              this.cleanupInternal(false);
              this.role = 'none';
              this.roomCode = code;
              this.setStatus('error', `未找到房间 ${code}，请确认房主仍在等待界面且房间码无误`);
            }, 600);
          }
        }
      }
    };

    ws.onerror = () => {
      // Handled in onclose
    };

    ws.onclose = () => {
      if (this.wsHeartbeatTimer !== null) {
        clearInterval(this.wsHeartbeatTimer);
        this.wsHeartbeatTimer = null;
      }
      if (seq !== this.sessionSeq) return;
      const wasReady = this.peerJsReady;
      this.peerJsReady = false;
      this.ws = null;

      if (this.peerConnected) return;

      if (isHost && wasReady) {
        this.scheduleHostReconnect(seq);
      } else {
        this.peerJsFailed = true;
        this.updateSignalingBannerForHost(seq);
        this.checkGuestAllSignalingBlocked(seq);
      }
    };
  }

  private checkGuestAllSignalingBlocked(seq: number): void {
    if (seq !== this.sessionSeq || this.role !== 'guest' || this.peerConnected) return;
    if (this.mqttFailed && this.peerJsFailed) {
      this.signalingState = 'blocked';
      this.setStatus(
        'connecting',
        '云端信令受限，正在尝试同浏览器通道...'
      );
      // Fail fast after 1.8s if BroadcastChannel doesn't answer
      if (this.connectTimeoutTimer !== null) {
        clearTimeout(this.connectTimeoutTimer);
      }
      this.connectTimeoutTimer = window.setTimeout(() => {
        if (seq !== this.sessionSeq || this.peerConnected) return;
        const code = this.roomCode;
        this.cleanupInternal(false);
        this.role = 'none';
        this.roomCode = code;
        this.setStatus(
          'error',
          '无法连接云端信令服务器（可能被当前网络限制），请检查网络或切换 Wi-Fi / 流量后重试'
        );
      }, 1800);
    }
  }

  private scheduleHostReconnect(seq: number): void {
    if (seq !== this.sessionSeq || this.role !== 'host' || this.peerConnected) return;
    if (this.hostReconnectTimer !== null) return;
    this.hostReconnectTimer = window.setTimeout(() => {
      this.hostReconnectTimer = null;
      if (seq !== this.sessionSeq || this.role !== 'host' || this.peerConnected) return;
      this.ensureHostSignalingAlive();
    }, 2500);
  }

  private ensureHostSignalingAlive(): void {
    if (this.role !== 'host' || this.peerConnected || !this.roomCode) return;
    const seq = this.sessionSeq;
    if (!this.mqtt || !this.mqtt.isReady()) {
      this.mqttBrokerIndex = 0;
      this.mqttFailed = false;
      this.openMqttSignaling(this.roomCode, seq, true);
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.peerJsFailed = false;
      this.openPeerJsSocket(`${PEER_PREFIX}${this.roomCode}`, seq, true);
    }
  }

  // ---- Signaling Send Helper ----

  private sendIceCandidate(channel: SignalChannel, candidate: RTCIceCandidateInit): void {
    if (channel === 'manual') return;
    if (channel === 'mqtt' && this.mqtt?.isReady()) {
      const msg: MqttSignalMessage = {
        from: this.localClientId,
        to: this.remotePeerId || undefined,
        kind: 'candidate',
        connId: this.connectionId,
        candidate,
      };
      this.mqtt.publish(`${MQTT_TOPIC_PREFIX}${this.roomCode}`, JSON.stringify(msg));
    } else if (channel === 'peerjs' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(
          JSON.stringify({
            type: 'CANDIDATE',
            dst: this.remotePeerId,
            payload: {
              candidate,
              type: 'data',
              connectionId: this.connectionId,
            },
          })
        );
      } catch {
        // ignore
      }
    }
  }

  // ---- WebRTC PeerConnection & Offer/Answer Negotiation ----

  private createPeerConnection(
    remoteId: string,
    connId: string,
    seq: number,
    channel: SignalChannel
  ): RTCPeerConnection {
    if (this.pc) {
      try {
        this.pc.onicecandidate = null;
        this.pc.ondatachannel = null;
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.close();
      } catch {
        // ignore
      }
    }
    this.remotePeerId = remoteId;
    this.connectionId = connId;
    this.activeSignalChannel = channel;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;

    pc.onicecandidate = (ev) => {
      if (seq !== this.sessionSeq || !ev.candidate) return;
      this.sendIceCandidate(channel, ev.candidate.toJSON());
    };

    pc.onconnectionstatechange = () => {
      if (seq !== this.sessionSeq) return;
      if (
        this.peerConnected &&
        this.transport === 'webrtc' &&
        (pc.connectionState === 'disconnected' ||
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed')
      ) {
        this.handleDisconnect('网络连接已中断', seq);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (seq !== this.sessionSeq) return;
      if (!this.peerConnected && pc.iceConnectionState === 'failed') {
        if (this.role === 'guest') {
          this.setStatus('connecting', 'P2P 直连受限，正在尝试重新协商...');
        }
      }
    };

    return pc;
  }

  private attachDataChannel(dc: RTCDataChannel, seq: number): void {
    this.dc = dc;
    dc.onopen = () => {
      if (seq !== this.sessionSeq) return;
      if (!this.peerConnected) {
        this.markConnected('webrtc', seq);
      }
    };
    dc.onmessage = (ev) => {
      if (seq !== this.sessionSeq) return;
      try {
        const msg = JSON.parse(String(ev.data)) as NetMessage;
        this.handleIncomingMessage(msg, seq);
      } catch {
        // ignore malformed packet
      }
    };
    dc.onclose = () => {
      if (seq !== this.sessionSeq) return;
      if (this.peerConnected && this.transport === 'webrtc') {
        this.handleDisconnect('对手已断开连接', seq);
      }
    };
    dc.onerror = () => {
      if (seq !== this.sessionSeq) return;
      if (this.peerConnected && this.transport === 'webrtc') {
        this.handleDisconnect('数据通道连接异常', seq);
      }
    };
  }

  private triggerGuestOfferIfNeeded(seq: number, preferredChannel: 'mqtt' | 'peerjs'): void {
    if (seq !== this.sessionSeq || this.peerConnected || this.gotRemoteAnswer) return;
    if (this.guestOfferAttempt > 0) return;

    void this.sendGuestOffer(seq, preferredChannel);

    // Retry every 4s if host hasn't answered yet, alternating across available backends
    if (this.guestRetryTimer !== null) clearInterval(this.guestRetryTimer);
    this.guestRetryTimer = window.setInterval(() => {
      if (seq !== this.sessionSeq || this.peerConnected || this.gotRemoteAnswer) {
        if (this.guestRetryTimer !== null) {
          clearInterval(this.guestRetryTimer);
          this.guestRetryTimer = null;
        }
        return;
      }
      if (this.guestOfferAttempt >= 4) return;
      const nextChannel: 'mqtt' | 'peerjs' =
        this.activeSignalChannel === 'mqtt' && this.peerJsReady
          ? 'peerjs'
          : this.mqttReady
            ? 'mqtt'
            : 'peerjs';
      void this.sendGuestOffer(seq, nextChannel);
    }, 4000);
  }

  private async sendGuestOffer(seq: number, channel: 'mqtt' | 'peerjs'): Promise<void> {
    if (seq !== this.sessionSeq || this.peerConnected || this.gotRemoteAnswer) return;
    this.guestOfferAttempt++;

    try {
      const connId = `dc_${Math.random().toString(36).slice(2, 10)}`;
      const remoteId = channel === 'peerjs' ? `${PEER_PREFIX}${this.roomCode}` : '';
      const pc = this.createPeerConnection(remoteId, connId, seq, channel);
      const dc = pc.createDataChannel('tanshe-lvyin', { ordered: true });
      this.attachDataChannel(dc, seq);

      const offer = await pc.createOffer();
      if (seq !== this.sessionSeq) return;
      await pc.setLocalDescription(offer);

      if (channel === 'mqtt' && this.mqtt?.isReady()) {
        const msg: MqttSignalMessage = {
          from: this.localClientId,
          kind: 'offer',
          connId,
          sdp: offer,
        };
        this.mqtt.publish(`${MQTT_TOPIC_PREFIX}${this.roomCode}`, JSON.stringify(msg));
      } else if (channel === 'peerjs' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            type: 'OFFER',
            dst: `${PEER_PREFIX}${this.roomCode}`,
            payload: {
              sdp: offer,
              type: 'data',
              label: 'tanshe-lvyin',
              connectionId: connId,
              reliable: true,
              serialization: 'json',
            },
          })
        );
      }
    } catch {
      if (seq !== this.sessionSeq || this.peerConnected) return;
      if (!this.bc) {
        this.setStatus('error', 'WebRTC 初始化失败，请检查浏览器权限');
      }
    }
  }

  private async handleHostOffer(
    guestPeerId: string,
    sdp: RTCSessionDescriptionInit,
    connId: string,
    seq: number,
    channel: 'mqtt' | 'peerjs'
  ): Promise<void> {
    // Ignore duplicate identical offer already being negotiated
    if (this.connectionId === connId && this.pc && this.pc.signalingState !== 'closed') {
      return;
    }

    try {
      this.setStatus('connecting', '红队对手正在加入，正在建立 P2P 通道...');
      const pc = this.createPeerConnection(guestPeerId, connId, seq, channel);
      pc.ondatachannel = (ev) => {
        if (seq !== this.sessionSeq) return;
        this.attachDataChannel(ev.channel, seq);
      };

      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      await this.flushPendingCandidates(connId);
      const answer = await pc.createAnswer();
      if (seq !== this.sessionSeq) return;
      await pc.setLocalDescription(answer);

      if (channel === 'mqtt' && this.mqtt?.isReady()) {
        const msg: MqttSignalMessage = {
          from: this.localClientId,
          to: guestPeerId,
          kind: 'answer',
          connId,
          sdp: answer,
        };
        this.mqtt.publish(`${MQTT_TOPIC_PREFIX}${this.roomCode}`, JSON.stringify(msg));
      } else if (channel === 'peerjs' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            type: 'ANSWER',
            dst: guestPeerId,
            payload: {
              sdp: answer,
              type: 'data',
              connectionId: connId,
            },
          })
        );
      }
    } catch {
      if (seq !== this.sessionSeq || this.peerConnected) return;
      this.setStatus('waiting', '连接协商失败，继续等待对手加入...');
    }
  }

  private async handleGuestAnswer(sdp: RTCSessionDescriptionInit, seq: number): Promise<void> {
    if (!this.pc || seq !== this.sessionSeq || this.gotRemoteAnswer) return;
    this.gotRemoteAnswer = true;
    if (this.guestRetryTimer !== null) {
      clearInterval(this.guestRetryTimer);
      this.guestRetryTimer = null;
    }
    this.setStatus('connecting', '已找到房间，正在建立 P2P 直连通道...');
    try {
      await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      await this.flushPendingCandidates(this.connectionId);
    } catch {
      // ignore
    }
  }

  private async handleRemoteCandidate(connId: string, candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.pc || this.connectionId !== connId || !this.pc.remoteDescription) {
      const list = this.pendingCandidatesByConn.get(connId) ?? [];
      list.push(candidate);
      this.pendingCandidatesByConn.set(connId, list);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // ignore invalid candidate
    }
  }

  private async flushPendingCandidates(connId: string): Promise<void> {
    if (!this.pc || this.connectionId !== connId) return;
    const queued = this.pendingCandidatesByConn.get(connId);
    if (!queued || queued.length === 0) return;
    this.pendingCandidatesByConn.delete(connId);
    for (const c of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // ignore
      }
    }
  }

  // ---- Connected Lifecycle & Heartbeat ----

  private markConnected(transport: 'webrtc' | 'local', seq: number): void {
    if (seq !== this.sessionSeq || this.peerConnected) return;

    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.guestRetryTimer !== null) {
      clearInterval(this.guestRetryTimer);
      this.guestRetryTimer = null;
    }
    if (this.hostReconnectTimer !== null) {
      clearTimeout(this.hostReconnectTimer);
      this.hostReconnectTimer = null;
    }

    this.transport = transport;
    this.peerConnected = true;
    this.lastPeerSeenAt = Date.now();

    const modeTag = transport === 'webrtc' ? 'P2P 直连' : '本地通道';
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
      if (now - this.lastPeerSeenAt > 10000) {
        this.handleDisconnect('对手响应超时，连接已断开', seq);
        return;
      }
      this.send({ type: 'ping', t: now });
    }, 2500);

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

  private cleanupInternal(bumpSeq: boolean): void {
    if (bumpSeq) this.sessionSeq++;
    this.cleanupQuickMatch();
    if (this.wsHeartbeatTimer !== null) {
      clearInterval(this.wsHeartbeatTimer);
      this.wsHeartbeatTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.guestRetryTimer !== null) {
      clearInterval(this.guestRetryTimer);
      this.guestRetryTimer = null;
    }
    if (this.hostReconnectTimer !== null) {
      clearTimeout(this.hostReconnectTimer);
      this.hostReconnectTimer = null;
    }
    if (this.dc) {
      try {
        this.dc.onopen = null;
        this.dc.onmessage = null;
        this.dc.onclose = null;
        this.dc.onerror = null;
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.onicecandidate = null;
        this.pc.ondatachannel = null;
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }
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
    this.pendingCandidatesByConn.clear();
    this.connectionId = '';
    this.remotePeerId = '';
    this.gotRemoteAnswer = false;
  }
}
