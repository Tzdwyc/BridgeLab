import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyCall, applyClaim, newGame, toRecord } from '../src/core/game';
import { PASS } from '../src/core/types';
import { activeLine, makeAnalysisContract, openDocument, tryCard } from '../src/analysis/model';
import { decodeDocument } from '../src/analysis/persistence';
import { persistImportedAnalysis } from '../src/analysis/navigation';
import { manualToDocument } from '../src/library/manual';
import type { ManualRecord } from '../src/library/types';
import { captureGame, getEntry, readLibrary, saveLibraryDocument } from '../src/library/repository';
import { canonical } from '../src/library/validation';

function storage() {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, key: (index: number) => [...data.keys()][index] ?? null, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); }, clear: () => data.clear() };
}
function manual(): ManualRecord { return { hands: structuredClone(newGame(1, 'v370-import-manual').initialHands), dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: makeAnalysisContract(1, 'NT', 'S'), auction: [], plays: [] }; }
function claimed(seed = 'v370-import-game') { let game = newGame(1, seed); game = applyCall(game, game.turn, { kind: 'bid', level: 1, strain: 'NT' }); for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS); return applyClaim(game, game.turn, 0); }

beforeEach(() => { vi.stubGlobal('localStorage', storage()); vi.stubGlobal('indexedDB', undefined); });
afterEach(() => vi.unstubAllGlobals());

describe('portable standalone analysis imports', () => {
  it('creates a local manual source and preserves branch/cursor/description while rewiring canonical source IDs', async () => {
    const foreign = manualToDocument(manual(), 'foreign-entry', 'foreign-revision', '跨机手工分析');
    const state = activeLine(foreign).states[0]; const imported = tryCard(foreign, state.hands[state.turn][0].id, 'foreign-branch'); imported.branches[0].name = '首攻比较'; imported.branches[0].description = '保留这段说明';
    const snapshot = structuredClone(imported); const linked = await persistImportedAnalysis(imported);
    expect(imported).toEqual(snapshot); expect(linked.libraryEntryId).not.toBe(imported.libraryEntryId); expect(linked.libraryRevisionId).not.toBe(imported.libraryRevisionId);
    expect(linked.source.seed).toBe(`manual-${linked.libraryEntryId}-${linked.libraryRevisionId}`.slice(0, 200));
    expect(linked.branches).toEqual(imported.branches); expect(linked.activeBranch).toBe(imported.activeBranch); expect(linked.cursor).toBe(imported.cursor); expect(linked.name).toBe(imported.name); expect(linked.manualContext?.manual).toEqual(imported.manualContext?.manual);
    expect(decodeDocument(JSON.stringify(linked))).toEqual(linked); expect((await getEntry(linked.libraryEntryId!))?.documents[linked.libraryRevisionId!]).toEqual(linked);
  });
  it('imports game analyses with foreign IDs and keeps a conflicting local source unchanged', async () => {
    const local = await captureGame(claimed('local-source'));
    const localDoc = { ...openDocument(claimed('local-source')), libraryEntryId: local.id, libraryRevisionId: local.currentRevisionId }; await saveLibraryDocument(local.id, local.currentRevisionId, localDoc);
    const before = canonical(await getEntry(local.id));
    const incoming = { ...openDocument(claimed('foreign-source'), '不同来源'), libraryEntryId: local.id, libraryRevisionId: local.currentRevisionId };
    const linked = await persistImportedAnalysis(incoming);
    expect(linked.libraryEntryId).not.toBe(local.id); expect(linked.source).toEqual(toRecord(claimed('foreign-source'))); expect(canonical(await getEntry(local.id))).toBe(before); expect((await readLibrary()).entries).toHaveLength(2);
  });
  it('preserves an existing local branch history when importing a different analysis of the same source', async () => {
    const local = await captureGame(claimed()); const existing = { ...openDocument(claimed()), libraryEntryId: local.id, libraryRevisionId: local.currentRevisionId }; await saveLibraryDocument(local.id, local.currentRevisionId, existing);
    const state = activeLine(existing).states[0]; const incoming = tryCard(existing, state.hands[state.turn][0].id, 'imported-branch');
    const linked = await persistImportedAnalysis(incoming);
    expect(linked.libraryEntryId).not.toBe(local.id); expect((await getEntry(local.id))?.documents[local.currentRevisionId]).toEqual(existing); expect(linked.branches).toEqual(incoming.branches);
  });
  it('reuses an identical local analysis without duplicating or rewriting source history', async () => {
    const doc = await persistImportedAnalysis(openDocument(claimed())); const count = (await readLibrary()).entries.length;
    expect(await persistImportedAnalysis(doc)).toEqual(doc); expect((await readLibrary()).entries).toHaveLength(count);
  });
  it('rejects forged manual source actions before creating any entry', async () => {
    const doc = manualToDocument(manual(), 'foreign-entry', 'foreign-revision', '伪造动作'); doc.source.actions.push({ kind: 'call', seat: 'N', call: PASS });
    await expect(persistImportedAnalysis(doc)).rejects.toThrow('原始记录不一致'); expect((await readLibrary()).entries).toEqual([]);
  });
});
