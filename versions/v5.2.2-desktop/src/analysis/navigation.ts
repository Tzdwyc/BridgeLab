import { type GameRecord, type GameState, type Seat, type Strain } from '../core/types';
import type { LibraryEntry } from '../library/types';
import { manualToDocument } from '../library/manual';
import { captureGame, getEntry, newId, saveEntry, saveLibraryDocument, updateLibrary } from '../library/repository';
import { changeAnalysisContract, openDocument, reviewSourceGame, undoBranch } from './model';
import { decodeDocument, findSavedDocument, saveDocument } from './persistence';
import { toRecord } from '../core/game';
import { canReviewGame, useGame } from '../controller/store';
import { canonical } from '../library/validation';
import { reviewSourceIdentity, saveReviewState } from './review-state';

export interface HistoryNavigationState {
  filter: 'all' | 'total' | 'imp';
  page: number;
  boardIndex: number;
  view: 'result' | 'main' | 'reference' | 'info';
}
export interface HistoryReviewContext extends HistoryNavigationState { matchId: string }
const HISTORY_KEY = 'bridgelab.history.navigation.v3.2';
const RETURN_KEY = 'bridgelab.analysis.return.v3.2';
const RETURN_SOURCE_KEY = 'bridgelab.analysis.return-source.v3.2';
const historyMemory = new Map<string, Partial<HistoryNavigationState>>();
const validOrigin = (origin: string) => /^#\/(analysis|table|history(?:\/[^#?]*)?|home)$/.test(origin) ? origin : '#/table';
function readHistory(key: string): Partial<HistoryNavigationState> {
  const cached = historyMemory.get(key); if (cached) return cached;
  try { const value = JSON.parse(sessionStorage.getItem(key) ?? '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
}
export function loadHistoryNavigation(matchId?: string): HistoryNavigationState {
  const list = readHistory(HISTORY_KEY), detail = matchId ? readHistory(`${HISTORY_KEY}.${encodeURIComponent(matchId)}`) : {};
  return {
    filter: list.filter === 'total' || list.filter === 'imp' ? list.filter : 'all',
    page: Number.isInteger(list.page) && list.page! >= 0 ? list.page! : 0,
    boardIndex: Number.isInteger(detail.boardIndex) && detail.boardIndex! >= 0 ? detail.boardIndex! : 0,
    view: detail.view === 'main' || detail.view === 'reference' || detail.view === 'info' ? detail.view : 'result'
  };
}
export function saveHistoryNavigation(matchId: string | undefined, partial: Partial<HistoryNavigationState>): void {
  const state = { ...loadHistoryNavigation(matchId), ...partial };
  const write = (key: string, value: Partial<HistoryNavigationState>) => {
    historyMemory.set(key, value);
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* Returning within this session still works. */ }
  };
  write(HISTORY_KEY, { filter: state.filter, page: state.page });
  if (matchId) write(`${HISTORY_KEY}.${encodeURIComponent(matchId)}`, { boardIndex: state.boardIndex, view: state.view });
}

let transient: ReturnType<typeof openDocument> | null = null;
let openGeneration = 0;
let pendingNotice: string | null = null;
export const takePendingNotice = () => { const value = pendingNotice; pendingNotice = null; return value; };
let returnHash = '#/table';
let returnSource: string | null = null;
try { returnHash = validOrigin(sessionStorage.getItem(RETURN_KEY) ?? returnHash); } catch { /* Default table return remains available. */ }
try { returnSource = sessionStorage.getItem(RETURN_SOURCE_KEY); } catch { /* No source-specific origin was restored. */ }
export const analysisReturnHash = (source?: GameRecord) => source && reviewSourceIdentity(source) !== returnSource ? '#/analysis' : returnHash;
export const takePendingDocument = () => { const value = transient; transient = null; return value; };
export async function openAnalysis(game: GameState, origin = '#/table', context?: HistoryReviewContext, biddingExplanations?: string[], sourceKey?: string) {
  if (!canReviewGame(game)) {
    useGame.setState({ notice: '本副两桌尚未全部结束，结束后可以复盘。' });
    return false;
  }
  const generation = ++openGeneration;
  returnHash = validOrigin(origin);
  if (context) saveHistoryNavigation(context.matchId, context);
  try { sessionStorage.setItem(RETURN_KEY, returnHash); } catch { /* The in-memory return location remains available. */ }
  let next = openDocument(game, undefined, biddingExplanations);
  pendingNotice = null;
  try {
    const entry = await captureGame(game, { ...(context ? { sourceKey: `match:${context.matchId}:board:${game.board}:${context.view === 'reference' ? 'reference' : 'main'}` } : {}), ...(sourceKey ? { sourceKey } : {}), biddingExplanations });
    const revisionId = entry.currentRevisionId;
    const legacy = !sourceKey && !context ? findSavedDocument(localStorage, toRecord(game)) : null;
    next = entry.documents[revisionId] ?? (legacy && (!legacy.libraryEntryId || legacy.libraryEntryId === entry.id) ? legacy : next);
    next = { ...next, libraryEntryId: entry.id, libraryRevisionId: revisionId, ...(biddingExplanations ? { biddingExplanations: [...biddingExplanations] } : {}) };
    await saveLibraryDocument(entry.id, revisionId, next);
    try { saveDocument(localStorage, next); } catch { pendingNotice = '牌例库已保存；兼容工作区副本未能更新。'; }
  } catch (error) { pendingNotice = `牌例库保存失败，当前复盘仍可在页面使用：${(error as Error).message}。请重试保存或导出。`; }
  if (generation !== openGeneration) return false;
  transient = next;
  returnSource = reviewSourceIdentity(transient.source);
  try { sessionStorage.setItem(RETURN_SOURCE_KEY, returnSource); } catch { /* The current source still keeps its in-memory origin. */ }
  saveReviewState(transient.source, { entry: 'review' });
  location.hash = '/analysis/review'; window.dispatchEvent(new Event('bridgelab-open-analysis'));
  return true;
}


/** Open exactly one immutable source revision; notes and branches stay with that revision. */
export async function openLibraryAnalysis(entry: LibraryEntry, revisionId = entry.currentRevisionId): Promise<boolean> {
  const generation = ++openGeneration;
  const current = await getEntry(entry.id) ?? entry;
  const revision = current.revisions.find(r => r.id === revisionId);
  if (!revision) throw new Error('所选来源版本不存在');
  let document = current.documents[revisionId];
  if (revision.kind === 'game') {
    const game = (await import('../core/game')).replay(revision.record);
    if (!canReviewGame(game)) throw new Error('本副两桌尚未全部结束，结束后可以复盘。');
    document ??= openDocument(game, current.title, revision.biddingExplanations);
  } else document ??= manualToDocument(revision.manual, current.id, revisionId, current.title);
  if (!canReviewGame(reviewSourceGame(document))) throw new Error('本副两桌尚未全部结束，结束后可以复盘。');
  document = { ...document, libraryEntryId: current.id, libraryRevisionId: revisionId };
  await saveLibraryDocument(current.id, revisionId, document);
  await updateLibrary(state => { const target = state.entries.find(e => e.id === current.id); if (target) target.lastReviewedAt = new Date().toISOString(); });
  if (generation !== openGeneration) return false;
  pendingNotice = null;
  transient = document; returnHash = '#/analysis'; returnSource = reviewSourceIdentity(document.source);
  try { sessionStorage.setItem(RETURN_KEY, returnHash); sessionStorage.setItem(RETURN_SOURCE_KEY, returnSource); saveDocument(localStorage, document); } catch { /* Durable library save above remains authoritative. */ }
  saveReviewState(document.source, { entry: 'review' });
  location.hash = '/analysis/review'; window.dispatchEvent(new Event('bridgelab-open-analysis'));
  return true;
}


/** A standalone analysis import never overwrites a different local source or analysis. */
export async function persistImportedAnalysis(value: ReturnType<typeof openDocument>): Promise<ReturnType<typeof openDocument>> {
  const imported = decodeDocument(JSON.stringify(value));
  if (!canReviewGame(reviewSourceGame(imported))) throw new Error('本副两桌尚未全部结束，结束后可以复盘。');
  if (imported.libraryEntryId && imported.libraryRevisionId) {
    const local = await getEntry(imported.libraryEntryId);
    const revision = local?.revisions.find(r => r.id === imported.libraryRevisionId);
    const sameSource = revision && (revision.kind === 'manual'
      ? !!imported.manualContext && canonical(revision.manual) === canonical(imported.manualContext.manual)
      : !imported.manualContext && canonical(revision.record) === canonical(imported.source));
    const saved = local?.documents[imported.libraryRevisionId];
    if (sameSource && (!saved || canonical(saved) === canonical(imported))) {
      await saveLibraryDocument(local!.id, revision!.id, imported);
      return imported;
    }
  }
  // Foreign IDs and same-ID conflicts become independent local entries, retaining both histories.
  const sourceKey = `analysis-import:${newId('source')}`;
  if (!imported.manualContext) {
    const entry = await captureGame(imported.source, { title: imported.name, sourceLabel: '导入的独立分析', sourceKey, biddingExplanations: imported.biddingExplanations });
    const linked = { ...imported, libraryEntryId: entry.id, libraryRevisionId: entry.currentRevisionId };
    await saveLibraryDocument(entry.id, entry.currentRevisionId, linked);
    return linked;
  }
  const id = newId(), revisionId = newId('revision'), now = new Date().toISOString();
  const manual = structuredClone(imported.manualContext.manual);
  const base = manualToDocument(manual, id, revisionId, imported.name);
  const linked = decodeDocument(JSON.stringify({ ...imported, source: base.source, manualContext: base.manualContext, libraryEntryId: id, libraryRevisionId: revisionId }));
  await saveEntry({ id, title: imported.name, sourceLabel: '导入的独立手工分析', sourceKey, tags: [], collectionIds: [], favorite: false, createdAt: now, updatedAt: now, lastReviewedAt: null, currentRevisionId: revisionId, revisions: [{ id: revisionId, createdAt: now, kind: 'manual', manual }], documents: { [revisionId]: linked }, notes: [] });
  return linked;
}


/** Preserve a branch whenever undoing would strand a note at a later position. */
export async function undoLibraryBranch(document: ReturnType<typeof openDocument>): Promise<ReturnType<typeof openDocument>> {
  const shortened = undoBranch(document);
  const active = shortened.branches.find(b => b.id === shortened.activeBranch);
  if (!active || !document.libraryEntryId || !document.libraryRevisionId) return shortened;
  const entry = await getEntry(document.libraryEntryId);
  const last = active.start + active.cards.length;
  const anchoredFuture = entry?.notes.some(note => note.revisionId === document.libraryRevisionId && note.branchId === active.id && note.stage === 'play' && note.index > last);
  return anchoredFuture ? undoBranch(document, newId('branch')) : shortened;
}

/** Annotated passed-out scenarios receive their own immutable source revision. */
export async function changeLibraryAnalysisContract(document: ReturnType<typeof openDocument>, level: number, strain: Strain, declarer: Seat): Promise<ReturnType<typeof openDocument>> {
  if (document.manualContext) throw new Error('手工牌例的假设定约请在编辑来源时另存新版本');
  const changed = changeAnalysisContract(document, level, strain, declarer);
  if (changed === document || canonical(changed.analysisContract) === canonical(document.analysisContract)) return document;
  let linked = document;
  if (!linked.libraryEntryId || !linked.libraryRevisionId) {
    const entry = await captureGame(linked.source, { title: linked.name, biddingExplanations: linked.biddingExplanations });
    linked = { ...linked, libraryEntryId: entry.id, libraryRevisionId: entry.currentRevisionId };
  }
  await saveLibraryDocument(linked.libraryEntryId!, linked.libraryRevisionId!, linked);
  let next = { ...changed, libraryEntryId: linked.libraryEntryId, libraryRevisionId: linked.libraryRevisionId };
  await updateLibrary(state => {
    const entry = state.entries.find(e => e.id === linked.libraryEntryId);
    const sourceRevision = entry?.revisions.find(r => r.id === linked.libraryRevisionId);
    if (!entry || !sourceRevision || sourceRevision.kind !== 'game' || canonical(sourceRevision.record) !== canonical(linked.source)) throw new Error('原分析与来源版本不一致');
    const annotated = linked.branches.length > 0 || entry.notes.some(note => note.revisionId === sourceRevision.id);
    const now = new Date().toISOString();
    if (annotated) {
      const revisionId = newId('revision');
      entry.revisions.push({ ...structuredClone(sourceRevision), id: revisionId, createdAt: now });
      next = { ...next, libraryRevisionId: revisionId };
      entry.currentRevisionId = revisionId;
    }
    entry.documents[next.libraryRevisionId!] = structuredClone(next);
    entry.updatedAt = now;
  });
  return next;
}
