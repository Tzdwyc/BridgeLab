import { useEffect, useState } from 'react';
import type { GameState } from '../core/types';
import { toRecord } from '../core/game';
import { captureGame, findGameEntry, readLibrary, updateLibrary } from '../library/repository';
import { canonical } from '../library/validation';
import styles from './LibraryPage.module.css';
export function CollectButton({ game, sourceKey, sourceLabel, biddingExplanations }: { game: GameState; sourceKey?: string; sourceLabel?: string; biddingExplanations?: string[] }) {
  const [saved, setSaved] = useState(false); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState('');
  useEffect(() => { let active = true; setSaved(false); const record = toRecord(game); const lookup = sourceKey ? readLibrary().then(state => state.entries.find(entry => entry.sourceKey === sourceKey && entry.revisions.some(revision => revision.kind === 'game' && canonical(revision.record) === canonical(record)))) : findGameEntry(record); void lookup.then(entry => { if (active) setSaved(Boolean(entry?.favorite)); }).catch(() => undefined); return () => { active = false; }; }, [game, sourceKey]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 4000); return () => window.clearTimeout(timer); }, [notice]);
  const collect = async () => { setBusy(true); try { const entry = await captureGame(game, { sourceKey, sourceLabel, biddingExplanations }); await updateLibrary(state => { const current = state.entries.find(item => item.id === entry.id); if (current) { current.favorite = true; current.updatedAt = new Date().toISOString(); } }); setSaved(true); setNotice('已保存到个人牌例库'); } catch (error) { setNotice(error instanceof Error ? error.message : '收藏失败，请重试'); } finally { setBusy(false); } };
  return <span><button className={styles.collect} data-testid="collect-game" disabled={busy || saved} onClick={() => void collect()}>{busy ? '收藏中…' : saved ? '★ 已收藏' : '☆ 收藏牌例'}</button>{notice && <span className={styles.collectStatus} role="status">{notice}</span>}</span>;
}
