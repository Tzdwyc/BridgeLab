import { beforeEach, expect, it, vi } from 'vitest';
import { applyCall, newGame, toRecord } from '../src/core/game';
import { PASS } from '../src/core/types';
import { openDocument, tryCard } from '../src/analysis/model';
import { saveDeal, DEAL_LIBRARY_KEY } from '../src/deal-editor/model';
import { captureGame, emptyLibrary, ensureMigration, getEntry, makeGameEntry, readLibrary, saveEntry, saveLibraryDocument, updateLibrary, VAULT_KEY } from '../src/library/repository';
import { createBackup, exportEntry, importEntry, previewBackup, restoreBackup, ensureRecovery } from '../src/library/backup';
import { canonical, fingerprint } from '../src/library/validation';
import { inspectManual, manualToDocument } from '../src/library/manual';
import { decodeDocument } from '../src/analysis/persistence';
import type { ManualRecord } from '../src/library/types';
import { createMatch } from '../src/match/engine';
import { emptySession, encodeSession, STORAGE_KEY } from '../src/persistence/session';

class MemoryStorage {
  values = new Map<string, string>(); failKey: string | null = null;
  get length() { return this.values.size; } key(i: number) { return [...this.values.keys()][i] ?? null; }
  getItem(k: string) { return this.values.get(k) ?? null; }
  setItem(k: string, v: string) { if (k === this.failKey) throw new Error('模拟存储空间不足'); this.values.set(k, String(v)); }
  removeItem(k: string) { this.values.delete(k); }
}
let storage: MemoryStorage;
const passed = (seed = 'vault-test') => { let game = newGame(1, seed); for (let i = 0; i < 4; i++) game = applyCall(game, game.turn, PASS); return game; };
beforeEach(() => { storage = new MemoryStorage(); vi.stubGlobal('localStorage', storage); vi.stubGlobal('indexedDB', undefined); });

it('serializes concurrent edits and retains more than 50 custom deals', async () => {
  await Promise.all(Array.from({ length: 35 }, (_, i) => updateLibrary(state => { state.collections.push({ id: `c${i}`, name: `牌集${i}` }); })));
  expect((await readLibrary()).collections).toHaveLength(35);
  const game = newGame(1, 'hands'); for (let i = 0; i < 65; i++) saveDeal(storage, { id: `deal${i}`, name: `牌例${i}`, hands: game.initialHands, dealer: game.dealer, vulnerability: game.vulnerability });
  expect(JSON.parse(storage.getItem(DEAL_LIBRARY_KEY)!).deals).toHaveLength(65);
});
it('keeps same game in distinct matches, freezes source revisions, and snapshots analyses', async () => {
  const game = passed(), a = await captureGame(game, { sourceKey: 'match:a:board:1:main' }), b = await captureGame(game, { sourceKey: 'match:b:board:1:main' });
  expect(a.id).not.toBe(b.id); expect((await captureGame(game, { sourceKey: a.sourceKey })).id).toBe(a.id);
  const document = openDocument(game); await saveLibraryDocument(a.id, a.currentRevisionId, document); document.name = '外部改写';
  expect((await getEntry(a.id))!.documents[a.currentRevisionId].name).not.toBe('外部改写');
  a.revisions[0].createdAt = '2020-01-01T00:00:00Z'; await expect(saveEntry(a)).rejects.toThrow('来源版本不能改写');
});
it('migrates every remaining archive and preserves malformed original evidence', async () => {
  const docs = Array.from({ length: 17 }, (_, i) => openDocument(passed(`old-${i}`), `旧档${i}`));
  storage.setItem('bridgelab.analysis.archive.v3.6', JSON.stringify(docs)); storage.setItem('bridgelab.analysis.workspace.v3.5', '{broken');
  await ensureMigration(); expect((await readLibrary()).entries).toHaveLength(17);
  expect(storage.getItem('bridgelab.analysis.workspace.v3.5')).toBe('{broken'); expect(storage.getItem('bridgelab.personal-library.v3.7.migration-report')).toContain('workspace.v3.5');
  await ensureMigration(); expect((await readLibrary()).entries).toHaveLength(17);
});
it('backs up full data and restores exactly on a fresh store including current session and progress', async () => {
  await ensureMigration(); const game = passed(), entry = await captureGame(game), doc = openDocument(game);
  const branched = tryCard(doc, game.initialHands[doc.analysisContract!.leader][0].id, 'branch-persistent'); await saveLibraryDocument(entry.id, entry.currentRevisionId, branched);
  await updateLibrary(s => { s.matches.push(createMatch('backup-match', { mode: 'total' }, { biddingSystem: 'sayc', playStrength: 'challenge' })); s.entries[0].notes.push({ id: 'position-note', revisionId: entry.currentRevisionId, branchId: 'branch-persistent', stage: 'play', index: 1, text: '分支中的位置笔记', createdAt: entry.createdAt, updatedAt: entry.updatedAt }); });
  const sessionRaw = encodeSession({ ...emptySession(), game: newGame(1, 'current-session') }); storage.setItem(STORAGE_KEY, sessionRaw);
  storage.setItem('bridgelab.custom.setting', 'personal'); storage.setItem('bridgelab.tutorial.v1', JSON.stringify({ version: 1, lessonId: null, step: 0, exercise: 0, answers: {}, completed: [], playActions: {} }));
  const backup = await createBackup(), state = await readLibrary(); storage.values.clear();
  await restoreBackup(backup); expect(canonical(await readLibrary())).toBe(canonical(state)); expect(storage.getItem(STORAGE_KEY)).toBe(sessionRaw); expect(storage.getItem('bridgelab.custom.setting')).toBe('personal'); expect(storage.getItem('bridgelab.tutorial.v1')).not.toBeNull();
  const count = (await readLibrary()).entries.length; await restoreBackup(backup); expect((await readLibrary()).entries).toHaveLength(count);
});
it('preserves conflicting entries and collections with remapped links and repeated imports are idempotent', async () => {
  await ensureMigration(); const entry = await captureGame(passed());
  await updateLibrary(s => { s.collections.push({ id: 'set', name: '原牌集' }); const e = s.entries[0]; e.collectionIds = ['set']; e.documents[e.currentRevisionId] = { ...openDocument(passed()), libraryEntryId: e.id, libraryRevisionId: e.currentRevisionId }; });
  const file = JSON.parse(await exportEntry(entry.id)); file.library.collections[0].name = '外来牌集'; file.library.entries[0].title = '外来牌例';
  await importEntry(JSON.stringify(file)); let state = await readLibrary(); expect(state.entries).toHaveLength(2); const imported = state.entries.find(e => e.title === '外来牌例')!;
  expect(imported.id).not.toBe(entry.id); expect(imported.documents[imported.currentRevisionId].libraryEntryId).toBe(imported.id); expect(imported.collectionIds[0]).not.toBe('set');
  await importEntry(JSON.stringify(file)); state = await readLibrary(); expect(state.entries).toHaveLength(2); expect(state.collections).toHaveLength(2);
});
it('rejects broken note references and invalid active-session payloads before writing', async () => {
  await ensureMigration(); const entry = await captureGame(passed()); const file = JSON.parse(await createBackup()), before = storage.getItem(VAULT_KEY);
  file.library.entries[0].notes.push({ id: 'note', revisionId: entry.currentRevisionId, branchId: 'missing', stage: 'play', index: 0, text: '笔记', createdAt: entry.createdAt, updatedAt: entry.updatedAt });
  await expect(restoreBackup(JSON.stringify(file))).rejects.toThrow('分支'); expect(storage.getItem(VAULT_KEY)).toBe(before);
  file.library.entries[0].notes = []; file.storage['bridgelab.session.v3.6'] = '{}'; await expect(previewBackup(JSON.stringify(file))).rejects.toThrow(); expect(storage.getItem(VAULT_KEY)).toBe(before);
});
it('rolls back failed restores and recovers interrupted staging without touching the old vault', async () => {
  await ensureMigration(); await captureGame(passed()); const before = await readLibrary(), raw = JSON.parse(await createBackup()); raw.storage['bridgelab.test.first'] = 'staged'; raw.storage['bridgelab.test.failure'] = 'new'; storage.failKey = 'bridgelab.test.failure';
  await expect(restoreBackup(JSON.stringify(raw))).rejects.toThrow(); expect(canonical(await readLibrary())).toBe(canonical(before)); expect(storage.getItem('bridgelab.test.first')).toBeNull(); expect(storage.getItem('bridgelab.test.failure')).toBeNull();
  storage.failKey = null; storage.setItem('bridgelab.test.partial', 'staged'); storage.setItem(`${VAULT_KEY}.restore-journal`, JSON.stringify({ version: 1, before, afterFingerprint: fingerprint({ ...before, entries: [] }), beforeStorage: { 'bridgelab.test.partial': null }, afterStorage: { 'bridgelab.test.partial': 'staged' } }));
  await ensureRecovery(); expect(storage.getItem('bridgelab.test.partial')).toBeNull(); expect(canonical(await readLibrary())).toBe(canonical(before));
});
it('preserves structurally valid drafts with contradictory auction and keeps them unavailable for review', async () => {
  await ensureMigration(); const entry = await captureGame(passed()), manual: ManualRecord = { hands: newGame(1, 'draft').initialHands, dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: null, auction: [{ seat: 'E', call: PASS }], plays: [] };
  expect(inspectManual(manual).canReview).toBe(false); expect(inspectManual(manual).issues.length).toBeGreaterThan(0);
  const revision = { id: 'draft-revision', createdAt: entry.createdAt, kind: 'manual' as const, manual };
  await updateLibrary(state => { const target = state.entries[0]; target.revisions.push(revision); target.currentRevisionId = revision.id; });
  const file = await exportEntry(entry.id); await expect(previewBackup(file)).resolves.toMatchObject({ entries: 1 });
  await expect(updateLibrary(state => { state.entries[0].revisions[0].createdAt = '2020-01-01T00:00:00Z'; })).rejects.toThrow('来源版本不能改写');
});
it('remaps an actual manual analysis conflict with its branch and note, and repeated imports stay identical', async () => {
  await ensureMigration(); const entry = await captureGame(passed('manual-conflict-base'));
  const manual: ManualRecord = { hands: newGame(1, 'manual-conflict-hands').initialHands, dealer: 'N', vulnerability: 'None', biddingSystem: null, contract: { level: 3, strain: 'NT', doubled: 0, declarer: 'S', dummy: 'N', leader: 'W' }, contractOrigin: 'recorded', auction: [], plays: [] };
  const revisionId = 'manual-analysis-revision', document = manualToDocument(manual, entry.id, revisionId, '外部原定约');
  const branched = tryCard(document, manual.hands.W[0].id, 'manual-analysis-branch');
  await updateLibrary(state => {
    const target = state.entries[0]; target.revisions.push({ id: revisionId, createdAt: entry.createdAt, kind: 'manual', manual }); target.currentRevisionId = revisionId; target.documents[revisionId] = branched;
    target.notes.push({ id: 'manual-analysis-note', revisionId, branchId: 'manual-analysis-branch', stage: 'play', index: 1, text: '实际手工牌谱分支笔记', createdAt: entry.createdAt, updatedAt: entry.createdAt });
  });
  const original = await getEntry(entry.id), file = JSON.parse(await exportEntry(entry.id)); file.library.entries[0].title = '同编号外来手工分析';
  await importEntry(JSON.stringify(file)); const first = await readLibrary(), imported = first.entries.find(e => e.title === '同编号外来手工分析')!;
  expect(first.entries).toHaveLength(2); expect(imported.id).not.toBe(entry.id); expect(await getEntry(entry.id)).toEqual(original);
  const importedDocument = imported.documents[revisionId]; expect(importedDocument.libraryEntryId).toBe(imported.id); expect(importedDocument.libraryRevisionId).toBe(revisionId);
  expect(importedDocument.source.seed).not.toBe(branched.source.seed); expect(decodeDocument(JSON.stringify(importedDocument))).toEqual(importedDocument);
  expect(importedDocument.manualContext!.manual).toEqual(manual); expect(importedDocument.branches).toEqual(branched.branches); expect(imported.notes[0]).toMatchObject({ revisionId, branchId: 'manual-analysis-branch', text: '实际手工牌谱分支笔记' });
  await importEntry(JSON.stringify(file)); expect(canonical(await readLibrary())).toBe(canonical(first));
});
it('resolves a resumed match parent collision before its child regardless of order and repeated restore adds nothing', async () => {
  await ensureMigration(); const config = { biddingSystem: 'sayc' as const, playStrength: 'challenge' as const };
  const localParent = createMatch('resume-parent', { mode: 'total', seed: 'local-parent-content' }, config);
  await updateLibrary(state => { state.matches.push(localParent); });
  const foreignParent = createMatch('resume-parent', { mode: 'total', seed: 'foreign-parent-content' }, config);
  const foreignChild = { ...createMatch('resume-child', { mode: 'total', seed: 'foreign-child-content' }, config), resumedFrom: foreignParent.id };
  const parentEntry = makeGameEntry(foreignParent.boards[0].main, { title: '外来父比赛牌例', sourceKey: 'match:resume-parent:board:1:main' });
  const childEntry = makeGameEntry(foreignChild.boards[0].main, { title: '外来续局牌例', sourceKey: 'match:resume-child:board:1:main' });
  const raw = JSON.stringify({ format: 'bridgelab.personal-backup', version: 1, createdAt: new Date().toISOString(), library: { ...emptyLibrary(), migrated: true, matches: [foreignChild, foreignParent], entries: [childEntry, parentEntry] }, storage: {} });
  await restoreBackup(raw); const first = await readLibrary(), importedParent = first.matches.find(match => match.seed === 'foreign-parent-content')!, importedChild = first.matches.find(match => match.seed === 'foreign-child-content')!;
  expect(first.matches).toHaveLength(3); expect(first.matches.find(match => match.id === localParent.id)).toEqual(localParent);
  expect(importedParent.id).not.toBe(localParent.id); expect(importedChild.id).toBe(foreignChild.id); expect(importedChild.resumedFrom).toBe(importedParent.id);
  expect(first.entries.find(e => e.title === parentEntry.title)!.sourceKey).toBe(`match:${importedParent.id}:board:1:main`);
  expect(first.entries.find(e => e.title === childEntry.title)!.sourceKey).toBe(`match:${importedChild.id}:board:1:main`);
  await restoreBackup(raw); expect(canonical(await readLibrary())).toBe(canonical(first));
});
