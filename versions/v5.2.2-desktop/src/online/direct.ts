import type { RoomResponse } from './protocol';

export const DIRECT_INVITE_TTL_MS = 5 * 60_000;

const channelLabel = 'bridgelab-direct-1';
const signalPrefix = 'BRIDGE-DIRECT-1.';
const signalSizeLimit = 48 * 1024;
const iceTimeoutMs = 8_000;
const connectTimeoutMs = 25_000;
const requestTimeoutMs = 8_000;
const unclaimedTimeoutMs = 90_000;
const clockSkewMs = 60_000;
const maxPeers = 6;
const maxPendingRequests = 8;
const roomCodePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const idPattern = /^[a-f0-9]{32}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const maxRequestBytes = 16 * 1024;
const maxResponseBytes = 256 * 1024;
const frameBytes = 16 * 1024;
const framePayloadBytes = frameBytes - 1;
const maxBufferedBytes = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const disconnectedMessage = '直连已断开，请由房主生成新邀请。';
const timedOutMessage = '直连未能建立。请检查邀请、应答和双方网络，或尝试同一 Wi-Fi。';

interface DirectSignal {
  kind: 'offer' | 'answer';
  id: string;
  roomCode: string;
  assisted: boolean;
  expiresAt: number;
  sdp: string;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validateSdp(sdp: string, assisted: boolean): void {
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter(line => line.startsWith('m='));
  const candidates = lines.filter(line => line.startsWith('a=candidate:'));
  const mode = assisted ? /^(host|srflx|prflx)$/ : /^host$/;
  if (lines[0] !== 'v=0' || media.length !== 1 || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0]) ||
      !lines.some(line => line.startsWith('a=fingerprint:')) || candidates.length === 0 ||
      candidates.some(line => {
        const fields = line.split(/ +/);
        return fields[6] !== 'typ' || !mode.test(fields[7] ?? '');
      })) {
    throw new Error('直连文本缺少有效的数据通道或网络候选。');
  }
}

function packSignal(signal: DirectSignal): string {
  validateSdp(signal.sdp, signal.assisted);
  // Description and metadata are ASCII. The output can be copied as one line.
  const encoded = btoa(JSON.stringify(signal)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (encoded.length > signalSizeLimit) throw new Error('直连文本过长，请稍后重新生成。');
  return signalPrefix + encoded;
}

function unpackSignal(text: string, kind: DirectSignal['kind']): DirectSignal {
  const invalid = () => new Error(kind === 'offer' ? '邀请文本无效，请完整复制房主提供的邀请。' : '应答文本无效，请完整复制对方提供的应答。');
  if (text.length > signalPrefix.length + signalSizeLimit + 64) throw invalid();
  const value = text.trim();
  const encoded = value.startsWith(signalPrefix) ? value.slice(signalPrefix.length) : '';
  if (!encoded || encoded.length > signalSizeLimit || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw invalid();
  let parsed: Record<string, unknown> | undefined;
  try { parsed = asObject(JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')))); }
  catch { throw invalid(); }
  if (parsed?.kind !== kind || typeof parsed.id !== 'string' || !idPattern.test(parsed.id) ||
      typeof parsed.roomCode !== 'string' || !roomCodePattern.test(parsed.roomCode) || typeof parsed.assisted !== 'boolean' ||
      typeof parsed.expiresAt !== 'number' || !Number.isSafeInteger(parsed.expiresAt) || typeof parsed.sdp !== 'string') throw invalid();
  validateSdp(parsed.sdp, parsed.assisted);
  return { kind, id: parsed.id, roomCode: parsed.roomCode, assisted: parsed.assisted, expiresAt: parsed.expiresAt, sdp: parsed.sdp };
}

function newConnection(assisted: boolean): RTCPeerConnection {
  if (typeof RTCPeerConnection !== 'function') throw new Error('当前浏览器不支持直连，请使用最新版浏览器。');
  // Assisted mode uses only STUN, the endpoint documented at webrtc.org/getting-started/peer-connections.
  return new RTCPeerConnection({ iceServers: assisted ? [{ urls: 'stun:stun.l.google.com:19302' }] : [] });
}

function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('请求已取消。', 'AbortError');
}

function waitForState(
  target: EventTarget, event: string, check: () => boolean, timeoutMs: number,
  timeoutMessage?: string, signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (task: () => void) => {
      clearTimeout(timer);
      target.removeEventListener(event, onState);
      signal?.removeEventListener('abort', onAbort);
      task();
    };
    const onState = () => {
      try { if (check()) finish(resolve); }
      catch (error) { finish(() => reject(error)); }
    };
    const onAbort = () => finish(() => reject(abortReason(signal!)));
    const timer = setTimeout(() => finish(() => timeoutMessage ? reject(new Error(timeoutMessage)) : resolve()), timeoutMs);
    target.addEventListener(event, onState);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    else onState();
  });
}

async function rtcStep<T>(link: DirectLink, task: Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeoutMessage = '直连协商超时，请重新生成邀请。';
  const interrupted = waitForState(link, 'state', () => {
    if (link.closed) throw link.closeReason;
    return false;
  }, iceTimeoutMs, timeoutMessage, controller.signal);
  try { return await Promise.race([task, interrupted.then(() => { throw new Error(timeoutMessage); })]); }
  finally { controller.abort(); }
}

async function makeLocalDescription(
  link: DirectLink, kind: DirectSignal['kind'],
): Promise<string> {
  const connection = link.connection;
  const description = await rtcStep(link, kind === 'offer' ? connection.createOffer() : connection.createAnswer());
  await rtcStep(link, connection.setLocalDescription(description));
  // Manual signaling uses a single SDP with the candidates collected so far.
  await waitForState(link, 'state', () => {
    if (link.closed) throw link.closeReason;
    return connection.iceGatheringState === 'complete';
  }, iceTimeoutMs);
  if (link.closed) throw link.closeReason;
  return connection.localDescription?.sdp ?? '';
}

class DirectLink extends EventTarget {
  private channel: RTCDataChannel | undefined;
  private chunks: Uint8Array[] = [];
  private chunkSize = 0;
  private chunkTimer: ReturnType<typeof setTimeout> | undefined;
  closeReason: Error | undefined;
  onPacket?: (packet: unknown) => void;

  constructor(readonly connection: RTCPeerConnection, private readonly incomingLimit: number) {
    super();
    connection.addEventListener('icegatheringstatechange', () => this.changed());
    connection.addEventListener('connectionstatechange', () => {
      if (connection.connectionState === 'failed' || connection.connectionState === 'closed') this.close();
      else this.changed();
    });
  }

  get closed() { return !!this.closeReason; }
  get connected() {
    return !this.closed && this.channel?.readyState === 'open' && this.connection.connectionState !== 'disconnected';
  }

  private changed() { this.dispatchEvent(new Event('state')); }

  attach(channel: RTCDataChannel) {
    if (this.closed || this.channel || channel.label !== channelLabel || !channel.ordered ||
        channel.maxPacketLifeTime !== null || channel.maxRetransmits !== null) {
      channel.close();
      return;
    }
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => this.changed();
    channel.onclose = () => this.close();
    channel.onerror = () => this.close();
    channel.onmessage = event => {
      try { this.receive(event.data); }
      catch { this.close(new Error('直连数据格式无效，请重新连接。')); }
    };
    this.changed();
  }

  waitReady(signal?: AbortSignal, timeoutMs = connectTimeoutMs) {
    return waitForState(this, 'state', () => {
      if (this.closed) throw this.closeReason;
      return this.connected;
    }, timeoutMs, timedOutMessage, signal);
  }

  send(packet: object, limit: number) {
    const channel = this.channel;
    if (!channel || !this.connected) throw new Error(disconnectedMessage);
    const bytes = encoder.encode(JSON.stringify(packet));
    if (bytes.byteLength > limit) throw new Error('直连数据过大。');
    if (channel.bufferedAmount + bytes.byteLength > maxBufferedBytes) {
      const error = new Error('直连发送队列已满，请重新连接。');
      this.close(error);
      throw error;
    }
    try {
      for (let offset = 0; offset < bytes.byteLength; offset += framePayloadBytes) {
        const part = bytes.subarray(offset, offset + framePayloadBytes);
        const frame = new Uint8Array(part.byteLength + 1);
        frame[0] = offset + part.byteLength === bytes.byteLength ? 0 : 1;
        frame.set(part, 1);
        channel.send(frame);
      }
    } catch {
      this.close();
      throw this.closeReason;
    }
  }

  private receive(data: unknown) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 2 || data.byteLength > frameBytes) throw new Error();
    const frame = new Uint8Array(data);
    const more = frame[0] === 1;
    if ((!more && frame[0] !== 0) || (more && data.byteLength !== frameBytes)) throw new Error();
    const part = frame.subarray(1);
    this.chunkSize += part.byteLength;
    if (this.chunkSize > this.incomingLimit || (more && this.chunkSize === this.incomingLimit)) throw new Error();
    if (more) {
      this.chunks.push(part);
      this.chunkTimer ??= setTimeout(() => this.close(), requestTimeoutMs);
      return;
    }
    const bytes = new Uint8Array(this.chunkSize);
    let offset = 0;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    bytes.set(part, offset);
    this.clearChunks();
    this.onPacket?.(JSON.parse(decoder.decode(bytes)));
  }

  private clearChunks() {
    clearTimeout(this.chunkTimer);
    this.chunkTimer = undefined;
    this.chunks = [];
    this.chunkSize = 0;
  }

  close(reason = new Error(disconnectedMessage)) {
    if (this.closed) return;
    this.closeReason = reason;
    this.clearChunks();
    const channel = this.channel;
    if (channel) {
      channel.onmessage = channel.onopen = channel.onclose = channel.onerror = null;
      channel.close();
    }
    this.connection.close();
    this.changed();
  }
}

interface HostPeer {
  link: DirectLink;
  token?: string;
  join?: { seat: unknown; nonce: unknown };
  unclaimed?: ReturnType<typeof setTimeout>;
  lastId: number;
  requestWindowEnds: number;
  requestCount: number;
}

interface PendingInvite {
  peer: HostPeer;
  id: string;
  expiresAt: number;
  expiry: ReturnType<typeof setTimeout>;
  ready: boolean;
}

export class DirectHost {
  private pending: PendingInvite | undefined;
  private readonly peers = new Set<HostPeer>();
  private readonly authenticated = new Map<string, HostPeer>();
  private closed = false;

  constructor(readonly roomCode: string, readonly assisted: boolean,
    private readonly handler: (request: unknown) => RoomResponse) {}

  async invite(): Promise<string> {
    if (this.closed) throw new Error('房主已关闭房间。');
    if (!roomCodePattern.test(this.roomCode)) throw new Error('直连房间码无效。');
    this.cancelInvite(new Error('房主已生成新邀请。'));
    if (this.peers.size >= maxPeers) throw new Error('直连连接数已到上限，请稍后重试。');
    const id = newId();
    const link = new DirectLink(newConnection(this.assisted), maxRequestBytes);
    const peer: HostPeer = { link, lastId: 0, requestWindowEnds: 0, requestCount: 0 };
    link.onPacket = packet => this.respond(peer, packet);
    this.peers.add(peer);
    link.addEventListener('state', () => { if (link.closed) this.remove(peer); });
    const pending: PendingInvite = {
      peer, id, expiresAt: Date.now() + DIRECT_INVITE_TTL_MS, ready: false,
      expiry: setTimeout(() => this.cancelInvite(new Error('邀请已过期。')), DIRECT_INVITE_TTL_MS),
    };
    this.pending = pending;
    try {
      link.attach(link.connection.createDataChannel(channelLabel, { ordered: true }));
      const sdp = await makeLocalDescription(link, 'offer');
      const result = packSignal({ kind: 'offer', id: pending.id, roomCode: this.roomCode,
        assisted: this.assisted, expiresAt: pending.expiresAt, sdp });
      pending.ready = true;
      return result;
    } catch (error) {
      link.close();
      if (!(error instanceof DOMException)) throw error;
      throw new Error('无法生成直连邀请，请检查浏览器和网络。');
    }
  }

  async accept(answer: string): Promise<void> {
    const signal = unpackSignal(answer, 'answer');
    const pending = this.pending;
    if (!pending?.ready || signal.id !== pending.id || signal.expiresAt !== pending.expiresAt ||
        signal.roomCode !== this.roomCode || signal.assisted !== this.assisted) {
      throw new Error('应答不匹配当前邀请，或此邀请已失效。');
    }
    if (Date.now() >= pending.expiresAt) {
      this.cancelInvite(new Error('邀请已过期。'));
      throw new Error('邀请已过期，请生成新邀请。');
    }
    // Consume the invite synchronously so concurrent or repeated answer imports cannot reuse it.
    this.pending = undefined;
    clearTimeout(pending.expiry);
    const { peer } = pending;
    try {
      await rtcStep(peer.link, peer.link.connection.setRemoteDescription({ type: 'answer', sdp: signal.sdp }));
      await peer.link.waitReady();
      if (!peer.token) this.armUnclaimed(peer);
    } catch (error) {
      peer.link.close();
      if (!(error instanceof DOMException)) throw error;
      throw new Error('无法导入应答，请重新生成邀请并交换完整文本。');
    }
  }

  private cancelInvite(reason: Error) {
    const previous = this.pending;
    this.pending = undefined;
    if (!previous) return;
    clearTimeout(previous.expiry);
    previous.peer.link.close(reason);
  }

  private remove(peer: HostPeer) {
    this.peers.delete(peer);
    clearTimeout(peer.unclaimed);
    if (peer.token && this.authenticated.get(peer.token) === peer) this.authenticated.delete(peer.token);
    if (this.pending?.peer === peer) this.cancelInvite(peer.link.closeReason!);
  }

  private armUnclaimed(peer: HostPeer) {
    clearTimeout(peer.unclaimed);
    peer.unclaimed = setTimeout(() => peer.link.close(), unclaimedTimeoutMs);
  }

  private bind(peer: HostPeer, token: string) {
    const previous = this.authenticated.get(token);
    peer.join ??= previous?.join;
    this.authenticated.set(token, peer);
    peer.token = token;
    clearTimeout(peer.unclaimed);
    if (previous && previous !== peer) previous.link.close();
  }

  private respond(peer: HostPeer, value: unknown) {
    const packet = asObject(value);
    const id = packet?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= peer.lastId) throw new Error();
    peer.lastId = id;
    const now = Date.now();
    if (now >= peer.requestWindowEnds) {
      peer.requestWindowEnds = now + 10_000;
      peer.requestCount = 0;
    }
    if (++peer.requestCount > 120) throw new Error();
    const request = asObject(packet?.request);
    let response: RoomResponse;
    try { response = this.authorize(peer, request); }
    catch { response = { ok: false, code: 'INVALID_REQUEST', message: '房间请求处理失败。' }; }
    peer.link.send({ id, response }, maxResponseBytes);
  }

  private authorize(peer: HostPeer, request: Record<string, unknown> | undefined): RoomResponse {
    const failure = (): RoomResponse => ({ ok: false, code: 'INVALID_TOKEN', message: '此连接没有该座位的凭证。' });
    if (request?.kind === 'join') {
      if (peer.token && (!peer.join || peer.join.seat !== request.seat || peer.join.nonce !== request.nonce)) return failure();
      if (!peer.token && [...this.authenticated.values()].some(other =>
        other.join && other.join.seat === request.seat && other.join.nonce === request.nonce)) return failure();
      const response = this.handler(request);
      if (response.ok && response.token) {
        const existing = this.authenticated.get(response.token);
        if (existing && existing !== peer) return failure();
        peer.join = { seat: request.seat, nonce: request.nonce };
        this.bind(peer, response.token);
      }
      return response;
    }
    if (request?.kind !== 'resume' && request?.kind !== 'poll' && request?.kind !== 'leave' && request?.kind !== 'action') {
      return { ok: false, code: 'INVALID_REQUEST', message: '未知的房间请求。' };
    }
    const token = request.token;
    if (typeof token !== 'string' || !tokenPattern.test(token) ||
        (peer.token ? token !== peer.token : request.kind !== 'resume')) return failure();
    const response = this.handler(request);
    if (response.ok && request.kind === 'resume') this.bind(peer, token);
    if (response.ok && request.kind === 'leave') {
      this.authenticated.delete(token);
      peer.token = undefined;
      peer.join = undefined;
      this.armUnclaimed(peer);
    }
    return response;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const reason = new Error('房主已关闭房间。');
    this.cancelInvite(reason);
    for (const peer of this.peers) peer.link.close(reason);
  }
}

interface ReplyWaiter {
  resolve: (response: RoomResponse) => void;
  reject: (reason: unknown) => void;
}

export class DirectGuest {
  private nextId = 1;
  private lastReplyId = 0;
  private readonly pending = new Map<number, ReplyWaiter>();

  constructor(private readonly link: DirectLink) {
    link.onPacket = packet => this.receive(packet);
    link.addEventListener('state', () => {
      if (!link.closed) return;
      for (const waiter of this.pending.values()) waiter.reject(link.closeReason);
    });
  }

  get connected() { return this.link.connected; }
  get closed() { return this.link.closed; }

  waitReady(signal?: AbortSignal, timeoutMs?: number): Promise<void> { return this.link.waitReady(signal, timeoutMs); }

  async request(payload: object, signal?: AbortSignal): Promise<RoomResponse> {
    await this.waitReady(signal);
    if (signal?.aborted) throw abortReason(signal);
    if (this.pending.size >= maxPendingRequests) throw new Error('直连请求过多，请稍后重试。');
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const finish = (task: () => void) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        task();
      };
      const onAbort = () => finish(() => reject(abortReason(signal!)));
      const timer = setTimeout(() => finish(() => reject(new Error('房主回应超时。'))), requestTimeoutMs);
      this.pending.set(id, { resolve: response => finish(() => resolve(response)), reject: reason => finish(() => reject(reason)) });
      signal?.addEventListener('abort', onAbort, { once: true });
      try { this.link.send({ id, request: payload }, maxRequestBytes); }
      catch (error) { finish(() => reject(error)); }
    });
  }

  /** Candidate types only. Addresses and credentials are left out. */
  async selectedCandidateTypes(): Promise<{ local: string; remote: string } | null> {
    if (!this.connected) return null;
    const report = await this.link.connection.getStats();
    for (const item of report.values()) {
      if (item.type !== 'transport' || !item.selectedCandidatePairId) continue;
      const pair = report.get(item.selectedCandidatePairId);
      const local = report.get(pair?.localCandidateId)?.candidateType;
      const remote = report.get(pair?.remoteCandidateId)?.candidateType;
      if (typeof local === 'string' && typeof remote === 'string') return { local, remote };
    }
    return null;
  }

  close() { this.link.close(); }

  private receive(value: unknown) {
    const packet = asObject(value);
    const id = packet?.id;
    const response = asObject(packet?.response);
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= this.lastReplyId || id >= this.nextId ||
        (response?.ok !== true && response?.ok !== false) ||
        (response.ok === true && !asObject(response.snapshot)) ||
        (response.ok === false && (typeof response.code !== 'string' || typeof response.message !== 'string'))) throw new Error();
    this.lastReplyId = id;
    this.pending.get(id)?.resolve(response as unknown as RoomResponse);
  }
}

export async function answerDirectOffer(offer: string): Promise<{ answer: string; roomCode: string; assisted: boolean; peer: DirectGuest }> {
  const signal = unpackSignal(offer, 'offer');
  const now = Date.now();
  if (signal.expiresAt < now - clockSkewMs) throw new Error('邀请已过期，请联系房主生成新邀请。');
  if (signal.expiresAt > now + DIRECT_INVITE_TTL_MS + clockSkewMs) throw new Error('邀请时间无效，请检查设备时间。');
  const connection = newConnection(signal.assisted);
  const link = new DirectLink(connection, maxResponseBytes);
  const peer = new DirectGuest(link);
  const timer = setTimeout(() => link.close(new Error('邀请已过期，仍未建立直连。')),
    signal.expiresAt - now + clockSkewMs + connectTimeoutMs);
  link.addEventListener('state', () => { if (link.connected || link.closed) clearTimeout(timer); });
  connection.addEventListener('datachannel', event => link.attach(event.channel));
  try {
    await rtcStep(link, connection.setRemoteDescription({ type: 'offer', sdp: signal.sdp }));
    const sdp = await makeLocalDescription(link, 'answer');
    const answer = packSignal({ ...signal, kind: 'answer', sdp });
    return { answer, roomCode: signal.roomCode, assisted: signal.assisted, peer };
  } catch (error) {
    link.close();
    if (!(error instanceof DOMException)) throw error;
    throw new Error('无法导入邀请，请让房主重新生成直连邀请。');
  }
}
