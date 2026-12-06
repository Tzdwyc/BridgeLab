import { replay, toRecord } from '../core/game';
import type { GameRecord, GameState } from '../core/types';
import type { AnalysisDocument } from '../analysis/model';
import type { LibraryEntry, LibraryState } from './types';
import { canonical, fingerprint, validateEntry, validateLibraryState } from './validation';

export const VAULT_KEY = 'bridgelab.personal-library.v3.7';
const PRIMARY_MARKER = `${VAULT_KEY}.indexeddb`;
export const VAULT_DB_NAME = 'bridgelab.personal-library.v3.7';
let database: Promise<IDBDatabase> | null = null;
let primarySeen = false;
let queue = Promise.resolve();
function preserveRevisions(before: LibraryState, after: LibraryState) {
  for (const old of before.entries) {
    const entry = after.entries.find(e => e.id === old.id); if (!entry) continue;
    for (const revision of old.revisions) if (!entry.revisions.some(r => r.id === revision.id && canonical(r) === canonical(revision))) throw new Error('已保存的来源版本不能改写；请另存新版本');
  }
}
export const emptyLibrary = (): LibraryState => ({ version: 1, entries: [], collections: [], matches: [], migrated: false });
export function newId(prefix = 'entry'): string { return `${prefix}-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`; }
function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('浏览器未提供数据库，使用本地备用存储'));
  if (database) return database;
  let settled = false;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(VAULT_DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('vault')) request.result.createObjectStore('vault'); };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true; primarySeen = true;
      request.result.onversionchange = () => { request.result.close(); if (database === opening) database = null; };
      resolve(request.result);
    };
    request.onerror = () => { if (!settled) { settled = true; reject(request.error ?? new Error('个人牌例库无法打开')); } };
    request.onblocked = () => { if (!settled) { settled = true; reject(new Error('请关闭其他旧版页面后重新打开牌例库')); } };
  });
  database = opening;
  void opening.catch(() => { if (database === opening) database = null; });
  return opening;
}
function fallbackRaw(): string | null { try { return localStorage.getItem(VAULT_KEY); } catch { return null; } }
async function operate(mutator?: (state: LibraryState) => void): Promise<LibraryState> {
  const secondary = fallbackRaw(); let db: IDBDatabase | null = null;
  if (secondary === null) { try { db = await openDatabase(); } catch {
    // An unavailable API can support a first fallback; a failed open cannot prove that no primary exists.
    if (typeof indexedDB !== 'undefined' || primarySeen || localStorage.getItem(PRIMARY_MARKER)) throw new Error('主牌例库暂时不可用；已有资料保持原样，未建立空白备用库，请重试');
  } }
  if (!db) {
    const state = secondary ? validateLibraryState(JSON.parse(secondary)) : emptyLibrary();
    if (mutator) { const before = structuredClone(state); mutator(state); preserveRevisions(before, state); validateLibraryState(state); localStorage.setItem(VAULT_KEY, JSON.stringify(state)); }
    return structuredClone(state);
  }
  const state = await new Promise<LibraryState>((resolve, reject) => {
    const tx = db!.transaction('vault', mutator ? 'readwrite' : 'readonly'); const store = tx.objectStore('vault'); const request = store.get('state'); let result: LibraryState;
    request.onsuccess = () => { try { result = request.result ? validateLibraryState(request.result) : emptyLibrary(); if (mutator) { const before = structuredClone(result); mutator(result); preserveRevisions(before, result); validateLibraryState(result); store.put(result, 'state'); } } catch (error) { tx.abort(); reject(error); } };
    tx.oncomplete = () => resolve(structuredClone(result));
    tx.onerror = tx.onabort = () => reject(tx.error ?? request.error ?? new Error('保存失败，之前的牌例库保持原样'));
  });
  try { localStorage.setItem(PRIMARY_MARKER, '1'); } catch { /* IndexedDB is authoritative when Web Storage is disabled. */ }
  return state;
}
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const run = async () => typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(VAULT_KEY, operation) : operation();
  const next = queue.then(run, run); queue = next.then(() => undefined, () => undefined); return next;
}
export function readLibrary(): Promise<LibraryState> { return serialized(() => operate()); }
export function updateLibrary(mutator: (state: LibraryState) => void): Promise<LibraryState> { return serialized(() => operate(mutator)); }
export function saveLibraryMetadata(key: string, value: unknown): Promise<void> {
  return serialized(async () => {
    let db: IDBDatabase | null = null; try { db = await openDatabase(); } catch { /* Persist the same evidence in fallback storage. */ }
    if (db) await new Promise<void>((resolve, reject) => { const tx = db!.transaction('vault', 'readwrite'); tx.objectStore('vault').put(structuredClone(value), `metadata:${key}`); tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('迁移记录保存失败')); });
    else localStorage.setItem(key, JSON.stringify(value));
    if (db) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Database metadata remains available. */ } }
  });
}
/** A restore holds the same browser-wide lock as ordinary reads and writes. */
export function withLibraryLock<T>(operation: (read: () => Promise<LibraryState>, write: (state: LibraryState) => Promise<LibraryState>) => Promise<T>): Promise<T> {
  return serialized(() => operation(() => operate(), state => operate(current => { Object.assign(current, structuredClone(state)); })));
}
export async function getEntry(id: string): Promise<LibraryEntry | null> { return (await readLibrary()).entries.find(e => e.id === id) ?? null; }
export async function saveEntry(entry: LibraryEntry): Promise<LibraryEntry> {
  const clean = validateEntry(entry);
  await updateLibrary(state => { const old = state.entries.find(e => e.id === clean.id); if (old) {
    for (const revision of old.revisions) { const next = clean.revisions.find(r => r.id === revision.id); if (!next || canonical(next) !== canonical(revision)) throw new Error('已保存的来源版本不能改写；请另存新版本'); }
    state.entries[state.entries.indexOf(old)] = clean;
  } else state.entries.push(clean); });
  return structuredClone(clean);
}
export function makeGameEntry(record: GameRecord, options: { title?: string; sourceLabel?: string; sourceKey?: string; biddingExplanations?: string[] } = {}): LibraryEntry {
  replay(record); const now = new Date().toISOString(), revisionId = newId('revision');
  return { id: newId(), title: options.title ?? `第 ${record.board} 副`, sourceLabel: options.sourceLabel ?? 'BridgeLab 牌局', sourceKey: options.sourceKey ?? `record:${fingerprint(record)}`, tags: [], collectionIds: [], favorite: false, createdAt: now, updatedAt: now, lastReviewedAt: null, currentRevisionId: revisionId, revisions: [{ id: revisionId, kind: 'game', record: structuredClone(record), createdAt: now, ...(options.biddingExplanations ? { biddingExplanations: [...options.biddingExplanations] } : {}) }], documents: {}, notes: [] };
}
export async function captureGame(game: GameRecord | GameState, options: { title?: string; sourceLabel?: string; sourceKey?: string; biddingExplanations?: string[] } = {}): Promise<LibraryEntry> {
  const record = 'initialHands' in game ? toRecord(game) : game; let captured!: LibraryEntry;
  await updateLibrary(state => {
    const sourceKey = options.sourceKey ?? inferSourceKey(state, record) ?? `record:${fingerprint(record)}`;
    const old = state.entries.find(e => e.sourceKey === sourceKey && e.revisions.some(r => r.kind === 'game' && canonical(r.record) === canonical(record)));
    captured = old ?? makeGameEntry(record, { ...options, sourceKey }); if (!old) state.entries.push(captured);
  }); return structuredClone(captured);
}
function inferSourceKey(state: LibraryState, record: GameRecord): string | null {
  const candidates: string[] = [];
  for (const match of state.matches) for (const board of match.boards) for (const table of ['main', 'reference'] as const) if (board[table] && canonical(board[table]) === canonical(record)) candidates.push(`match:${match.id}:board:${board.number}:${table}`);
  return candidates.length === 1 ? candidates[0] : null;
}
export async function findGameEntry(record: GameRecord, sourceKey?: string): Promise<LibraryEntry | null> { return (await readLibrary()).entries.find(e => (!sourceKey || e.sourceKey === sourceKey) && e.revisions.some(r => r.kind === 'game' && canonical(r.record) === canonical(record))) ?? null; }
export async function saveLibraryDocument(entryId: string, revisionId: string, document: AnalysisDocument): Promise<void> {
  await updateLibrary(state => { const entry = state.entries.find(e => e.id === entryId); if (!entry || !entry.revisions.some(r => r.id === revisionId)) throw new Error('牌例或版本不存在'); entry.documents[revisionId] = structuredClone(document); entry.updatedAt = new Date().toISOString(); });
}
export async function findLibraryDocument(record: GameRecord): Promise<AnalysisDocument | null> {
  const state = await readLibrary(); for (const entry of state.entries) for (const revision of entry.revisions) if (revision.kind === 'game' && canonical(revision.record) === canonical(record) && entry.documents[revision.id]) return structuredClone(entry.documents[revision.id]); return null;
}
export async function ensureMigration(): Promise<void> { const { migrateLegacyLibrary } = await import('./migration'); await migrateLegacyLibrary(); }
