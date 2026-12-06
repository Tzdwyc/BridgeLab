import type { LibraryEntry, LibraryState } from './types';
import { canonical, fingerprint, validateLibraryState } from './validation';
import { emptyLibrary, ensureMigration, getEntry, readLibrary, VAULT_KEY, withLibraryLock } from './repository';
import { decodeSession, STORAGE_KEY } from '../persistence/session';
import { RESTORED_BOARD_KEY } from '../persistence/ai-session';
import { decodeDocument } from '../analysis/persistence';
import { validateDeal } from '../deal-editor/model';
import { decodeProgress } from '../tutorial/progress';
import { manualToDocument } from './manual';

export interface BackupSummary { entries: number; matches: number; collections: number; documents: number; notes: number; settings: number; added?: number; conflicts?: number; skipped?: number }
interface BackupFile { format: 'bridgelab.personal-backup' | 'bridgelab.personal-entry'; version: 1; createdAt: string; library: LibraryState; storage: Record<string, string>; preservedRawKeys?: string[] }
const JOURNAL_KEY = `${VAULT_KEY}.restore-journal`;
const excluded = (key: string) => key === VAULT_KEY || key === `${VAULT_KEY}.indexeddb` || key === JOURNAL_KEY || key === RESTORED_BOARD_KEY;
function personalStorage(): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key?.startsWith('bridgelab.') && !excluded(key)) { const value = localStorage.getItem(key); if (value !== null) values[key] = value; } }
  return values;
}
function validatePersonalValue(key: string, raw: string) {
  if (/^bridgelab\.session\.v3\.[56]$/.test(key)) decodeSession(raw);
  if (/^bridgelab\.analysis\.workspace\.v3\.[567]$/.test(key)) decodeDocument(raw);
  if (/^bridgelab\.analysis\.archive\.v3\.[567]$/.test(key)) { const docs = JSON.parse(raw); if (!Array.isArray(docs)) throw new Error('分析档案格式无效'); docs.forEach(doc => decodeDocument(JSON.stringify(doc))); }
  if (/^bridgelab\.deal-editor\.library\.v3\.[567]$/.test(key)) { const data = JSON.parse(raw); if (data?.version !== 1 || !Array.isArray(data.deals)) throw new Error('自定义发牌格式无效'); data.deals.forEach(validateDeal); if (new Set(data.deals.map((d: { id: string }) => d.id)).size !== data.deals.length) throw new Error('自定义发牌编号重复'); }
  if (key === 'bridgelab.tutorial.v1' && canonical(decodeProgress(raw)) !== canonical(JSON.parse(raw))) throw new Error('学习进度格式无效');
}
function parse(raw: string, single = false): BackupFile {
  const file = JSON.parse(raw) as BackupFile;
  if (!file || !['bridgelab.personal-backup', 'bridgelab.personal-entry'].includes(file.format) || single && file.format !== 'bridgelab.personal-entry' || file.version !== 1 || typeof file.createdAt !== 'string' || !Number.isFinite(Date.parse(file.createdAt)) || !file.storage || typeof file.storage !== 'object' || Array.isArray(file.storage)) throw new Error('备份文件格式不支持');
  validateLibraryState(file.library);
  if (file.preservedRawKeys !== undefined && (!Array.isArray(file.preservedRawKeys) || file.preservedRawKeys.some(k => typeof k !== 'string' || !(k in file.storage)) || new Set(file.preservedRawKeys).size !== file.preservedRawKeys.length)) throw new Error('原始资料清单无效');
  for (const [key, value] of Object.entries(file.storage)) {
    if (!key.startsWith('bridgelab.') || excluded(key) || typeof value !== 'string') throw new Error('备份包含不支持的设置键');
    if (!file.preservedRawKeys?.includes(key)) validatePersonalValue(key, value);
  }
  if (file.format === 'bridgelab.personal-entry' && (file.library.entries.length !== 1 || Object.keys(file.storage).length)) throw new Error('单副分享文件格式无效');
  return file;
}
function summary(file: BackupFile): BackupSummary {
  return { entries: file.library.entries.length, matches: file.library.matches.length, collections: file.library.collections.length, documents: file.library.entries.reduce((n, e) => n + Object.keys(e.documents).length, 0), notes: file.library.entries.reduce((n, e) => n + e.notes.length, 0), settings: Object.keys(file.storage).length };
}
export async function createBackup(): Promise<string> {
  await ensureMigration(); const storage = personalStorage(), preservedRawKeys: string[] = [];
  for (const [key, value] of Object.entries(storage)) { try { validatePersonalValue(key, value); } catch { preservedRawKeys.push(key); } }
  return JSON.stringify({ format: 'bridgelab.personal-backup', version: 1, createdAt: new Date().toISOString(), library: await readLibrary(), storage, preservedRawKeys } satisfies BackupFile, null, 2);
}
export async function previewBackup(raw: string): Promise<BackupSummary> { return summary(parse(raw)); }
export async function previewEntry(raw: string): Promise<BackupSummary> { return summary(parse(raw, true)); }
export async function exportEntry(id: string): Promise<string> {
  const entry = await getEntry(id); if (!entry) throw new Error('牌例不存在'); const state = await readLibrary();
  const library = { ...emptyLibrary(), migrated: true, entries: [entry], collections: state.collections.filter(c => entry.collectionIds.includes(c.id)) };
  return JSON.stringify({ format: 'bridgelab.personal-entry', version: 1, createdAt: new Date().toISOString(), library, storage: {} } satisfies BackupFile, null, 2);
}
export function backupFilename(): string { return `BridgeLab-完整个人备份-${new Date().toISOString().slice(0, 10)}.json`; }
export function entryFilename(entry: Pick<LibraryEntry, 'title'>): string { return `BridgeLab-牌例-${entry.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 65)}.json`; }
function conflictId(id: string, value: unknown): string { return `${id.slice(0, 55)}-import-${fingerprint(value)}`; }
function mergeLibrary(before: LibraryState, incoming: LibraryState, result: BackupSummary): LibraryState {
  const next = structuredClone(before), collectionMap = new Map<string, string>(), matchMap = new Map<string, string>();
  if (incoming.migrationEvidence) {
    const errors = [...(next.migrationEvidence?.errors ?? []), ...incoming.migrationEvidence.errors];
    next.migrationEvidence = { date: [next.migrationEvidence?.date, incoming.migrationEvidence.date].filter((d): d is string => !!d).sort()[0], originalsPreserved: true, errors: errors.filter((error, index) => errors.findIndex(other => canonical(other) === canonical(error)) === index) };
  }
  for (const collection of incoming.collections) {
    const old = next.collections.find(c => c.id === collection.id), id = old && canonical(old) !== canonical(collection) ? conflictId(collection.id, collection) : collection.id;
    collectionMap.set(collection.id, id);
    if (!next.collections.some(c => c.id === id)) { next.collections.push({ ...collection, id }); if (id !== collection.id) result.conflicts!++; }
  }
  const matchCopies = new Map<string, LibraryState['matches'][number]>(), resolving = new Set<string>();
  const resolveMatch = (match: LibraryState['matches'][number]): string => {
    const resolved = matchMap.get(match.id); if (resolved) return resolved;
    if (resolving.has(match.id)) throw new Error('比赛续局来源形成循环，未修改现有资料'); resolving.add(match.id);
    const copy = structuredClone(match), parent = incoming.matches.find(m => m.id === copy.resumedFrom);
    if (parent) copy.resumedFrom = resolveMatch(parent);
    const old = next.matches.find(m => m.id === match.id), id = old && canonical(old) !== canonical(copy) ? conflictId(match.id, match) : match.id;
    copy.id = id; resolving.delete(match.id); matchMap.set(match.id, id); matchCopies.set(match.id, copy); return id;
  };
  incoming.matches.forEach(resolveMatch);
  for (const match of incoming.matches) {
    const id = matchMap.get(match.id)!, copy = matchCopies.get(match.id)!;
    const existing = next.matches.find(m => m.id === id);
    if (!existing) { next.matches.push(copy); result.added!++; if (id !== match.id) result.conflicts!++; }
    else if (canonical(existing) !== canonical(copy)) throw new Error('比赛导入标识冲突，未修改现有资料'); else result.skipped!++;
  }
  for (const entry of incoming.entries) {
    const copy = structuredClone(entry); copy.collectionIds = copy.collectionIds.map(c => collectionMap.get(c) ?? c);
    if (copy.sourceKey) for (const [oldId, newId] of matchMap) if (oldId !== newId && copy.sourceKey.startsWith(`match:${oldId}:board:`)) copy.sourceKey = `match:${newId}:board:${copy.sourceKey.slice(`match:${oldId}:board:`.length)}`;
    const old = next.entries.find(e => e.id === entry.id), id = old && canonical(old) !== canonical(copy) ? conflictId(entry.id, entry) : entry.id; copy.id = id;
    for (const [revisionId, document] of Object.entries(copy.documents)) {
      if ('libraryEntryId' in document) document.libraryEntryId = id;
      if ('libraryRevisionId' in document) document.libraryRevisionId = revisionId;
      if (document.manualContext && id !== entry.id) document.source = manualToDocument(document.manualContext.manual, id, revisionId, document.name).source;
    }
    const existing = next.entries.find(e => e.id === id);
    if (!existing) { next.entries.push(copy); result.added!++; if (id !== entry.id) result.conflicts!++; }
    else if (canonical(existing) !== canonical(copy)) throw new Error('牌例导入标识冲突，未修改现有资料'); else result.skipped!++;
  }
  next.migrated = true; return validateLibraryState(next);
}
interface RestoreJournal { version: 1; before: LibraryState; afterFingerprint: string; beforeStorage: Record<string, string | null>; afterStorage: Record<string, string>; phase?: 'staging_' | 'ready___' | 'rollback' | 'staging' | 'ready' }
function rollbackStorage(values: Record<string, string | null>) {
  // Free staged capacity before restoring originals; never evict unrelated data to make room.
  for (const key of Object.keys(values)) localStorage.removeItem(key);
  for (const [key, value] of Object.entries(values)) if (value !== null) localStorage.setItem(key, value);
}
export async function ensureRecovery(): Promise<void> {
  let raw: string | null; try { raw = localStorage.getItem(JOURNAL_KEY); } catch { return; } if (!raw) return;
  const journal = JSON.parse(raw) as RestoreJournal;
  if (journal.version !== 1 || !journal.beforeStorage || !journal.afterStorage) throw new Error('恢复记录损坏，原资料已保留；请保留浏览器数据后联系支持');
  validateLibraryState(journal.before);
  for (const key of [...Object.keys(journal.beforeStorage), ...Object.keys(journal.afterStorage)]) if (!key.startsWith('bridgelab.') || excluded(key)) throw new Error('恢复记录键无效');
  await withLibraryLock(async read => {
    const current = await read();
    const committed = fingerprint(current) === journal.afterFingerprint && (journal.phase === 'ready___' || journal.phase === 'ready' || journal.phase === undefined && fingerprint(journal.before) !== journal.afterFingerprint);
    if (committed) for (const [key, value] of Object.entries(journal.afterStorage)) localStorage.setItem(key, value);
    else rollbackStorage(journal.beforeStorage);
    localStorage.removeItem(JOURNAL_KEY);
  });
}
export async function restoreBackup(raw: string, options: { applyImportedState?: boolean } = {}): Promise<BackupSummary> {
  const file = parse(raw); await ensureRecovery(); await ensureMigration();
  return withLibraryLock(async (read, write) => {
    const before = await read(), result = { ...summary(file), added: 0, conflicts: 0, skipped: 0 };
    const next = mergeLibrary(before, file.library, result), afterStorage: Record<string, string> = {}, beforeStorage: Record<string, string | null> = {};
    const stage = (key: string, value: string, replace = false) => {
      if (Object.hasOwn(afterStorage, key) && afterStorage[key] !== value) throw new Error('设置导入计划冲突，未修改现有资料');
      const existing = localStorage.getItem(key); if (existing === value) { result.skipped++; return; }
      if (existing !== null && !replace) throw new Error('设置导入标识冲突，未修改现有资料');
      beforeStorage[key] = existing; afterStorage[key] = value;
    };
    for (const [key, value] of Object.entries(file.storage)) {
      const preserveOnly = file.preservedRawKeys?.includes(key);
      const old = localStorage.getItem(key); if (!preserveOnly && old === value) { result.skipped++; continue; }
      if (options.applyImportedState && !preserveOnly) {
        if (old !== null) { stage(`bridgelab.restore-conflict.${fingerprint({ key, value: old })}`, JSON.stringify({ originalKey: key, value: old })); result.conflicts++; }
        stage(key, value, true); continue;
      }
      const target = old === null && !preserveOnly ? key : `bridgelab.restore-conflict.${fingerprint({ key, value })}`;
      const targetValue = target === key ? value : JSON.stringify({ originalKey: key, value, ...(preserveOnly ? { preservedRaw: true } : {}) });
      stage(target, targetValue); if (old !== null || preserveOnly) result.conflicts++;
    }
    if (Object.hasOwn(afterStorage, STORAGE_KEY)) stage(RESTORED_BOARD_KEY, '1', true);
    const journal: RestoreJournal = { version: 1, before, afterFingerprint: fingerprint(next), beforeStorage, afterStorage, phase: 'staging_' };
    localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal));
    try {
      for (const [key, value] of Object.entries(afterStorage)) localStorage.setItem(key, value);
      journal.phase = 'ready___'; localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal));
      await write(next);
    } catch (error) {
      try { journal.phase = 'rollback'; localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal)); rollbackStorage(beforeStorage); localStorage.removeItem(JOURNAL_KEY); } catch { throw new Error('恢复未完成；恢复记录已保留，重新打开后自动还原，原备份文件不变'); }
      throw error;
    }
    localStorage.removeItem(JOURNAL_KEY); return result;
  });
}
export async function importEntry(raw: string): Promise<BackupSummary> { parse(raw, true); return restoreBackup(raw, { applyImportedState: false }); }
