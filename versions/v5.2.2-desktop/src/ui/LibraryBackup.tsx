import { useEffect, useRef, useState } from 'react';
import { nativeFiles } from '../platform/files';
import { backupFilename, createBackup, entryFilename, exportEntry, importEntry, previewBackup, previewEntry, restoreBackup } from '../library/backup';
import styles from './LibraryPage.module.css';
export async function saveLibraryFile(filename: string, contents: string): Promise<boolean> {
  const native = nativeFiles(); if (native) return native.saveFile(filename, contents);
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); return true;
}
export async function shareLibraryEntry(id: string, title: string): Promise<boolean> { return saveLibraryFile(entryFilename({ title }), await exportEntry(id)); }
export default function LibraryBackup({ onCommitted }: { onCommitted: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<'backup' | 'entry'>('backup');
  const [applyImportedState, setApplyImportedState] = useState(true);
  const [pending, setPending] = useState<{ text: string; name: string; kind: 'backup' | 'entry'; summary: Awaited<ReturnType<typeof previewBackup>> } | null>(null);
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(''); const [failed, setFailed] = useState(false);
  useEffect(() => { if (!message || failed) return; const timer = window.setTimeout(() => setMessage(''), 3500); return () => window.clearTimeout(timer); }, [message, failed]);
  const fail = (error: unknown) => { setFailed(true); setMessage(error instanceof Error ? error.message : '文件处理失败，请重试'); };
  const preview = async (name: string, text: string, type: 'backup' | 'entry') => { setBusy(true); setMessage(''); try { const summary = await (type === 'backup' ? previewBackup(text) : previewEntry(text)); setPending({ name, text, kind: type, summary }); } catch (error) { fail(error); } finally { setBusy(false); } };
  const open = async (type: 'backup' | 'entry') => { setKind(type); setPending(null); setMessage(''); const native = nativeFiles(); if (!native) { file.current?.click(); return; } try { const selected = await native.openFile(); if (selected) await preview(selected.name, selected.text, type); } catch (error) { fail(error); } };
  const backup = async () => { setBusy(true); setMessage(''); try { const success = await saveLibraryFile(backupFilename(), await createBackup()); if (success) { setFailed(false); setMessage('备份文件已导出'); } } catch (error) { fail(error); } finally { setBusy(false); } };
  const commit = async () => { if (!pending) return; setBusy(true); try { if (pending.kind === 'backup') {
    if (applyImportedState) {
      const saved = await saveLibraryFile(`BridgeLab-恢复前完整备份-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, await createBackup());
      if (!saved) { setFailed(false); setMessage('已取消，现有资料未改。'); return; }
    }
    await restoreBackup(pending.text, { applyImportedState }); location.reload();
  } else { const result = await importEntry(pending.text); setPending(null); setFailed(false); setMessage(`牌例已导入${result.conflicts ? '，同名或冲突内容已保留为副本' : ''}`); onCommitted(); } } catch (error) { fail(error); } finally { setBusy(false); } };
  return <section className={styles.backup} data-testid="library-backup"><h2>备份与分享</h2><p>完整备份包含个人牌例、笔记、分析分支、比赛记录及设置。单副牌例可在牌例卡片中导出分享。</p><div className={styles.actions}><button disabled={busy} onClick={() => void backup()} data-testid="library-export-backup">导出完整备份</button><button disabled={busy} onClick={() => void open('backup')} data-testid="library-open-backup">恢复完整备份</button><button disabled={busy} onClick={() => void open('entry')} data-testid="library-open-entry">导入分享牌例</button></div><input ref={file} type="file" accept=".json,application/json" hidden onChange={event => { const selected = event.target.files?.[0]; if (selected) void selected.text().then(text => preview(selected.name, text, kind)).catch(fail); event.target.value = ''; }} />{pending && <section className={styles.preview} data-testid="library-import-preview"><h3>{pending.kind === 'backup' ? '备份恢复预览' : '牌例导入预览'}</h3><p>{pending.name}</p><div className={styles.summary}><span>牌例 {pending.summary.entries}</span><span>比赛 {pending.summary.matches}</span><span>集合 {pending.summary.collections}</span><span>分析 {pending.summary.documents}</span><span>笔记 {pending.summary.notes}</span><span>设置 {pending.summary.settings}</span></div><p>牌例资料合并保存，冲突内容另存副本。</p>{pending.kind === 'backup' && <><label className={styles.restoreChoice}><input type="checkbox" checked={applyImportedState} disabled={busy} onChange={event => setApplyImportedState(event.target.checked)} data-testid="library-apply-imported-state" />应用备份中的设置和当前牌局</label><p>{applyImportedState ? '确认后先保存一份恢复前完整备份；取消保存则不恢复。随后载入备份中的设置与当前牌局。' : '保持当前设置和正在进行的牌局；导入的不同状态另存保留。'}</p></>}<div className={styles.actions}><button className={styles.primary} disabled={busy} onClick={() => void commit()} data-testid="library-confirm-import">{busy ? '导入中…' : pending.kind === 'backup' ? '确认恢复' : '确认导入'}</button><button disabled={busy} onClick={() => setPending(null)}>取消</button></div></section>}{message && <p role={failed ? 'alert' : 'status'} className={failed ? styles.error : styles.notice}>{message}</p>}</section>;
}
