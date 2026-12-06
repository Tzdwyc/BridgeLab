import { beforeEach, expect, it, vi } from 'vitest';
import { newGame } from '../src/core/game';
import { DEAL_LIBRARY_KEY, loadDealLibrary, saveDeal } from '../src/deal-editor/model';
import { ensureMigration, readLibrary, VAULT_KEY } from '../src/library/repository';
import { createBackup, previewBackup } from '../src/library/backup';
import { canonical } from '../src/library/validation';

class MemoryStorage {
  values = new Map<string, string>(); failKey: string | null = null;
  get length() { return this.values.size; } key(i: number) { return [...this.values.keys()][i] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { if (key === this.failKey) throw new Error('模拟空间不足'); this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
let storage: MemoryStorage;
beforeEach(() => { storage = new MemoryStorage(); vi.stubGlobal('localStorage', storage); vi.stubGlobal('indexedDB', undefined); });
const deal = (id: string, name = id) => { const game = newGame(1, 'upgrade-deal-hands'); return { id, name, hands: game.initialHands, dealer: game.dealer, vulnerability: game.vulnerability }; };

it('writes the new editor namespace, retains old 50 raw bytes, and syncs only new or changed snapshots', async () => {
  const oldKey = 'bridgelab.deal-editor.library.v3.6', oldRaw = JSON.stringify({ version: 1, deals: Array.from({ length: 50 }, (_, i) => deal(`old-${i}`)) });
  storage.setItem(oldKey, oldRaw); await ensureMigration(); const original = await readLibrary(); expect(original.entries).toHaveLength(50);
  expect(loadDealLibrary(storage)).toHaveLength(50); saveDeal(storage, deal('new-editor', '新编辑器牌例'));
  expect(DEAL_LIBRARY_KEY).toBe('bridgelab.deal-editor.library.v3.7'); expect(storage.getItem(oldKey)).toBe(oldRaw); expect(loadDealLibrary(storage)).toHaveLength(51);
  await ensureMigration(); const first = await readLibrary(); expect(first.entries).toHaveLength(51);
  for (const entry of original.entries) expect(first.entries.find(e => e.id === entry.id)).toEqual(entry);
  await ensureMigration(); expect(canonical(await readLibrary())).toBe(canonical(first));
  saveDeal(storage, deal('new-editor', '同编号修改后的牌例')); await ensureMigration();
  const changed = await readLibrary(); expect(changed.entries).toHaveLength(52); expect(changed.entries.some(e => e.title === '新编辑器牌例')).toBe(true); expect(changed.entries.some(e => e.title === '同编号修改后的牌例')).toBe(true);
  saveDeal(storage, deal('failed-save', '重试后进入主库')); storage.failKey = VAULT_KEY;
  await expect(ensureMigration()).rejects.toThrow('空间不足'); storage.failKey = null; await ensureMigration();
  expect((await readLibrary()).entries).toHaveLength(53); expect(storage.getItem(oldKey)).toBe(oldRaw);
});
it('retains invalid new editor raw evidence while importing the remaining valid row exactly once', async () => {
  await ensureMigration(); const raw = JSON.stringify({ version: 1, deals: [deal('valid-row', '合法内容保留'), { id: 'bad-row', name: '损坏内容' }] }); storage.setItem(DEAL_LIBRARY_KEY, raw);
  await ensureMigration(); const first = await readLibrary(); expect(first.entries).toHaveLength(1); expect(first.entries[0].title).toBe('合法内容保留');
  expect(storage.getItem(DEAL_LIBRARY_KEY)).toBe(raw); expect(first.migrationEvidence!.errors.some(error => error.key === `${DEAL_LIBRARY_KEY}[1]`)).toBe(true);
  const rejectedKey = [...storage.values.keys()].find(key => key.startsWith(`${DEAL_LIBRARY_KEY}.rejected.`))!;
  expect(JSON.parse(storage.getItem(rejectedKey)!).raw).toBe(raw);
  await ensureMigration(); expect(canonical(await readLibrary())).toBe(canonical(first)); expect(storage.getItem(DEAL_LIBRARY_KEY)).toBe(raw);
});
it('preflights v3.7 workspace, archive and editor payloads before any backup writes', async () => {
  await ensureMigration(); const before = canonical(await readLibrary()), backup = JSON.parse(await createBackup());
  for (const [key, raw] of [
    ['bridgelab.analysis.workspace.v3.7', '{}'],
    ['bridgelab.analysis.archive.v3.7', '[{}]'],
    ['bridgelab.deal-editor.library.v3.7', '{"version":1,"deals":[{}]}'],
  ]) {
    const file = structuredClone(backup); file.preservedRawKeys = []; file.storage[key] = raw;
    await expect(previewBackup(JSON.stringify(file))).rejects.toThrow(); expect(canonical(await readLibrary())).toBe(before); expect(storage.getItem(key)).toBeNull();
  }
});
