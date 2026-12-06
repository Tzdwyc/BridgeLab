import { getFeedbackRecorder } from '../diagnostics/feedback';
import { saveFeedback } from '../diagnostics/export';
import { ExplainedCall } from './ExplainedCall';
import { Children, isValidElement, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { type Card, type Call, type GameState, type Seat, SEATS, STRAINS, SUITS, isVulnerable, sideOf } from '../core/types';
import { controllerFor, isFinished, replay } from '../core/game';
import { legalCalls, sameCall } from '../core/auction';
import { legalCards } from '../core/play';
import { observe } from '../ai/observation';
import { liveCardingContext } from '../controller/carding-context';
import { evaluateHand, describeCall } from '../ai/bidding';
import { recordedPublicCallMeaning } from '../ai/historical-bidding-presentation';
import { biddingNotices } from '../ai/bidding-notices';
import { CallNoticeCards } from './CallNoticeCards';
import { SYSTEMS } from '../ai/systems';
import { chooseCard } from '../ai/playing';
import { useGame, cumulativeScore, forcedAutoPlayCardId, type GameStore } from '../controller/store';
import { isTrickPaused, trickPositionKey } from '../controller/trick-pause';
import { useTrickPause } from './useTrickPause';
import { visibleTableNotice } from '../controller/user-action-notice';
import { seatName, rankLabel, callLabel, cardLabel, vulnerabilityName, signed } from './format';
import styles from './App.module.css';
import { TableSurface, PlayingCard, CardHand, SeatStation, CurrentTrick } from './TableSurface';
import { CloudHintButton } from './CloudHintButton';
import { CloudModelSettings } from './CloudModelSettings';
import { RobotModelChoice, useTestedRobotModels } from './RobotModelChoice';
import { decideFullCloudTurn } from '../ai/cloud-full-strategy';
import { useAppearance } from './AppearanceSettings';
import { TrickScore } from './TrickScore';
import { TableReviewControls } from './TableReviewControls';
import { SuitGlyph, CardLabel, CallDisplay, ContractDisplay } from './SuitGlyph';
import { openAnalysis } from '../analysis/navigation';
import AnalysisPage from './AnalysisPage';
import LibraryPage from './LibraryPage';
import { CollectButton } from './CollectButton';
import TutorialBoundary from './TutorialBoundary';
import DealEditorPage from '../deal-editor/DealEditorPage';
import { playAdvisor } from '../controller/play-advisor';
import { HomePage, SetupPage, HistoryPage } from './MatchPages';
import SettingsPage from './SettingsPage';
import { agreementVersionFor, suggestSystemBid } from '../ai/bid-strategy';
import LanRoomPage from './LanRoomPage';
import { useLanRoom } from '../online/useLanRoom';
import { TransientNotice } from './TransientNotice';
import { ensureSLReady, getSLModelState, subscribeSLModel } from '../ai/neural/browser-model';

const TutorialPage = lazy(() => import('./TutorialPage'));
const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');
// Translate operational notices at the UI boundary; advisor diagnostics stay internal.
function playerNotice(message: string | null, reasonTags: string[] = []): string | null {
  if (!message) return null;
  if (reasonTags.length && reasonTags.every(tag => message.includes(tag))) return null;
  if (/安全备用动作|已使用安全打法|已切换安全打法|回退|降级|fallback/i.test(message)) return null;
  if (message.startsWith('DDS 接受声称')) return message.replace('DDS 接受声称', '声称成立');
  if (message.startsWith('DDS 无法确认')) return '无法确认所声称的墩数，请减少墩数或继续打牌。';
  if (message.startsWith('声称裁定失败')) return '暂时无法确认声称，请重试或继续打牌。';
  if (/DDS|WASM|Worker|reasonTags|sampleCount|heapBytes|elapsedMs/i.test(message)) return '暂时无法完成操作，请重试。';
  if (message.startsWith('存档失败，当前比赛已保留：')) return '存档失败，当前比赛已保留。请导出备份后重试。';
  return message;
}
const decodeRouteId = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };

const CardView = PlayingCard;

function Hand({ game, seat, dummy = false, exposedByClaim, locked, hint }: { game: GameState; seat: Seat; dummy?: boolean; exposedByClaim: boolean; locked: boolean; hint: string | null }) {
  const store = useGame();
  const human = game.phase === 'play' && game.turn === seat && controllerFor(game) === 'S' && !locked && !store.paused && !isTrickPaused(store.trickPause, game);
  const legal = human ? legalCards(game.hands[seat], game.currentTrick).map(card => card.id) : [];
  return <CardHand cards={game.hands[seat]} seat={seat} isDummy={dummy} exposedByClaim={exposedByClaim} active={human} label={dummy && seat !== 'S' ? '明手' : '我的手牌'}
    legalCardIds={legal} onPlay={id => store.play(id)} suggestedId={hint}
    showCount hcp={seat === 'S' ? evaluateHand(game.initialHands.S).hcp : undefined} />;
}

function ClaimPanel({ title, close, children }: { title: string; close?: () => void; children: ReactNode }) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return <section className={styles.tableClaim} ref={panel} tabIndex={-1} aria-labelledby={titleId} data-testid="table-claim"
    onKeyDown={event => { if (event.key === 'Escape' && close) { event.stopPropagation(); close(); } }}>
    <h2 id={titleId}>{title}</h2>
    {children}
  </section>;
}

function HumanClaimPanel({ remaining, claim, close }: { remaining: number; claim: (tricks: number) => Promise<{ accepted: boolean; message: string }>; close: () => void }) {
  const [tricks, setTricks] = useState(remaining);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const adjust = (change: number) => { setTricks(tricks + change); setMessage(null); };
  const submit = async () => {
    setBusy(true);
    setMessage(null);
    const result = await claim(tricks);
    setBusy(false);
    if (result.accepted) close();
    else setMessage(playerNotice(result.message));
  };
  return <ClaimPanel title="南北方声称" close={busy ? undefined : close}>
    <div className={styles.claimControls}>
      <div className={styles.claimStepper}>
        <button type="button" aria-label="声称少一墩" disabled={busy || tricks === 0} onClick={() => adjust(-1)}>−</button>
        <output aria-label="南北方声称再得墩数">{tricks} / {remaining} 墩</output>
        <button type="button" aria-label="声称多一墩" disabled={busy || tricks === remaining} onClick={() => adjust(1)}>＋</button>
      </div>
      <div className={styles.claimActions}>
        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={close}>继续打牌</button>
        <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void submit()}>{busy ? '正在确认…' : '提交声称'}</button>
      </div>
    </div>
    {message ? <p className={styles.claimError} role="alert">{message}</p>
      : tricks > 0 && <p className={styles.claimDisclosure}>提交后，南家余牌将在原座位公开。</p>}
  </ClaimPanel>;
}

function RobotClaimPanel({ game, offer, accept, reject }: { game: GameState; offer: NonNullable<GameStore['pendingRobotClaim']>; accept: () => void; reject: () => void }) {
  const seat = `${seatName[offer.seat]}家`;
  const concession = offer.tricks === 0 && game.contract && sideOf(offer.seat) !== sideOf(game.contract.declarer);
  return <ClaimPanel title={concession ? `${seat}提议让墩` : `${seat}提出声称`} close={reject}>
    <div className={styles.claimControls}>
      <div className={styles.claimDescription}>
        <p>{concession ? `将剩下 ${offer.remainingTricks} 墩全部让给庄家方。`
          : `本方再得 ${offer.tricks} 墩，其余 ${offer.remainingTricks - offer.tricks} 墩归对方。`}</p>
        {offer.line && <p>{offer.line}</p>}
        {offer.needsPartnerConsent && <p>你是防守搭档，同意后才会结算。</p>}
      </div>
      <div className={styles.claimActions}>
        <button type="button" className={styles.secondaryButton} onClick={reject}>不同意，继续打</button>
        <button type="button" className={styles.primaryButton} onClick={accept}>{concession ? '同意让墩' : '同意声称'}</button>
      </div>
    </div>
  </ClaimPanel>;
}

function InlinePlays({ plays }: { plays: { seat: Seat; card: Card }[] }) {
  return <>{plays.map((play, index) => <span className="inline-play" key={play.seat}>{index > 0 && ' · '}{seatName[play.seat]} <CardLabel card={play.card} /></span>)}</>;
}

function Station({ game, seat, hint, locked }: { game: GameState; seat: Seat; hint: string | null; locked: boolean }) {
  const isDummy = game.dummyRevealed && game.contract?.dummy === seat;
  const exposedByClaim = game.claimExposure?.[seat] !== undefined;
  const active = !isFinished(game) && game.turn === seat;
  const recentCall = game.phase === 'auction' ? [...game.auction].reverse().find(entry => entry.seat === seat)?.call : undefined;
  return <SeatStation seat={seat} active={active} vulnerable={isVulnerable(game.vulnerability, seat)} dummy={isDummy}
    call={recentCall ? <CallDisplay call={recentCall} /> : undefined} detail={seat === 'S' ? '你' : '机器人'}>
    {seat === 'S' || isDummy ? <Hand game={game} seat={seat} dummy={isDummy} exposedByClaim={exposedByClaim} locked={locked} hint={hint} />
      : <CardHand cards={game.hands[seat]} seat={seat} exposedByClaim={exposedByClaim} hidden={!exposedByClaim} label={`${seatName[seat]}家公开余牌`} />}
  </SeatStation>;
}

function Table({ game, hint, trickPlays, claimPanel }: { game: GameState; hint: string | null; trickPlays?: GameState['currentTrick']; claimPanel?: ReactNode }) {
  const lastTrick = game.completedTricks.at(-1);
  const station = (seat: Seat) => <Station game={game} seat={seat} hint={hint} locked={!!claimPanel} />;
  return <TableSurface board={game} phase={game.phase} north={station('N')} east={station('E')} west={station('W')} south={station('S')} claimPanel={claimPanel}
    score={game.contract ? <TrickScore game={game} /> : undefined}
    center={game.contract ? <CurrentTrick plays={trickPlays ?? game.currentTrick} /> : undefined}
    auctionHistory={game.phase === 'auction' ? <section className={styles.auctionPanel} data-testid="table-auction-board"><h2>叫牌记录</h2><AuctionHistory game={game} /></section> : undefined}
    panel={game.phase === 'auction' ? <BiddingBox game={game} hint={hint} /> : <TableReviewControls resetKey={`${game.board}:${game.seed}`} history={<AuctionHistory game={game} />}
      lastTrick={lastTrick ? <><p>{seatName[lastTrick.winner]}家赢得</p><p><InlinePlays plays={lastTrick.plays} /></p></> : null} />} />;
}

function AuctionHistory({ game }: { game: GameState }) {
  const system = useGame(state => state.gameSystem);
  const body = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const boardKey = `${game.board}:${game.seed}:${game.dealer}`;
  const previousBoard = useRef(boardKey);
  const offset = SEATS.indexOf(game.dealer);
  const cells = [...Array.from({ length: offset }, () => null), ...game.auction];
  useLayoutEffect(() => {
    const element = body.current;
    if (previousBoard.current !== boardKey) followLatest.current = true;
    previousBoard.current = boardKey;
    if (element && followLatest.current) element.scrollTop = element.scrollHeight;
  }, [boardKey, game.auction.length]);
  return <div className={styles.history} aria-label="叫牌历史" data-testid="table-auction-history">
    <div className={styles.historyGrid} data-testid="auction-history-header">{SEATS.map(s => <strong key={s} className={isVulnerable(game.vulnerability, s) ? styles.vulHeading : ''}>{seatName[s]}{game.dealer === s && <small> D</small>}</strong>)}</div>
    <div ref={body} className={cx(styles.historyGrid, styles.historyBody)} role="region" aria-label="叫牌记录滚动区" tabIndex={0} data-testid="auction-history-scroll"
      onScroll={event => { const element = event.currentTarget; followLatest.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 6; }}>
      {cells.length ? cells.map((entry, index) => {
        const auctionIndex = index - offset;
        const before = auctionIndex >= 0 ? game.auction.slice(0, auctionIndex) : [];
        const notices = entry ? biddingNotices(before, entry.seat, entry.call, system)
          .filter(notice => notice.kind === 'stop' || game.agreementVersion === agreementVersionFor(system)) : [];
        const publicMeaning = entry ? recordedPublicCallMeaning(game, auctionIndex, system) : undefined;
        return entry ? <ExplainedCall key={index} focusable contextKey={JSON.stringify([game.board, game.seed, system, game.agreementVersion, game.auction.slice(0, auctionIndex + 1), publicMeaning])} explanation={() => publicMeaning ?? describeCall(before, entry.seat, entry.call, system)} className={cx(styles.historyCallCell, entry.call.kind === 'pass' && styles.passCall)}><span aria-label={`${seatName[entry.seat]} ${callLabel(entry.call)}`}><CallDisplay call={entry.call} /><CallNoticeCards notices={notices} compact /></span></ExplainedCall> : <span key={index}>·</span>;
      }) : <p>尚未叫牌</p>}
    </div>
  </div>;
}
function BiddingBox({ game, hint }: { game: GameState; hint: string | null }) {
  const store = useGame(); const [selectedLevel, setLevel] = useState<number | null>(null);
  useEffect(() => setLevel(null), [game.auction.length]);
  const enabled = game.phase === 'auction' && game.turn === 'S' && !store.paused;
  const legal = enabled ? legalCalls(game.auction, 'S') : [];
  const lowestLevel = legal.find(call => call.kind === 'bid');
  const level = selectedLevel ?? (lowestLevel?.kind === 'bid' ? lowestLevel.level : 1);
  const available = (call: Call) => legal.some(c => sameCall(call, c));
  return <section className={styles.biddingBox} aria-label="叫牌框" aria-description="先选阶数，再选花色">
    <div className={styles.panelTitle}><button type="button" className={styles.textButton} onClick={() => window.dispatchEvent(new Event('bridgelab-open-system-card'))}>体系卡</button></div>
    <div className={styles.levelChoices} aria-label="选择阶数">{Array.from({ length: 7 }, (_, i) => i + 1).map(value => <button key={value} aria-label={`选择 ${value} 阶`} aria-pressed={level === value} disabled={!legal.some(call => call.kind === 'bid' && call.level === value)} onClick={() => setLevel(value)}>{value}</button>)}</div>
    <div className={styles.strainChoices} aria-label="选择花色">{STRAINS.map(strain => {
      const call: Call = { kind: 'bid', level, strain }; const ok = available(call);
      const explanation = () => describeCall(game.auction, 'S', call, store.gameSystem);
      return <ExplainedCall key={strain} contextKey={JSON.stringify([game.board, game.seed, store.gameSystem, game.agreementVersion, game.auction, 'S', call])} explanation={explanation}><button aria-label={`叫 ${level ?? ''}${strain}`} disabled={!ok} onClick={() => store.call(call)} data-recommended={hint === callLabel(call)} className={cx(styles.bidButton, hint === callLabel(call) && styles.bidHint)}><span className={styles.bidValue}>{level ?? '·'}<SuitGlyph suit={strain} /></span><CallNoticeCards notices={ok ? biddingNotices(game.auction, 'S', call, store.gameSystem) : []} compact /></button></ExplainedCall>;
    })}</div>
    <div className={styles.specialCalls}>{([{ kind: 'pass' }, { kind: 'double' }, { kind: 'redouble' }] as Call[]).map(call => <ExplainedCall key={call.kind} contextKey={JSON.stringify([game.board, game.seed, store.gameSystem, game.agreementVersion, game.auction, 'S', call])} explanation={() => describeCall(game.auction, 'S', call, store.gameSystem)}><button aria-label={call.kind === 'pass' ? '不叫 Pass' : call.kind === 'double' ? '加倍 X' : '再加倍 XX'} disabled={!available(call)} onClick={() => store.call(call)} data-recommended={hint === callLabel(call)} className={cx(call.kind === 'pass' && styles.passButton, hint === callLabel(call) && styles.bidHint)}>{callLabel(call)}<small>{call.kind === 'pass' ? '不叫' : call.kind === 'double' ? '加倍' : '再加倍'}</small></button></ExplainedCall>)}</div>
  </section>;
}

function ReferenceRecovery({ store, waiting = false }: { store: GameStore; waiting?: boolean }) {
  const match = store.activeMatch;
  const board = match?.boards[match.currentBoard - 1];
  if (match?.mode !== 'imp' || board?.referenceScoreNS != null) return null;
  const failed = store.referenceCloudBlocked || !!store.referenceError;
  if (!failed && !waiting) return null;
  const canUseLocal = !!match.referenceModel && !store.referenceCloudLocal;
  return <div className={styles.cloudTurnStatus}>
    <p className={styles.hintText} role="status">{failed
      ? store.referenceCloudStatus ?? '参考桌暂未完成。'
      : '参考桌仍在完成本副牌，双方结束后结算 IMP。'}</p>
    {(failed || canUseLocal) && <div className={styles.cloudTurnActions}>
      {failed && <button type="button" className={styles.secondaryButton} onClick={store.retryReferenceCloud}>重试参考桌</button>}
      {canUseLocal && <button type="button" className={styles.secondaryButton} onClick={store.useLocalReferenceBoard}>本副参考桌改用普通机器人</button>}
    </div>}
  </div>;
}

function ResultPanel({ game }: { game: GameState }) {
  const store = useGame(); const [open, setOpen] = useState(true);
  const match = store.activeMatch; const board = match?.boards.find(item => item.number === game.board);
  const comparing = match?.mode === 'imp'; const ready = !comparing || board?.imps != null;
  const lastBoard = comparing && match.currentBoard === match.boardCount;
  if (!game.result) return null;
  const { scoreNS, declarerTricks, breakdown } = game.result;
  const difference = game.contract ? declarerTricks - game.contract.level - 6 : 0;
  const robotClaim = game.claim && game.claim.seat !== 'S';
  const pages: ReactNode[] = [<div className={styles.resultTop}><div><span className={styles.eyebrow}>第 {game.board} 副 · {game.claim ? robotClaim ? '声称结算' : 'DDS 声称结算' : '已完成'}</span><h2>{game.phase === 'passedOut' ? '四家不叫，流局' : <><ContractDisplay contract={game.contract} /> {difference === 0 ? '成约' : difference > 0 ? `超 ${difference} 墩` : `宕 ${-difference} 墩`}</>}</h2><p>{game.contract ? `${seatName[game.contract.declarer]}家坐庄 · 实得 ${declarerTricks} 墩` : '本副记 0 分'}</p><p>{vulnerabilityName[game.vulnerability]}</p></div><div className={styles.resultScore}><small>南北原始得分</small><strong data-testid="board-score">{signed(scoreNS)}</strong></div></div>];
  if (game.contract) pages.push(<div className={styles.breakdown}>{([['定约墩分', breakdown.contractPoints], ['超墩', breakdown.overtrickPoints], ['成局 / 部分定约', breakdown.gameBonus], ['满贯奖励', breakdown.slamBonus], ['加倍奖励', breakdown.insultBonus], ['宕墩罚分', -breakdown.penalty]] as [string, number][]).filter(([, value]) => value !== 0).map(([label, value]) => <span key={label}>{label}<b>{signed(value)}</b></span>)}<small>庄家方视角计分。</small></div>);
  if (comparing) pages.push(ready && board?.reference ? <section className={styles.matchComparison} aria-label="双桌比较"><div><small>主桌南北分</small><strong>{signed(scoreNS)}</strong></div><div><small>参考桌南北分</small><strong>{signed(board.referenceScoreNS ?? 0)}</strong></div><div><small>分差 {signed(board.difference ?? 0)}</small><strong>{signed(board.imps ?? 0)} IMP</strong></div></section> : <ReferenceRecovery store={store} waiting />);
  if (game.claim) {
    const concession = game.claim.tricks === 0 && game.contract && sideOf(game.claim.seat) !== sideOf(game.contract.declarer);
    pages.push(<p className={styles.claimNote}>{seatName[game.claim.seat]}家{concession ? `将剩下 ${game.claim.remainingTricks} 墩全部让给庄家方。` : `声称本方再得 ${game.claim.tricks} 墩。`}{!robotClaim && '本地 DDS 按完整四家牌裁定。'}逐墩分析在此处结束。</p>);
  }
  SEATS.forEach(seat => pages.push(<div className={styles.reviewHands}><div><strong>{seatName[seat]}家 · 原始手牌</strong>{[...SUITS].reverse().map(suit => <p key={suit}><b><SuitGlyph suit={suit} /></b> {game.initialHands[seat].filter(c => c.suit === suit).map(c => rankLabel(c.rank)).join(' ') || '—'}</p>)}</div>{game.claim && <div><strong>声称时余牌</strong>{[...SUITS].reverse().map(suit => <p key={suit}><b><SuitGlyph suit={suit} /></b> {game.hands[seat].filter(c => c.suit === suit).map(c => rankLabel(c.rank)).join(' ') || '—'}</p>)}</div>}</div>));
  return <><button className={styles.resultReopen} data-testid="result" onClick={() => setOpen(true)}>本副结果 {signed(scoreNS)} · 查看结算 / 四家手牌</button>{open && <Modal title="本副结果" onClose={() => setOpen(false)}><PagedContent pages={pages} label="结算" /><div className={styles.modalActions}>{ready && <CollectButton game={game} sourceKey={match ? `match:${match.id}:board:${game.board}:main` : undefined} sourceLabel={match ? `本机比赛 · 第 ${game.board} 副 · 主桌` : '本机牌局'} biddingExplanations={board?.mainExplanations} />}{ready && (lastBoard ? <a className={styles.primaryButton} href={`#/history/${encodeURIComponent(match.id)}`}>本场结果</a> : <button className={styles.primaryButton} onClick={() => store.nextBoard()}>下一副牌 →</button>)}<button disabled={!ready} className={styles.secondaryButton} onClick={() => openAnalysis(game, '#/table', undefined, board?.mainExplanations, match ? `match:${match.id}:board:${game.board}:main` : undefined)}>{game.phase === 'passedOut' ? '双明手分析' : '主桌逐墩分析'}</button>{comparing && ready && board?.reference && <button className={styles.secondaryButton} onClick={() => openAnalysis(replay(board.reference!), '#/table', undefined, board?.referenceExplanations, match ? `match:${match.id}:board:${game.board}:reference` : undefined)}>参考桌复盘</button>}</div></Modal>}</>;
}

function PagedContent({ pages, label = '内容' }: { pages: ReactNode[]; label?: string }) {
  const [page, setPage] = useState(0); const current = Math.min(page, Math.max(0, pages.length - 1));
  return <><div className={styles.modalPage}>{pages[current]}</div>{pages.length > 1 && <div className={styles.pager}><button aria-label={`上一页${label}`} disabled={current === 0} onClick={() => setPage(current - 1)}>‹ 上页</button><span>{current + 1} / {pages.length}</span><button aria-label={`下一页${label}`} disabled={current + 1 === pages.length} onClick={() => setPage(current + 1)}>下页 ›</button></div>}</>;
}

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => { const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); }; window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close); }, [onClose]);
  const items = Children.toArray(children);
  const actions = items.filter(item => isValidElement<{ className?: string }>(item) && item.props.className === styles.modalActions);
  const body = items.filter(item => !actions.includes(item));
  const pages: ReactNode[] = [];
  for (let index = 0; index < body.length; index++) {
    const item = body[index];
    if (isValidElement<{ className?: string; children?: ReactNode }>(item) && item.props.className === styles.helpText) {
      const parts = Children.toArray(item.props.children); let group: ReactNode[] = [];
      parts.forEach(part => { if (isValidElement(part) && part.type === 'h3' && group.length) { pages.push(<div className={styles.helpText}>{group}</div>); group = []; } group.push(part); });
      if (group.length) pages.push(<div className={styles.helpText}>{group}</div>);
    } else if (isValidElement(item) && (item.type === 'label' || (isValidElement<{ className?: string }>(item) && item.props.className === styles.fieldLabel)) && isValidElement(body[index + 1]) && (body[index + 1] as { type?: unknown }).type === 'p') { pages.push(<div>{item}{body[++index]}</div>); } else pages.push(item);
  }
  return <div className={styles.modalBackdrop} onClick={onClose}><section className={styles.modal} role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}><div className={styles.modalTitle}><h2>{title}</h2><button className={styles.iconButton} aria-label="关闭" onClick={onClose}>×</button></div><PagedContent key={title} pages={pages} label={title} />{actions}</section></div>;
}

function SystemCards() {
  const pages: ReactNode[] = [];
  pages.push(<article><h3>防守信号</h3><p>机器人防守采用“大牌欢迎、小牌不欢迎”：每位防守者首次跟同伴引出的非将牌时，只在不影响正常取墩的小牌中表达态度；保留该花色Q或更大牌时欢迎续攻，否则不欢迎。被迫跟牌不作信号，真人的牌不自动按此解读。</p></article>);
  (['sayc', 'two-over-one', 'precision'] as const).forEach(system => {
    const details = SYSTEMS[system];
    pages.push(<article><h3>{details.name}</h3><p>{details.summary}</p><p>{details.limitations}</p></article>);
    details.rules.forEach((rule, index) => { for (let start = 0; start < rule.length; start += 170) pages.push(<article><h3>{details.short} · 约定 {index + 1}{start > 0 ? '（续）' : ''}</h3><p>{rule.slice(start, start + 170)}</p></article>); });
  });

  return <PagedContent pages={pages} label="体系卡" />;
}

type MainSection = 'learn' | 'game' | 'analysis' | 'settings';

function pageForHash(hash: string) {
  if (hash.startsWith('#/learn')) return 'learn';
  if (hash.startsWith('#/online')) return 'online';
  if (hash.startsWith('#/analysis/deals') || hash.startsWith('#/deals')) return 'deals';
  if (hash.startsWith('#/analysis')) return 'analysis';
  if (hash.startsWith('#/table')) return 'table';
  if (hash.startsWith('#/history')) return 'history';
  if (hash.startsWith('#/setup')) return 'setup';
  if (hash === '#/settings' || hash === '#/settings/') return 'settings';
  return 'home';
}

function sectionForPage(page: ReturnType<typeof pageForHash>): MainSection {
  if (page === 'learn' || page === 'settings') return page;
  if (page === 'analysis' || page === 'history' || page === 'deals') return 'analysis';
  return 'game';
}

function TabIcon({ kind }: { kind: MainSection }) {
  return <svg className={styles.tabIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'learn' && <path d="M12 6v15M3 4c5 0 7 .5 9 2 2-1.5 4-2 9-2v15c-5 0-7 .5-9 2-2-1.5-4-2-9-2Z" />}
    {kind === 'game' && <><rect x="7" y="3" width="12" height="17" rx="2" /><path d="M4 7v13a2 2 0 0 0 2 2h9M13 7l3 4-3 4-3-4 3-4Z" /></>}
    {kind === 'analysis' && <><path d="M4 3v18h17M8 16l4-5 4 2 5-7" /><path d="M17 6h4v4" /></>}
    {kind === 'settings' && <><path d="M4 6h4m5 0h7M4 12h10m5 0h1M4 18h2m5 0h9" /><circle cx="10.5" cy="6" r="2.5" /><circle cx="16.5" cy="12" r="2.5" /><circle cx="8.5" cy="18" r="2.5" /></>}
  </svg>;
}

function CloudWaitOptions({ onUseLocal }: { onUseLocal: () => Promise<void> }) {
  const [keepWaiting, setKeepWaiting] = useState(false);
  return <>
    <p className={styles.hintText} role="status">本步已等待 1 分钟，AI 仍在处理。</p>
    <div className={styles.cloudTurnActions}>
      {keepWaiting ? <button type="button" className={styles.secondaryButton} onClick={() => setKeepWaiting(false)}>查看等待选项</button> : <>
        <button type="button" className={styles.secondaryButton} onClick={() => setKeepWaiting(true)}>继续等待</button>
        <button type="button" className={styles.secondaryButton} onClick={() => void onUseLocal()}>仅本步用普通机器人</button>
      </>}
    </div>
  </>;
}

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

export default function App() {
  const store = useGame(); const game = store.game;
  const holdingTrick = useTrickPause(game && store.trickPause?.key === trickPositionKey(game) ? store.trickPause.until : undefined);
  const appearance = useAppearance();
  const lanRoom = useLanRoom();
  const slModel = useSyncExternalStore(subscribeSLModel, getSLModelState);
  useEffect(() => { if ((store.game?.biddingSystem ?? (store.game ? store.gameSystem : store.biddingSystem)) !== 'precision') void ensureSLReady().catch(() => {}); }, [store.gameSystem, store.biddingSystem, !!store.game]);
  const [routeHash, setRouteHash] = useState(location.hash);
  const page = pageForHash(routeHash);
  const section = sectionForPage(page);
  const soloHref = game ? '#/table' : '#/home';
  const [modal, setModal] = useState<'restart' | 'scores' | 'help' | 'systems' | 'tricks' | 'model' | 'cloud-robots' | 'leave-room-home' | 'leave-room-lobby' | null>(null);
  const [robotModelDraft, setRobotModelDraft] = useState('');
  const { models: testedRobotModels, preferred: preferredRobotModel } = useTestedRobotModels(modal === 'cloud-robots');
  const selectedRobotModel = testedRobotModels.includes(robotModelDraft) ? robotModelDraft : preferredRobotModel;
  const openRobotSettings = () => { setRobotModelDraft(store.mainRobotModel ?? ''); setModal('cloud-robots'); };
  const returnRoomWarning = lanRoom.isHost ? '返回将关闭当前房间，其他玩家也会离开。' : '返回将退出当前房间。';
  const [leavingRoom, setLeavingRoom] = useState(false);
  const leaveRoom = () => {
    if (leavingRoom || lanRoom.busy) return;
    setLeavingRoom(true);
    void lanRoom.leave();
  };
  useEffect(() => {
    if (!leavingRoom || lanRoom.busy) return;
    setLeavingRoom(false);
    setModal(null);
    if (!lanRoom.canResume && modal === 'leave-room-home') location.hash = '/home';
  }, [lanRoom.busy, lanRoom.canResume, leavingRoom, modal]);
  useEffect(() => {
    if (!location.hash || location.hash === '#/' || location.hash === '#') location.hash = '/home';
    const change = () => { setRouteHash(location.hash); setModal(null); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const [claimDraftPosition, setClaimDraftPosition] = useState<string | null>(null);
  const claimPosition = game?.phase === 'play' ? `${game.board}:${game.seed}:${game.actions.length}` : null;
  const draftingClaim = page === 'table' && !!claimPosition && claimDraftPosition === claimPosition;
  const resolvingClaim = draftingClaim || !!store.pendingRobotClaim;
  const readOnlyModal = modal === 'scores' || modal === 'tricks' || modal === 'systems' || modal === 'help';
  const keepCloudWait = readOnlyModal && store.cloudRobots && store.thinking;
  const pauseTable = page !== 'table' || (!!modal && !keepCloudWait) || resolvingClaim;
  const boardTools = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (modal && boardTools.current) boardTools.current.open = false;
  }, [modal]);
  useEffect(() => { setClaimDraftPosition(null); }, [claimPosition, page]);
  useEffect(() => { const open = () => setModal('systems'); window.addEventListener('bridgelab-open-system-card', open); return () => window.removeEventListener('bridgelab-open-system-card', open); }, []);
  const [hint, setHint] = useState<string | null>(null);
  const [hintBusy, setHintBusy] = useState(false); const [hintDetail, setHintDetail] = useState<string | null>(null);
  const hintSequence = useRef(0);
  const hintControl = useRef<AbortController | null>(null);
  const [cloudHint, setCloudHint] = useState(false);
  const resetHint = () => {
    hintControl.current?.abort();
    hintSequence.current++;
    setHint(null); setHintBusy(false); setHintDetail(null);
  };
  const [offlineReady, setOfflineReady] = useState(false);
  const [update, setUpdate] = useState<(() => Promise<void>) | null>(null);
  const [install, setInstall] = useState<InstallEvent | null>(null);
  useEffect(() => {
    const updater = registerSW({ immediate: true, onOfflineReady: () => setOfflineReady(true), onNeedRefresh: () => { setUpdate(() => () => updater(true)); void updater(true); }, onRegisterError: () => setOfflineReady(false) });
    navigator.serviceWorker?.ready.then(() => {
      if (navigator.serviceWorker.controller) setOfflineReady(true);
    });
    const prompt = (event: Event) => { event.preventDefault(); setInstall(event as InstallEvent); };
    window.addEventListener('beforeinstallprompt', prompt);
    return () => { window.removeEventListener('beforeinstallprompt', prompt); };
  }, []);
  useEffect(() => {
    if (pauseTable || !game || holdingTrick || isFinished(game) || store.paused || store.thinking || store.hydratingAI) return;
    if (!forcedAutoPlayCardId(game) && (controllerFor(game) === 'S' || store.cloudRobotBlocked)) return;
    const timer = window.setTimeout(() => {
      if (useGame.getState().game === game) void store.stepAI();
    }, store.delay);
    return () => window.clearTimeout(timer);
  }, [game, holdingTrick, store.delay, store.paused, store.thinking, store.cloudRobotBlocked, store.cloudRobots, store.hydratingAI, store.stepAI, pauseTable]);
  useEffect(() => {
    resetHint();
    return () => { hintControl.current?.abort(); };
  }, [game, page, modal]);
  useEffect(() => { setCloudHint(false); }, [store.cloudBoardVersion]);
  useEffect(() => { store.setPaused(pauseTable, page !== 'table'); }, [pauseTable, page, store.setPaused]);
  const match = store.activeMatch;
  const normalImp = match?.mode === 'imp' && !match.assisted;
  const ourImps = match?.boards.reduce((total, board) => total + Math.max(0, board.imps ?? 0), 0) ?? 0;
  const theirImps = match?.boards.reduce((total, board) => total + Math.max(0, -(board.imps ?? 0)), 0) ?? 0;
  const settledImp = match?.mode === 'imp' && match.boards[match.currentBoard - 1]?.imps != null;
  const humanTurn = game && !holdingTrick && !isFinished(game) && controllerFor(game) === 'S';
  const finalTrick = game?.phase === 'play' && game.completedTricks.length === 12;
  const hintAvailable = !!humanTurn && !normalImp && !resolvingClaim && !finalTrick;
  const showHint = async (useCloud: boolean) => {
    if (!game || !hintAvailable) return;
    hintControl.current?.abort();
    const control = new AbortController();
    hintControl.current = control;
    const requestId = ++hintSequence.current;
    const current = () => !control.signal.aborted && requestId === hintSequence.current && useGame.getState().game === game;
    setHintBusy(true); setHint(null); setHintDetail(null);
    const obs = observe(game, liveCardingContext(game));
    try {
      if (useCloud) {
        const advice = await decideFullCloudTurn(obs, store.gameSystem, {
          signal: control.signal, timeoutMs: obs.phase === 'auction' ? 20_000 : 30_000,
          purpose: 'hint', agreementVersion: game.agreementVersion, scoring: match?.mode ?? 'total',
        });
        if (!current()) return;
        if (typeof advice.action === 'string' && obs.phase === 'play') {
          const card = obs.legalCards.find(item => item.id === advice.action);
          if (!card) return;
          setHint(card.id); setHintDetail(`AI 建议出 ${cardLabel(card)}${advice.reason ? ` · ${advice.reason}` : ''}`);
        } else if (typeof advice.action !== 'string' && obs.phase === 'auction') {
          const label = callLabel(advice.action);
          setHint(label); setHintDetail(`AI 建议 ${label}${advice.reason ? ` · ${advice.reason}` : ''}`);
        }
      } else if (obs.phase === 'auction') {
        const selected = await suggestSystemBid(obs, { system: store.gameSystem });
        if (!current()) return;
        setHint(callLabel(selected.call)); setHintDetail('建议 ' + callLabel(selected.call));
      } else {
        const decision = await playAdvisor.advise({ observation: obs, system: store.gameSystem, strength: 'challenge' }).catch(() => null);
        if (!current()) return;
        const baseline = obs.legalCards.find(card => card.id === (decision?.cardId ?? chooseCard(obs, store.gameSystem)));
        if (!baseline) return;
        setHint(baseline.id); setHintDetail('建议出 ' + cardLabel(baseline));
      }
    } catch {
      if (current()) setHintDetail(useCloud ? 'AI 提示暂不可用。可重试或长按切回本地提示。' : '暂时无法提供建议，请重试。');
    } finally {
      if (current()) setHintBusy(false);
      if (hintControl.current === control) hintControl.current = null;
    }
  };
  const hintCard = game?.hands[game.turn].find(card => card.id === hint);
  const hintText = hintDetail ?? (hintBusy ? '正在思考…' : hintCard ? '建议出 ' + cardLabel(hintCard) : '');
  const statusText = !game ? '准备好开始一副牌' : isFinished(game) ? '本副已结束' : resolvingClaim ? '等待声称确认' : store.paused ? '游戏已暂停' : store.thinking && game.phase === 'play' ? `${seatName[controllerFor(game)]}家机器人正在思考…` : game.phase === 'auction' ? game.turn === 'S' ? '轮到你叫牌' : `${seatName[game.turn]}家机器人正在叫牌` : humanTurn ? game.turn === 'S' ? '轮到你出牌' : `请为${seatName[game.turn]}家明手出牌` : `${seatName[controllerFor(game)]}家机器人${game.turn === game.contract?.dummy ? '控制明手' : ''}出牌中`;
  const pendingClaim = store.pendingRobotClaim;
  const claimPanel = game?.phase === 'play' && (pendingClaim
    ? <RobotClaimPanel game={game} offer={pendingClaim} accept={store.acceptRobotClaim} reject={store.rejectRobotClaim} />
    : draftingClaim && <HumanClaimPanel key={claimPosition} remaining={13 - game.completedTricks.length} claim={store.claim}
      close={() => setClaimDraftPosition(position => position === claimPosition ? null : position)} />);
  const liveGame = !!game && (game.phase === 'auction' || game.phase === 'play');
  const noticeText = visibleTableNotice(liveGame, playerNotice(store.notice, store.lastDecision?.reasonTags), store.userActionNotice);
  const [ledgerPage, setLedgerPage] = useState(0);
  const ledger = [...store.history, ...(game && isFinished(game) ? [game] : [])];

  return <div className={cx(styles.app, (page === 'table' || page === 'online') && styles.inGame, page === 'analysis' && styles.analysisShell, (page === 'learn' || page === 'history' || page === 'settings') && styles.scrollShell)} data-testid="app" data-sl-profile={slModel.profileId} data-sl-loaded-sha={slModel.loadedWeightsSHA256 ?? ""} data-sl-status={slModel.status} data-sl-applied-bids={slModel.appliedBids} data-sl-last-action={slModel.lastBid?.action ?? ""} data-sl-last-route={slModel.lastBid?.route ?? ""} data-sl-last-seat={slModel.lastBid?.seat ?? ""} data-sl-last-history={slModel.lastBid?.historyLength ?? ""} data-phase={game?.phase ?? 'idle'} data-turn={game?.turn ?? ''} data-controller={game && !isFinished(game) ? controllerFor(game) : ''} data-actions={game?.actions.length ?? 0}>
    <header className={styles.header}>
      <a href="#/home" className={styles.brand}><img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" /><div><strong>Bridge<span>Lab</span></strong><small>桥牌 <span>v5.2.2</span></small></div></a>
      <div className={styles.headerRight}>
        {section === 'game' && <nav aria-label="游戏导航" className={styles.sectionNavigation}>
          <a href={soloHref} aria-label="单机游戏" aria-current={page !== 'online' ? 'page' : undefined}>单机</a>
          <a href="#/online" aria-label="联机游戏" aria-current={page === 'online' ? 'page' : undefined}>联机</a>
        </nav>}
        {section === 'analysis' && <nav aria-label="分析导航" className={styles.sectionNavigation}>
          <a href="#/analysis" aria-current={page !== 'history' ? 'page' : undefined}>分析室</a>
          <a href="#/history" aria-current={page === 'history' ? 'page' : undefined}>历史牌局</a>
        </nav>}
        {page === 'table' && <div className={styles.totalScore}><small>{match?.mode === 'imp' ? '南北累计 IMP' : '南北累计原始分'}</small><b data-testid="cumulative-score">{signed(match?.mode === 'imp' ? match.totalImps : match?.totalScore ?? cumulativeScore(store))}</b></div>}
        {page === 'online' && lanRoom.canResume
          ? <button type="button" className={styles.secondaryButton} disabled={lanRoom.busy} onClick={() => setModal('leave-room-home')}>返回</button>
          : (page === 'table' || page === 'online') && <a className={styles.secondaryButton} href="#/home">返回</a>}
      </div>
    </header>
    <main key={page} className={cx(styles.main, (page === 'table' || page === 'online') && styles.tableMain, page === 'analysis' && styles.analysisMain)}>
      {page === 'learn' ? <TutorialBoundary key={routeHash}><Suspense fallback={<p role="status">正在打开课程…</p>}><TutorialPage lessonId={routeHash.split('/')[2]} /></Suspense></TutorialBoundary> : page === 'online' ? <LanRoomPage room={lanRoom} onRequestLeave={() => setModal('leave-room-lobby')} /> : page === 'home' ? <HomePage /> : page === 'setup' ? <SetupPage openModel={() => setModal('model')} /> : page === 'history' ? <HistoryPage matchId={decodeRouteId(routeHash.split('/').slice(2).join('/')) || undefined} /> : page === 'analysis' ? (routeHash.startsWith('#/analysis/review') ? <AnalysisPage /> : <LibraryPage requestedEntryId={routeHash.startsWith('#/analysis/edit/') ? decodeRouteId(routeHash.slice('#/analysis/edit/'.length)) : undefined} />) : page === 'deals' ? <DealEditorPage onStart={async deal => { await store.startCustom(deal); location.hash = '/table'; }} /> : page === 'settings' ? <SettingsPage
        store={store} appearance={appearance} offlineReady={offlineReady} update={update ?? undefined}
        install={install ? async () => { await install.prompt(); await install.userChoice; setInstall(null); } : undefined}
        openModel={() => setModal('model')} openRobots={game && !isFinished(game) && !normalImp ? openRobotSettings : undefined} openSystems={() => setModal('systems')} openHelp={() => setModal('help')}
      /> : <>{!game ? <section className={styles.welcome}>
        <div className={styles.welcomeCopy}><span className={styles.eyebrow}>YOUR SEAT IS SOUTH</span><h1>入座。<br />开始一副好牌。</h1><p>与北家搭档，对阵东西两位机器人。<br />从叫牌到最后一墩，在这里专注打桥牌。</p><button className={styles.primaryButton} aria-label="开始游戏" onClick={async () => { await store.start(); }}>开始游戏 <span>→</span></button><div className={styles.welcomeFeatures}><span>♠ 完整 52 张牌</span><span>↺ 自动保存与悔牌</span><span>◇ 缓存后离线可玩</span></div></div>
        <div className={styles.welcomeArt} aria-hidden="true"><div className={styles.miniTable}><span className={styles.miniN}>N</span><span className={styles.miniE}>E</span><span className={styles.miniW}>W</span><span className={styles.miniS}>S · YOU</span><div className={styles.welcomeCards}>{(['S', 'H', 'D', 'C'] as const).map((suit, index) => <div key={suit} style={{ transform: `rotate(${(index - 1.5) * 12}deg) translateY(${Math.abs(index - 1.5) * 8}px)` }}><CardView table seat="S" card={{ id: `${suit}14`, rank: 14, suit }} /></div>)}</div><small>BRIDGELAB</small></div></div>
      </section> : <>
        {match && <section className={styles.matchBar} aria-label="比赛进度"><div><strong>{match.mode === 'imp' ? '双桌 IMP' : '累计总分'}</strong><span>{match.assisted ? '辅助练习' : '正常比赛'}</span><span>第 {match.currentBoard}{match.mode === 'imp' ? ` / ${match.boardCount}` : ''} 副 · 已结算 {match.completedBoards} 副</span></div><div><strong aria-label={match.mode === 'imp' ? '双方 IMP 比分' : undefined}>{match.mode === 'imp' ? `我方 ${ourImps} : ${theirImps} 对方 · 净 ${signed(match.totalImps)} IMP` : `${signed(match.totalScore)} 分`}</strong><button className={styles.textButton} onClick={async () => { const id = match.id; try { await store.finishMatch(); location.hash = `/history/${encodeURIComponent(id)}`; } catch { /* Store preserves the match and displays the error. */ } }}>{match.status === 'completed' ? '查看本场结果 →' : '结束并归档'}</button></div>{normalImp && <small>正常 IMP 比赛 · 提示、悔牌与重打已关闭</small>}</section>}
        <div className={styles.boardBar}><details className={styles.toolsMenu} ref={boardTools}><summary>牌局工具</summary><div className={styles.boardControls}>
          {liveGame && !normalImp && <button type="button" className={styles.textButton} onClick={openRobotSettings}>AI 机器人设置</button>}
          {match?.mode === 'imp' && match.referenceModel && !store.referenceCloudLocal && match.boards[match.currentBoard - 1]?.referenceScoreNS == null && <button type="button" className={styles.textButton} onClick={store.useLocalReferenceBoard}>本副参考桌改用普通机器人</button>}
          <button disabled={normalImp || settledImp || resolvingClaim || !store.undo.length || (store.thinking && !store.cloudRobots)} className={styles.textButton} onClick={store.undoDecision}>↶ 悔牌</button><CloudHintButton className={styles.textButton} disabled={!hintAvailable} canSwitch={hintAvailable} busy={hintBusy} cloud={cloudHint} onHint={() => void showHint(cloudHint)} onSwitch={() => { const next = !cloudHint; setCloudHint(next); void showHint(next); }} /><button disabled={!humanTurn || !claimPosition || store.thinking || resolvingClaim} className={styles.textButton} onClick={() => {
            if (boardTools.current) boardTools.current.open = false;
            setClaimDraftPosition(claimPosition);
          }}>摊牌声称</button><button className={styles.textButton} onClick={() => setModal('scores')}>记分</button><button className={styles.textButton} onClick={() => setModal('tricks')}>墩记录</button><button disabled={normalImp || settledImp || resolvingClaim} className={styles.textButton} aria-label="重打本副" onClick={() => setModal('restart')}>↻ 重打</button>{match && <button className={styles.textButton} onClick={async () => { const id = match.id; try { await store.finishMatch(); location.hash = `/history/${encodeURIComponent(id)}`; } catch { /* Match is preserved on failure. */ } }}>结束并归档</button>}<button className={styles.textButton} onClick={() => setModal('systems')}>体系卡</button><button className={styles.textButton} data-testid="feedback-export" onClick={() => { getFeedbackRecorder().flush(); void saveFeedback(getFeedbackRecorder().bundle(game)).catch(() => useGame.setState({ notice: '反馈文件未能保存，请重试。' })); }}>反馈这副牌</button>
        </div></details></div>
        {liveGame && <ReferenceRecovery store={store} />}
        {(store.cloudRobotStatus || store.cloudRobotCanUseLocal || store.cloudRobotBlocked) && <div className={styles.cloudTurnStatus}>
          {store.cloudRobotStatus && <p className={styles.hintText} role="status" data-testid="cloud-robot-status">{store.cloudRobotStatus}</p>}
          {store.cloudRobotBlocked ? <div className={styles.cloudTurnActions}>
            <button type="button" className={styles.secondaryButton} onClick={() => void store.retryCloudRobot()}>重试本步</button>
            <button type="button" className={styles.secondaryButton} onClick={() => void store.useLocalRobotOnce()}>仅本步用普通机器人</button>
            <button type="button" className={styles.secondaryButton} onClick={() => setModal('model')}>AI 模型设置</button>
          </div> : store.cloudRobotCanUseLocal && <CloudWaitOptions onUseLocal={store.useLocalRobotOnce} />}
        </div>}
        <div className={styles.gameGrid}><div className={styles.playArea}>
          <div className={styles.statusBar} role="status" aria-live="polite"><span className={cx(styles.statusDot, humanTurn && styles.humanDot)} /><strong>{statusText}</strong><span className={styles.contractTag}>{game.contract ? <><ContractDisplay contract={game.contract} /> · {seatName[game.contract.declarer]}家庄</> : '定约待定'}</span>{game.phase === 'play' && <div className={styles.compactTrick}><span>{game.currentTrick.length ? <InlinePlays plays={game.currentTrick} /> : `${seatName[game.turn]}家首引`}</span></div>}</div>
          <Table game={game} hint={hint} trickPlays={holdingTrick ? store.trickPause!.plays : undefined} claimPanel={claimPanel} />
          {isFinished(game) && !holdingTrick && <ResultPanel key={`${game.board}:${game.seed}`} game={game} />}
          {hintText && <p className={styles.hintText} role="status" data-testid="table-hint-result">{hintText}</p>}

        </div></div>
      </>}
      {noticeText && <TransientNotice text={noticeText} onClose={store.clearNotice} tone={liveGame || /失败|无法|不能|错误|不足|损坏|不可用/.test(noticeText) ? 'error' : 'status'} />}</>}
    </main>
    <nav className={styles.bottomNavigation} aria-label="主导航">
      <a href="#/learn" aria-current={section === 'learn' ? 'page' : undefined}><TabIcon kind="learn" /><span>学习</span></a>
      <a href={soloHref} aria-current={section === 'game' ? 'page' : undefined}><TabIcon kind="game" /><span>游戏</span></a>
      <a href="#/analysis" aria-current={section === 'analysis' ? 'page' : undefined}><TabIcon kind="analysis" /><span>分析</span></a>
      <a href="#/settings" aria-current={section === 'settings' ? 'page' : undefined}><TabIcon kind="settings" /><span>设置</span></a>
    </nav>

    {(modal === 'leave-room-home' || modal === 'leave-room-lobby') && <Modal
      title={modal === 'leave-room-home' ? returnRoomWarning : '退出当前房间'}
      onClose={() => { if (!leavingRoom) setModal(null); }}>
      <p>{lanRoom.isHost ? '房主退出会关闭房间并结束本场联机牌局。' : '退出会离开当前座位，并清除本机的重连凭证。'}</p>
      <div className={styles.modalActions}>
        <button type="button" className={styles.secondaryButton} autoFocus disabled={leavingRoom} onClick={() => setModal(null)}>继续游戏</button>
        <button type="button" className={styles.primaryButton} disabled={leavingRoom || lanRoom.busy} onClick={leaveRoom}>{leavingRoom ? '正在退出…' : '退出房间'}</button>
      </div>
    </Modal>}
    {modal === 'restart' && <Modal title="重打本副" onClose={() => setModal(null)}><p>保留本副种子，恢复原始发牌和叫牌。之前各副的累计得分保留。</p><div className={styles.modalActions}><button className={styles.secondaryButton} onClick={() => setModal(null)}>取消</button><button className={styles.primaryButton} onClick={() => { store.restart(); setModal(null); }}>确认重打</button></div></Modal>}
    {modal === 'cloud-robots' && <Modal title="AI 机器人设置" onClose={() => setModal(null)}>
      <RobotModelChoice label="主桌 AI 机器人" modelLabel="主桌 AI 模型" enabled={store.cloudRobots} model={selectedRobotModel}
        models={testedRobotModels} disabled={store.hydratingAI} onToggle={enabled => store.setCloudRobots(enabled, selectedRobotModel || undefined)}
        onModel={model => { setRobotModelDraft(model); if (store.cloudRobots) store.setCloudRobots(true, model); }} />
      {store.cloudRobots && <p>AI 请求可能产生费用。</p>}
      <div className={styles.modalActions}><button className={styles.secondaryButton} onClick={() => setModal('model')}>AI 模型设置</button><button className={styles.primaryButton} onClick={() => setModal(null)}>完成</button></div>
    </Modal>}
    {modal === 'model' && <Modal title="AI 模型设置" onClose={() => setModal(null)}><CloudModelSettings onChanged={() => { resetHint(); setCloudHint(false); }} /></Modal>}
    {modal === 'systems' && <Modal title="叫牌体系卡" onClose={() => setModal(null)}><SystemCards /></Modal>}
    {modal === 'tricks' && game && <Modal title="已完成墩记录" onClose={() => setModal(null)}><PagedContent label="墩记录" pages={game.completedTricks.length ? game.completedTricks.map((trick, index) => <section><h3>第 {index + 1} 墩 · {seatName[trick.winner]}家赢</h3><p><InlinePlays plays={trick.plays} /></p></section>) : [<p>尚无已完成的墩。</p>]} /></Modal>}
    {modal === 'scores' && <Modal title="记分卡" onClose={() => setModal(null)}><p>南北视角的复式原始分累计，未与其他桌比较。</p><div className={styles.ledger}><div><b>局</b><b>定约 / 庄家</b><b>实得</b><b>南北分</b></div>{ledger.length ? ledger.slice(ledgerPage * 3, ledgerPage * 3 + 3).map(g => <div key={`${g.board}:${g.seed}`}><span>{g.board}</span><span>{g.contract ? <><ContractDisplay contract={g.contract} /> / {seatName[g.contract.declarer]} {g.claim && <small>声称</small>}</> : '四家 Pass'} <button className="ledger-analysis" aria-label={`分析第 ${g.board} 副`} onClick={() => { setModal(null); openAnalysis(g); }}>分析 →</button></span><span>{g.contract ? g.result?.declarerTricks : '—'}</span><strong>{signed(g.result?.scoreNS ?? 0)}</strong></div>) : <p>第一副结束后将在这里记录。</p>}</div><div className={styles.pager}><button disabled={!ledgerPage} onClick={() => setLedgerPage(ledgerPage - 1)}>‹</button><span>{ledgerPage + 1} / {Math.max(1, Math.ceil(ledger.length / 3))}</span><button disabled={(ledgerPage + 1) * 3 >= ledger.length} onClick={() => setLedgerPage(ledgerPage + 1)}>›</button></div><p className={styles.ledgerTotal}>累计 <b>{signed(cumulativeScore(store))}</b></p></Modal>}
    {modal === 'help' && <Modal title="关于 BridgeLab" onClose={() => setModal(null)}><div className={styles.helpText}><p>你坐南家，与北家搭档。点击叫品，轮到自己或自己控制的明手时，点击亮起的牌出牌。首攻后明手公开，手中有首引花色时必须跟牌。</p><h3>保存、牌例与悔牌</h3><p>每次动作后自动保存。牌例工作台可逐张分配四家手牌，保存后进入正常叫牌、打牌和分析。悔牌、重打和刷新会保留自定义发牌。</p><h3>叫牌体系</h3><p>可选标准（SAYC）、自然（Natural）和精确（Precise）。Natural采用二盖一进局逼叫与Drury等常用约定。四位牌手使用同一套约定，换体系从下一副、新牌局或重打时生效。</p><button className={styles.secondaryButton} onClick={() => setModal('systems')}>查看叫牌体系卡</button><h3>实战打牌 AI</h3><p>机器人根据公开叫牌、明手和已打牌判断出牌，不读取对手的隐藏手牌。</p><h3>摊牌声称</h3><p>轮到南北方行动时可声称余下若干墩，声称窗口会公开声称方余牌和已公开的明手。本地 DDS 作为独立裁定者查看完整四家牌；可保证时直接结算，过高时拒绝且牌局不变。机器人提出声称时也会先摊开自身余牌，由你选择同意或拒绝。逐墩分析保留声称前的全部实际出牌，并在声称位置截断。</p><h3>逐墩双明手分析</h3><p>完整打完、声称结算或四家 Pass 后均可进入分析室。完整牌局逐张回放；声称牌局在声称位置截断；四家 Pass 的牌局先展示双明手总表，并可选择假设定约和庄家继续试打。分支不会修改原局和累计得分。</p><h3>电脑端离线使用</h3><p>首次打开并载入后可继续离线游戏。清理应用数据会删除本地牌局与牌例，请先导出备份。</p></div></Modal>}
  </div>;
}


