import { manualToDocument } from '../library/manual';
import { decodeFeedback } from '../diagnostics/feedback';
import { replay, isFinished } from '../core/game';
import { decodeSession } from '../persistence/session';
import { type Contract, type GameRecord, SEATS, STRAINS } from '../core/types';
import { activeLine, branchLine, openDocument, replayDocumentLine, replayLine, type AnalysisDocument, type Branch } from './model';

export const WORKSPACE_KEY = 'bridgelab.analysis.workspace.v3.7';
const PREVIOUS_WORKSPACE_KEY = 'bridgelab.analysis.workspace.v3.6';
export const ARCHIVE_KEY = 'bridgelab.analysis.archive.v3.7';
const PREVIOUS_ARCHIVE_KEY = 'bridgelab.analysis.archive.v3.6';
const LEGACY_WORKSPACE_KEY = 'bridgelab.analysis.workspace.v3.5';
const LEGACY_ARCHIVE_KEY = 'bridgelab.analysis.archive.v3.5';
export function saveDocument(storage: Pick<Storage, 'getItem' | 'setItem'>, document: AnalysisDocument) {
  storage.setItem(WORKSPACE_KEY, JSON.stringify(document));
  let archive: AnalysisDocument[] = [];
  try { const parsed = JSON.parse(storage.getItem(ARCHIVE_KEY) ?? storage.getItem(PREVIOUS_ARCHIVE_KEY) ?? storage.getItem(LEGACY_ARCHIVE_KEY) ?? '[]'); if (Array.isArray(parsed)) archive = parsed; } catch { /* Current workspace remains independent. */ }
  const source = JSON.stringify(document.source);
  archive = archive.filter(d => d && (document.libraryEntryId ? d.libraryEntryId !== document.libraryEntryId || d.libraryRevisionId !== document.libraryRevisionId : JSON.stringify(d.source) !== source));
  storage.setItem(ARCHIVE_KEY, JSON.stringify([...archive, document]));
}
export function findSavedDocument(storage: Pick<Storage, 'getItem'>, record: GameRecord): AnalysisDocument | null {
  for (const key of [ARCHIVE_KEY, PREVIOUS_ARCHIVE_KEY, LEGACY_ARCHIVE_KEY]) {
    try {
      const archive = JSON.parse(storage.getItem(key) ?? '[]');
      if (!Array.isArray(archive)) continue;
      for (const document of archive.slice().reverse()) {
        if (!document || JSON.stringify(document.source) !== JSON.stringify(record)) continue;
        try { return decodeDocument(JSON.stringify(document)); } catch { /* Continue to a valid older copy. */ }
      }
    } catch { /* A damaged archive never prevents reading the other generations. */ }
  }
  return null;
}
export function decodeDocument(raw: string): AnalysisDocument {
  if (raw.length > 2_000_000) throw new Error('分析文件超过 2 MB');
  const data = JSON.parse(raw) as AnalysisDocument;
  if (!data || data.version !== 2 || typeof data.name !== 'string' || data.name.length > 200 || !Array.isArray(data.branches) || data.branches.length > 12 || !Number.isInteger(data.cursor) || data.cursor < 0 || data.cursor > 52 || !(data.activeBranch === null || typeof data.activeBranch === 'string')) throw new Error('分析文件格式或版本不受支持');
  let analysisContract: Contract | null = null;
  if (data.analysisContract !== null && data.analysisContract !== undefined) {
    const contract = data.analysisContract;
    if (!contract || !Number.isInteger(contract.level) || contract.level < 1 || contract.level > 7 || !STRAINS.includes(contract.strain) || !SEATS.includes(contract.declarer) || !SEATS.includes(contract.dummy) || !SEATS.includes(contract.leader) || contract.doubled !== 0) throw new Error('假设定约格式损坏');
    analysisContract = structuredClone(contract);
  }
  if (data.manualContext) {
    if (typeof data.manualContext !== 'object' || !data.libraryEntryId || !data.libraryRevisionId) throw new Error('手工牌例关联格式损坏');
    const expected = manualToDocument(data.manualContext.manual, data.libraryEntryId, data.libraryRevisionId, data.name);
    const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value) ?? 'null';
    if (canonical(data.source) !== canonical(expected.source) || canonical(data.manualContext.assumptions) !== canonical(expected.manualContext?.assumptions) || analysisContract !== null) throw new Error('手工分析来源或场景假设与原始记录不一致');
  }
  const original = replayDocumentLine({ ...data, analysisContract }); const ids = new Set<string>();
  const biddingExplanations = data.biddingExplanations;
  if (biddingExplanations !== undefined && (!Array.isArray(biddingExplanations)
    || biddingExplanations.length !== data.source.actions.filter(action => action.kind === 'call').length
    || biddingExplanations.some(text => typeof text !== 'string' || !text.length || text.length > 2000)))
    throw new Error('历史叫牌释义快照无效');
  const branches: Branch[] = data.branches.map(branch => {
    if (!branch || typeof branch.id !== 'string' || !branch.id || branch.id.length > 100 || ids.has(branch.id) || typeof branch.name !== 'string' || branch.name.length > 40 || !Number.isInteger(branch.start) || branch.start < 0 || branch.start > 51 || !Array.isArray(branch.cards) || branch.cards.length > 52 - branch.start || branch.cards.some(id => typeof id !== 'string') || !Number.isInteger(branch.cursor) || branch.cursor < 0 || branch.cursor > branch.start + branch.cards.length) throw new Error('试打分支格式损坏');
    if (branch.description !== undefined && (typeof branch.description !== 'string' || branch.description.length > 2000)) throw new Error('分支说明格式损坏');
    ids.add(branch.id); const clean = { ...(branch.description !== undefined ? { description: branch.description } : {}), id: branch.id, name: branch.name, start: branch.start, cards: [...branch.cards], cursor: branch.cursor };
    branchLine(original, clean); return clean;
  });
  if (data.activeBranch !== null && !ids.has(data.activeBranch)) throw new Error('选中的试打分支不存在');
  if (data.cursor > original.states.length - 1 && data.activeBranch === null) throw new Error('原局分析位置超出实际记录');
  for (const key of ['libraryEntryId', 'libraryRevisionId'] as const) if (data[key] !== undefined && (typeof data[key] !== 'string' || !data[key] || data[key]!.length > 200)) throw new Error('牌例关联格式损坏');
  if (data.manualContext && (typeof data.manualContext !== 'object' || !data.libraryEntryId || !data.libraryRevisionId)) throw new Error('手工牌例关联格式损坏');
  const document = { ...(data.libraryEntryId ? { libraryEntryId: data.libraryEntryId } : {}), ...(data.libraryRevisionId ? { libraryRevisionId: data.libraryRevisionId } : {}), ...(data.manualContext ? { manualContext: structuredClone(data.manualContext) } : {}), version: 2 as const, name: data.name, source: structuredClone(data.source), cursor: data.cursor, activeBranch: data.activeBranch, branches, analysisContract, ...(biddingExplanations ? { biddingExplanations: [...biddingExplanations] } : {}) };
  activeLine(document); return document;
}
export function importDocument(raw: string): AnalysisDocument {
  if (raw.length > 2_000_000) throw new Error('文件超过 2 MB');
  const data = JSON.parse(raw) as { version?: number; format?: string };
  if (data?.format === 'bridgelab.feedback') {
    const feedback = decodeFeedback(raw);
    if (!feedback.record) throw new Error('这份联机反馈仅含当时可见牌面，可供核查');
    const game = replay(feedback.record);
    if (!isFinished(game)) throw new Error('这份反馈的牌局尚未结束，可供核查');
    return openDocument(game, `反馈牌局 · 第 ${game.board} 副`);
  }
  if (data?.version === 2) return decodeDocument(raw);
  if (data?.version === 1) {
    const session = decodeSession(raw);
    const games = [...session.history, ...(session.game ? [session.game] : [])].filter(g => g.phase === 'complete');
    if (!games.length) throw new Error('该 v0.1 存档没有已完成 13 墩的牌局');
    return openDocument(games.at(-1)!, '导入的 v0.1 牌局');
  }
  throw new Error('请导入 BridgeLab 分析文件或 v0.1 存档 JSON');
}
export function loadDocument(storage: Pick<Storage, 'getItem' | 'setItem'>): { document: AnalysisDocument | null; notice: string | null } {
  try {
    const raw = storage.getItem(WORKSPACE_KEY) ?? storage.getItem(PREVIOUS_WORKSPACE_KEY) ?? storage.getItem(LEGACY_WORKSPACE_KEY); if (!raw) return { document: null, notice: null };
    try { return { document: decodeDocument(raw), notice: null }; }
    catch {
      storage.setItem(`${WORKSPACE_KEY}.rejected.${Date.now()}`, raw);
      return { document: null, notice: '分析存档损坏，原始内容已备份；可重新选择牌局。' };
    }
  } catch { return { document: null, notice: '浏览器无法读取分析存档；本次仍可分析。' }; }
}
