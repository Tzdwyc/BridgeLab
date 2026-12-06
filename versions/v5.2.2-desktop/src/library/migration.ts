import { readLegacyMatchesSafe } from '../persistence/legacy-library';
import { decodeSession } from '../persistence/session';
import { toRecord } from '../core/game';
import { decodeDocument } from '../analysis/persistence';
import { DEAL_LIBRARY_KEY, validateDeal, type DealDefinition } from '../deal-editor/model';
import type { AnalysisDocument } from '../analysis/model';
import type { LibraryEntry } from './types';
import { manualToDocument } from './manual';
import { canonical, fingerprint } from './validation';
import { makeGameEntry, newId, readLibrary, saveLibraryMetadata, updateLibrary } from './repository';

export const MIGRATION_REPORT_KEY = 'bridgelab.personal-library.v3.7.migration-report';
export interface MigrationReport { date: string; addedEntries: number; errors: { key: string; message: string }[]; originalsPreserved: true }
let pending: Promise<void> | null = null;
let lastSyncedRaw: string | null | undefined;
let lastSyncedStorage: Storage | null = null;
export async function migrateLegacyLibrary(): Promise<void> {
  if (pending) return pending;
  pending = (async () => { await migrate(); await syncCurrentEditorDeals(); })().finally(() => { pending = null; }); return pending;
}
function sameLegacyDeal(entry: LibraryEntry, deal: DealDefinition): boolean {
  return !!entry.sourceKey?.startsWith('legacy-deal:') && entry.sourceKey.endsWith(`:${deal.id}:${fingerprint(deal)}`);
}
function editorEntry(deal: DealDefinition, key: string, now: string): LibraryEntry {
  const revisionId = newId('revision');
  return { id: newId(), title: deal.name, sourceLabel: '自定义发牌', sourceKey: `legacy-deal:${key}:${deal.id}:${fingerprint(deal)}`, tags: [], collectionIds: [], favorite: false, createdAt: now, updatedAt: now, lastReviewedAt: null, currentRevisionId: revisionId, revisions: [{ id: revisionId, createdAt: now, kind: 'manual', manual: { hands: deal.hands, dealer: deal.dealer, vulnerability: deal.vulnerability, biddingSystem: null, contract: null, auction: [], plays: [] } }], documents: {}, notes: [] };
}
/** The retained editor writes its own namespace; append each genuinely new snapshot to the vault. */
async function syncCurrentEditorDeals(): Promise<void> {
  let storage: Storage, raw: string | null;
  try { storage = localStorage; raw = storage.getItem(DEAL_LIBRARY_KEY); } catch { return; }
  if (storage === lastSyncedStorage && raw === lastSyncedRaw) return;
  if (raw === null) { lastSyncedStorage = storage; lastSyncedRaw = null; return; }
  const deals: DealDefinition[] = [], errors: { key: string; message: string }[] = [];
  try {
    const file = JSON.parse(raw); if (file?.version !== 1 || !Array.isArray(file.deals)) throw new Error('自定义发牌格式不支持');
    const ids = new Set<string>();
    file.deals.forEach((value: DealDefinition, index: number) => { try {
      const deal = validateDeal(value); if (ids.has(deal.id)) errors.push({ key: `${DEAL_LIBRARY_KEY}[${index}]`, message: '牌例编号重复；合法的不同内容已分别保留' }); ids.add(deal.id); deals.push(deal);
    } catch (error) { errors.push({ key: `${DEAL_LIBRARY_KEY}[${index}]`, message: error instanceof Error ? error.message : String(error) }); } });
  } catch (error) { errors.push({ key: DEAL_LIBRARY_KEY, message: error instanceof Error ? error.message : String(error) }); }
  if (errors.length) await saveLibraryMetadata(`${DEAL_LIBRARY_KEY}.rejected.${fingerprint(raw)}`, { raw, errors });
  await updateLibrary(state => {
    const now = new Date().toISOString();
    for (const deal of deals) if (!state.entries.some(entry => sameLegacyDeal(entry, deal))) state.entries.push(editorEntry(deal, DEAL_LIBRARY_KEY, now));
    if (errors.length) {
      const previous = state.migrationEvidence ?? { date: now, errors: [], originalsPreserved: true as const };
      for (const error of errors) if (!previous.errors.some(old => old.key === error.key && old.message === error.message)) previous.errors.push(error);
      state.migrationEvidence = previous;
    }
  });
  // Cache only completely validated, successfully committed snapshots. Invalid originals remain retryable.
  if (!errors.length) { lastSyncedStorage = storage; lastSyncedRaw = raw; }
}
async function migrate(): Promise<void> {
  if ((await readLibrary()).migrated) return;
  const report: MigrationReport = { date: new Date().toISOString(), addedEntries: 0, errors: [], originalsPreserved: true };
  const entries: LibraryEntry[] = []; const matches = [] as Awaited<ReturnType<typeof readLegacyMatchesSafe>>['matches'];
  const failed = (key: string, error: unknown) => report.errors.push({ key, message: error instanceof Error ? error.message : String(error) });
  try { const legacy = await readLegacyMatchesSafe(); matches.push(...legacy.matches); report.errors.push(...legacy.errors); } catch (error) { failed('bridgelab.library.v3.6', error); }
  for (const match of matches) for (const board of match.boards) for (const table of ['main', 'reference'] as const) {
    const record = board[table]; if (record) entries.push(makeGameEntry(record, { title: `第 ${board.number} 副 · ${table === 'main' ? '主桌' : '参考桌'}`, sourceLabel: `比赛 ${match.id}`, sourceKey: `match:${match.id}:board:${board.number}:${table}`, biddingExplanations: table === 'main' ? board.mainExplanations : board.referenceExplanations }));
  }
  const consumeDocument = (doc: AnalysisDocument, key: string, index: number) => {
    const candidates = entries.filter(e => e.revisions.some(r => r.kind === 'game' && canonical(r.record) === canonical(doc.source)));
    // Ambiguous or distinct document histories remain independent; no branch or note is discarded.
    let entry = candidates.length === 1 && !Object.keys(candidates[0].documents).length ? candidates[0] : undefined;
    if (!entry) {
      if (doc.manualContext) {
        const revisionId = newId('revision'), now = report.date;
        entry = { id: newId(), title: doc.name || '迁移的分析', sourceLabel: '旧版分析档案', sourceKey: `legacy-document:${key}:${index}:${fingerprint(doc)}`, tags: [], collectionIds: [], favorite: false, createdAt: now, updatedAt: now, lastReviewedAt: null, currentRevisionId: revisionId, revisions: [{ id: revisionId, kind: 'manual', manual: structuredClone(doc.manualContext.manual), createdAt: now }], documents: {}, notes: [] };
      } else entry = makeGameEntry(doc.source, { title: doc.name || '迁移的分析', sourceLabel: '旧版分析档案', sourceKey: `legacy-document:${key}:${index}:${fingerprint(doc)}`, biddingExplanations: doc.biddingExplanations });
      entries.push(entry);
    }
    const copy = structuredClone(doc); if (copy.libraryEntryId) copy.libraryEntryId = entry.id; if (copy.libraryRevisionId) copy.libraryRevisionId = entry.currentRevisionId;
    if (copy.manualContext) copy.source = manualToDocument(copy.manualContext.manual, entry.id, entry.currentRevisionId, copy.name).source;
    entry.documents[entry.currentRevisionId] = copy;
  };
  for (const key of ['bridgelab.analysis.workspace.v3.7', 'bridgelab.analysis.workspace.v3.6', 'bridgelab.analysis.workspace.v3.5', 'bridgelab.analysis.archive.v3.7', 'bridgelab.analysis.archive.v3.6', 'bridgelab.analysis.archive.v3.5']) {
    try {
      const raw = localStorage.getItem(key); if (!raw) continue;
      const values = key.includes('archive') ? JSON.parse(raw) : [JSON.parse(raw)]; if (!Array.isArray(values)) throw new Error('旧版分析档案不是数组');
      values.forEach((value, index) => { try { const doc = decodeDocument(JSON.stringify(value)); if (!entries.some(e => Object.values(e.documents).some(d => canonical(d) === canonical(doc)))) consumeDocument(doc, key, index); } catch (error) { failed(`${key}[${index}]`, error); } });
    } catch (error) { failed(key, error); }
  }
  for (const key of ['bridgelab.session.v3.6', 'bridgelab.session.v3.5']) {
    try {
      const raw = localStorage.getItem(key); if (!raw) continue; const session = decodeSession(raw);
      if (session.activeMatch && !matches.some(m => m.id === session.activeMatch!.id)) matches.push(session.activeMatch);
      for (const [index, game] of [...session.history, ...(session.game ? [session.game] : [])].entries()) {
        const record = toRecord(game); if (!entries.some(e => e.revisions.some(r => r.kind === 'game' && canonical(r.record) === canonical(record)))) entries.push(makeGameEntry(record, { sourceLabel: '旧版当前会话', sourceKey: `legacy-session:${key}:${index}:${fingerprint(record)}` }));
      }
    } catch (error) { failed(key, error); }
  }
  for (const key of ['bridgelab.deal-editor.library.v3.6', 'bridgelab.deal-editor.library.v3.5']) {
    try {
      const raw = localStorage.getItem(key); if (!raw) continue; const file = JSON.parse(raw); if (file?.version !== 1 || !Array.isArray(file.deals)) throw new Error('旧版自定义发牌格式不支持');
      file.deals.forEach((value: unknown, index: number) => { try {
        const deal = validateDeal(value as Parameters<typeof validateDeal>[0]);
        if (!entries.some(e => sameLegacyDeal(e, deal))) entries.push({ ...editorEntry(deal, key, report.date), sourceLabel: '旧版自定义发牌' });
      } catch (error) { failed(`${key}[${index}]`, error); } });
    } catch (error) { failed(key, error); }
  }
  for (const match of matches) for (const board of match.boards) for (const table of ['main', 'reference'] as const) {
    const record = board[table], sourceKey = `match:${match.id}:board:${board.number}:${table}`;
    if (record && !entries.some(e => e.sourceKey === sourceKey)) entries.push(makeGameEntry(record, { title: `第 ${board.number} 副 · ${table === 'main' ? '主桌' : '参考桌'}`, sourceLabel: `比赛 ${match.id}`, sourceKey, biddingExplanations: table === 'main' ? board.mainExplanations : board.referenceExplanations }));
  }
  // Evidence is written first; a quota failure leaves migration pending and every original untouched.
  await saveLibraryMetadata(MIGRATION_REPORT_KEY, report);
  await updateLibrary(state => {
    if (state.migrated) return;
    for (const match of matches) if (!state.matches.some(m => m.id === match.id)) state.matches.push(match);
    for (const entry of entries) if (!state.entries.some(e => e.sourceKey === entry.sourceKey)) { state.entries.push(entry); report.addedEntries++; }
    state.migrationEvidence = { date: report.date, errors: report.errors, originalsPreserved: true };
    state.migrated = true;
  });
  try { localStorage.setItem(MIGRATION_REPORT_KEY, JSON.stringify(report)); } catch { /* Earlier report and all originals remain preserved. */ }
}
