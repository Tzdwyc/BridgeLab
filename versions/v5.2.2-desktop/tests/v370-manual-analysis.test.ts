import { describe, expect, it } from 'vitest';
import { inspectManual, manualToDocument } from '../src/library/manual';
import type { ManualRecord, LibraryEntry } from '../src/library/types';
import { newGame, applyCall, applyClaim, toRecord } from '../src/core/game';
import { PASS } from '../src/core/types';
import { activeLine, makeAnalysisContract, openDocument, replayDocumentLine, reviewSourceGame, tryCard } from '../src/analysis/model';
import { decodeDocument, saveDocument, findSavedDocument } from '../src/analysis/persistence';
import { validateEntry } from '../src/library/validation';
import { legalCards } from '../src/core/play';

function manual(): ManualRecord { return { hands: structuredClone(newGame(1, 'v370-prefix').initialHands), dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: makeAnalysisContract(1, 'NT', 'S'), auction: [], plays: [] }; }
function claimed() { let game = newGame(1, 'v370-claim'); game = applyCall(game, game.turn, { kind: 'bid', level: 1, strain: 'NT' }); for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS); return applyClaim(game, game.turn, 0); }

describe('v3.7 manual source adapters and immutable note anchors', () => {
  it('accepts unknown hand-only drafts without inventing settings or readiness', () => {
    const value = manual(); value.hands.N = []; value.dealer = null; value.vulnerability = null; value.contract = null;
    const snapshot = structuredClone(value); const check = inspectManual(value);
    expect(check.issues).toEqual([]); expect(check.canReview).toBe(false); expect(value).toEqual(snapshot);
  });
  it('keeps contract-only original auction empty and does not fabricate a result', () => {
    const value = manual(); const doc = manualToDocument(value, 'entry', 'rev1', '外部牌');
    expect(doc.source.actions).toEqual([]); expect(reviewSourceGame(doc).auction).toEqual([]); expect(reviewSourceGame(doc).result).toBeNull();
    expect(replayDocumentLine(doc).states).toHaveLength(1); expect(reviewSourceGame(doc).biddingSystem).toBeUndefined();
  });
  it('records scenario assumptions separately while preserving an unfinished auction', () => {
    const value = manual(); value.auction = [{ seat: 'N', call: { kind: 'bid', level: 1, strain: 'C' } }]; value.contractOrigin = 'scenario';
    const doc = manualToDocument(value, 'entry', 'rev1', '前缀');
    expect(doc.source.actions).toHaveLength(1); expect(doc.manualContext?.manual).toEqual(value); expect(doc.manualContext?.assumptions?.contract).toEqual(value.contract);
  });
  it('keeps four actual passes and explicitly selected scenario contract separate', () => {
    const value = manual(); value.contractOrigin = 'scenario'; value.auction = ['N', 'E', 'S', 'W'].map(seat => ({ seat: seat as 'N' | 'E' | 'S' | 'W', call: PASS }));
    const doc = manualToDocument(value, 'entry', 'rev1', 'Pass 场景');
    expect(reviewSourceGame(doc).phase).toBe('passedOut'); expect(replayDocumentLine(doc).states[0].phase).toBe('play'); expect(replayDocumentLine(doc).states[0].result).toBeNull(); expect(doc.source.actions).toHaveLength(4); value.contractOrigin = 'recorded'; expect(inspectManual(value).issues[0].field).toBe('contract');
  });
  it('reports the exact illegal auction index', () => {
    const value = manual(); value.auction = [{ seat: 'N', call: { kind: 'bid', level: 2, strain: 'S' } }, { seat: 'E', call: { kind: 'bid', level: 1, strain: 'C' } }];
    expect(inspectManual(value).issues[0]).toMatchObject({ field: 'auction', index: 1 });
  });
  it('keeps a legal play prefix and creates trial cards only in a branch', () => {
    const value = manual(); const first = value.hands.W[0]; value.plays = [{ seat: 'W', cardId: first.id }];
    const doc = manualToDocument(value, 'entry', 'rev1', '出牌前缀'); const line = activeLine(doc); expect(line.plays).toHaveLength(1); expect(line.states).toHaveLength(2);
    doc.cursor = 1; const current = line.states[1]; const card = legalCards(current.hands[current.turn], current.currentTrick)[0]; const branched = tryCard(doc, card.id, 'branch1');
    expect(branched.manualContext?.manual.plays).toHaveLength(1); expect(branched.source.actions).toHaveLength(1); expect(activeLine(branched).plays).toHaveLength(2);
  });
  it('rejects wrong turn, duplicate cards and illegal follow suit at exact play index', () => {
    const value = manual(); value.plays = [{ seat: 'N', cardId: value.hands.N[0].id }]; expect(inspectManual(value).issues[0]).toMatchObject({ field: 'plays', index: 0 });
    const revoke = manual(); let pair: [string, string] | undefined;
    for (const lead of revoke.hands.W) { const same = revoke.hands.N.find(c => c.suit === lead.suit); const off = revoke.hands.N.find(c => c.suit !== lead.suit); if (same && off) { pair = [lead.id, off.id]; break; } }
    expect(pair).toBeDefined(); revoke.plays = [{ seat: 'W', cardId: pair![0] }, { seat: 'N', cardId: pair![1] }]; expect(inspectManual(revoke).issues[0]).toMatchObject({ field: 'plays', index: 1 });
    const duplicate = manual(); duplicate.hands.N[0] = duplicate.hands.E[0]; expect(inspectManual(duplicate).issues[0].field).toBe('hands');
  });
  it('decodes old v2 claim files without inventing unplayed cards', () => {
    const doc = openDocument(claimed()); const decoded = decodeDocument(JSON.stringify(doc)); expect(decoded.source).toEqual(toRecord(claimed())); expect(activeLine(decoded).plays).toEqual([]); expect(activeLine(decoded).states).toHaveLength(1);
  });
  it('preserves branch description on document roundtrip', () => {
    const doc = manualToDocument(manual(), 'entry', 'rev1', '说明'); const state = activeLine(doc).states[0]; const branched = tryCard(doc, state.hands[state.turn][0].id, 'branch1'); branched.branches[0].description = '比较首攻';
    expect(decodeDocument(JSON.stringify(branched)).branches[0].description).toBe('比较首攻');
  });
  it('keeps notes anchored to the old revision when source receives a new version', () => {
    const value = manual(); const doc = manualToDocument(value, 'entry', 'rev1', '笔记'); const now = '2026-11-15T00:00:00.000Z';
    const entry: LibraryEntry = { id: 'entry', title: '笔记', sourceLabel: '手工', tags: [], collectionIds: [], favorite: false, createdAt: now, updatedAt: now, lastReviewedAt: null, currentRevisionId: 'rev2', revisions: [{ id: 'rev1', kind: 'manual', manual: value, createdAt: now }, { id: 'rev2', kind: 'manual', manual: { ...value, contractOrigin: 'scenario' }, createdAt: now }], documents: { rev1: doc }, notes: [{ id: 'note1', revisionId: 'rev1', branchId: null, stage: 'play', index: 0, text: '原位置', createdAt: now, updatedAt: now }] };
    expect(validateEntry(entry).notes[0]).toEqual(entry.notes[0]); expect(entry.notes[0].revisionId).not.toBe(entry.currentRevisionId);
  });
  it('retains more than twelve compatibility documents', () => {
    const values = new Map<string, string>(); const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const base = openDocument(claimed());
    for (let i = 0; i < 14; i++) saveDocument(storage, { ...base, source: { ...base.source, seed: `archive-${i}` } });
    expect(findSavedDocument(storage, { ...base.source, seed: 'archive-0' })).not.toBeNull();
  });
});
