import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyCall, newGame } from '../src/core/game';
import { PASS } from '../src/core/types';
import { legalCards } from '../src/core/play';
import { activeLine, makeAnalysisContract, moveCursor, openDocument, tryCard, type AnalysisDocument } from '../src/analysis/model';
import { changeLibraryAnalysisContract, undoLibraryBranch } from '../src/analysis/navigation';
import { manualToDocument } from '../src/library/manual';
import { captureGame, getEntry, saveLibraryDocument, updateLibrary } from '../src/library/repository';
import { canonical } from '../src/library/validation';

function storage() { const rows = new Map<string, string>(); return { get length() { return rows.size; }, key: (index: number) => [...rows.keys()][index] ?? null, getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); }, clear: () => rows.clear() }; }
function branched() {
  const game = newGame(1, 'v370-preserve-future');
  let doc = manualToDocument({ hands: game.initialHands, dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: makeAnalysisContract(1, 'NT', 'S'), auction: [], plays: [] }, 'manual-entry', 'manual-revision', '分支历史');
  for (let i = 0; i < 3; i++) { const state = activeLine(doc).states.at(-1)!; doc = tryCard(doc, legalCards(state.hands[state.turn], state.currentTrick)[0].id, 'original-branch'); }
  return doc;
}
async function passedOut() {
  let game = newGame(1, 'v370-passed-out-version'); for (let i = 0; i < 4; i++) game = applyCall(game, game.turn, PASS);
  const entry = await captureGame(game); const doc = { ...openDocument(game), libraryEntryId: entry.id, libraryRevisionId: entry.currentRevisionId }; await saveLibraryDocument(entry.id, entry.currentRevisionId, doc); return { entry, doc };
}
async function addNote(doc: AnalysisDocument, branchId: string | null, stage: 'board' | 'play', index: number) {
  const now = '2026-11-15T00:00:00.000Z';
  await updateLibrary(state => { state.entries.find(e => e.id === doc.libraryEntryId)!.notes.push({ id: 'anchored-note', revisionId: doc.libraryRevisionId!, branchId, stage, index, text: '保留原位置与定约', createdAt: now, updatedAt: now }); });
}
beforeEach(() => { vi.stubGlobal('localStorage', storage()); vi.stubGlobal('indexedDB', undefined); });
afterEach(() => vi.unstubAllGlobals());

describe('preserve annotated branch futures and scenario versions', () => {
  it('advances over the same existing card without truncating the remaining future', () => {
    const doc = moveCursor(branched(), 1); const before = structuredClone(doc.branches[0]); const next = tryCard(doc, before.cards[1], 'unused-new-id');
    expect(next.branches).toHaveLength(1); expect(next.branches[0].cards).toEqual(before.cards); expect(next.branches[0].cursor).toBe(2); expect(doc.branches[0]).toEqual(before);
  });
  it('forks a changed past card and retains the entire old branch and cursor', () => {
    const doc = moveCursor(branched(), 0); const original = structuredClone(doc.branches[0]); const state = activeLine(doc).states[0]; const alternative = state.hands[state.turn].find(c => c.id !== original.cards[0])!;
    const next = tryCard(doc, alternative.id, 'forked-branch'); expect(next.activeBranch).toBe('forked-branch'); expect(next.branches[0]).toEqual(original); expect(next.branches[1].cards).toEqual([alternative.id]); expect(doc.branches).toHaveLength(1);
  });
  it('enforces twelve branches for a changed past card while permitting unchanged replay', () => {
    const doc = moveCursor(branched(), 0); doc.branches = Array.from({ length: 12 }, (_, i) => ({ ...structuredClone(doc.branches[0]), id: i ? `saved-${i}` : 'original-branch' }));
    const state = activeLine(doc).states[0]; const different = state.hands[state.turn].find(c => c.id !== doc.branches[0].cards[0])!;
    expect(() => tryCard(doc, different.id, 'thirteenth')).toThrow('12'); expect(tryCard(doc, doc.branches[0].cards[0], 'unused').branches).toHaveLength(12);
  });
  it('undo with a later anchored note creates a truncated copy and keeps original note+branch valid', async () => {
    const { doc: original } = await passedOut(); let doc: AnalysisDocument = original;
    for (let i = 0; i < 3; i++) { const state = activeLine(doc).states.at(-1)!; doc = tryCard(doc, legalCards(state.hands[state.turn], state.currentTrick)[0].id, 'annotated-branch'); }
    await saveLibraryDocument(doc.libraryEntryId!, doc.libraryRevisionId!, doc); await addNote(doc, doc.activeBranch, 'play', 3); const before = structuredClone((await getEntry(doc.libraryEntryId!))!.notes);
    const next = await undoLibraryBranch(doc); expect(next.activeBranch).not.toBe(doc.activeBranch); expect(next.branches[0]).toEqual(doc.branches[0]); expect(next.branches[1].cards).toHaveLength(2);
    await saveLibraryDocument(next.libraryEntryId!, next.libraryRevisionId!, next); expect((await getEntry(doc.libraryEntryId!))!.notes).toEqual(before);
  });
  it('undo at the branch limit preserves original data and reports the limit', async () => {
    const { doc: base } = await passedOut(); const state = activeLine(base).states[0]; const doc = tryCard(base, state.hands[state.turn][0].id, 'annotated-branch'); doc.branches = Array.from({ length: 12 }, (_, i) => ({ ...structuredClone(doc.branches[0]), id: i ? `branch-${i}` : 'annotated-branch' }));
    await saveLibraryDocument(doc.libraryEntryId!, doc.libraryRevisionId!, doc); await addNote(doc, doc.activeBranch, 'play', 1); const snapshot = canonical(await getEntry(doc.libraryEntryId!));
    await expect(undoLibraryBranch(doc)).rejects.toThrow('12'); expect(canonical(await getEntry(doc.libraryEntryId!))).toBe(snapshot);
  });
  it('changing a passed-out contract with notes creates a new revision and preserves old notes+document', async () => {
    const { entry, doc } = await passedOut(); await addNote(doc, null, 'board', 0); const before = (await getEntry(entry.id))!;
    const next = await changeLibraryAnalysisContract(doc, 2, 'H', 'E'); const after = (await getEntry(entry.id))!;
    expect(next.libraryRevisionId).not.toBe(doc.libraryRevisionId); expect(after.revisions).toHaveLength(2); expect(after.documents[doc.libraryRevisionId!]).toEqual(before.documents[doc.libraryRevisionId!]); expect(after.notes).toEqual(before.notes);
    expect(after.revisions[0]).toEqual(before.revisions[0]); expect(after.revisions[1].kind).toBe('game'); expect(next.source).toEqual(doc.source); expect(next.analysisContract).toMatchObject({ level: 2, strain: 'H', declarer: 'E' }); expect(next.branches).toEqual([]); expect(after.currentRevisionId).toBe(next.libraryRevisionId);
  });
  it('changing a passed-out contract with branches alone also keeps the old scenario revision', async () => {
    const { doc: base } = await passedOut(); const state = activeLine(base).states[0]; const doc = tryCard(base, state.hands[state.turn][0].id, 'old-scenario-branch'); await saveLibraryDocument(doc.libraryEntryId!, doc.libraryRevisionId!, doc);
    const next = await changeLibraryAnalysisContract(doc, 3, 'S', 'N'); const entry = (await getEntry(doc.libraryEntryId!))!;
    expect(next.libraryRevisionId).not.toBe(doc.libraryRevisionId); expect(entry.documents[doc.libraryRevisionId!]).toEqual(doc); expect(next.branches).toEqual([]);
  });
  it('changes an unannotated passed-out scenario in the existing revision', async () => {
    const { doc } = await passedOut(); const next = await changeLibraryAnalysisContract(doc, 2, 'D', 'W'); const entry = (await getEntry(doc.libraryEntryId!))!;
    expect(next.libraryRevisionId).toBe(doc.libraryRevisionId); expect(entry.revisions).toHaveLength(1); expect(entry.documents[doc.libraryRevisionId!].analysisContract).toMatchObject({ level: 2, strain: 'D', declarer: 'W' });
  });
});
