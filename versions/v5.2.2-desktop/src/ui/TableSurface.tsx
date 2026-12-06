import { type ReactNode, type CSSProperties } from 'react';
import { type Card, type Seat, type Vulnerability, isVulnerable, SEATS, SUITS } from '../core/types';
import { cardLabel, rankLabel, seatName, suitName, vulnerabilityName } from './format';
import { SuitGlyph } from './SuitGlyph';
import styles from './TableSurface.module.css';

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

type PositionForSeat = Partial<Record<Seat, Seat>>;
type Board = { board: number; dealer: Seat; vulnerability: Vulnerability };

function BoardMarker({ board, dealer, vulnerability, positionForSeat }: Board & { positionForSeat?: PositionForSeat }) {
  const label = `第 ${board} 副 · ${vulnerabilityName[vulnerability]} · ${seatName[dealer]}家发牌`;
  const boardNumber = String(board);
  return <div className={styles.boardMarker} role="img" aria-label={label} title={label} data-testid="table-board">
    <span className={styles.boardNumber} aria-hidden="true" data-testid="table-board-number" style={{ '--board-digit-count': boardNumber.length } as CSSProperties}>{boardNumber}</span>
    {SEATS.map(seat => <span key={seat} className={styles.boardEdge} aria-hidden="true"
      data-board-edge={seat} data-position={positionForSeat?.[seat] ?? seat}
      data-vulnerable={isVulnerable(vulnerability, seat)} data-dealer={seat === dealer || undefined}>
      {seat === dealer && <span className={styles.dealerBadge} data-testid="table-dealer">D</span>}
    </span>)}
  </div>;
}

/** Shared view shell. Slots retain their actual compass seats; no game rules live here. */
export function TableSurface({ board, positionForSeat, north, east, west, south, center, claimPanel, panel, auctionHistory, score, phase, className, testId = 'bridge-table' }: {
  board: Board; positionForSeat?: PositionForSeat; north: ReactNode; east: ReactNode; west: ReactNode; south: ReactNode; center?: ReactNode;
  claimPanel?: ReactNode; panel?: ReactNode; auctionHistory?: ReactNode; score?: ReactNode; phase?: string; className?: string; testId?: string;
}) {
  const aroundTable = phase === 'play' || phase === 'complete';
  return <section className={cx(styles.surface, aroundTable && styles.playingSurface, className)} data-phase={phase} aria-label="四方桥牌桌" data-testid={testId}>
    <div className={styles.felt} data-testid="table-felt">
      <BoardMarker board={board.board} dealer={board.dealer} vulnerability={board.vulnerability} positionForSeat={positionForSeat} />
      <div className={styles.north}>{north}</div><div className={styles.west}>{west}</div>
      <div className={styles.center} data-testid={aroundTable ? 'table-play-area' : undefined}>
        {center ?? (phase === 'auction' && <div className={styles.auctionCenter} aria-hidden="true"><SuitGlyph suit="S" /></div>)}
      </div><div className={styles.east}>{east}</div>
      {claimPanel && <div className={styles.claimSlot}>{claimPanel}</div>}
      {aroundTable && <div className={styles.south}>{south}</div>}
    </div>
    {!aroundTable && <div className={styles.south}>{south}</div>}
    {(auctionHistory || score || panel) && <aside className={styles.rail} data-score={!!score || undefined} aria-label="牌局操作与记录">
      {score && <div className={styles.score}>{score}</div>}
      {auctionHistory && <div className={styles.auctionHistory} data-testid="persistent-auction-history">{auctionHistory}</div>}
      {panel && <div className={styles.panel}>{panel}</div>}
    </aside>}
  </section>;
}

export function PlayingCard({ card, seat, disabled = true, onClick, suggested = false, table = false, unplayable = false, testId }: {
  card: Card; seat?: Seat; disabled?: boolean; onClick?: () => void; suggested?: boolean;
  table?: boolean; unplayable?: boolean; testId?: string;
}) {
  const className = cx(styles.card, suggested && styles.suggested, table && styles.tableCard, unplayable && styles.unplayable);
  const body = <><span className={styles.corner}><b>{rankLabel(card.rank)}</b><SuitGlyph suit={card.suit} /></span><span className={styles.pip}><SuitGlyph suit={card.suit} /></span><span className={styles.bottom}>{rankLabel(card.rank)}</span></>;
  return table ? <div className={className} data-suit={card.suit} aria-label={cardLabel(card)} data-testid={testId}>{body}</div>
    : <button type="button" className={className} data-suit={card.suit} disabled={disabled} onClick={onClick}
      aria-label={`${seat ? seatName[seat] + ' ' : ''}${cardLabel(card)}`} data-card={card.id} data-seat={seat} data-recommended={suggested} data-testid={testId}>{body}</button>;
}

export function CardHand({ cards, seat, position = seat, isDummy = false, exposedByClaim = false, hidden = false, hiddenCount, active = false, label, legalCardIds = [], onPlay, suggestedId, showCount = false, hcp, testId }: {
  cards: Card[]; seat: Seat; position?: Seat; isDummy?: boolean; exposedByClaim?: boolean; hidden?: boolean; hiddenCount?: number; active?: boolean; label?: string;
  legalCardIds?: string[]; onPlay?: (id: string) => void; suggestedId?: string | null; showCount?: boolean; hcp?: number; testId?: string;
}) {
  const count = hiddenCount ?? cards.length;
  if (hidden) return <div className={styles.hiddenHand} role="group" aria-label={`${seatName[seat]}家 ${count} 张隐藏手牌`}>
    <div className={styles.backs} aria-hidden="true">{Array.from({ length: Math.min(count, 4) }, (_, i) => <i key={i} />)}</div><span data-card-count aria-hidden="true">{count}</span>
  </div>;
  const sorted = [...SUITS].reverse().flatMap(suit => cards.filter(card => card.suit === suit).sort((a, b) => b.rank - a.rank));
  const side = position === 'E' || position === 'W';
  const renderCard = (card: Card) => <PlayingCard key={card.id} card={card} seat={seat} disabled={!onPlay || !legalCardIds.includes(card.id)}
    unplayable={active && !legalCardIds.includes(card.id)} onClick={() => onPlay?.(card.id)} suggested={suggestedId === card.id} />;
  return <section className={cx(styles.hand, isDummy ? styles.dummyHand : styles.playerHand, side && isDummy && styles.sideHand, exposedByClaim && styles.claimHand, exposedByClaim && side && !isDummy && styles.sideClaimHand, active && styles.activeHand)} data-seat={seat} data-position={position} data-layout={isDummy ? 'dummy' : 'player'} data-claim-exposed={exposedByClaim || undefined} aria-label={label ?? '公开手牌'} aria-description={`${count} 张`} data-testid={testId ?? `table-hand-${seat}`} style={{ '--card-count': Math.max(1,cards.length) } as CSSProperties}>
    <div className={styles.cards}>{isDummy ? [...SUITS].reverse().map(suit => {
      const suited = sorted.filter(card => card.suit === suit);
      return <div className={styles.suitRow} key={suit} data-suit={suit} data-empty={!suited.length || undefined} data-long={suited.length>6 || undefined} data-testid={`table-suit-${seat}-${suit}`} aria-label={`${seatName[seat]}家明手${suitName[suit]}`} style={{ '--suit-count': Math.max(1,suited.length) } as CSSProperties}>{suited.length ? suited.map(renderCard) : <span className={styles.voidSuit}><SuitGlyph suit={suit} /> —</span>}</div>;
    }) : sorted.map(renderCard)}</div>
    {(showCount || hcp !== undefined) && <div className={styles.handMeta}>
      {showCount && <span data-card-count aria-hidden="true">{count}</span>}
      {hcp !== undefined && <span>{hcp} HCP</span>}
    </div>}
  </section>;
}

export function SeatStation({ seat, position = seat, label, detail, call, active, vulnerable, dummy, children }: {
  seat: Seat; position?: Seat; label?: string; detail?: string; call?: ReactNode; active?: boolean; vulnerable?: boolean; dummy?: boolean; children?: ReactNode;
}) {
  const seatLabel = [label ?? `${seatName[seat]}家`, dummy && '明手', detail].filter(Boolean).join(' · ');
  return <div className={cx(styles.station, active && styles.activeStation)} role="group" aria-label={seatLabel}
    data-seat={seat} data-position={position} data-turn={active || undefined} data-testid={`table-seat-${seat}`}>
    <div className={styles.stationName}>
      <span className={styles.seatMarker}>
        <span className={styles.seatDisc} data-seat-label data-vulnerable={vulnerable || undefined} data-dummy={dummy || undefined} aria-hidden="true">{seat}</span>
        {active && <span className={styles.turn} role="img" aria-label="当前轮次">●</span>}
      </span>
      {call && <span className={styles.callChip} aria-label="最近叫品">{call}</span>}
    </div>
    {children}
  </div>;
}

export function CurrentTrick({ plays, positionForSeat }: { plays: { seat: Seat; card: Card }[]; positionForSeat?: PositionForSeat }) {
  return <div className={styles.currentTrick} role="group" aria-label="本墩" data-testid="current-trick"><div className={styles.trickCards}>
    {plays.map(play => <div key={play.seat} className={styles[`played${positionForSeat?.[play.seat] ?? play.seat}`]} data-seat={play.seat}><PlayingCard card={play.card} seat={play.seat} table /></div>)}
  </div></div>;
}
