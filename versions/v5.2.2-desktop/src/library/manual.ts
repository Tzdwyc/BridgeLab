import { applyCall, newGameFromDeal, playCard } from '../core/game';
import { deck } from '../core/deal';
import { auctionStatus } from '../core/auction';
import { SEATS, STRAINS, nextSeat, partnerOf, type Contract, type GameState, type Seat, type Vulnerability } from '../core/types';
import { BIDDING_SYSTEM_IDS } from '../ai/systems';
import type { AnalysisDocument, ReplayLine } from '../analysis/model';
import type { ManualRecord } from './types';

export interface ManualIssue { field: keyof ManualRecord; index?: number; message: string }
export interface ManualInspection { issues: ManualIssue[]; completeHands: boolean; canReview: boolean; game?: GameState }
export interface ManualContext { manual: ManualRecord; assumptions?: { contract?: Contract; dealer?: Seat; vulnerability?: Vulnerability; reason: string } }
const validContract = (c: Contract) => c && Number.isInteger(c.level) && c.level >= 1 && c.level <= 7 && STRAINS.includes(c.strain) && [0, 1, 2].includes(c.doubled) && SEATS.includes(c.declarer) && c.dummy === partnerOf(c.declarer) && c.leader === nextSeat(c.declarer);

/** Validate a genuine prefix. Missing information remains missing and never adds calls or cards. */
export function inspectManual(manual: ManualRecord): ManualInspection {
  const issues: ManualIssue[] = [];
  const issue = (field: keyof ManualRecord, message: string, index?: number) => issues.push({ field, message, ...(index === undefined ? {} : { index }) });
  if (!manual || typeof manual !== 'object') return { issues: [{ field: 'hands', message: '手工牌例格式无效' }], completeHands: false, canReview: false };
  const ids = new Set<string>(); const legal = new Map(deck().map(c => [c.id, c]));
  for (const seat of SEATS) {
    const cards = manual.hands?.[seat];
    if (!Array.isArray(cards) || cards.length > 13) { issue('hands', `${seat} 家手牌须为 0 至 13 张`); continue; }
    cards.forEach((card, index) => {
      const actual = card && legal.get(card.id);
      if (!actual || actual.suit !== card.suit || actual.rank !== card.rank) issue('hands', `${seat} 家第 ${index + 1} 张牌无效`, index);
      else if (ids.has(card.id)) issue('hands', `牌张 ${card.id} 重复`, index);
      ids.add(card?.id);
    });
  }
  const completeHands = issues.length === 0 && SEATS.every(s => manual.hands[s].length === 13) && ids.size === 52;
  if (manual.dealer !== null && !SEATS.includes(manual.dealer)) issue('dealer', '发牌人无效');
  if (manual.vulnerability !== null && !['None', 'NS', 'EW', 'Both'].includes(manual.vulnerability)) issue('vulnerability', '局况无效');
  if (manual.scenarioVulnerability !== undefined && manual.scenarioVulnerability !== null && !['None', 'NS', 'EW', 'Both'].includes(manual.scenarioVulnerability)) issue('scenarioVulnerability', '试打局况无效');
  if (manual.biddingSystem !== null && !BIDDING_SYSTEM_IDS.includes(manual.biddingSystem)) issue('biddingSystem', '叫牌体系无效');
  if (manual.contractOrigin !== undefined && !['recorded', 'scenario'].includes(manual.contractOrigin)) issue('contract', '定约来源标记无效');
  if (manual.contract !== null && !validContract(manual.contract)) issue('contract', '定约、庄家、明手或首攻人无效');
  if (!Array.isArray(manual.auction) || manual.auction.length > 400) issue('auction', '叫牌记录格式无效');
  if (!Array.isArray(manual.plays) || manual.plays.length > 52) issue('plays', '出牌记录格式无效');
  if (issues.length) return { issues, completeHands, canReview: false };
  if (manual.auction.length && !manual.dealer) issue('dealer', '校验叫牌顺序需要发牌人');
  const effectiveDealer = manual.dealer ?? (manual.auction.length === 0 ? manual.contract?.declarer ?? null : null);
  const effectiveVulnerability = manual.vulnerability ?? manual.scenarioVulnerability ?? null;
  // A prefix can be validated with partial hands; no scoring or review is enabled until all cards are known.
  let state: GameState = { board: 1, seed: 'manual-source', dealer: effectiveDealer ?? 'N', vulnerability: effectiveVulnerability ?? 'None', phase: 'auction', initialHands: structuredClone(manual.hands), hands: structuredClone(manual.hands), auction: [], turn: effectiveDealer ?? 'N', contract: null, dummyRevealed: false, trickLeader: effectiveDealer ?? 'N', currentTrick: [], completedTricks: [], tricksWon: { NS: 0, EW: 0 }, claim: null, result: null, actions: [], ...(manual.biddingSystem ? { biddingSystem: manual.biddingSystem } : {}) };
  for (let index = 0; index < manual.auction.length && !issues.length; index++) {
    const entry = manual.auction[index];
    try { state = applyCall(state, entry.seat, entry.call); } catch (e) { issue('auction', `第 ${index + 1} 叫：${(e as Error).message}`, index); }
  }
  if (state.contract && manual.contract && (['level','strain','doubled','declarer','dummy','leader'] as const).some(key => state.contract![key] !== manual.contract![key])) issue('contract', '指定定约与已结束叫牌产生的定约不一致');
  if (state.phase === 'passedOut' && manual.contract && manual.contractOrigin !== 'scenario') issue('contract', '四家 Pass 没有实际定约；请选择假设场景并保留原叫牌');
  if (manual.plays.length && state.phase === 'passedOut') issue('plays', '四家 Pass 后不能有实际出牌', 0);
  if (manual.contract && state.phase === 'auction') state = { ...state, phase: 'play', contract: structuredClone(manual.contract), turn: manual.contract.leader, trickLeader: manual.contract.leader };
  if (manual.plays.length && !state.contract) issue('plays', '出牌记录需要明确的定约', 0);
  for (let index = 0; index < manual.plays.length && !issues.length; index++) {
    const entry = manual.plays[index];
    try { state = playCard(state, entry.seat, entry.cardId); } catch (e) { issue('plays', `第 ${index + 1} 张：${(e as Error).message}`, index); }
  }
  const canReview = !issues.length && completeHands && effectiveDealer !== null && effectiveVulnerability !== null && (!!state.contract || (state.phase === 'passedOut' && manual.contractOrigin === 'scenario' && !!manual.contract));
  return { issues, completeHands, canReview, ...(!issues.length ? { game: state } : {}) };
}
export const validateManual = inspectManual;

export function manualToDocument(manual: ManualRecord, entryId: string, revisionId: string, title: string): AnalysisDocument {
  const inspected = inspectManual(manual);
  if (inspected.issues.length) throw new Error(inspected.issues[0].message);
  if (!inspected.canReview) throw new Error('复盘需要四家完整手牌、明确定约，以及原局况或明确选择的试打局况；有叫牌记录时还需发牌人，草稿可继续保存');
  const game = inspected.game!;
  const source = { board: 1, seed: `manual-${entryId}-${revisionId}`.slice(0, 200), customSetup: { hands: structuredClone(manual.hands), dealer: game.dealer, vulnerability: game.vulnerability }, actions: structuredClone(game.actions), ...(manual.biddingSystem ? { biddingSystem: manual.biddingSystem } : {}) };
  const reasons: string[] = [];
  const assumptions: NonNullable<ManualContext['assumptions']> = { reason: '' };
  if (manual.contract && (manual.contractOrigin === 'scenario' || (manual.auction.length > 0 && !auctionStatus(manual.auction).ended))) {
    assumptions.contract = structuredClone(manual.contract);
    reasons.push(manual.contractOrigin === 'scenario' ? '使用明确选择的假设定约建立试打场景；不补写原始叫牌' : '原叫牌尚未结束，按明确选择的定约建立试打场景；不补写叫牌');
  }
  if (manual.dealer === null) { assumptions.dealer = game.dealer; reasons.push('原发牌人未知，未补写原记录'); }
  if (manual.vulnerability === null) { assumptions.vulnerability = game.vulnerability; reasons.push('按试打局况计分，原局况未记录'); }
  assumptions.reason = reasons.join('；');
  return { version: 2, source, name: title, cursor: 0, activeBranch: null, branches: [], analysisContract: null, libraryEntryId: entryId, libraryRevisionId: revisionId, manualContext: { manual: structuredClone(manual), ...(reasons.length ? { assumptions } : {}) } };
}

export function manualReplayLine(context: ManualContext): ReplayLine {
  const check = inspectManual(context.manual);
  if (!check.canReview) throw new Error(check.issues[0]?.message ?? '手工牌例尚不具备复盘所需信息');
  const manual = context.manual;
  let state = newGameFromDeal(1, 'manual-source', manual.hands, check.game!.dealer, check.game!.vulnerability);
  if (manual.biddingSystem) state.biddingSystem = manual.biddingSystem;
  for (const entry of manual.auction) state = applyCall(state, entry.seat, entry.call);
  if (state.phase === 'auction' && manual.contract) state = { ...state, phase: 'play', contract: structuredClone(manual.contract), turn: manual.contract.leader, trickLeader: manual.contract.leader };
  if (state.phase === 'passedOut' && manual.contract && manual.contractOrigin === 'scenario') state = { ...state, phase: 'play', contract: structuredClone(manual.contract), result: null, turn: manual.contract.leader, trickLeader: manual.contract.leader };
  const states = [state]; const plays: ReplayLine['plays'] = [];
  for (const entry of manual.plays) { state = playCard(state, entry.seat, entry.cardId); plays.push({ kind: 'play', ...entry }); states.push(state); }
  return { states, plays };
}
