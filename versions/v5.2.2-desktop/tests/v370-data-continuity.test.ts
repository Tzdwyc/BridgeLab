import { beforeEach, expect, it, vi } from 'vitest';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
beforeEach(() => { vi.resetModules(); vi.stubGlobal('localStorage', new MemoryStorage()); });

it('refuses to create an empty fallback when an existing IndexedDB API fails to open', async () => {
  const requests: { onerror?: () => void; error: Error }[] = [];
  vi.stubGlobal('indexedDB', { open: vi.fn(() => { const request = { error: new Error('数据库临时故障') }; requests.push(request); queueMicrotask(() => (request as typeof requests[number]).onerror?.()); return request; }) });
  const repository = await import('../src/library/repository');
  await expect(repository.updateLibrary(state => { state.collections.push({ id: 'unsafe', name: '不能进入空白备用库' }); })).rejects.toThrow('未建立空白备用库');
  expect(localStorage.getItem(repository.VAULT_KEY)).toBeNull(); expect(requests).toHaveLength(1);
  // A retry really retries the primary open instead of reusing a permanently rejected promise.
  await expect(repository.readLibrary()).rejects.toThrow('未建立空白备用库'); expect(requests).toHaveLength(2);
  // A previously saved fallback stays authoritative even when the primary cannot be opened.
  localStorage.setItem(repository.VAULT_KEY, JSON.stringify({ ...repository.emptyLibrary(), collections: [{ id: 'saved', name: '已有备用库' }] }));
  expect((await repository.readLibrary()).collections[0].id).toBe('saved'); expect(requests).toHaveLength(2);
});
it('closes a late database success after an open request was already rejected as blocked', async () => {
  const close = vi.fn(), result = { close, onversionchange: null }, request: { onblocked?: () => void; onsuccess?: () => void; result: typeof result } = { result };
  vi.stubGlobal('indexedDB', { open: () => { queueMicrotask(() => request.onblocked?.()); return request; } });
  const repository = await import('../src/library/repository');
  await expect(repository.readLibrary()).rejects.toThrow('未建立空白备用库');
  request.onsuccess?.(); expect(close).toHaveBeenCalledTimes(1); expect(result.onversionchange).toBeNull(); expect(localStorage.getItem(repository.VAULT_KEY)).toBeNull();
  // The closed late result must not mark this page as having an established primary.
  vi.stubGlobal('indexedDB', undefined); await repository.updateLibrary(state => { state.collections.push({ id: 'first', name: '首次备用库' }); });
  expect((await repository.readLibrary()).collections[0].id).toBe('first');
});
