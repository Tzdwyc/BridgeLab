import { useMemo, useState } from 'react';
import { deck } from '../core/deal';
import { auctionStatus, legalCalls } from '../core/auction';
import { legalCards } from '../core/play';
import { SEATS, SUITS, STRAINS, nextSeat, partnerOf, type Seat, type Suit, type Contract, type Vulnerability } from '../core/types';
import { SYSTEMS, type BiddingSystem } from '../ai/systems';
import type { LibraryEntry, ManualRecord } from '../library/types';
import { newId, updateLibrary } from '../library/repository';
import { inspectManual } from '../library/manual';
import { CardLabel, CallDisplay, SuitGlyph } from './SuitGlyph';
import { rankLabel, seatName, vulnerabilityName } from './format';
import styles from './ManualDealEditor.module.css';

const allCards = deck();
const emptyManual = (): ManualRecord => ({ hands: { N: [], E: [], S: [], W: [] }, dealer: null, vulnerability: null, biddingSystem: null, contract: null, auction: [], plays: [] });
export default function ManualDealEditor({ entry, onClose, onSaved }: { entry?: LibraryEntry; onClose: () => void; onSaved: (entry: LibraryEntry) => void }) {
  const original = entry?.revisions.find(revision => revision.id === entry.currentRevisionId);
  const [manual, setManual] = useState<ManualRecord>(() => structuredClone(original?.kind === 'manual' ? original.manual : emptyManual()));
  const [title, setTitle] = useState(entry?.title ?? '');
  const [sourceLabel, setSourceLabel] = useState(entry?.sourceLabel ?? '外部手动录入');
  const [seat, setSeat] = useState<Seat>('N');
  const [suit, setSuit] = useState<Suit>('S');
  const [level, setLevel] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inspection = useMemo(() => inspectManual(manual), [manual]);
  const owners = new Map(SEATS.flatMap(owner => manual.hands[owner].map(card => [card.id, owner] as const)));
  const assigned = owners.size;
  const change = (patch: Partial<ManualRecord>) => { setManual(previous => ({ ...previous, ...patch })); setError(''); };
  const assign = (id: string) => {
    const owner = owners.get(id);
    if (owner !== seat && manual.hands[seat].length >= 13) { setError(`${seatName[seat]}家已有 13 张牌，请先收回一张。`); return; }
    const hands = structuredClone(manual.hands);
    for (const position of SEATS) hands[position] = hands[position].filter(card => card.id !== id);
    if (owner !== seat) hands[seat].push(allCards.find(card => card.id === id)!);
    change({ hands });
  };
  const turn = manual.auction.length ? nextSeat(manual.auction[manual.auction.length - 1].seat) : manual.dealer;
  const calls = turn ? legalCalls(manual.auction, turn) : [];
  const game = inspection.completeHands && (manual.vulnerability !== null || manual.scenarioVulnerability != null) ? inspection.game : undefined;
  const playable = game?.phase === 'play' ? legalCards(game.hands[game.turn], game.currentTrick) : [];
  const setContract = (patch: Partial<Contract>) => {
    const current: Contract = manual.contract ?? { level: 1, strain: 'NT', doubled: 0, declarer: 'N', dummy: 'S', leader: 'E' };
    const updated = { ...current, ...patch };
    if (patch.declarer) { updated.dummy = partnerOf(patch.declarer); updated.leader = nextSeat(patch.declarer); }
    change({ contract: updated });
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const now = new Date().toISOString(); const revisionId = newId();
      let saved!: LibraryEntry;
      await updateLibrary(state => {
        const previous = entry ? state.entries.find(item => item.id === entry.id) : undefined;
        if (entry && !previous) throw new Error('牌例已不存在，请返回牌例库重新打开。');
        if (previous && previous.currentRevisionId !== entry!.currentRevisionId) throw new Error('这副牌已有更新，请返回牌例库重新打开后再编辑。');
        saved = { ...(previous ?? { id: newId(), tags: [], collectionIds: [], favorite: false, createdAt: now, lastReviewedAt: null, revisions: [], documents: {}, notes: [] }), title: title.trim() || '未命名牌例', sourceLabel: sourceLabel.trim() || '外部手动录入', updatedAt: now, currentRevisionId: revisionId, revisions: [...(previous?.revisions ?? []), { id: revisionId, createdAt: now, kind: 'manual', manual: structuredClone(manual) }] };
        if (previous) state.entries[state.entries.indexOf(previous)] = saved; else state.entries.push(saved);
      }); onSaved(saved);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败，请重试。'); }
    finally { setBusy(false); }
  };
  return <section className={styles.editor} data-testid="manual-deal-editor">
    <header className={styles.heading}><div><h1>{entry ? '编辑原始记录' : '手动录入牌例'}</h1><p className={styles.muted}>手牌、叫牌与出牌可分次补齐，随时保存草稿。</p></div><button onClick={onClose}>返回牌例库</button></header>
    <div className={styles.fields}><label className={styles.wide}>牌例名称<input aria-label="牌例名称" value={title} onChange={event => setTitle(event.target.value)} /></label><label className={styles.wide}>来源说明<input aria-label="来源说明" value={sourceLabel} onChange={event => setSourceLabel(event.target.value)} placeholder="如：书名、比赛、课堂笔记" /></label><label>发牌人<select aria-label="发牌人" value={manual.dealer ?? ''} onChange={event => change({ dealer: (event.target.value || null) as Seat | null })}><option value="">未知／未记录</option>{SEATS.map(position => <option key={position} value={position}>{seatName[position]}家</option>)}</select></label><label>局况<select aria-label="局况" value={manual.vulnerability ?? ''} onChange={event => change({ vulnerability: (event.target.value || null) as Vulnerability | null })}><option value="">未知／未记录</option>{(['None', 'NS', 'EW', 'Both'] as Vulnerability[]).map(value => <option key={value} value={value}>{vulnerabilityName[value]}</option>)}</select></label><label>叫牌体系<select aria-label="叫牌体系" value={manual.biddingSystem ?? ''} onChange={event => change({ biddingSystem: (event.target.value || null) as BiddingSystem | null })}><option value="">未知／未记录</option>{(['sayc', 'two-over-one', 'precision'] as const).map(id => <option key={id} value={id}>{SYSTEMS[id].short}</option>)}</select></label></div>
    <section className={styles.section}><div className={styles.heading}><h2>四家手牌</h2><span>{assigned} / 52 张</span></div><div className={styles.board} data-testid="manual-four-hands">{SEATS.map(position => <section className={styles.hand} style={{ gridArea: position }} key={position} data-selected={seat === position} data-testid={`manual-hand-${position}`}><button aria-pressed={seat === position} onClick={() => setSeat(position)} data-testid={`manual-seat-${position}`}><b>{seatName[position]}家</b> · {manual.hands[position].length}/13</button>{[...SUITS].reverse().map(value => <p key={value}><SuitGlyph suit={value} /><span>{manual.hands[position].filter(card => card.suit === value).sort((a, b) => b.rank - a.rank).map(card => rankLabel(card.rank)).join(' ') || '—'}</span></p>)}</section>)}<div className={styles.center}>点牌分给<br />{seatName[seat]}家<br />再点收回</div></div><div className={styles.suits}>{[...SUITS].reverse().map(value => <button key={value} aria-label={`选择${value}花色`} aria-pressed={suit === value} onClick={() => setSuit(value)} data-testid={`manual-suit-${value}`}><SuitGlyph suit={value} /></button>)}</div><div className={styles.deck}>{allCards.filter(card => card.suit === suit).reverse().map(card => <button key={card.id} aria-label={`${card.id}${owners.has(card.id) ? `，已分给${seatName[owners.get(card.id)!]}家` : '，未分配'}`} aria-pressed={owners.get(card.id) === seat} data-owned={owners.has(card.id)} data-testid={`manual-assign-${card.id}`} onClick={() => assign(card.id)}><span>{rankLabel(card.rank)}</span><small>{owners.has(card.id) ? seatName[owners.get(card.id)!] : '待分'}</small></button>)}</div></section>
    <details className={styles.section}><summary>叫牌记录 · {manual.auction.length} 个叫品（可选）</summary><p className={styles.muted}>按实际顺序逐个录入。未记录的部分可留空。</p><div className={styles.auction}>{manual.auction.map((item, index) => <span key={index}>{seatName[item.seat]} <CallDisplay call={item.call} /></span>)}</div><div className={styles.toolbar}><span>{!manual.dealer ? '先选择发牌人' : auctionStatus(manual.auction).ended ? '叫牌已结束' : `轮到${seatName[turn!]}家`}</span><button disabled={!manual.auction.length} onClick={() => change({ auction: manual.auction.slice(0, -1) })}>撤回最后叫品</button></div>{calls.length > 0 && <><label>阶数 <select aria-label="录入叫牌阶数" value={level} onChange={event => setLevel(Number(event.target.value))}>{[1, 2, 3, 4, 5, 6, 7].map(value => <option key={value}>{value}</option>)}</select></label><div className={styles.callGrid}>{STRAINS.map(strain => { const call = calls.find(item => item.kind === 'bid' && item.level === level && item.strain === strain); return <button key={strain} data-testid={`manual-call-${level}${strain}`} disabled={!call} onClick={() => call && turn && change({ auction: [...manual.auction, { seat: turn, call }] })}><span>{level} <SuitGlyph suit={strain} /></span></button>; })}</div><div className={styles.calls}>{calls.filter(call => call.kind !== 'bid').map(call => <button key={call.kind} data-testid={`manual-call-${call.kind}`} onClick={() => turn && change({ auction: [...manual.auction, { seat: turn, call }] })}><CallDisplay call={call} /></button>)}</div></>}</details>
    <details className={styles.section}><summary>定约设置（无完整叫牌时使用）</summary><p className={styles.muted}>已知原定约时在此记录；仅有手牌时，可选择用于分析的情景定约。</p><label><input type="checkbox" checked={manual.contract !== null} onChange={event => event.target.checked ? setContract({}) : change({ contract: null })} /> 设置定约</label>{manual.contract && <div className={styles.fields}><label className={styles.wide}>定约来源<select aria-label="定约来源" value={manual.contractOrigin ?? 'recorded'} onChange={event => change({ contractOrigin: event.target.value as 'recorded' | 'scenario' })}><option value="recorded">原始记录中的定约</option><option value="scenario">为分析选择的假设定约</option></select></label>{manual.auction.length > 0 && !auctionStatus(manual.auction).ended && <p className={styles.wide}>叫牌尚未结束，分析时会按所选定约建立情景，已录入的叫牌原样保留。</p>}<label>阶数<select aria-label="定约阶数" value={manual.contract.level} onChange={event => setContract({ level: Number(event.target.value) })}>{[1, 2, 3, 4, 5, 6, 7].map(value => <option key={value}>{value}</option>)}</select></label><label>花色<select aria-label="定约花色" value={manual.contract.strain} onChange={event => setContract({ strain: event.target.value as Contract['strain'] })}>{STRAINS.map(value => <option key={value}>{value}</option>)}</select></label><label>庄家<select aria-label="定约庄家" value={manual.contract.declarer} onChange={event => setContract({ declarer: event.target.value as Seat })}>{SEATS.map(position => <option key={position} value={position}>{seatName[position]}家</option>)}</select></label><label>加倍<select aria-label="定约加倍" value={manual.contract.doubled} onChange={event => setContract({ doubled: Number(event.target.value) as 0 | 1 | 2 })}><option value={0}>未加倍</option><option value={1}>加倍</option><option value={2}>再加倍</option></select></label></div>}</details>
    {manual.vulnerability === null && <section className={styles.section}><label>试打局况<select aria-label="试打局况" value={manual.scenarioVulnerability ?? ''} onChange={event => change({ scenarioVulnerability: (event.target.value || null) as Vulnerability | null })}><option value="">尚未设置</option>{(['None', 'NS', 'EW', 'Both'] as Vulnerability[]).map(value => <option key={value} value={value}>{vulnerabilityName[value]}</option>)}</select></label><p className={styles.muted}>原局况保持未记录；此项仅用于试打计分。</p></section>}
    <details className={styles.section}><summary>出牌记录 · {manual.plays.length} 张（可选）</summary><div className={styles.plays}>{manual.plays.map((play, index) => <span key={index} className={styles.playCard}>{index + 1}. {seatName[play.seat]} <CardLabel card={allCards.find(card => card.id === play.cardId)!} /></span>)}</div><button disabled={!manual.plays.length} onClick={() => change({ plays: manual.plays.slice(0, -1) })}>撤回最后一张</button>{game?.phase === 'play' ? <><p>轮到{seatName[game.turn]}家出牌</p><div className={styles.calls}>{game.hands[game.turn].map(card => <button key={card.id} disabled={!playable.some(legal => legal.id === card.id)} data-testid={`manual-play-${card.id}`} onClick={() => change({ plays: [...manual.plays, { seat: game.turn, cardId: card.id }] })}><CardLabel card={card} /></button>)}</div></> : <p className={styles.muted}>{game?.phase === 'complete' ? '出牌已完成。' : '补齐四家手牌并设置定约与计分局况后，可逐张录入出牌。录入叫牌还需指定发牌人。'}</p>}</details>
    {inspection.issues.length > 0 && <div className={styles.notice} data-testid="manual-validation">{inspection.issues.map((issue, index) => <p key={index}>{issue.message}</p>)}</div>}{error && <p role="alert" className={styles.error}>{error}</p>}
    <footer className={styles.footer}><span className={styles.muted}>{inspection.canReview ? '可保存并进入分析' : inspection.completeHands ? (inspection.issues.length ? '记录待核对，可保存后继续补充' : '手牌已完整，可保存资料并继续设置复盘条件') : '可保存草稿，补齐手牌后再分析'}</span><button className={styles.primary} disabled={busy} onClick={() => void save()} data-testid="save-manual-deal">{busy ? '保存中…' : entry ? '保存新版本' : '保存牌例'}</button></footer>
  </section>;
}
