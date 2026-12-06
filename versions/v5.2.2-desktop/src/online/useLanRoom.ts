import { roomFeedback, validateCompletedFeedback } from '../diagnostics/feedback';
import { saveFeedback } from '../diagnostics/export';
import { useEffect, useRef, useState } from 'react';
import type { Seat } from '../core/types';
import { BIDDING_SYSTEM_IDS, type BiddingSystem } from '../ai/systems';
import { PlayAdvisorClient } from '../ai/play-advisor-client';
import { createJoinNonce, LAN_SUPPORTED_AGREEMENTS, type RoomAction, type RoomResponse, type RoomSnapshot } from './protocol';
import { LanRoom } from './room';
import { lanApi, LanHttpError, parseEndpoint, type Endpoint } from './transport';
import { answerDirectOffer, DIRECT_INVITE_TTL_MS, DirectHost, type DirectGuest } from './direct';

type Status = 'idle' | 'connecting' | 'connected' | 'disconnected';
type Session = Endpoint & { roomCode: string; token: string; host?: boolean; direct?: true; assisted?: boolean };
const sessionKey = 'bridgelab.v3.lan.session';
const pollInterval = 900;
const reconnectInterval = 2500;

class RoomReplyError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Missing or older host metadata must never be promoted to the current card. */
export function isCompatibleRoomAgreement(snapshot: { biddingSystem?: string; agreementVersion?: string }): boolean {
  const system = snapshot.biddingSystem;
  return typeof system === 'string' && BIDDING_SYSTEM_IDS.includes(system as BiddingSystem)
    && LAN_SUPPORTED_AGREEMENTS[system as BiddingSystem] === snapshot.agreementVersion;
}

function restoreSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null;
    return session && !session.host ? session : null;
  } catch { return null; }
}

export function useLanRoom() {
  const [session, setSession] = useState<Session | null>(restoreSession);
  const [status, setStatus] = useState<Status>(session ? 'disconnected' : 'idle');
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canHost, setCanHost] = useState(false);
  const [directOffer, setDirectOffer] = useState('');
  const [directAnswer, setDirectAnswer] = useState('');
  const [directPending, setDirectPending] = useState(false);
  const [directAssisted, setDirectAssisted] = useState(session?.assisted ?? true);
  const [directError, setDirectError] = useState('');
  const room = useRef<LanRoom | null>(null);
  const directHost = useRef<DirectHost | null>(null);
  const directGuest = useRef<DirectGuest | null>(null);
  const exchange = useRef<{ control: AbortController; peer?: DirectGuest } | null>(null);
  const hostAdvisor = useRef<PlayAdvisorClient | null>(null);
  const hostStart = useRef<Promise<Endpoint> | null>(null);
  const hostEpoch = useRef(0);
  const stopTask = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  const closing = useRef(false);
  const working = useRef(false);
  const pending = useRef<{ id: string; revision: number; action: RoomAction } | null>(null);
  const alive = useRef<Session | null>(session);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortExchange();
      directGuest.current?.close();
      directGuest.current = null;
      void stopHosting(false).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lanApi<{ canHost: boolean }>('capabilities', {}, controller.signal)
      .then(value => setCanHost(value.canHost), () => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!session?.host || session.direct) return;
    const controller = new AbortController();
    const pump = async () => {
      while (!controller.signal.aborted) {
        try {
          const item = await lanApi<{ id?: number; payload: unknown }>('poll', {}, controller.signal);
          if (item.id !== undefined && room.current && !controller.signal.aborted) {
            const payload: RoomResponse = closing.current
              ? { ok: false, code: 'ROOM_CLOSED', message: '房主已关闭房间。' }
              : room.current.request(item.payload);
            await lanApi('reply', { id: item.id, payload }, controller.signal);
          }
        } catch (cause) {
          if (!controller.signal.aborted) {
            if (cause instanceof LanHttpError && cause.status === 410) {
              await stopHosting(false).catch(() => {});
              if (mounted.current) setError('主持已中断，请重新创建房间。');
              return;
            }
            setError((cause as Error).message);
            setStatus('disconnected');
          }
        }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    };
    void pump();
    return () => controller.abort();
  }, [session]);

  function remember(value: Session | null) {
    alive.current = value;
    setSession(value);
    try {
      if (value && !value.host) sessionStorage.setItem(sessionKey, JSON.stringify(value));
      else sessionStorage.removeItem(sessionKey);
    } catch { /* Storage may be disabled. */ }
  }

  function abortExchange(update = false) {
    const ongoing = exchange.current;
    exchange.current = null;
    ongoing?.control.abort();
    ongoing?.peer?.close();
    if (update && mounted.current) {
      setDirectAnswer('');
      setDirectPending(false);
    }
  }

  function forgetDirectGuest() {
    abortExchange(true);
    directGuest.current?.close();
    directGuest.current = null;
  }

  /** Stop the host's computation immediately, before the existing guest-notice window. */
  function stopHosting(notifyGuests: boolean): Promise<void> {
    if (stopTask.current) return stopTask.current;
    if (!room.current && !hostAdvisor.current && !hostStart.current) return Promise.resolve();
    closing.current = true;
    const ownedRoom = room.current;
    const ownedAdvisor = hostAdvisor.current;
    const ownedDirect = directHost.current;
    const starting = hostStart.current;
    const epoch = ++hostEpoch.current;
    ownedRoom?.dispose();
    ownedAdvisor?.dispose();
    const task = (async () => {
      if (notifyGuests) await new Promise(resolve => setTimeout(resolve, 1500));
      if (ownedDirect) {
        ownedDirect.close();
        return;
      }
      // An in-flight native start must settle before stop, so an unmount cannot leave a late-started relay behind.
      if (starting) await starting.catch(() => {});
      await lanApi('stop');
    })().finally(() => {
      if (hostEpoch.current === epoch) {
        if (room.current === ownedRoom) room.current = null;
        if (hostAdvisor.current === ownedAdvisor) hostAdvisor.current = null;
        if (directHost.current === ownedDirect) directHost.current = null;
        pending.current = null;
        if (mounted.current) {
          remember(null);
          setSnapshot(null);
          setStatus('idle');
          setDirectOffer('');
        } else alive.current = null;
        closing.current = false;
      }
      if (stopTask.current === task) stopTask.current = null;
    });
    stopTask.current = task;
    return task;
  }

  async function request(target: Endpoint & Partial<Session>, payload: object, signal?: AbortSignal): Promise<RoomResponse> {
    const versionedPayload = { ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS };
    if ('host' in target && target.host && room.current) {
      return room.current.request(versionedPayload);
    }
    if (target.direct) {
      const peer = directGuest.current;
      if (!peer || peer.closed) throw new Error('直连已中断，请向房主索取新邀请。');
      return peer.request(versionedPayload, signal);
    }
    const { address, port } = target;
    return lanApi('connect', { address, port, payload: versionedPayload }, signal);
  }

  function apply(response: RoomResponse) {
    const next = response.snapshot;
    if (next) {
      if (!isCompatibleRoomAgreement(next)) {
        throw new RoomReplyError('CLIENT_UPDATE_REQUIRED', '房间约定版本不兼容，请更新客户端后加入。');
      }
      setSnapshot(previous => previous && previous.revision > next.revision ? previous : next);
    }
    if (!response.ok) throw new RoomReplyError(response.code, response.message);
  }

  function finishGuestSession(target: Session, cause: unknown): boolean {
    if (target.host || alive.current !== target) return false;
    const closed = (cause instanceof LanHttpError && cause.status === 410) ||
      (cause instanceof RoomReplyError && cause.code === 'ROOM_CLOSED');
    const invalid = cause instanceof RoomReplyError && cause.code === 'INVALID_TOKEN';
    if (!closed && !invalid) return false;
    pending.current = null;
    if (target.direct) forgetDirectGuest();
    remember(null);
    setSnapshot(null);
    setStatus('idle');
    setError(closed ? '房主已关闭房间。' : '当前房间的座位凭证已失效，请重新加入。');
    return true;
  }

  useEffect(() => {
    if (!session || status === 'idle' || status === 'connecting') return;
    if (session.host && status !== 'connected') return;
    const controller = new AbortController();
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const visible = () => document.visibilityState !== 'hidden';
    const wake = async () => {
      const canRetry = !session.direct || (!!directGuest.current && !directGuest.current.closed && !exchange.current);
      if (!controller.signal.aborted && !session.host && visible() && alive.current === session && canRetry) {
        await resumeSession(session, status === 'disconnected');
      }
    };
    const retry = async () => {
      await wake();
      if (!controller.signal.aborted) timer = setTimeout(retry, reconnectInterval);
    };
    const poll = async () => {
      try {
        const response = await request(session, { kind: 'poll', token: session.token }, controller.signal);
        if (controller.signal.aborted || alive.current !== session) return;
        apply(response);
        failures = 0;
      } catch (cause) {
        if (controller.signal.aborted || alive.current !== session) return;
        if (finishGuestSession(session, cause)) return;
        if ((cause instanceof RoomReplyError && cause.code === 'DISCONNECTED') || ++failures >= 2) {
          setStatus('disconnected');
          setError((cause as Error).message);
          return;
        }
      }
      timer = setTimeout(poll, pollInterval);
    };
    if (status === 'connected') timer = setTimeout(poll, pollInterval);
    else timer = setTimeout(retry, 0);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [session, status]);

  async function run(task: () => Promise<void>, clearError = true) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    if (clearError) setError('');
    try { await task(); }
    catch (cause) { setError((cause as Error).message); }
    finally { working.current = false; setBusy(false); }
  }

  async function enter(target: Endpoint & { host?: boolean }, roomCode: string, seat: Seat) {
    const ownedRoom = target.host ? room.current : null;
    const epoch = hostEpoch.current;
    const payload = { kind: 'join', roomCode, seat, nonce: createJoinNonce() };
    let response: RoomResponse;
    try { response = await request(target, payload); }
    catch { response = await request(target, payload); }
    if (target.host && (closing.current || room.current !== ownedRoom || hostEpoch.current !== epoch || !mounted.current)) {
      throw new Error('主持已停止。');
    }
    apply(response);
    if (!response.ok || !response.token) throw new Error('房间未返回座位凭证。');
    remember({ ...target, roomCode, token: response.token });
    setStatus('connected');
  }

  async function directCommand(task: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setDirectError('');
    try { await task(); }
    catch (cause) { if (mounted.current) setDirectError(cause instanceof Error ? cause.message : String(cause)); }
    finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function hostDirect(seat: Seat, system: BiddingSystem, assisted: boolean) {
    await directCommand(async () => {
      if (alive.current || room.current) throw new Error('请先离开现有房间。');
      const advisor = new PlayAdvisorClient();
      const hostRoom = new LanRoom({ biddingSystem: system, advisor });
      try {
        const response = hostRoom.request({ kind: 'join', roomCode: hostRoom.roomCode, seat,
          nonce: createJoinNonce(), supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
        if (!response.ok) throw new RoomReplyError(response.code, response.message);
        if (!response.token) throw new Error('创建房间失败。');
        const link = new DirectHost(hostRoom.roomCode, assisted, payload => closing.current
          ? { ok: false, code: 'ROOM_CLOSED', message: '房主已关闭房间。' }
          : hostRoom.request(payload));
        hostAdvisor.current = advisor;
        room.current = hostRoom;
        directHost.current = link;
        ++hostEpoch.current;
        apply(response);
        setDirectAssisted(assisted);
        remember({ address: '', port: 0, direct: true, host: true, assisted, roomCode: hostRoom.roomCode, token: response.token });
        setStatus('connected');
      } catch (cause) {
        directHost.current?.close();
        directHost.current = null;
        hostRoom.dispose();
        advisor.dispose();
        if (room.current === hostRoom) room.current = null;
        if (hostAdvisor.current === advisor) hostAdvisor.current = null;
        throw cause;
      }
    });
  }

  async function joinDirect(invite: string, seat: Seat) {
    await directCommand(async () => {
      const current = alive.current;
      if (current && (!current.direct || current.host)) throw new Error('请先离开现有房间。');
      abortExchange(true);
      const attempt: NonNullable<typeof exchange.current> = { control: new AbortController() };
      exchange.current = attempt;
      setDirectPending(true);
      try {
        const received = await answerDirectOffer(invite);
        attempt.peer = received.peer;
        if (exchange.current !== attempt || !mounted.current) { received.peer.close(); return; }
        if (current && (current.roomCode !== received.roomCode || current.assisted !== received.assisted)) {
          throw new Error('请导入原房主为当前房间生成的重连邀请。');
        }
        if (current && directGuest.current) {
          directGuest.current.close();
          directGuest.current = null;
          setStatus('disconnected');
        }
        setDirectAssisted(received.assisted);
        setDirectAnswer(received.answer);
        void completeDirectJoin(attempt, received, current, seat);
      } catch (cause) {
        if (exchange.current !== attempt) return;
        abortExchange(true);
        throw cause;
      }
    });
  }

  async function completeDirectJoin(attempt: NonNullable<typeof exchange.current>, received: Awaited<ReturnType<typeof answerDirectOffer>>,
    previous: Session | null, seat: Seat) {
    const { peer, roomCode, assisted } = received;
    const active = () => mounted.current && exchange.current === attempt && alive.current === previous;
    try {
      await peer.waitReady(attempt.control.signal, DIRECT_INVITE_TTL_MS + 25_000);
      if (!active()) return;
      const payload = previous ? { kind: 'resume', token: previous.token }
        : { kind: 'join', roomCode, seat, nonce: createJoinNonce() };
      const response = await peer.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS }, attempt.control.signal);
      if (!active()) return;
      if (!response.ok) throw new RoomReplyError(response.code, response.message);
      if (response.snapshot.roomCode !== roomCode) throw new Error('房主返回了其他房间的信息。');
      const token = response.token ?? previous?.token;
      if (!token) throw new Error('房主未返回座位凭证。');
      apply(response);
      directGuest.current?.close();
      directGuest.current = peer;
      exchange.current = null;
      setDirectAnswer('');
      setDirectPending(false);
      setDirectError('');
      setError('');
      const target: Session = { address: '', port: 0, direct: true, assisted, roomCode, token };
      remember(target);
      if (previous && pending.current) {
        setStatus('connecting');
        await resumeAfterReplacement(target);
      } else setStatus('connected');
    } catch (cause) {
      if (!active()) return;
      abortExchange(true);
      if (previous && finishGuestSession(previous, cause)) return;
      setDirectError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (directGuest.current !== peer && exchange.current !== attempt) peer.close();
    }
  }

  async function resumeAfterReplacement(target: Session) {
    const action = pending.current;
    if (!action) return;
    try {
      const response = await request(target, { kind: 'action', token: target.token, ...action });
      if (alive.current !== target || pending.current !== action) return;
      pending.current = null;
      if (!response.ok) {
        if (finishGuestSession(target, new RoomReplyError(response.code, response.message))) return;
        if (response.snapshot) apply({ ok: true, snapshot: response.snapshot });
        setError(response.message);
      } else apply(response);
      setStatus('connected');
    } catch (cause) {
      if (alive.current !== target || finishGuestSession(target, cause)) return;
      if (pending.current === action) setStatus('disconnected');
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function resumeSession(target: Session, retrying = false) {
    return run(async () => {
      if (alive.current !== target) return;
      if (!retrying) setStatus('connecting');
      try {
        const resumed = await request(target, { kind: 'resume', token: target.token });
        if (alive.current !== target) return;
        apply(resumed);
        setError('');
        if (pending.current) {
          const action = pending.current;
          const response = await request(target, { kind: 'action', token: target.token, ...action });
          if (alive.current !== target) return;
          if (!response.ok && (response.code === 'ROOM_CLOSED' || response.code === 'INVALID_TOKEN')) apply(response);
          pending.current = null;
          if (response.snapshot) apply({ ok: true, snapshot: response.snapshot });
          if (!response.ok) setError(response.message);
        }
        setStatus('connected');
      } catch (cause) {
        if (alive.current !== target) return;
        if (finishGuestSession(target, cause)) return;
        setStatus('disconnected');
        throw cause;
      }
    }, !retrying);
  }

  return {
    exportFeedback: () => run(async () => {
      if (!snapshot) return;
      let bundle = session?.host && room.current ? room.current.feedbackBundle() : roomFeedback(snapshot);
      if (session && !session.host && ['complete', 'passedOut'].includes(snapshot.phase)) {
        const target = session;
        const response = await request(target, { kind: 'poll', token: target.token, includeFeedback: true });
        if (alive.current !== target) return;
        if (!response.ok) { apply(response); return; }
        if (response.snapshot.roomCode !== snapshot.roomCode || response.snapshot.board !== snapshot.board) {
          throw new Error('牌局已变化，请重新保存反馈。');
        }
        if (response.completedFeedback) {
          bundle = validateCompletedFeedback(response.completedFeedback, response.snapshot);
          validateCompletedFeedback(bundle, snapshot);
        } else {
          // Older hosts keep their explicit missing-trace coverage; never invent execution reasons.
          bundle = roomFeedback(snapshot);
        }
      }
      await saveFeedback(bundle);
    }),
    snapshot, status, error, busy, canHost, isHost: !!session?.host, canResume: !!session,
    address: session?.address ?? '', port: session?.port, roomCode: session?.roomCode ?? '',
    direct: {
      supported: typeof RTCPeerConnection === 'function', assisted: directAssisted,
      isActive: !!session?.direct || directPending, pending: directPending, offer: directOffer, answer: directAnswer, error: directError,
      host: hostDirect, join: joinDirect,
      invite: () => directCommand(async () => {
        const host = directHost.current;
        if (!host) throw new Error('请先创建直连房间。');
        setDirectOffer('');
        const offer = await host.invite();
        if (mounted.current && directHost.current === host) setDirectOffer(offer);
      }),
      accept: (answer: string) => directCommand(async () => {
        const host = directHost.current;
        if (!host) throw new Error('当前没有直连房间。');
        await host.accept(answer);
        if (mounted.current && directHost.current === host) setDirectOffer('');
      }),
      cancel: async () => { abortExchange(true); setDirectError(''); },
    },
    host: (seat: Seat, biddingSystem: BiddingSystem = 'two-over-one') => run(async () => {
      setStatus('connecting');
      try {
        await stopHosting(false);
        const advisor = new PlayAdvisorClient();
        hostAdvisor.current = advisor;
        const epoch = ++hostEpoch.current;
        const next = new LanRoom({ biddingSystem, advisor });
        room.current = next;
        const starting = lanApi<Endpoint>('start');
        hostStart.current = starting;
        let endpoint: Endpoint;
        try { endpoint = await starting; }
        finally { if (hostStart.current === starting) hostStart.current = null; }
        if (!mounted.current || closing.current || room.current !== next || hostEpoch.current !== epoch) {
          throw new Error('主持已停止。');
        }
        await enter({ ...endpoint, host: true }, next.roomCode, seat);
      } catch (cause) {
        await stopHosting(false).catch(() => {});
        setStatus('idle');
        throw cause;
      }
    }),
    join: (address: string, code: string, seat: Seat) => run(async () => {
      setStatus('connecting');
      try { await enter(parseEndpoint(address), code.trim().toUpperCase(), seat); }
      catch (cause) { setStatus('idle'); throw cause; }
    }),
    resume: () => session ? resumeSession(session) : Promise.resolve(),
    send: (action: RoomAction) => run(async () => {
      if (!session || !snapshot || status !== 'connected') return;
      const command = { id: createJoinNonce(), revision: snapshot.revision, action };
      pending.current = command;
      let response: RoomResponse;
      try {
        response = await request(session, { kind: 'action', token: session.token, ...command });
        if (alive.current !== session) return;
        if (!response.ok && ['ROOM_CLOSED', 'INVALID_TOKEN', 'DISCONNECTED'].includes(response.code)) apply(response);
      } catch (cause) {
        if (alive.current !== session) return;
        if (finishGuestSession(session, cause)) return;
        setStatus('disconnected');
        throw cause;
      }
      pending.current = null;
      apply(response);
    }),
    leave: () => run(async () => {
      if (!session) return;
      if (session.host) {
        await stopHosting(true);
      } else {
        if (!session.direct || directGuest.current?.connected) {
          await request(session, { kind: 'leave', token: session.token }).catch(() => {});
        }
        if (session.direct) forgetDirectGuest();
      }
      pending.current = null;
      remember(null);
      setSnapshot(null);
      setStatus('idle');
      setDirectError('');
    }),
  };
}
