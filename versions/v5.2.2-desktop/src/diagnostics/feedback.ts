import { version as appVersion } from '../../package.json';
import { applyAction, controllerFor, isFinished, recordPrefix, replay, toRecord } from '../core/game';
import { SEATS, STRAINS, type GameAction, type GameRecord, type GameState } from '../core/types';
import { observe, type Observation, type PublicCardingContext } from '../ai/observation';
import { BIDDING_SYSTEM_IDS, type BiddingSystem } from '../ai/systems';
import { getSLModelState, SL_PROFILES, type SLBidTrace } from '../ai/neural/browser-model';
import { callToAction } from '../ai/neural';
import { sha256Fallback } from '../ai/neural/sha256';
import type { PlayDecision } from '../ai/play-advisor-types';
import type { RoomSnapshot } from '../online/protocol';

export const FEEDBACK_STORAGE_KEY = 'bridgelab.feedback.v1';
export const FEEDBACK_LIMITS = { boards: 3, decisions: 400, storageChars: 1_800_000, fileChars: 2_000_000 } as const;
const clone = <T>(value: T): T => structuredClone(value);
const json = (value: unknown) => JSON.stringify(value);
const hash = (value: unknown) => sha256Fallback(new TextEncoder().encode(json(value)));
const identity = (record: GameRecord) => hash(recordPrefix(record, 0));
export type DecisionSource = 'local' | 'reference' | 'lan-host';
interface ExecutionIdentity {
  appVersion: string; system: BiddingSystem; agreementVersion: string | null;
  selectedProfile: string | null; loadedWeightsSHA256: string | null;
}
export interface PendingDecision {
  before: GameRecord; observation: Observation; execution: ExecutionIdentity; capturedAt: string; source: DecisionSource;
}
export interface DecisionEvidence { bidTrace?: SLBidTrace | null; decision?: PlayDecision | null; warning?: string | null }
export interface DecisionRecord extends DecisionEvidence {
  version: 1; actionIndex: number; positionSHA256: string; action: GameAction;
  observation: Observation; execution: ExecutionIdentity; capturedAt: string; source: DecisionSource;
}
export interface FeedbackBundle {
  format: 'bridgelab.feedback'; version: 1; exportedAt: string; appVersion: string;
  visibility: 'local-full' | 'lan-host-completed' | 'lan-completed' | 'lan-player-visible';
  record: GameRecord | null; publicSnapshot: RoomSnapshot | null; reasonRecords: DecisionRecord[];
  coverage: { recordedActionIndices: number[]; missingActionIndices: number[]; missingReason: 'not-captured' | 'private-host-only' | null };
}

function decisionPrefix(record: GameRecord, row: DecisionRecord): GameRecord {
  if (!Object.values(record.claimExposure ?? {}).includes(row.actionIndex)) return recordPrefix(record, row.actionIndex);
  const atBoundary = recordPrefix(record, row.actionIndex, { includeExposureAtBoundary: true });
  if (row.positionSHA256 === hash(atBoundary)) return atBoundary;
  // A decision captured at this action count may precede presentation of a claim.
  return recordPrefix(record, row.actionIndex);
}

/** Captured before strategy execution. Only the observation boundary enters a reason record. */
export function beginDecision(state: GameState, system: BiddingSystem, carding?: PublicCardingContext, source: DecisionSource = 'local'): PendingDecision {
  const model = getSLModelState();
  return { before: toRecord(state), observation: observe(state, carding), source, capturedAt: new Date().toISOString(),
    execution: { appVersion, system, agreementVersion: state.agreementVersion ?? null,
      selectedProfile: state.phase === 'auction' && system !== 'precision' ? model.profileId : null,
      loadedWeightsSHA256: state.phase === 'auction' && system !== 'precision' ? model.loadedWeightsSHA256 : null } };
}

/** Called only after the authority's epoch/revision checks and successful application. */
export function finishDecision(pending: PendingDecision, next: GameState, evidence: DecisionEvidence = {}): DecisionRecord | null {
  const before = pending.before, after = toRecord(next), index = before.actions.length;
  if (identity(before) !== identity(after) || after.actions.length !== index + 1 || json(after.actions.slice(0, index)) !== json(before.actions)) return null;
  const action = after.actions[index];
  if (action.kind === 'claim' || action.seat !== pending.observation.actingSeat) return null;
  if (evidence.bidTrace && (action.kind !== 'call' || json(action.call) !== json(evidence.bidTrace.call)
    || evidence.bidTrace.board !== before.board || evidence.bidTrace.seat !== action.seat || evidence.bidTrace.historyLength !== pending.observation.auction.length)) return null;
  if (evidence.decision && (action.kind !== 'play' || evidence.decision.cardId !== action.cardId)) return null;
  const row: DecisionRecord = { version: 1, actionIndex: index, positionSHA256: hash(before), action: clone(action),
    observation: clone(pending.observation), execution: clone(pending.execution), capturedAt: pending.capturedAt, source: pending.source,
    bidTrace: clone(evidence.bidTrace ?? null), decision: clone(evidence.decision ?? null), warning: evidence.warning ?? null };
  // The returned bid trace identifies the actual model even if settings changed while it worked.
  if (row.bidTrace) { row.execution.selectedProfile = row.bidTrace.profileId; row.execution.loadedWeightsSHA256 = row.bidTrace.loadedWeightsSHA256; }
  try { validateRow(row, before, action); } catch { return null; }
  return row;
}

function validateRow(row: DecisionRecord, before: GameRecord, action: GameAction): void {
  const fail = () => { throw new Error('反馈记录与牌局不一致'); };
  if (!row || row.version !== 1 || row.actionIndex !== before.actions.length || row.positionSHA256 !== hash(before)
    || json(row.action) !== json(action) || !['local', 'reference', 'lan-host'].includes(row.source)
    || typeof row.capturedAt !== 'string' || !Number.isFinite(Date.parse(row.capturedAt)) || !row.execution
    || typeof row.execution.appVersion !== 'string' || !row.execution.appVersion.length || !BIDDING_SYSTEM_IDS.includes(row.execution.system)
    || row.execution.system !== before.biddingSystem && before.biddingSystem !== undefined
    || row.execution.agreementVersion !== (before.agreementVersion ?? null)) fail();
  const state = replay(before);
  const expected = observe(state, row.observation?.phase === 'play' ? row.observation.carding : undefined);
  if (json(row.observation) !== json(expected) || action.kind === 'claim') fail();
  applyAction(state, action);
  const trace = row.bidTrace;
  if (trace && (action.kind !== 'call' || json(trace.call) !== json(action.call) || trace.board !== before.board
    || trace.seat !== action.seat || trace.historyLength !== state.auction.length
    || trace.profileId !== row.execution.selectedProfile || trace.loadedWeightsSHA256 !== row.execution.loadedWeightsSHA256
    || !Object.hasOwn(SL_PROFILES, trace.profileId) || SL_PROFILES[trace.profileId].weightsSHA256 !== trace.loadedWeightsSHA256
    || trace.action !== callToAction(trace.call))) fail();
  if (row.decision && (action.kind !== 'play' || row.decision.cardId !== action.cardId)) fail();
}

interface StoredBoard { record: GameRecord; reasonRecords: DecisionRecord[]; source: DecisionSource }
type OptionalStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;
export class FeedbackRecorder {
  private boards: StoredBoard[] = [];
  private persistenceSuspended = false;
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private rowSizes = new WeakMap<DecisionRecord, number>();
  private size(board: StoredBoard): number {
    return json(board.record).length + 128 + board.reasonRecords.reduce((total, row) => {
      let size = this.rowSizes.get(row);
      if (size === undefined) { size = json(row).length + 1; this.rowSizes.set(row, size); }
      return total + size;
    }, 0);
  }
  suspendPersistence(): void {
    this.persistenceSuspended = true;
    if (this.persistTimer !== undefined) { clearTimeout(this.persistTimer); this.persistTimer = undefined; }
    try { this.storage?.removeItem?.(FEEDBACK_STORAGE_KEY); } catch { /* Only our optional key is touched. */ }
  }
  flush(): void {
    if (this.persistTimer !== undefined) { clearTimeout(this.persistTimer); this.persistTimer = undefined; }
    if (this.persistenceSuspended) return;
    try { this.storage?.setItem(FEEDBACK_STORAGE_KEY, json({ version: 1, boards: this.boards })); } catch { /* Keep bounded memory if storage is full. */ }
  }
  constructor(private storage?: OptionalStorage) {
    try {
      const raw = storage?.getItem(FEEDBACK_STORAGE_KEY);
      if (!raw || raw.length > FEEDBACK_LIMITS.storageChars) return;
      const data = JSON.parse(raw);
      if (data?.version !== 1 || !Array.isArray(data.boards) || data.boards.length > FEEDBACK_LIMITS.boards) return;
      this.boards = data.boards.map((board: StoredBoard) => {
        const bundle = decodeFeedback(json(makeBundle(board.record, board.reasonRecords, 'local-full')));
        return { record: bundle.record!, reasonRecords: bundle.reasonRecords, source: board.source ?? 'local' };
      });
    } catch { this.boards = []; /* Optional diagnostics never repair or overwrite game saves. */ }
  }
  record(pending: PendingDecision, next: GameState, evidence: DecisionEvidence = {}): boolean {
    try {
      const row = finishDecision(pending, next, evidence);
      if (!row) return false;
      const record = toRecord(next), id = identity(record);
      const existing = this.boards.find(board => identity(board.record) === id && board.source === row.source);
      const reasonRecords = (existing?.reasonRecords ?? []).filter(prior => prior.actionIndex < row.actionIndex
        && prior.positionSHA256 === hash(decisionPrefix(record, prior)));
      reasonRecords.push(row);
      this.boards = [...this.boards.filter(board => identity(board.record) !== id || board.source !== row.source), { record, source: row.source, reasonRecords: reasonRecords.slice(-FEEDBACK_LIMITS.decisions) }].slice(-FEEDBACK_LIMITS.boards);
      while (this.boards.reduce((total, board) => total + this.size(board), 32) > FEEDBACK_LIMITS.storageChars) {
        if (this.boards.length > 1) this.boards.shift();
        else if (this.boards[0].reasonRecords.length) this.boards[0].reasonRecords.shift();
        else break;
      }
      if (this.storage && !this.persistenceSuspended && this.persistTimer === undefined) this.persistTimer = setTimeout(() => this.flush(), 300);
      return true;
    } catch { return false; /* A diagnostic failure cannot change an applied game action. */ }
  }
  bundle(game: GameState, visibility: 'local-full' | 'lan-host-completed' = 'local-full'): FeedbackBundle {
    if (visibility === 'lan-host-completed' && !isFinished(game)) throw new Error('牌局结束后可保存房主复盘');
    const record = toRecord(game), board = this.boards.find(item => identity(item.record) === identity(record) && item.source === (visibility === 'lan-host-completed' ? 'lan-host' : 'local'));
    const rows = (board?.reasonRecords ?? []).filter(row => row.actionIndex < record.actions.length
      && row.positionSHA256 === hash(decisionPrefix(record, row))
      && json(row.action) === json(record.actions[row.actionIndex]));
    return makeBundle(record, rows, visibility);
  }
}
function makeBundle(record: GameRecord, rows: DecisionRecord[], visibility: FeedbackBundle['visibility']): FeedbackBundle {
  const indices = rows.map(row => row.actionIndex), missing = record.actions.map((_, index) => index).filter(index => !indices.includes(index));
  return { format: 'bridgelab.feedback', version: 1, exportedAt: new Date().toISOString(), appVersion, visibility,
    record: clone(record), publicSnapshot: null, reasonRecords: clone(rows),
    coverage: { recordedActionIndices: indices, missingActionIndices: missing, missingReason: missing.length ? 'not-captured' : null } };
}

/** No host RPC, seed, deck, credentials, other players' observations, or hidden hands. */
export function publicFeedback(snapshot: RoomSnapshot): FeedbackBundle {
  const card = (c: import('../core/types').Card) => ({ id: c.id, suit: c.suit, rank: c.rank });
  const call = (c: import('../core/types').Call): import('../core/types').Call => c.kind === 'bid' ? { kind: c.kind, level: c.level, strain: c.strain } : { kind: c.kind };
  const play = (p: import('../core/types').PlayedCard) => ({ seat: p.seat, card: card(p.card) });
  const clean: RoomSnapshot = {
    roomCode: snapshot.roomCode, biddingSystem: snapshot.biddingSystem, agreementVersion: snapshot.agreementVersion,
    revision: snapshot.revision, seat: snapshot.seat, seats: { N: snapshot.seats.N, E: snapshot.seats.E, S: snapshot.seats.S, W: snapshot.seats.W },
    readiness: { N: snapshot.readiness.N, E: snapshot.readiness.E, S: snapshot.readiness.S, W: snapshot.readiness.W }, status: snapshot.status,
    board: snapshot.board, dealer: snapshot.dealer, vulnerability: snapshot.vulnerability, phase: snapshot.phase,
    auction: snapshot.auction.map(entry => ({ seat: entry.seat, call: call(entry.call) })), turn: snapshot.turn,
    contract: snapshot.contract ? { level: snapshot.contract.level, strain: snapshot.contract.strain, doubled: snapshot.contract.doubled,
      declarer: snapshot.contract.declarer, dummy: snapshot.contract.dummy, leader: snapshot.contract.leader } : null,
    dummyRevealed: snapshot.dummyRevealed, currentTrick: snapshot.currentTrick.map(play),
    completedTricks: snapshot.completedTricks.map(trick => ({ leader: trick.leader, winner: trick.winner, plays: trick.plays.map(play) })),
    tricksWon: { NS: snapshot.tricksWon.NS, EW: snapshot.tricksWon.EW },
    result: snapshot.result ? { declarerTricks: snapshot.result.declarerTricks, scoreNS: snapshot.result.scoreNS, breakdown: {
      contractPoints: snapshot.result.breakdown.contractPoints, overtrickPoints: snapshot.result.breakdown.overtrickPoints,
      gameBonus: snapshot.result.breakdown.gameBonus, slamBonus: snapshot.result.breakdown.slamBonus, insultBonus: snapshot.result.breakdown.insultBonus,
      penalty: snapshot.result.breakdown.penalty, total: snapshot.result.breakdown.total } } : null,
    controller: snapshot.controller, hand: snapshot.hand.map(card),
    dummy: snapshot.dummyRevealed && snapshot.dummy ? { seat: snapshot.dummy.seat, hand: snapshot.dummy.hand.map(card) } : null,
    handCounts: { N: snapshot.handCounts.N, E: snapshot.handCounts.E, S: snapshot.handCounts.S, W: snapshot.handCounts.W },
    legalCalls: snapshot.legalCalls.map(call), legalCardIds: [...snapshot.legalCardIds], canNextBoard: snapshot.canNextBoard,
  };
  return { format: 'bridgelab.feedback', version: 1, exportedAt: new Date().toISOString(), appVersion,
    visibility: 'lan-player-visible', record: null, publicSnapshot: clean, reasonRecords: [],
    coverage: { recordedActionIndices: [], missingActionIndices: [], missingReason: 'private-host-only' } };
}


function validatePublicSnapshot(s: RoomSnapshot): void {
  const fail = () => { throw new Error('联机反馈牌面格式无效'); };
  const seat = (v: unknown) => SEATS.includes(v as typeof SEATS[number]);
  const number = (v: unknown, max = 1000000) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
  const card = (c: import('../core/types').Card) => c && typeof c.id === 'string' && /^[CDHS](?:[2-9]|1[0-4])$/.test(c.id)
    && c.id === `${c.suit}${c.rank}` && number(c.rank, 14) && c.rank >= 2;
  const hand = (v: import('../core/types').Card[]) => Array.isArray(v) && v.length <= 13 && v.every(card) && new Set(v.map(c => c.id)).size === v.length;
  const call = (v: import('../core/types').Call) => v && (['pass', 'double', 'redouble'].includes(v.kind)
    || v.kind === 'bid' && number(v.level, 7) && v.level >= 1 && STRAINS.includes(v.strain));
  const plays = (v: import('../core/types').PlayedCard[]) => Array.isArray(v) && v.length <= 4 && v.every(p => seat(p.seat) && card(p.card));
  if (!s || !number(s.board) || s.board < 1 || !number(s.revision) || !seat(s.seat) || !seat(s.dealer) || !seat(s.turn) || !seat(s.controller)
    || typeof s.roomCode !== 'string' || s.roomCode.length > 20 || !BIDDING_SYSTEM_IDS.includes(s.biddingSystem)
    || typeof s.agreementVersion !== 'string' || !s.agreementVersion.length || s.agreementVersion.length > 120
    || !['None', 'NS', 'EW', 'Both'].includes(s.vulnerability) || !['waiting', 'active', 'paused'].includes(s.status)
    || !['auction', 'play', 'complete', 'passedOut'].includes(s.phase) || typeof s.dummyRevealed !== 'boolean' || typeof s.canNextBoard !== 'boolean'
    || !s.seats || !s.readiness || !s.handCounts || SEATS.some(p => !['empty','connected','disconnected','robot'].includes(s.seats[p])
      || typeof s.readiness[p] !== 'boolean' || !number(s.handCounts[p], 13))
    || !hand(s.hand) || s.dummy !== null && (!s.dummyRevealed || !seat(s.dummy?.seat) || !hand(s.dummy.hand))
    || !Array.isArray(s.auction) || s.auction.length > 400 || !s.auction.every(e => seat(e.seat) && call(e.call))
    || !Array.isArray(s.legalCalls) || s.legalCalls.length > 38 || !s.legalCalls.every(call)
    || !Array.isArray(s.legalCardIds) || s.legalCardIds.length > 13 || s.legalCardIds.some(id => typeof id !== 'string' || !/^[CDHS](?:[2-9]|1[0-4])$/.test(id))
    || !plays(s.currentTrick) || !Array.isArray(s.completedTricks) || s.completedTricks.length > 13
    || !s.completedTricks.every(t => seat(t.leader) && seat(t.winner) && plays(t.plays) && t.plays.length === 4)
    || !s.tricksWon || !number(s.tricksWon.NS, 13) || !number(s.tricksWon.EW, 13)) fail();
  if (s.contract && (!number(s.contract.level, 7) || s.contract.level < 1 || !STRAINS.includes(s.contract.strain)
    || ![0,1,2].includes(s.contract.doubled) || !seat(s.contract.declarer) || !seat(s.contract.dummy) || !seat(s.contract.leader))) fail();
  if (s.result && (!number(s.result.declarerTricks, 13) || typeof s.result.scoreNS !== 'number' || !Number.isFinite(s.result.scoreNS)
    || !s.result.breakdown || Object.values(s.result.breakdown).some(v => typeof v !== 'number' || !Number.isFinite(v)))) fail();
}

/** Validates a review-only file; never writes sessions, matches, or diagnostic history. */
export function decodeFeedback(raw: string): FeedbackBundle {
  if (raw.length > FEEDBACK_LIMITS.fileChars) throw new Error('反馈文件过大');
  const value = JSON.parse(raw) as FeedbackBundle;
  if (!value || value.format !== 'bridgelab.feedback' || value.version !== 1 || typeof value.appVersion !== 'string'
    || typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))
    || !Array.isArray(value.reasonRecords) || value.reasonRecords.length > FEEDBACK_LIMITS.decisions) throw new Error('反馈文件格式或版本不受支持');
  if (value.visibility === 'lan-player-visible') {
    if (value.record !== null || value.reasonRecords.length || !value.publicSnapshot) throw new Error('联机反馈可见范围无效');
    validatePublicSnapshot(value.publicSnapshot);
    const clean = publicFeedback(value.publicSnapshot);
    if (json(clean.publicSnapshot) !== json(value.publicSnapshot) || json(clean.coverage) !== json(value.coverage)) throw new Error('联机反馈包含未公开内容');
    return clone(value);
  }
  if (!['local-full', 'lan-host-completed', 'lan-completed'].includes(value.visibility) || !value.record || value.publicSnapshot !== null) throw new Error('反馈牌局记录无效');
  const game = replay(value.record), record = toRecord(game);
  if (json(record) !== json(value.record) || value.visibility !== 'local-full' && !isFinished(game)) throw new Error('反馈牌局记录无效');
  const seen = new Set<number>();
  for (const row of value.reasonRecords) {
    if (!Number.isInteger(row.actionIndex) || row.actionIndex < 0 || row.actionIndex >= record.actions.length || seen.has(row.actionIndex)) throw new Error('反馈决策位置无效');
    seen.add(row.actionIndex);
    validateRow(row, decisionPrefix(record, row), record.actions[row.actionIndex]);
  }
  if (json(makeBundle(record, value.reasonRecords, value.visibility).coverage) !== json(value.coverage)) throw new Error('反馈记录覆盖范围无效');
  return clone(value);
}


/** Only a finished, authenticated server snapshot may unlock the canonical replay. */
export function roomFeedback(snapshot: RoomSnapshot): FeedbackBundle {
  if (!snapshot.completedRecord) return publicFeedback(snapshot);
  validatePublicSnapshot(snapshot);
  const game = replay(snapshot.completedRecord);
  if (!isFinished(game) || !['complete', 'passedOut'].includes(snapshot.phase)) throw new Error('牌局尚未结束');
  const fields = ['board', 'dealer', 'vulnerability', 'phase', 'auction', 'turn', 'contract', 'dummyRevealed',
    'currentTrick', 'completedTricks', 'tricksWon', 'result', 'biddingSystem', 'agreementVersion'] as const;
  const expectedDummy = game.dummyRevealed && game.contract ? { seat: game.contract.dummy, hand: game.hands[game.contract.dummy] } : null;
  if (fields.some(field => json(game[field]) !== json(snapshot[field]))
    || controllerFor(game) !== snapshot.controller || json(expectedDummy) !== json(snapshot.dummy)
    || SEATS.some(seat => snapshot.handCounts[seat] !== game.hands[seat].length)
    || snapshot.legalCalls.length !== 0 || snapshot.legalCardIds.length !== 0
    || json(game.hands[snapshot.seat]) !== json(snapshot.hand)
    || json(toRecord(game)) !== json(snapshot.completedRecord)) throw new Error('联机复盘与已完成牌局不一致');
  return makeBundle(toRecord(game), [], 'lan-completed');
}


/** Validate one on-demand host reply against the player's settled public position. */
export function validateCompletedFeedback(value: FeedbackBundle, snapshot: RoomSnapshot): FeedbackBundle {
  const bundle = decodeFeedback(json(value));
  if (bundle.visibility !== 'lan-host-completed' || !bundle.record || bundle.reasonRecords.some(row => row.source !== 'lan-host')) {
    throw new Error('房间反馈记录来源无效');
  }
  const checked = roomFeedback({ ...snapshot, completedRecord: bundle.record });
  if (json(checked.record) !== json(bundle.record)) throw new Error('房间反馈与已完成牌局不一致');
  return bundle;
}

/** Normal saves have priority over this optional cache. */
export function releaseFeedbackStorage(storage?: Pick<Storage, 'removeItem'>): void {
  persistenceDisabled = true;
  singleton?.suspendPersistence();
  try { (storage ?? globalThis.localStorage)?.removeItem(FEEDBACK_STORAGE_KEY); } catch { /* No normal save key is removed. */ }
}
export function isStorageQuotaError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'name' in error
    && ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes(String(error.name));
}

let persistenceDisabled = false;
let singleton: FeedbackRecorder | undefined;
export function getFeedbackRecorder(): FeedbackRecorder {
  if (!singleton) {
    let storage: OptionalStorage | undefined;
    try { storage = globalThis.localStorage; } catch { /* Storage is optional. */ }
    singleton = new FeedbackRecorder(storage);
    if (persistenceDisabled) singleton.suspendPersistence();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => singleton?.flush());
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') singleton?.flush(); });
    }
  }
  return singleton;
}
