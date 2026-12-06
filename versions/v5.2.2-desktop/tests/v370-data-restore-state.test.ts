import { beforeEach, expect, it, vi } from 'vitest';
import { newGame } from '../src/core/game';
import { emptySession, encodeSession, STORAGE_KEY } from '../src/persistence/session';
import { ensureMigration, readLibrary, VAULT_KEY } from '../src/library/repository';
import { createBackup, ensureRecovery, restoreBackup } from '../src/library/backup';
import { canonical, fingerprint } from '../src/library/validation';

class MemoryStorage {
  values = new Map<string, string>(); failOnceKey: string | null = null;
  get length() { return this.values.size; } key(i: number) { return [...this.values.keys()][i] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { if (key === this.failOnceKey) { this.failOnceKey = null; throw new Error('模拟中途写入失败'); } this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
let storage: MemoryStorage;
const APPEARANCE = 'bridgelab.ui.appearance.v3.1';
const appearance = (large: boolean) => JSON.stringify({ size: large ? 'large' : 'standard', cards: large ? 'four-color' : 'two-color', motion: !large });
const session = (seed: string) => encodeSession({ ...emptySession(), game: newGame(1, seed) });
const alias = (key: string, value: string) => `bridgelab.restore-conflict.${fingerprint({ key, value })}`;
beforeEach(() => { storage = new MemoryStorage(); vi.stubGlobal('localStorage', storage); vi.stubGlobal('indexedDB', undefined); });

it('activates imported non-default appearance and current session while preserving previous raw values', async () => {
  await ensureMigration(); const oldAppearance = appearance(false), oldSession = session('old-current'), importedAppearance = appearance(true), importedSession = session('imported-current');
  storage.setItem(APPEARANCE, oldAppearance); storage.setItem(STORAGE_KEY, oldSession);
  const file = JSON.parse(await createBackup()); file.storage = { [APPEARANCE]: importedAppearance, [STORAGE_KEY]: importedSession }; file.preservedRawKeys = [];
  await restoreBackup(JSON.stringify(file), { applyImportedState: true });
  expect(storage.getItem(APPEARANCE)).toBe(importedAppearance); expect(storage.getItem(STORAGE_KEY)).toBe(importedSession);
  expect(JSON.parse(storage.getItem(alias(APPEARANCE, oldAppearance))!)).toEqual({ originalKey: APPEARANCE, value: oldAppearance });
  expect(JSON.parse(storage.getItem(alias(STORAGE_KEY, oldSession))!)).toEqual({ originalKey: STORAGE_KEY, value: oldSession });
  const state = canonical(await readLibrary()), values = canonical(Object.fromEntries(storage.values));
  await restoreBackup(JSON.stringify(file), { applyImportedState: true }); expect(canonical(await readLibrary())).toBe(state); expect(canonical(Object.fromEntries(storage.values))).toBe(values);
});
it('rolls back a partial active-settings write and startup continues rollback even when vault snapshots match', async () => {
  await ensureMigration(); const oldAppearance = appearance(false), oldSession = session('rollback-old'), importedAppearance = appearance(true), importedSession = session('rollback-new');
  storage.setItem(APPEARANCE, oldAppearance); storage.setItem(STORAGE_KEY, oldSession);
  const file = JSON.parse(await createBackup()); file.storage = { [APPEARANCE]: importedAppearance, [STORAGE_KEY]: importedSession }; file.preservedRawKeys = [];
  const before = await readLibrary(), beforeStorage = canonical(Object.fromEntries(storage.values)); storage.failOnceKey = STORAGE_KEY;
  await expect(restoreBackup(JSON.stringify(file), { applyImportedState: true })).rejects.toThrow('中途写入失败');
  expect(canonical(Object.fromEntries(storage.values))).toBe(beforeStorage); expect(canonical(await readLibrary())).toBe(canonical(before));
  // Crash during rollback: same before/after vault cannot be mistaken for a committed settings-only restore.
  storage.setItem(APPEARANCE, importedAppearance);
  storage.setItem(`${VAULT_KEY}.restore-journal`, JSON.stringify({ version: 1, phase: 'rollback', before, afterFingerprint: fingerprint(before), beforeStorage: { [APPEARANCE]: oldAppearance }, afterStorage: { [APPEARANCE]: importedAppearance } }));
  await ensureRecovery(); expect(storage.getItem(APPEARANCE)).toBe(oldAppearance); expect(storage.getItem(`${VAULT_KEY}.restore-journal`)).toBeNull();
});
it('quarantines preserved malformed inputs even when applying imported settings is explicitly enabled', async () => {
  await ensureMigration(); const oldSession = session('keep-valid-session'); storage.setItem(STORAGE_KEY, oldSession);
  const file = JSON.parse(await createBackup()), badSession = '{broken-session', missingWorkspace = 'bridgelab.analysis.workspace.v3.7', badWorkspace = '{broken-workspace';
  file.storage = { [STORAGE_KEY]: badSession, [missingWorkspace]: badWorkspace }; file.preservedRawKeys = [STORAGE_KEY, missingWorkspace];
  await restoreBackup(JSON.stringify(file), { applyImportedState: true });
  expect(storage.getItem(STORAGE_KEY)).toBe(oldSession); expect(storage.getItem(missingWorkspace)).toBeNull();
  for (const [key, value] of [[STORAGE_KEY, badSession], [missingWorkspace, badWorkspace]]) expect(JSON.parse(storage.getItem(alias(key, value))!)).toEqual({ originalKey: key, value, preservedRaw: true });
});
