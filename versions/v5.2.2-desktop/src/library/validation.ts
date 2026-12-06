import { replay } from '../core/game';
import { deck } from '../core/deal';
import { SEATS, STRAINS, nextSeat, partnerOf } from '../core/types';
import { BIDDING_SYSTEM_IDS } from '../ai/systems';
import { validateMatch } from '../match/engine';
import { decodeDocument } from '../analysis/persistence';
import { activeLine } from '../analysis/model';
import type { LibraryEntry, LibraryState, ManualRecord } from './types';

export const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value);
};
export function fingerprint(value: unknown): string {
  const content = canonical(value); let a = 2166136261, b = 5381;
  for (let i = 0; i < content.length; i++) { a = Math.imul(a ^ content.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ content.charCodeAt(i); }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}-${content.length}`;
}
function text(value: unknown, name: string, max = 1000, empty = false): asserts value is string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max) throw new Error(`${name}无效`);
}
function date(value: unknown) { if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('日期无效'); }
function unique(values: string[], name: string) { if (new Set(values).size !== values.length) throw new Error(`${name}重复`); }
export function validateManual(value: ManualRecord): ManualRecord {
  if (!value || typeof value !== 'object' || !value.hands || !Array.isArray(value.auction) || value.auction.length > 400 || !Array.isArray(value.plays) || value.plays.length > 52) throw new Error('外部牌谱结构无效');
  const legal = new Map(deck().map(c => [c.id, c])), ids = new Set<string>();
  for (const seat of SEATS) {
    if (!Array.isArray(value.hands[seat]) || value.hands[seat].length > 13) throw new Error('外部手牌结构无效');
    for (const card of value.hands[seat]) { const expected = card && legal.get(card.id); if (!expected || expected.suit !== card.suit || expected.rank !== card.rank || ids.has(card.id)) throw new Error('外部手牌含不合法或重复牌张'); ids.add(card.id); }
  }
  if (value.dealer !== null && !SEATS.includes(value.dealer) || value.vulnerability !== null && !['None', 'NS', 'EW', 'Both'].includes(value.vulnerability) || value.biddingSystem !== null && !BIDDING_SYSTEM_IDS.includes(value.biddingSystem)) throw new Error('外部牌谱资料无效');
  if (value.contractOrigin !== undefined && !['recorded', 'scenario'].includes(value.contractOrigin)) throw new Error('定约来源无效');
  if (value.scenarioVulnerability != null && !['None', 'NS', 'EW', 'Both'].includes(value.scenarioVulnerability)) throw new Error('试打局况无效');
  const c = value.contract;
  if (c && (!Number.isInteger(c.level) || c.level < 1 || c.level > 7 || !STRAINS.includes(c.strain) || ![0, 1, 2].includes(c.doubled) || !SEATS.includes(c.declarer) || c.dummy !== partnerOf(c.declarer) || c.leader !== nextSeat(c.declarer))) throw new Error('外部定约结构无效');
  for (const item of value.auction) { if (!item || !SEATS.includes(item.seat) || !item.call || !['pass', 'double', 'redouble', 'bid'].includes(item.call.kind) || item.call.kind === 'bid' && (!Number.isInteger(item.call.level) || item.call.level < 1 || item.call.level > 7 || !STRAINS.includes(item.call.strain))) throw new Error('外部叫牌结构无效'); }
  for (const play of value.plays) if (!play || !SEATS.includes(play.seat) || !legal.has(play.cardId)) throw new Error('外部出牌结构无效');
  // Legality/order/unknown-context issues remain editable drafts; review independently requires inspectManual.canReview.
  return structuredClone(value);
}
export function validateEntry(value: LibraryEntry): LibraryEntry {
  if (!value || typeof value !== 'object') throw new Error('牌例格式无效');
  text(value.id, '牌例编号', 200); text(value.title, '牌例标题', 200); text(value.sourceLabel, '来源', 500, true);
  if (value.sourceKey !== undefined) text(value.sourceKey, '来源编号', 1000);
  date(value.createdAt); date(value.updatedAt); if (value.lastReviewedAt !== null) date(value.lastReviewedAt);
  if (typeof value.favorite !== 'boolean' || !Array.isArray(value.tags) || !Array.isArray(value.collectionIds) || !Array.isArray(value.revisions) || !value.revisions.length || !Array.isArray(value.notes) || !value.documents || typeof value.documents !== 'object' || Array.isArray(value.documents)) throw new Error('牌例资料无效');
  value.tags.forEach(v => text(v, '标签', 100)); value.collectionIds.forEach(v => text(v, '牌集编号', 200)); unique(value.tags, '标签'); unique(value.collectionIds, '牌集编号');
  const revisions = new Set<string>();
  for (const revision of value.revisions) {
    text(revision.id, '版本编号', 200); date(revision.createdAt); if (revisions.has(revision.id)) throw new Error('版本编号重复'); revisions.add(revision.id);
    if (revision.kind === 'game') {
      replay(revision.record);
      if (revision.biddingExplanations !== undefined && (!Array.isArray(revision.biddingExplanations) || revision.biddingExplanations.length !== revision.record.actions.filter(a => a.kind === 'call').length || revision.biddingExplanations.some(v => typeof v !== 'string' || !v.length || v.length > 2000))) throw new Error('来源叫牌释义无效');
    } else if (revision.kind === 'manual') validateManual(revision.manual); else throw new Error('来源类型无效');
  }
  if (!revisions.has(value.currentRevisionId)) throw new Error('当前牌谱版本不存在');
  for (const [id, document] of Object.entries(value.documents)) {
    const revision = value.revisions.find(r => r.id === id); if (!revision) throw new Error('分析引用不存在的牌谱版本');
    const clean = decodeDocument(JSON.stringify(document));
    if (clean.libraryEntryId !== undefined && clean.libraryEntryId !== value.id || clean.libraryRevisionId !== undefined && clean.libraryRevisionId !== id) throw new Error('分析的牌例关联不一致');
    if (revision.kind === 'game' && canonical(clean.source) !== canonical(revision.record)) throw new Error('分析与来源版本不一致');
    if (revision.kind === 'manual') {
      const linked = (clean as unknown as { manualContext?: { manual: ManualRecord } }).manualContext?.manual;
      if (!linked || canonical(linked) !== canonical(revision.manual)) throw new Error('分析与外部来源版本不一致');
    }
  }
  const noteIds = new Set<string>();
  for (const note of value.notes) {
    text(note.id, '笔记编号', 200); text(note.text, '笔记', 100000, true); date(note.createdAt); date(note.updatedAt);
    if (noteIds.has(note.id)) throw new Error('笔记编号重复'); noteIds.add(note.id);
    const revision = value.revisions.find(r => r.id === note.revisionId); if (!revision) throw new Error('笔记引用不存在的牌谱版本');
    if (!['board', 'auction', 'play'].includes(note.stage) || !Number.isInteger(note.index) || note.index < 0) throw new Error('笔记位置无效');
    const document = value.documents[note.revisionId];
    if (note.branchId !== null && (!document || !document.branches.some(b => b.id === note.branchId))) throw new Error('笔记引用不存在的分析分支');
    const auctionLength = revision.kind === 'game' ? revision.record.actions.filter(a => a.kind === 'call').length : revision.manual.auction.length;
    const playLength = note.branchId !== null && document ? activeLine({ ...document, activeBranch: note.branchId }).plays.length : revision.kind === 'game' ? revision.record.actions.filter(a => a.kind === 'play').length : revision.manual.plays.length;
    if (note.stage === 'board' && note.index !== 0 || note.stage === 'auction' && note.index > auctionLength || note.stage === 'play' && note.index > playLength) throw new Error('笔记位置超出记录');
  }
  return structuredClone(value);
}
export function validateLibraryState(value: LibraryState): LibraryState {
  if (!value || value.version !== 1 || !Array.isArray(value.entries) || !Array.isArray(value.collections) || !Array.isArray(value.matches) || typeof value.migrated !== 'boolean') throw new Error('个人牌例库格式无效');
  value.collections.forEach(c => { text(c.id, '牌集编号', 200); text(c.name, '牌集名称', 200); }); unique(value.collections.map(c => c.id), '牌集编号');
  value.entries.forEach(validateEntry); unique(value.entries.map(e => e.id), '牌例编号');
  for (const entry of value.entries) for (const id of entry.collectionIds) if (!value.collections.some(c => c.id === id)) throw new Error('牌例引用不存在的牌集');
  value.matches.forEach(validateMatch); unique(value.matches.map(m => m.id), '比赛编号');
  if (value.migrationEvidence !== undefined) {
    const evidence = value.migrationEvidence; date(evidence.date);
    if (evidence.originalsPreserved !== true || !Array.isArray(evidence.errors)) throw new Error('迁移证据格式无效');
    for (const error of evidence.errors) { text(error.key, '迁移来源', 2000); text(error.message, '迁移提示', 10000, true); }
  }
  return structuredClone(value);
}
