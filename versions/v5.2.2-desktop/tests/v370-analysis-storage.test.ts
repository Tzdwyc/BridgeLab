import { describe, expect, it } from 'vitest';
import { applyCall, applyClaim, newGame } from '../src/core/game';
import { PASS } from '../src/core/types';
import { makeAnalysisContract, openDocument } from '../src/analysis/model';
import { ARCHIVE_KEY, WORKSPACE_KEY, findSavedDocument, loadDocument, saveDocument } from '../src/analysis/persistence';
import { manualToDocument } from '../src/library/manual';

const workspace6 = 'bridgelab.analysis.workspace.v3.6', workspace5 = 'bridgelab.analysis.workspace.v3.5';
const archive6 = 'bridgelab.analysis.archive.v3.6', archive5 = 'bridgelab.analysis.archive.v3.5';
function memoryStorage() { const values = new Map<string, string>(); const writes: string[] = []; return { values, writes, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { writes.push(key); values.set(key, value); } }; }
function oldDocument(seed: string) { let game = newGame(1, seed); game = applyCall(game, game.turn, { kind: 'bid', level: 1, strain: 'NT' }); for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS); return openDocument(applyClaim(game, game.turn, 0), seed); }

describe('v3.7 analysis storage leaves prior-version bytes intact', () => {
  it('writes current manual analysis only to v3.7 and reloads it while all old raw bytes remain unchanged', () => {
    const storage = memoryStorage(); const old6 = oldDocument('old6'), old5 = oldDocument('old5');
    const originals = new Map([[workspace6, ` \n${JSON.stringify(old6, null, 2)}\n`], [workspace5, `\r\n${JSON.stringify(old5)}\r\n`], [archive6, ` \n${JSON.stringify([old6], null, 3)}\n`], [archive5, `${JSON.stringify([old5])}\r\n`]]);
    for (const [key, raw] of originals) storage.values.set(key, raw);
    const game = newGame(1, 'current-manual'); const manual = manualToDocument({ hands: game.initialHands, dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: makeAnalysisContract(2, 'H', 'S'), auction: [], plays: [] }, 'local-entry', 'local-revision', '当前手工牌例');
    saveDocument(storage, manual);
    expect(WORKSPACE_KEY).toBe('bridgelab.analysis.workspace.v3.7'); expect(ARCHIVE_KEY).toBe('bridgelab.analysis.archive.v3.7'); expect(storage.writes).toEqual([WORKSPACE_KEY, ARCHIVE_KEY]);
    for (const [key, raw] of originals) expect(storage.values.get(key)).toBe(raw);
    expect(loadDocument(storage)).toEqual({ document: manual, notice: null }); expect(findSavedDocument(storage, manual.source)).toEqual(manual);
  });
  it('loads v3.6 before v3.5 when the v3.7 workspace does not exist, without rewriting either old key', () => {
    const storage = memoryStorage(); const old6 = oldDocument('fallback6'), old5 = oldDocument('fallback5'); storage.values.set(workspace6, JSON.stringify(old6)); storage.values.set(workspace5, JSON.stringify(old5));
    expect(loadDocument(storage).document).toEqual(old6); storage.values.delete(workspace6); expect(loadDocument(storage).document).toEqual(old5); expect(storage.writes).toEqual([]);
  });
  it('searches both prior archives even when a current archive exists and leaves all raw archives unchanged', () => {
    const storage = memoryStorage(); const current = oldDocument('current'), old6 = oldDocument('archive6'), old5 = oldDocument('archive5');
    const originals = new Map([[ARCHIVE_KEY, JSON.stringify([current])], [archive6, `\n${JSON.stringify([old6], null, 2)}\n`], [archive5, ` ${JSON.stringify([old5])} `]]);
    for (const [key, raw] of originals) storage.values.set(key, raw);
    expect(findSavedDocument(storage, old6.source)).toEqual(old6); expect(findSavedDocument(storage, old5.source)).toEqual(old5); expect(findSavedDocument(storage, current.source)).toEqual(current);
    expect(storage.writes).toEqual([]); for (const [key, raw] of originals) expect(storage.values.get(key)).toBe(raw);
  });
});
