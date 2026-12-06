import { bidValue, legalCalls, sameCall } from '../core/auction';
import { sortCards } from '../core/deal';
import { legalCards } from '../core/play';
import { partnerOf, SEATS, sideOf, SUITS, type Call, type Card, type PlayedCard, type Seat } from '../core/types';
import { agreementVersionFor } from './bid-strategy';
import {
  analyzeAuctionSemantics, isNaturalNoTrumpAt, pendingResponseViolation, publicCallMeaningAt,
  publicKeycardTrumpAt, publicPendingResponse, publicPenaltyConversionBefore, publicPlayerConstraints, type PublicCallMeaning,
  type PublicPendingResponse
} from './bidding-semantics';
import { cloudDecide, CloudError, type CloudMessage } from './cloud-client';
import { cloudBidFacts, cloudBidPublicDescriptionAt, cloudBidPublicMeaningAt } from './cloud-bid-context';
import { buildCompactCloudBid } from './cloud-bid-request';
import { cloudPlayFacts, cloudPlayPlanningMoment, cloudVisibleDummy } from './cloud-play-context';
import { cloudBiddingSkill, cloudPlayingSkill } from './cloud-turn-skills';
import { ATTITUDE_AGREEMENT, isAttitudeOpportunity } from './defensive-attitude';
import type { BiddingObservation, Observation, PlayObservation } from './observation';
import { countedStandardReply, standardAceContext, standardReplyActor } from './standard-aces';
import { countKeycards, hasTrumpQueen, rkcb1430Response } from './suit-evaluation';
import { SYSTEMS, type BiddingSystem } from './systems';

export interface FullCloudTurnOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  agreementVersion?: string;
  auctionSource?: 'contract-only';
  plan?: string;
  planPly?: number;
  planKeeps?: readonly string[];
  playContext?: 'facts-only';
  scoring?: 'total' | 'imp';
  onRequest?: () => void;
  purpose?: 'robot' | 'hint';
  model?: string;
  claimOffer?: { tricks: number; line: string };
  /** null starts a fresh robot conversation. undefined retains the one-shot request. */
  history?: CloudSeatHistory | null;
}

export interface FullCloudDecision {
  action: Call | string;
  reason: string;
  publicCallMeaning?: string;
  plan?: string;
  planKeeps?: string[];
  claim?: { tricks: number; line: string };
  history?: CloudSeatHistory;
}

interface CloudHistoryCursor {
  controller: Seat;
  phase: Observation['phase'];
  auctionLength: number;
  playPly: number;
  completeTricks: number;
  dummyRevealed: boolean;
  promiseSnapshots: Record<Seat, string | undefined>;
}

export interface CloudSeatHistory extends CloudHistoryCursor {
  messages: readonly CloudMessage[];
  /** A compacted prefix for requests. The exact originals stay in messages. */
  wire?: { through: number; messages: readonly CloudMessage[] };
}

interface DecisionRequest {
  messages: CloudMessage[];
  cursor?: CloudHistoryCursor;
  compact?: () => CloudMessage[];
}

interface BidOffer { id: string; call: Call; meaning: PublicCallMeaning }
interface CardOffer { id: string }
type TurnOffer = { phase: 'auction'; calls: BidOffer[]; requiredReplies?: string[]; publishMeaning: boolean }
  | { phase: 'play'; cards: CardOffer[]; claimOffer?: FullCloudTurnOptions['claimOffer'] };

const bridgeIdentity = [
  '你正在参加一副复式合约桥牌（Duplicate Contract Bridge）。只负责decisionCard指定的座位；庄家操作本手和亮出的明手。',
  '以最新decisionCard和公开事实作决定。旧回复是分析；叫牌承诺是推断。按时间顺序合并auctionDelta、publicPromisesDelta、playedDelta和trickWinnersDelta。',
  '只输出一个JSON对象。action为当前合法动作的ID，reason用中文说明分析。出牌可用plan对象记录续打line和须保留的可见牌ID数组keep。',
  '仅在提供claimOffer时可照录为claim，并仍须给出合法出牌action。其余回合省略claim。'
].join('\n');
const correction = '前次回复未通过格式、合法动作或应叫义务校验。请从本轮合法动作中重新选择，并按规定的JSON字段返回。';
const seatLabel = { N: '北家', E: '东家', S: '南家', W: '西家' } as const;
const strainLabel = { C: '♣', D: '♦', H: '♥', S: '♠', NT: 'NT' } as const;
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const idOf = (call: Call) => call.kind === 'bid' ? `${call.level}${call.strain}` : call.kind;
const cardIds = (cards: Card[]) => sortCards(cards).map(card => card.id);
const playIds = (plays: PlayedCard[]) => plays.map(({ seat, card }) => [seat, card.id]);

function textField(value: unknown): string | undefined {
  if (typeof value !== 'string' || invalidText.test(value)) return undefined;
  return value.trim() || undefined;
}

function bidOffer(obs: BiddingObservation, system: BiddingSystem): BidOffer[] {
  if (obs.seat !== obs.actingSeat) throw new CloudError('invalid_observation');
  return legalCalls(obs.auction, obs.seat).map(call => ({ id: idOf(call), call,
    meaning: cloudBidPublicMeaningAt([...obs.auction, { seat: obs.seat, call }], obs.auction.length, system) }));
}

function cardOffer(obs: PlayObservation): CardOffer[] {
  const dummy = cloudVisibleDummy(obs);
  const hand = obs.actingSeat === obs.contract.dummy
    ? obs.seat === obs.contract.declarer && dummy?.cards
    : obs.seat === obs.actingSeat && obs.hand;
  if (!hand) throw new CloudError('invalid_observation');
  return cardIds(legalCards(hand, obs.currentTrick)).map(id => ({ id }));
}

function exactPendingReplies(obs: BiddingObservation, pending: PublicPendingResponse, calls: BidOffer[]): BidOffer[] {
  const matches = (call: Call) => calls.filter(offer => sameCall(offer.call, call));
  const trump = pending.trump;
  switch (pending.kind) {
    case 'stayman': {
      const major = (['H', 'S'] as const).find(suit => obs.hand.filter(card => card.suit === suit).length >= 4);
      return calls.filter(({ call }) => call.kind === 'bid' && call.strain === (major ?? 'D'));
    }
    case 'keycard':
      return trump ? matches(rkcb1430Response(countKeycards(obs.hand, trump), hasTrumpQueen(obs.hand, trump))) : calls;
    case 'queen':
    case 'king': {
      if (!trump) return calls;
      if (pending.kind === 'queen' && !hasTrumpQueen(obs.hand, trump)) return matches({ kind: 'bid', level: 5, strain: trump });
      const kings = calls.filter(({ call }) => call.kind === 'bid' && call.level === 6 && call.strain !== trump
        && obs.hand.some(card => card.suit === call.strain && card.rank === 13));
      const lowest = kings.sort((a, b) => bidValue(a.call) - bidValue(b.call))[0];
      return lowest ? [lowest] : matches({ kind: 'bid', level: 6, strain: trump });
    }
    case 'feature': {
      if (!trump) return calls;
      const features = calls.filter(({ call, meaning }) => call.kind === 'bid' && call.strain !== trump
        && meaning.role === 'weak-feature-answer' && hcp(obs.hand) >= (meaning.hcpRange?.min ?? Infinity)
        && obs.hand.some(card => card.suit === call.strain && card.rank >= 13));
      return features.length ? features : matches({ kind: 'bid', level: 3, strain: trump });
    }
    default:
      return calls;
  }
}

const hcp = (hand: Card[]) => hand.reduce((sum, card) => sum + Math.max(0, card.rank - 10), 0);

function requiredBidReplies(obs: BiddingObservation, system: BiddingSystem, calls: BidOffer[]): string[] | undefined {
  const { auction, seat, hand } = obs;
  const standard = standardAceContext(auction, system, publicKeycardTrumpAt, isNaturalNoTrumpAt);
  if (standard && standardReplyActor(standard, seat)) {
    const count = hand.filter(card => card.rank === (standard.phase === 'king-ask' ? 13 : 14)).length;
    const answer = countedStandardReply(standard, count);
    return answer && calls.some(({ call }) => sameCall(call, answer)) ? [idOf(answer)] : [];
  }

  const state = analyzeAuctionSemantics(auction, seat, system);
  const pending = publicPendingResponse(auction, seat, system);
  if (pending) {
    const matches = calls.filter(({ call, meaning }) => !pendingResponseViolation(pending, call, meaning.artificial, meaning.role));
    return exactPendingReplies(obs, pending, matches).map(({ id }) => id);
  }

  if (!state.mustBid || state.convention === 'takeout-response' && publicPenaltyConversionBefore(auction, seat, system)) return undefined;

  if (state.convention === 'michaels-advance' || state.convention === 'unusual-advance') {
    return calls.filter(({ meaning }) => meaning.defined && (meaning.role === 'two-suit-choice'
      || meaning.role === 'michaels-inquiry')).map(({ id }) => id);
  }
  if (state.convention === 'michaels-inquiry') {
    return calls.filter(({ call, meaning }) => call.kind === 'bid' && meaning.role === 'michaels-minor-answer'
      && hand.filter(card => card.suit === call.strain).length >= 5).map(({ id }) => id);
  }

  let lastAction = auction.length - 1;
  while (auction[lastAction]?.call.kind === 'pass') lastAction--;
  const partnerMeaning = lastAction >= 0 && auction[lastAction].seat === partnerOf(seat)
    ? publicCallMeaningAt(auction, lastAction, system) : undefined;
  const naturalSystem = system === 'sayc' || system === 'two-over-one';
  if (naturalSystem && state.convention === 'strong-opening' && partnerMeaning?.role === 'strong-opening') {
    const waiting = calls.find(({ id }) => id === '2D');
    if (waiting) return [waiting.id];
  }
  if (naturalSystem && state.convention === 'strong-suit-rebid') {
    const negative = calls.filter(({ meaning }) => meaning.artificial && meaning.intent === 'answer'
      && meaning.hcpRange?.min === 0 && meaning.hcpRange.max === 3);
    if (negative.length) return (hcp(hand) <= 3 ? negative : calls.filter(offer => offer.call.kind !== 'pass'
      && !negative.includes(offer))).map(({ id }) => id);
  }
  if (system === 'precision' && partnerMeaning?.role === 'precision-inquiry') {
    const points = hcp(hand);
    return calls.filter(({ meaning }) => meaning.role === 'precision-answer'
      && (!meaning.hcpRange || points >= meaning.hcpRange.min && points <= meaning.hcpRange.max)
      && SUITS.every(suit => {
        const length = hand.filter(card => card.suit === suit).length;
        return length >= (meaning.suitMinimums[suit] ?? 0) && length <= (meaning.suitMaximums?.[suit] ?? 13);
      })).map(({ id }) => id);
  }
  return calls.filter(({ call }) => call.kind !== 'pass').map(({ id }) => id);
}

function createOffer(obs: Observation, system: BiddingSystem, options: FullCloudTurnOptions): TurnOffer {
  if (obs.phase === 'auction') {
    const calls = bidOffer(obs, system);
    const requiredReplies = requiredBidReplies(obs, system, calls);
    if (!calls.length || requiredReplies?.length === 0) throw new CloudError('invalid_observation');
    return { phase: 'auction', calls, requiredReplies, publishMeaning: options.purpose === 'robot' };
  }
  const cards = cardOffer(obs);
  if (!cards.length) throw new CloudError('invalid_observation');
  const claimOffer = options.purpose === 'robot' ? options.claimOffer : undefined;
  return { phase: 'play', cards, ...(claimOffer && { claimOffer }) };
}

function playDecisionCard(obs: PlayObservation, facts: ReturnType<typeof cloudPlayFacts>,
  planRefresh: readonly string[], legalCards: CardOffer[], cardingOpportunity: boolean) {
  const { level, strain, doubled, dummy } = obs.contract;
  const trickNumber = obs.completedTricks.length + 1;
  const cardNumber = obs.currentTrick.length + 1;
  const contract = `${level}${strainLabel[strain]}${doubled === 2 ? 'XX' : doubled === 1 ? 'X' : ''}`;
  const role = obs.seat === obs.contract.declarer ? '庄家' : '防守方';
  const acting = obs.actingSeat === obs.seat ? '现在轮到你出牌' : `现在由你操作${seatLabel[obs.actingSeat]}明手`;
  const dummyHand = cloudVisibleDummy(obs);
  return {
    identity: `你是${seatLabel[obs.seat]}${role}。${seatLabel[dummy]}是明手。定约${contract}，第${trickNumber}墩第${cardNumber}张。${acting}。`,
    task: role === '防守方'
      ? '先核对还有几墩能击宕，比较兑现、回攻和转攻。'
      : strain === 'NT'
        ? '先数还要补几墩。如果必须让出牌权，比较哪家进手后能兑现长套或回攻。'
        : '先数还要补几墩，再核对调将、保留将吃和进手的顺序。',
    factsNow: {
      hand: cardIds(obs.hand),
      dummy: dummyHand && { seat: dummyHand.seat, cards: cardIds(dummyHand.cards) },
      ...(obs.exposedHands?.length && { exposedHands: obs.exposedHands.map(({ seat, cards }) => ({ seat, cards: cardIds(cards) })) }),
      goal: role === '庄家' ? { declarerNeeds: facts.declarerNeeds, remainingLossBudget: facts.declarerLossBudget }
        : { defenderNeeds: facts.defenderNeeds },
      currentTrick: playIds(obs.currentTrick),
      ...(legalCards.length === 1 && { forcedCard: legalCards[0].id }),
      ...(planRefresh.length > 0 && { planRefresh })
    },
    skill: cloudPlayingSkill(obs, cardingOpportunity)
  };
}

function acceptedActions(messages: readonly CloudMessage[]): string[] {
  return messages.flatMap(({ role, content }) => {
    if (role !== 'assistant') return [];
    const action = JSON.parse(content)?.action;
    return typeof action === 'string' ? [action] : [];
  });
}

function decisionMessages(obs: Observation, offer: TurnOffer, system: BiddingSystem, options: FullCloudTurnOptions): DecisionRequest {
  const agreementVersion = options.agreementVersion ?? agreementVersionFor(system);
  const fixedContract = obs.phase === 'play'
    && (options.auctionSource === 'contract-only' || agreementVersion.startsWith('tutorial-'));
  const auction = obs.auction.map(({ seat, call }, index) => {
    if (fixedContract) return [seat, idOf(call)];
    const meaning = cloudBidPublicMeaningAt(obs.auction, index, system);
    return [seat, idOf(call), meaning.role, meaning.artificial, meaning.forcing];
  });
  const publicState = {
    board: obs.board, vulnerability: obs.vulnerability, scoring: options.scoring ?? 'total', system, agreementVersion,
    auctionSource: fixedContract ? 'contract-only' : 'played', auction,
    publicPromises: fixedContract ? {} : Object.fromEntries(SEATS.map(seat => {
      const { hcpRange, suitMinimums, suitMaximums, supportRanges, stopperSources, controlSuits } =
        publicPlayerConstraints(obs.auction, seat, system);
      return [seat, { hcpRange, suitMinimums, suitMaximums, supportRanges, stopperSources, controlSuits }];
    }))
  };
  const perspective = { purpose: options.purpose ?? 'robot', controller: obs.seat, actingSeat: obs.actingSeat, hand: cardIds(obs.hand) };
  const previous = options.history;
  if (previous && (previous.controller !== obs.seat || previous.auctionLength > auction.length
      || previous.phase === 'play' && obs.phase !== 'play')) throw new CloudError('invalid_observation');
  const delta = (decisionCard: unknown, actionFacts: Record<string, unknown>): DecisionRequest => {
    const played = obs.phase === 'play' ? [...obs.completedTricks.flatMap(trick => trick.plays), ...obs.currentTrick] : [];
    const completed = obs.phase === 'play' ? obs.completedTricks : [];
    const dummy = obs.phase === 'play' ? cloudVisibleDummy(obs) : null;
    if (previous && (previous.playPly > played.length || previous.dummyRevealed && !dummy)) throw new CloudError('invalid_observation');
    const { auction: _auction, publicPromises, ...boardContext } = publicState;
    const promiseSnapshots = { N: undefined, E: undefined, S: undefined, W: undefined } as Record<Seat, string | undefined>;
    const promiseDelta: Record<string, unknown> = {};
    for (const [seat, promises] of Object.entries(publicPromises)) {
      const key = seat as Seat;
      const current = JSON.stringify(promises);
      promiseSnapshots[key] = current;
      if (previous?.promiseSnapshots[key] !== current) promiseDelta[key] = promises;
    }
    const auctionDelta = auction.slice(previous?.auctionLength ?? 0);
    const playedDelta = playIds(played.slice(previous?.playPly ?? 0));
    const trickWinnersDelta = completed.slice(previous?.completeTricks ?? 0).map(trick => trick.winner);
    const current = {
      decisionCard, phase: obs.phase, controller: obs.seat, actingSeat: obs.actingSeat, playPly: played.length,
      ...actionFacts
    };
    const ownHand = { atPly: played.length, cards: perspective.hand };
    const dummySnapshot = dummy && { seat: dummy.seat, atPly: played.length, cards: cardIds(dummy.cards) };
    const update = {
      ...current,
      ...(!previous && { boardContext, ownHand }),
      ...(auctionDelta.length > 0 && { auctionDelta }),
      ...(Object.keys(promiseDelta).length > 0 && { publicPromisesDelta: promiseDelta }),
      ...(playedDelta.length > 0 && { playedDelta }),
      ...(trickWinnersDelta.length > 0 && { trickWinnersDelta }),
      ...(dummySnapshot && !previous?.dummyRevealed && { dummyRevealed: dummySnapshot })
    };
    const systemMessage: CloudMessage = { role: 'system', content: bridgeIdentity };
    return {
      messages: [...(previous?.messages ?? [systemMessage]),
        { role: 'user', content: JSON.stringify(update) }],
      cursor: { controller: obs.seat, phase: obs.phase, auctionLength: auction.length, playPly: played.length,
        completeTricks: completed.length, dummyRevealed: !!dummy, promiseSnapshots },
      ...(previous && { compact: () => [
        systemMessage,
        { role: 'user', content: JSON.stringify({
          ...current, priorPlanPly: undefined, boardContext, ownHand,
          auctionDelta: auction, publicPromisesDelta: publicPromises, playedDelta: playIds(played),
          trickWinnersDelta: completed.map(trick => trick.winner),
          ...(dummySnapshot && { dummyRevealed: dummySnapshot }),
          acceptedActions: acceptedActions(previous.messages),
          contextRefresh: '提供了本步所需的完整公开记录，以及你此前接受的动作；请按最新事实重新判断和制定续打计划。'
        }) }
      ] as CloudMessage[] })
    };
  };
  if (obs.phase === 'play' && offer.phase === 'play') {
    const dummy = cloudVisibleDummy(obs);
    const carding = obs.carding?.agreement === ATTITUDE_AGREEMENT ? {
      agreement: ATTITUDE_AGREEMENT, robotSeats: SEATS.filter(seat => obs.carding?.robotSeats.includes(seat)),
      fromPlayPly: obs.carding.fromPlayPly ?? 0,
      opportunity: obs.carding.robotSeats.includes(obs.actingSeat) && isAttitudeOpportunity({ ...obs,
        legalCards: (obs.seat === obs.actingSeat ? obs.hand : dummy?.cards ?? [])
          .filter(card => offer.cards.some(({ id }) => card.id === id)) })
    } : { agreement: 'none' as const };
    const usePlan = options.playContext !== 'facts-only';
    const priorPlan = usePlan ? textField(options.plan) : undefined;
    const planRefresh = usePlan && dummy && obs.seat === obs.contract.declarer
      && obs.contract.strain === 'NT' && obs.completedTricks.length < 9 && offer.cards.length > 1
      ? cloudPlayPlanningMoment(obs, priorPlan ? options.planPly : undefined, options.planKeeps) : [];
    const playFacts = cloudPlayFacts(obs);
    const decisionCard = playDecisionCard(obs, playFacts, planRefresh, offer.cards, carding.opportunity === true);
    const contract = { level: obs.contract.level, strain: obs.contract.strain, doubled: obs.contract.doubled,
      declarer: obs.contract.declarer, dummy: obs.contract.dummy, leader: obs.contract.leader };
    const tricksWon = { NS: obs.tricksWon.NS, EW: obs.tricksWon.EW };
    const playOffers = {
      legalCards: offer.cards, playFacts, ...(offer.claimOffer && { claimOffer: offer.claimOffer }),
      ...(planRefresh.length > 0 && { planRefresh }),
      howToRead: '牌ID用C/D/H/S加点数，11=J、12=Q、13=K、14=A。unseenCount为该花色暗手剩余张数。topVisibleCards按点数由高至低列出连续的明确可见牌，兑现须核对进手和将吃。priorPlanPly引用该出牌步的旧计划，请用最新事实复核。planRefresh出现时可更新计划。'
    };
    if (options.history !== undefined) return delta(decisionCard, {
      contract, tricksWon, handSizes: obs.handSizes, carding, ...playOffers,
      // The plan remains in its original assistant message. Repeat only a reference to its position.
      ...(priorPlan && { priorPlanPly: options.planPly })
    });
    return { messages: [
      { role: 'system', content: bridgeIdentity },
      { role: 'user', content: JSON.stringify({ decisionCard, ...publicState, contract,
        completedTricks: obs.completedTricks.map(trick => ({ plays: playIds(trick.plays), winner: trick.winner })),
        currentTrick: playIds(obs.currentTrick), tricksWon, handSizes: obs.handSizes, carding }) },
      { role: 'user', content: JSON.stringify({ ...perspective, dummy: dummy && { seat: dummy.seat, cards: cardIds(dummy.cards) },
        ...playOffers, priorPlan,
        ...(priorPlan && options.planKeeps?.length ? { priorPlanKeeps: options.planKeeps } : {}) }) }
    ] };
  }
  if (obs.phase !== 'auction' || offer.phase !== 'auction') throw new CloudError('invalid_observation');
  const bidFacts = cloudBidFacts(obs, publicState.publicPromises[partnerOf(obs.seat)]?.suitMinimums);
  const { legalCalls, callNotes, priority } = buildCompactCloudBid(offer.calls, bidFacts, offer.requiredReplies);
  const decisionCard = {
    identity: `你是${seatLabel[obs.seat]}，现在由你叫牌。本桌使用${SYSTEMS[system].name}。`,
    task: offer.requiredReplies?.length ? '先履行本轮应叫义务。' : '先核对本步可能改变选择的事实，再比较叫品。',
    factsNow: { hand: perspective.hand, ...priority },
    skill: cloudBiddingSkill(obs, system, bidFacts, offer.requiredReplies)
  };
  const bidOffers = {
    bidFacts, legalCalls, callNotes, requiredReplies: offer.requiredReplies,
    howToRead: '叫牌记录依次为座位、叫品ID、角色、人工标识、逼叫级别。legalCalls列出所有合法ID，callNotes补充已定义含义。必须从requiredReplies选择本轮应叫；没有该字段时从legalCalls选择。',
    ...(offer.publishMeaning && {
      publicMeaningByAction: Object.fromEntries(offer.calls.map(({ id, meaning }) => [id, meaning.role])),
      publicMeaningInstruction: '将所选action对应的publicMeaningByAction代码作为JSON字段publicMeaning。这个字段只声明本体系的公开叫牌含义，不能填入手牌、叫牌理由或其他分析。reason供你自己延续分析。'
    })
  };
  if (options.history !== undefined) return delta(decisionCard, bidOffers);
  return { messages: [
    { role: 'system', content: bridgeIdentity },
    { role: 'user', content: JSON.stringify({ decisionCard, ...publicState }) },
    { role: 'user', content: JSON.stringify({ ...perspective, ...bidOffers }) }
  ] };
}

function parseDecision(content: string, offer: TurnOffer, obs: Observation, system: BiddingSystem): FullCloudDecision {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new CloudError('invalid_response');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('action' in value) || !('reason' in value)
      || Object.keys(value).some(key => key !== 'action' && key !== 'reason'
        && (offer.phase === 'auction' ? key !== 'publicMeaning' || !offer.publishMeaning : key !== 'plan' && key !== 'claim'))) {
    throw new CloudError('invalid_response');
  }
  const reason = textField(value.reason);
  if (!reason) throw new CloudError('invalid_response');
  if (offer.phase === 'auction') {
    const selected = offer.calls.find(call => call.id === value.action);
    if (!selected || offer.requiredReplies && !offer.requiredReplies.includes(selected.id)) throw new CloudError('invalid_response');
    // Render the agreed convention for the selected call. Never publish model prose.
    const publicCallMeaning = offer.publishMeaning && 'publicMeaning' in value && value.publicMeaning === selected.meaning.role
      ? cloudBidPublicDescriptionAt([...obs.auction, { seat: obs.seat, call: selected.call }], obs.auction.length, system)
      : undefined;
    return { action: selected.call, reason, ...(publicCallMeaning && { publicCallMeaning }) };
  }
  const selected = offer.cards.find(card => card.id === value.action);
  if (!selected) throw new CloudError('invalid_response');
  const note = 'plan' in value ? value.plan : undefined;
  const structured = note && typeof note === 'object' && !Array.isArray(note) ? note : undefined;
  const plan = textField(structured && 'line' in structured ? structured.line : note);
  const visible = obs.phase === 'play' ? new Set(cardIds([...obs.hand, ...(cloudVisibleDummy(obs)?.cards ?? [])])) : new Set<string>();
  const keep = structured && 'keep' in structured && Array.isArray(structured.keep)
    ? [...new Set(structured.keep.filter((id): id is string => typeof id === 'string' && id !== selected.id && visible.has(id)))] : [];
  const requested = 'claim' in value ? value.claim : undefined;
  const claim = offer.claimOffer && requested && typeof requested === 'object' && !Array.isArray(requested)
    && Object.keys(requested).length === 2
    && 'tricks' in requested && requested.tricks === offer.claimOffer.tricks
    && 'line' in requested && requested.line === offer.claimOffer.line ? offer.claimOffer : undefined;
  return { action: selected.id, reason, ...(plan && { plan, ...(keep.length > 0 && { planKeeps: keep }) }),
    ...(claim && { claim }) };
}

export async function decideFullCloudTurn(obs: Observation, system: BiddingSystem,
  options: FullCloudTurnOptions): Promise<FullCloudDecision> {
  const deadline = options.timeoutMs === undefined ? undefined : performance.now() + options.timeoutMs;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const checkDeadline = () => {
    if (options.signal?.aborted) throw new CloudError('cancelled');
    if (controller.signal.aborted || (deadline !== undefined && performance.now() >= deadline)) throw new CloudError('timeout');
  };
  checkDeadline();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = deadline === undefined ? undefined : setTimeout(onAbort, Math.max(0, deadline - performance.now()));
  const interrupted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort',
    () => reject(new CloudError(options.signal?.aborted ? 'cancelled' : 'timeout')), { once: true }));
  // Setup and request accounting also consume the deadline and can throw before the first race starts.
  void interrupted.catch(() => {});
  try {
    const offer = createOffer(obs, system, options);
    const { cursor, compact, messages: originals } = decisionMessages(obs, offer, system, options);
    let messages = originals;
    let wire = options.history?.wire;
    let compacted = false;
    const correctionMessage: CloudMessage = { role: 'user', content: correction };
    let corrected = false;
    for (;;) {
      checkDeadline();
      options.onRequest?.();
      checkDeadline();
      try {
        const outgoing = wire ? [...wire.messages, ...messages.slice(wire.through)] : messages;
        const answer = await Promise.race([cloudDecide(outgoing, controller.signal, options.purpose, options.model), interrupted]);
        checkDeadline();
        const selection = parseDecision(answer.content, offer, obs, system);
        if (!cursor) return selection;
        return { ...selection, history: { ...cursor,
          messages: [...messages, { role: 'assistant', content: answer.content }], ...(wire && { wire }) } };
      } catch (error) {
        checkDeadline();
        if (!(error instanceof CloudError)) throw error;
        if (error.code === 'context_length_exceeded' && compact && !compacted) {
          wire = { through: messages.length, messages: [...compact(), ...(corrected ? [correctionMessage] : [])] };
          compacted = true;
        } else if (!corrected && ['invalid_response', 'invalid'].includes(error.code)) {
          messages = [...messages, correctionMessage];
          corrected = true;
        } else {
          throw error;
        }
      }
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
