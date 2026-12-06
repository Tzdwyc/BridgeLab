import { getFeedbackRecorder, releaseFeedbackStorage, isStorageQuotaError, type PendingDecision, type DecisionEvidence } from '../diagnostics/feedback';
import { create } from 'zustand';
import { invalidUserActionNotice } from './user-action-notice';
import { decideFullCloudTurn, type FullCloudDecision } from '../ai/cloud-full-strategy';
import { cloudBidPublicDescriptionAt } from '../ai/cloud-bid-context';
import { CloudError, getCloudConfigGeneration, subscribeCloudUsage } from '../ai/cloud-client';
import { observe, type Observation } from '../ai/observation';
import { completedTrickPause, isTrickPaused, type TrickPause } from './trick-pause';
import { sideOf, type Call, type GameAction, type GameState, type Seat } from '../core/types';
import { applyAction, applyCall, applyClaim, playCard, controllerFor, isFinished, newGame, newGameFromDeal, replay, toRecord, exposeClaimHand, recordPrefix } from '../core/game';
import { legalCards } from '../core/play';
import { type Session, emptySession, encodeSession, decodeSession, loadSession, STORAGE_KEY } from '../persistence/session';
import { appendAIChoice, readAISession, queueAISession, restoreAIChoices, undoAIChoices, RESTORED_BOARD_KEY, type AIBoardJournal,
  type SavedAIChoice, type SavedClaim } from '../persistence/ai-session';
import { robotStepWithAdvisor } from './robot';
import { liveCardingContext, resetCardingContexts } from './carding-context';
import { type BiddingSystem } from '../ai/systems';
import { agreementVersionFor, recordAppliedSystemBid } from '../ai/bid-strategy';
const boardAgreement = (biddingSystem: BiddingSystem) => ({ biddingSystem, agreementVersion: agreementVersionFor(biddingSystem) });
import { type DealDefinition } from '../deal-editor/model';
import { type PlayDecision, type PlayStrength } from '../ai/play-advisor-types';
import { playAdvisor } from './play-advisor';
import { adjudicateClaim, certifyClaim, verifyRobotClaim } from './claim';
import { PlayAdvisorClient } from '../ai/play-advisor-client';
import { BiddingAdvisorClient } from '../ai/bidding-advisor-client';
import { appendBoard, createMatch, isRobotModelId, matchSummary, updateMatchTable, validateMatch, type Match, type MatchBoard, type MatchOptions } from '../match/engine';
import * as library from '../persistence/library';
import { LEGACY_STORAGE_KEY } from '../persistence/session';

export function randomSeed(): string {
  // randomUUID requires HTTPS; getRandomValues also works on a local LAN HTTP page.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
}
export const cumulativeScore = (session: Session): number => session.history.reduce((n, g) => n + (g.result?.scoreNS ?? 0), 0) + (session.game?.result?.scoreNS ?? 0);

export interface GameStore extends Omit<Session, 'cloudRobot'> {
  trickPause: TrickPause | null;
  activeMatch: Match | null; referenceThinking: boolean; referenceError: string | null;
  referenceCloudStatus: string | null; referenceCloudBlocked: boolean; referenceCloudLocal: boolean; referenceCloudRequests: number;
  retryReferenceCloud: () => void; useLocalReferenceBoard: () => void;
  startMatch: (options: MatchOptions, cloudRobots?: boolean) => Promise<void>;
  cloudRobots: boolean; mainRobotModel?: string; cloudRobotStatus: string | null; cloudRobotBlocked: boolean; cloudBoardVersion: number;
  cloudRobotCanUseLocal: boolean;
  setCloudRobots: (enabled: boolean, model?: string) => void;
  retryCloudRobot: () => Promise<void>;
  useLocalRobotOnce: () => Promise<void>;
  cloudRobotRequests: number;
  finishMatch: () => Promise<void>; archiveMatch: () => Promise<void>; resumeMatch: (id: string) => Promise<void>;
  listMatches: typeof library.listMatches; getMatch: typeof library.getMatch;
  exportMatches: typeof library.exportMatches; importMatches: typeof library.importMatches;
  notice: string | null; userActionNotice: string | null; paused: boolean; thinking: boolean; lastDecision: PlayDecision | null;
  pendingRobotClaim: (SavedClaim & { feedback?: PendingDecision; evidence?: DecisionEvidence }) | null;
  hydratingAI: boolean;
  start: (seed?: string) => Promise<void>; startCustom: (deal: DealDefinition) => Promise<void>; restart: () => void; nextBoard: () => void;
  call: (call: Call) => void; play: (cardId: string) => void;
  claim: (tricks: number) => Promise<{ accepted: boolean; message: string }>;
  acceptRobotClaim: () => void; rejectRobotClaim: () => void;
  undoDecision: () => void; stepAI: () => Promise<void>;
  setDelay: (delay: number) => void; setPaused: (paused: boolean, pauseReference?: boolean) => void; clearNotice: () => void;
  setBiddingSystem: (system: BiddingSystem) => void;
  setPlayStrength: (strength: PlayStrength) => void;
}

function initial() {
  try { return loadSession(localStorage); }
  catch { return { session: emptySession(), notice: '当前浏览器不能保存牌局，本次仍可游戏。' }; }
}
const loaded = initial();
const { cloudRobot: restoredCloudRobot, ...restoredSession } = loaded.session;
const previousCloudError = restoredCloudRobot?.blockedMessage;
const restoredCloudStatus = previousCloudError?.startsWith('已达本副 AI 请求上限') || previousCloudError === 'AI 机器人本回合用时已达上限。'
  ? '上次 AI 请求未完成，可以重试本步。' : previousCloudError ?? null;
// Each table owns its workers so parallel decisions cannot cancel each other.
const referenceAdvisor = new PlayAdvisorClient();
const referenceBiddingAdvisor = new BiddingAdvisorClient();
const biddingAdvisor = new BiddingAdvisorClient();
let epoch = 0;
let referenceRun = 0;
let lifecycleBusy = false;
const claimCheckBudgetMs = 1_200;
const cloudRobotWaitNoticeMs = 60_000;

function cloudTurnFailure(error: unknown): string {
  const code = error instanceof CloudError ? error.code : 'invalid_response';
  const messages: Record<string, string> = {
    timeout: 'AI 服务连接超时，请重试。',
    auth: 'AI 服务认证失败，请检查模型设置。',
    config: 'AI 模型设置不完整或无效。',
    quota: 'AI 服务暂时限流或额度不足。',
    model_output_limit: '模型拒绝了本次请求的输出额度。请在模型设置中切换模型并测试连接。',
    model_stream_required: '模型要求流式响应，当前连接无法使用流式响应。请切换模型并测试连接。',
    model_unavailable: '当前账号或接口无法使用所选模型。请检查模型名称和服务商授权。',
    model_parameter: '模型拒绝了请求参数。请检查接口地址和模型的 Chat Completions 兼容性。',
    tested_model_required: '牌桌所选模型尚未在当前接口和密钥下通过连接测试。请在模型设置中测试该模型。',
    context_length_exceeded: '模型可用上下文不足，本副分析已保存。请重试或仅跳过本步。',
    invalid_response: 'AI 回复没有给出可落桌的合法动作。',
    network: '无法连接 AI 服务。',
  };
  return Object.hasOwn(messages, code) ? messages[code] : 'AI 机器人暂时无法完成本回合。';
}

function withLocalRobotDecision(game: GameState, before: GameState): GameState {
  const action = game.actions.at(-1);
  return action ? { ...game, actions: [...game.actions.slice(0, -1), { ...action, robotDecision: { source: 'local', controller: controllerFor(before) } }] } : game;
}

function cloudRobotAction(observation: Observation, selection: FullCloudDecision, system: BiddingSystem, table?: 'reference'): GameAction {
  const robotDecision = { source: 'cloud', controller: observation.seat, ...(table && { table }) } as const;
  if (typeof selection.action === 'string') return { kind: 'play', seat: observation.actingSeat, cardId: selection.action,
    robotDecision: { ...robotDecision, reason: selection.reason } };
  const entry = { seat: observation.actingSeat, call: selection.action };
  const meaning = selection.publicCallMeaning;
  // Publish an agreement description only, leaving the model reply in its private seat journal.
  const confirmed = meaning && cloudBidPublicDescriptionAt([...observation.auction, entry], observation.auction.length, system) === meaning;
  return { kind: 'call', ...entry, robotDecision, ...(confirmed && { publicCallMeaning: meaning }) };
}

function cloudRobotChoice(observation: Observation, selection: FullCloudDecision): SavedAIChoice | undefined {
  if (!selection.history) return;
  const plan = observation.phase === 'play' && selection.plan ? { line: selection.plan,
    ply: observation.completedTricks.length * 4 + observation.currentTrick.length, keep: selection.planKeeps } : undefined;
  return { seat: observation.seat, history: selection.history, plan };
}

function recordCloudChoice(journal: AIBoardJournal, choices: Map<Seat, SavedAIChoice>, actionCount: number, choice: SavedAIChoice) {
  const previous = choices.get(choice.seat);
  appendAIChoice(journal, actionCount, choice, previous);
  choices.set(choice.seat, { ...choice, plan: choice.plan ?? previous?.plan });
}

const currentMatchBoard = (match?: Match | null) => match?.boards[match.currentBoard - 1];
function referenceCloudState(match?: Match | null) {
  const board = currentMatchBoard(match);
  return { referenceCloudStatus: board?.referenceCloudError ?? null, referenceCloudBlocked: !!board?.referenceCloudError,
    referenceCloudLocal: board?.referenceCloudLocal ?? false, referenceCloudRequests: board?.referenceCloudRequests ?? 0 };
}

function withReferenceCloudState(match: Match, patch: Pick<MatchBoard, 'referenceCloudError' | 'referenceCloudLocal' | 'referenceCloudRequests'>): Match {
  return { ...match, boards: match.boards.map(board => board.number === match.currentBoard ? { ...board, ...patch } : board),
    updatedAt: new Date().toISOString() };
}

export function forcedAutoPlayCardId(game: GameState): string | undefined {
  if (game.phase !== 'play' || (game.completedTricks.length !== 12 && controllerFor(game) === 'S')) return;
  const cards = legalCards(game.hands[game.turn], game.currentTrick);
  if (cards.length === 1) return cards[0].id;
}

export const useGame = create<GameStore>((set, get) => {
  let referenceScheduled = false;
  // The browser route must open the table before a restored cloud board can send a request.
  let referencePaused = typeof window !== 'undefined';
  let claimVerification: AbortController | null = null;
  let cloudControl: AbortController | null = null;
  let referenceCloudControl: AbortController | null = null;
  const newJournal = (): AIBoardJournal => ({ id: randomSeed(), head: null, turns: [] });
  let journal = newJournal();
  let cloudChoices = new Map<Seat, SavedAIChoice>();
  let referenceJournal = newJournal();
  let referenceChoices = new Map<Seat, SavedAIChoice>();
  let cloudHistoryGeneration = getCloudConfigGeneration();
  let restoring = true;
  const resetCloudHistories = () => { journal = newJournal(); cloudChoices.clear(); };
  const scheduleReference = () => {
    if (referenceScheduled) return;
    referenceScheduled = true;
    queueMicrotask(() => { referenceScheduled = false; void runReference(); });
  };
  const invalidateMain = (clearProposal = true) => {
    epoch++; biddingAdvisor.cancel();
    claimVerification?.abort();
    cloudControl?.abort();
    set({ thinking: false, cloudRobotCanUseLocal: false, ...(clearProposal ? { pendingRobotClaim: null } : {}) });
  };
  const invalidateReference = () => {
    referenceRun++; referenceAdvisor.cancel(); referenceBiddingAdvisor.cancel();
    referenceCloudControl?.abort();
    set({ referenceThinking: false });
  };
  const invalidate = () => {
    invalidateMain();
    invalidateReference();
  };
  const positionMatches = (snapshot: GameState, token: number) => {
    return epoch === token && !lifecycleBusy && get().game === snapshot;
  };
  const save = (patch: Partial<GameStore>, choice?: SavedAIChoice) => {
    const state = get();
    if (patch.game !== undefined && patch.game !== state.game) {
      patch.trickPause = patch.game ? completedTrickPause(state.game, patch.game) : null;
      if (!patch.game || patch.game.seed !== state.game?.seed || patch.game.board !== state.game?.board || patch.cloudRobots !== undefined) {
        resetCloudHistories();
        patch.cloudRobots ??= patch.game ? state.cloudRobots : false;
        patch.cloudRobotStatus = null;
        patch.cloudRobotBlocked = false;
        patch.cloudRobotCanUseLocal = false;
        patch.cloudBoardVersion = state.cloudBoardVersion + 1;
        patch.cloudRobotRequests = 0;
      }
    }
    if (patch.game && patch.game !== state.game && patch.userActionNotice === undefined) patch.userActionNotice = null;
    if (patch.game && state.activeMatch && patch.activeMatch === undefined) {
      patch.activeMatch = updateMatchTable(state.activeMatch, 'main', patch.game);
    }
    const activeMatch = patch.activeMatch === undefined ? state.activeMatch : patch.activeMatch;
    if (activeMatch && patch.cloudRobots !== undefined && activeMatch.cloudRobots !== patch.cloudRobots) {
      patch.activeMatch = { ...activeMatch, cloudRobots: patch.cloudRobots };
    }
    if (patch.activeMatch !== undefined) {
      if (state.activeMatch?.id !== patch.activeMatch?.id || state.activeMatch?.currentBoard !== patch.activeMatch?.currentBoard) {
        referenceJournal = newJournal();
        referenceChoices.clear();
      }
      Object.assign(patch, referenceCloudState(patch.activeMatch));
    }
    const next = { ...state, ...patch }; let notice = patch.notice === undefined ? next.notice : patch.notice;
    if (choice && next.game) recordCloudChoice(journal, cloudChoices, next.game.actions.length, choice);
    const cloudRobot = next.game && !(next.activeMatch?.mode === 'imp' && !next.activeMatch.assisted) && (next.cloudRobots || next.cloudRobotRequests || next.mainRobotModel)
      ? { enabled: next.cloudRobots, requests: next.cloudRobotRequests, ...(next.mainRobotModel && { model: next.mainRobotModel }),
        ...(next.cloudRobots && next.cloudRobotBlocked && next.cloudRobotStatus ? { blockedMessage: next.cloudRobotStatus } : {}) }
      : undefined;
    let raw = '';
    try { raw = encodeSession({ ...next, cloudRobot }); localStorage.setItem(STORAGE_KEY, raw); }
    catch (error) {
      if (!raw || typeof indexedDB === 'undefined') {
        let recovered = false;
        if (raw && isStorageQuotaError(error)) {
          releaseFeedbackStorage(localStorage);
          try { localStorage.setItem(STORAGE_KEY, raw); recovered = true; } catch { /* Preserve the existing save and report failure. */ }
        }
        if (!recovered) notice = '自动保存失败（存储被禁用或空间不足）。游戏仍可继续，请保持页面打开。';
      }
    }
    set({ ...patch, notice });
    let writing = Promise.resolve();
    if (raw && !restoring) {
      const pending = next.pendingRobotClaim;
      const claim: SavedClaim | undefined = pending ? {
        seat: pending.seat, tricks: pending.tricks, remainingTricks: pending.remainingTricks, publicKey: pending.publicKey,
        sourceSeed: pending.sourceSeed, sourceActions: pending.sourceActions, action: pending.action, source: pending.source,
        line: pending.line, needsPartnerConsent: pending.needsPartnerConsent, choice: pending.choice,
      } : undefined;
      writing = queueAISession({ version: 1, session: raw, journal, claim,
        ...(referenceJournal.head !== null && { referenceJournal }) }).catch(() => {
        set({ notice: '牌局或 AI 分析保存失败，请保持页面打开后重试。' });
      });
    }
    if (next.activeMatch?.status === 'completed' && state.activeMatch?.status !== 'completed') {
      void library.putMatch(next.activeMatch).catch(() => set({ notice: '比赛已完成，但档案保存失败。请导出备份后再离开。' }));
    }
    scheduleReference();
    return writing;
  };
  const hydrate = async () => {
    try {
      const saved = await readAISession();
      if (typeof localStorage !== 'undefined' && localStorage.getItem(RESTORED_BOARD_KEY)) {
        await queueAISession({ version: 1, session: encodeSession(loaded.session), journal });
        localStorage.removeItem(RESTORED_BOARD_KEY);
        return;
      }
      if (!saved || saved.version !== 1) return;
      const { cloudRobot, ...session } = decodeSession(saved.session);
      const choices = restoreAIChoices(saved.journal);
      const game = session.game;
      const claim = saved.claim;
      const pending = game && claim && game.phase === 'play' && game.seed === claim.sourceSeed
        && game.actions.length === claim.sourceActions && controllerFor(game) === claim.seat ? claim : null;
      const savedReference = session.activeMatch?.referenceModel ? saved.referenceJournal : undefined;
      const savedReferenceChoices = savedReference ? restoreAIChoices(savedReference) : undefined;
      journal = saved.journal;
      cloudChoices = choices;
      if (savedReference && savedReferenceChoices) {
        referenceChoices = savedReferenceChoices;
        referenceJournal = savedReference;
      }
      set({ ...session, activeMatch: session.activeMatch ?? null, ...referenceCloudState(session.activeMatch),
        cloudRobots: cloudRobot?.enabled ?? session.activeMatch?.cloudRobots ?? false, mainRobotModel: cloudRobot?.model ?? session.activeMatch?.mainRobotModel,
        cloudRobotRequests: cloudRobot?.requests ?? 0, cloudRobotStatus: cloudRobot?.blockedMessage ?? null,
        cloudRobotBlocked: !!cloudRobot?.blockedMessage, pendingRobotClaim: pending, paused: get().paused || !!pending });
    } catch {
      set({ notice: 'AI 牌局记录暂时无法恢复，原记录已保留。' });
    } finally {
      restoring = false;
      set({ hydratingAI: false });
      scheduleReference();
    }
  };
  const runReference = async () => {
    const state = get(), match = state.activeMatch;
    const board = currentMatchBoard(match);
    if (!match || match.status !== 'active' || match.mode !== 'imp' || !board?.reference || board.referenceScoreNS !== null ||
      board.referenceCloudError || state.referenceError || referencePaused || restoring || lifecycleBusy || state.referenceThinking) return;
    const run = ++referenceRun, id = match.id, boardNumber = match.currentBoard;
    const model = !board.referenceCloudLocal ? match.referenceModel : undefined;
    const liveMatch = () => {
      const active = get().activeMatch;
      if (run === referenceRun && !lifecycleBusy && !referencePaused && active?.id === id && active.currentBoard === boardNumber && active.status === 'active') return active;
    };
    set({ referenceThinking: true });
    try {
      while (true) {
        const active = liveMatch();
        const record = currentMatchBoard(active)?.reference;
        if (!active || !record) break;
        const snapshot = replay(record);
        if (isFinished(snapshot)) break;
        const livePosition = () => {
          const live = liveMatch();
          if (currentMatchBoard(live)?.reference === record) return live;
        };
        const carding = liveCardingContext(snapshot, 'reference');
        if (model) {
          // A forced card needs no model call. The reference table never proposes a claim.
          const onlyCard = snapshot.phase === 'play' ? legalCards(snapshot.hands[snapshot.turn], snapshot.currentTrick) : [];
          let game: GameState, choice: SavedAIChoice | undefined;
          if (onlyCard.length === 1) game = playCard(snapshot, snapshot.turn, onlyCard[0].id);
          else {
            const observation = observe(snapshot, carding);
            const previous = referenceChoices.get(observation.seat);
            const prior = observation.phase === 'play' ? previous?.plan : undefined;
            const control = new AbortController();
            const generation = getCloudConfigGeneration();
            const assertCurrent = () => {
              const live = livePosition();
              if (!live || control.signal.aborted || generation !== getCloudConfigGeneration()) throw new CloudError('cancelled');
              return live;
            };
            referenceCloudControl = control;
            try {
              let requests = 0;
              const selection = await decideFullCloudTurn(observation, active.config.biddingSystem, {
                signal: control.signal, purpose: 'robot', agreementVersion: snapshot.agreementVersion, scoring: 'imp', model,
                plan: prior?.line, planPly: prior?.ply, planKeeps: prior?.keep, history: previous?.history ?? null,
                onRequest: () => {
                  const live = assertCurrent();
                  const requestsSoFar = currentMatchBoard(live)!.referenceCloudRequests ?? 0;
                  requests++;
                  save({ activeMatch: withReferenceCloudState(live, { referenceCloudRequests: requestsSoFar + 1 }) });
                },
              });
              assertCurrent();
              if (!requests) throw new CloudError('invalid_response');
              game = applyAction(snapshot, cloudRobotAction(observation, selection, active.config.biddingSystem, 'reference'));
              choice = cloudRobotChoice(observation, selection);
            } finally { if (referenceCloudControl === control) referenceCloudControl = null; }
          }
          const live = livePosition();
          if (!live) break;
          const updated = updateMatchTable(live, 'reference', game);
          if (choice) recordCloudChoice(referenceJournal, referenceChoices, game.actions.length, choice);
          save({ activeMatch: updated });
        } else {
          const result = await robotStepWithAdvisor(snapshot, active.config.biddingSystem, 'challenge', referenceAdvisor, false, true, carding, 'reference', referenceBiddingAdvisor);
          const live = livePosition();
          if (!live) break;
          const game = withLocalRobotDecision(result.game, snapshot);
          save({ activeMatch: updateMatchTable(live, 'reference', game) });
          if (result.feedback) getFeedbackRecorder().record(result.feedback, game, result);
          recordAppliedSystemBid(result.bidTrace ?? null);
        }
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    } catch (error) {
      const live = liveMatch();
      if (live) {
        if (model) save({ activeMatch: withReferenceCloudState(live, { referenceCloudError: cloudTurnFailure(error) }) });
        else set({ referenceError: '参考桌暂不可用，可重试本步。' });
      }
    } finally { if (run === referenceRun) set({ referenceThinking: false }); }
  };
  const archiveCurrent = async () => {
    await migrationReady;
    const state = get();
    if (state.activeMatch) {
      const match = state.activeMatch;
      const completed = match.status === 'completed' || (match.mode === 'total' && match.completedBoards === match.boards.length);
      const archived: Match = match.status === 'completed' ? match : { ...match, status: completed ? 'completed' : 'unfinished', endedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      await library.putMatch(archived);
    } else await library.archiveLegacySession(state);
  };
  const finishMatch = async () => {
    if (lifecycleBusy) return;
    lifecycleBusy = true; invalidate(); resetCardingContexts();
    try { await archiveCurrent(); save({ activeMatch: null, game: null, mainRobotModel: undefined, history: [], undo: [], paused: false }); }
    catch (error) { set({ notice: `存档失败，当前比赛已保留：${error instanceof Error ? error.message : '浏览器存储不可用'}` }); throw error; }
    finally { lifecycleBusy = false; scheduleReference(); }
  };
  const restricted = () => get().activeMatch?.mode === 'imp' && !get().activeMatch!.assisted;
  const canProposeClaim = (game: GameState, seat: Seat) =>
    game.claimExposure?.[seat] === undefined && !journal.declined?.some(item => item.side === sideOf(seat));
  const claimDetails = (snapshot: GameState, tricks: number, line: string, action: GameAction,
    source: 'local' | 'cloud', choice?: SavedAIChoice): SavedClaim => {
    const seat = controllerFor(snapshot);
    const remainingTricks = 13 - snapshot.completedTricks.length;
    return { seat, tricks, remainingTricks, publicKey: '', sourceSeed: snapshot.seed,
      sourceActions: snapshot.actions.length, action, line, source, choice,
      needsPartnerConsent: sideOf(seat) === sideOf('S') && sideOf(seat) !== sideOf(snapshot.contract!.declarer)
        && tricks < remainingTricks };
  };
  const verifyAndShowClaim = async (snapshot: GameState, token: number, proposal: SavedClaim,
    extras?: Pick<NonNullable<GameStore['pendingRobotClaim']>, 'feedback' | 'evidence'>): Promise<boolean> => {
    if (proposal.action.kind !== 'play') return false;
    const control = new AbortController();
    claimVerification = control;
    const timer = setTimeout(() => control.abort(), claimCheckBudgetMs);
    try {
      const confirmed = await verifyRobotClaim(snapshot, proposal, undefined, control.signal);
      if (!confirmed || !positionMatches(snapshot, token) || get().paused) return false;
      const game = proposal.tricks > 0 && !proposal.needsPartnerConsent
        ? exposeClaimHand(snapshot, proposal.seat) : snapshot;
      await save({ game, pendingRobotClaim: { ...proposal, ...extras }, thinking: false, paused: true,
        lastDecision: null, cloudRobotStatus: null, cloudRobotCanUseLocal: false });
      return true;
    } finally {
      clearTimeout(timer);
      if (claimVerification === control) claimVerification = null;
    }
  };
  const stepCloudRobot = async (state: GameStore, snapshot: GameState, token: number) => {
    const control = new AbortController();
    cloudControl = control;
    const modelGeneration = getCloudConfigGeneration();
    cloudHistoryGeneration = modelGeneration;
    const currentTurn = () => positionMatches(snapshot, token) && get().cloudRobots && !get().paused;
    const assertCurrent = () => {
      if (!currentTurn() || control.signal.aborted || modelGeneration !== getCloudConfigGeneration()) throw new CloudError('cancelled');
    };
    let abort!: () => void;
    const interruption = new Promise<never>((_, reject) => {
      abort = () => reject(control.signal.reason instanceof CloudError ? control.signal.reason : new CloudError('cancelled'));
      control.signal.addEventListener('abort', abort, { once: true });
    });
    const waitNotice = setTimeout(() => {
      if (currentTurn() && !control.signal.aborted) set({ cloudRobotCanUseLocal: true });
    }, cloudRobotWaitNoticeMs);
    try {
      const observation = observe(snapshot, liveCardingContext(snapshot));
      assertCurrent();
      const previous = cloudChoices.get(observation.seat);
      const prior = observation.phase === 'play' ? previous?.plan : undefined;
      const claimOffer = !restricted() && observation.phase === 'play' && canProposeClaim(snapshot, observation.seat)
        ? certifyClaim(observation) : null;
      let requests = 0;
      const selection = await Promise.race([interruption, decideFullCloudTurn(observation, state.gameSystem, {
        signal: control.signal, purpose: 'robot', agreementVersion: snapshot.agreementVersion,
        scoring: state.activeMatch?.mode ?? 'total', ...(state.mainRobotModel && { model: state.mainRobotModel }),
        plan: prior?.line,
        planPly: prior?.ply,
        planKeeps: prior?.keep,
        history: previous?.history ?? null,
        ...(claimOffer && { claimOffer }),
        onRequest: () => {
          assertCurrent();
          requests++;
          save({ cloudRobotRequests: get().cloudRobotRequests + 1 });
        },
      })]);
      assertCurrent();
      if (!requests) throw new CloudError('invalid_response');
      const action = cloudRobotAction(observation, selection, state.gameSystem);
      const game = applyAction(snapshot, action);
      assertCurrent();
      const choice = cloudRobotChoice(observation, selection);
      if (claimOffer && selection.claim && selection.claim.tricks === claimOffer.tricks) {
        const proposal = claimDetails(snapshot, claimOffer.tricks, claimOffer.line, action, 'cloud', choice);
        if (await verifyAndShowClaim(snapshot, token, proposal)) return;
      }
      assertCurrent();
      await save({ game, thinking: false, lastDecision: null, cloudRobotStatus: null, cloudRobotCanUseLocal: false }, choice);
    } catch (error) {
      if (currentTurn()) {
        if (modelGeneration !== getCloudConfigGeneration()) set({ thinking: false, cloudRobotCanUseLocal: false });
        else save({ thinking: false, lastDecision: null, cloudRobotBlocked: true, cloudRobotStatus: cloudTurnFailure(error), cloudRobotCanUseLocal: false });
      }
    } finally {
      clearTimeout(waitNotice);
      control.signal.removeEventListener('abort', abort);
      if (cloudControl === control) cloudControl = null;
    }
  };
  const stepLocalRobot = async (state: GameStore, snapshot: GameState, token: number, allowClaim: boolean) => {
    try {
      const result = await robotStepWithAdvisor(snapshot, state.gameSystem, 'challenge', playAdvisor, !state.activeMatch, true, liveCardingContext(snapshot), 'local', biddingAdvisor);
      if (!positionMatches(snapshot, token) || get().paused) { if (token === epoch) set({ thinking: false }); return; }
      const game = withLocalRobotDecision(result.game, snapshot);
      const action = game.actions.at(-1);
      if (allowClaim && action?.kind === 'play' && canProposeClaim(snapshot, controllerFor(snapshot))) {
        const observation = observe(snapshot, liveCardingContext(snapshot));
        const offer = observation.phase === 'play' ? certifyClaim(observation) : null;
        if (offer) {
          const proposal = claimDetails(snapshot, offer.tricks, offer.line, action, 'local');
          if (await verifyAndShowClaim(snapshot, token, proposal, { feedback: result.feedback,
            evidence: { decision: result.decision, bidTrace: result.bidTrace, warning: result.warning } })) return;
        }
        if (!positionMatches(snapshot, token) || get().paused) { if (token === epoch) set({ thinking: false }); return; }
      }
      save({ game, thinking: false, lastDecision: result.decision, ...(result.warning ? { notice: result.warning } : {}) });
      if (result.feedback) getFeedbackRecorder().record(result.feedback, game, result);
      recordAppliedSystemBid(result.bidTrace ?? null);
    } catch { if (token === epoch) set({ notice: '牌局出现异常，已暂停。请重新进入牌桌重试。', paused: true, thinking: false }); }
  };
  const humanAction = (advance: (game: GameState) => GameState) => {
    const state = get(); const game = state.game;
    if (restoring || lifecycleBusy || state.activeMatch?.status === 'completed' || state.pendingRobotClaim || state.thinking || isTrickPaused(state.trickPause, game)) return;
    if (!game || isFinished(game) || controllerFor(game) !== 'S') { set({ userActionNotice: '请等待轮到你行动。' }); return; }
    try { save({ game: advance(game), undo: [...state.undo, game.actions.length], notice: null, userActionNotice: null, paused: false }); }
    catch (error) { set({ notice: error instanceof Error ? error.message : '操作失败，请重试。', userActionNotice: invalidUserActionNotice(error) }); }
  };
  subscribeCloudUsage(() => {
    const generation = getCloudConfigGeneration();
    if (generation === cloudHistoryGeneration) return;
    cloudHistoryGeneration = generation;
    if (cloudControl && !cloudControl.signal.aborted) {
      epoch++;
      cloudControl.abort();
      set({ thinking: false, cloudRobotCanUseLocal: false });
    }
    if (referenceCloudControl && !referenceCloudControl.signal.aborted) {
      invalidateReference();
      scheduleReference();
    }
  });
  const restoration = Promise.resolve().then(hydrate);
  return {
    ...restoredSession, cloudRobots: restoredCloudRobot?.enabled ?? restoredSession.activeMatch?.cloudRobots ?? false,
    mainRobotModel: restoredCloudRobot?.model ?? restoredSession.activeMatch?.mainRobotModel,
    cloudRobotStatus: restoredCloudStatus,
    cloudRobotBlocked: !!restoredCloudRobot?.blockedMessage, cloudRobotCanUseLocal: false, cloudBoardVersion: 0,
    cloudRobotRequests: restoredCloudRobot?.requests ?? 0, trickPause: null,
    activeMatch: restoredSession.activeMatch ?? null, referenceThinking: false, referenceError: null, ...referenceCloudState(restoredSession.activeMatch),
    notice: loaded.notice, userActionNotice: null, paused: false, thinking: false, lastDecision: null, pendingRobotClaim: null, hydratingAI: restoring,
    listMatches: async mode => {
      await migrationReady;
      const rows = await library.listMatches(mode), active = get().activeMatch;
      return active && (!mode || active.mode === mode) ? [matchSummary(structuredClone(active)), ...rows.filter(row => row.id !== active.id)] : rows;
    },
    getMatch: async id => { await migrationReady; const active = get().activeMatch; return active?.id === id ? structuredClone(active) : library.getMatch(id); },
    exportMatches: async () => {
      await migrationReady;
      const rows = await library.allMatches(), active = get().activeMatch;
      return JSON.stringify({ format: 'bridgelab.matches', version: 1, matches: active ? [structuredClone(active), ...rows.filter(row => row.id !== active.id)] : rows }, null, 2);
    },
    importMatches: async raw => {
      if (raw.length > 50_000_000) throw new Error('导入文件过大');
      const file = JSON.parse(raw), active = get().activeMatch;
      if (active && Array.isArray(file?.matches)) {
        for (const value of file.matches) if (value?.id === active.id && JSON.stringify(validateMatch(value)) !== JSON.stringify(active)) throw new Error('导入文件与当前比赛冲突，已保留当前进度');
        file.matches = file.matches.filter((value: { id?: string }) => value?.id !== active.id);
      }
      return library.importMatches(JSON.stringify(file));
    },
    finishMatch, archiveMatch: finishMatch,
    retryReferenceCloud: () => {
      const state = get(), match = state.activeMatch, board = currentMatchBoard(match);
      if (lifecycleBusy || match?.status !== 'active' || !board?.reference || board.referenceScoreNS !== null || (!state.referenceError && !board.referenceCloudError)) return;
      if (board.referenceCloudError) save({ activeMatch: withReferenceCloudState(match, { referenceCloudError: undefined }) });
      set({ referenceError: null });
      scheduleReference();
    },
    useLocalReferenceBoard: () => {
      const match = get().activeMatch, board = currentMatchBoard(match);
      if (lifecycleBusy || match?.status !== 'active' || !match.referenceModel || !board?.reference || board.referenceScoreNS !== null || board.referenceCloudLocal) return;
      invalidateReference();
      save({ activeMatch: withReferenceCloudState(match, { referenceCloudLocal: true, referenceCloudError: undefined }), referenceError: null });
    },
    setCloudRobots: (enabled, model) => {
      const state = get();
      if (restoring || lifecycleBusy) return;
      if (enabled && (!state.game || isFinished(state.game) || restricted())) return;
      if (model !== undefined && !isRobotModelId(model)) return;
      const selected = enabled ? model ?? state.mainRobotModel : state.mainRobotModel;
      if (enabled === state.cloudRobots && selected === state.mainRobotModel) return;
      invalidateMain();
      save({ cloudRobots: enabled, mainRobotModel: selected, cloudRobotStatus: null, cloudRobotBlocked: false,
        ...(state.activeMatch && selected !== state.activeMatch.mainRobotModel && { activeMatch: { ...state.activeMatch, mainRobotModel: selected } }),
        ...(state.pendingRobotClaim ? { paused: false, lastDecision: null } : {}) });
    },
    retryCloudRobot: async () => {
      const state = get();
      if (lifecycleBusy || !state.cloudRobots || !state.cloudRobotBlocked || state.paused || state.thinking) return;
      save({ cloudRobotBlocked: false, cloudRobotStatus: null, cloudRobotCanUseLocal: false });
      await get().stepAI();
    },
    useLocalRobotOnce: async () => {
      const state = get(), snapshot = state.game;
      if (lifecycleBusy || !state.cloudRobots || restricted() || !snapshot || isFinished(snapshot) || state.paused
        || controllerFor(snapshot) === 'S' || isTrickPaused(state.trickPause, snapshot)) return;
      const canReplaceWaiting = state.thinking && state.cloudRobotCanUseLocal && cloudControl && !cloudControl.signal.aborted;
      const canReplaceBlocked = !state.thinking && state.cloudRobotBlocked;
      if (!canReplaceWaiting && !canReplaceBlocked) return;
      if (canReplaceBlocked && forcedAutoPlayCardId(snapshot)) return get().stepAI();
      const token = ++epoch;
      cloudControl?.abort();
      set({ thinking: true, cloudRobotCanUseLocal: false, cloudRobotBlocked: false, cloudRobotStatus: null });
      await stepLocalRobot(state, snapshot, token, false);
    },
    startMatch: async (options, cloudRobots = true) => {
      await restoration;
      if (lifecycleBusy) return;
      const match = createMatch(randomSeed(), options, { biddingSystem: get().biddingSystem, playStrength: 'challenge' });
      lifecycleBusy = true; invalidate(); resetCardingContexts();
      try {
        await archiveCurrent();
        save({ activeMatch: match, cloudRobots: cloudRobots && (match.mode === 'total' || match.assisted), mainRobotModel: match.mainRobotModel,
          game: replay(match.boards[0].main), history: [], undo: [], gameSystem: match.config.biddingSystem,
          biddingSystem: match.config.biddingSystem, playStrength: 'challenge', notice: null, paused: false, lastDecision: null, referenceError: null });
      } catch (error) { set({ notice: '旧比赛存档失败，尚未开始新比赛。请先备份。' }); throw error; }
      finally { lifecycleBusy = false; scheduleReference(); }
    },
    resumeMatch: async id => {
      await restoration;
      if (lifecycleBusy) return;
      lifecycleBusy = true; invalidate(); resetCardingContexts();
      try {
        const archived = await library.getMatch(id);
        if (!archived || archived.status === 'completed' || archived.legacy) throw new Error('此比赛只能查看复盘');
        await archiveCurrent();
        const match: Match = { ...archived, id: randomSeed(), resumedFrom: archived.id, status: 'active', endedAt: undefined, updatedAt: new Date().toISOString() };
        save({ activeMatch: match, cloudRobots: match.cloudRobots ?? false, mainRobotModel: match.mainRobotModel,
          game: replay(match.boards[match.currentBoard - 1].main), history: match.boards.slice(0, match.currentBoard - 1).map(board => replay(board.main)),
          undo: [], gameSystem: match.config.biddingSystem, playStrength: 'challenge', notice: null, paused: false, lastDecision: null, referenceError: null });
      } catch (error) { set({ notice: error instanceof Error ? error.message : '恢复比赛失败' }); throw error; }
      finally { lifecycleBusy = false; scheduleReference(); }
    },
    start: async seed => {
      await restoration;
      if (lifecycleBusy || get().activeMatch) { set({ notice: '请先结束并保存当前比赛，再开始练习。' }); return; }
      lifecycleBusy = true; invalidate(); resetCardingContexts();
      try {
        await archiveCurrent();
        save({ activeMatch: null, cloudRobots: true, mainRobotModel: undefined, game: newGame(1, seed?.trim().slice(0, 200) || randomSeed(), boardAgreement(get().biddingSystem)), gameSystem: get().biddingSystem, undo: [], history: [], notice: null, paused: false, thinking: false, lastDecision: null, pendingRobotClaim: null });
      } catch (error) { set({ notice: '旧牌局存档失败，当前练习已保留。' }); throw error; }
      finally { lifecycleBusy = false; }
    },
    startCustom: async deal => {
      await restoration;
      if (lifecycleBusy || get().activeMatch) { set({ notice: '请先结束并保存当前比赛，再开始牌例练习。' }); return; }
      lifecycleBusy = true; invalidate(); resetCardingContexts();
      try {
        await archiveCurrent();
        save({ activeMatch: null, cloudRobots: true, mainRobotModel: undefined, game: { ...newGameFromDeal(1, `custom:${deal.id}`.slice(0, 200), deal.hands, deal.dealer, deal.vulnerability), ...boardAgreement(get().biddingSystem) }, gameSystem: get().biddingSystem, undo: [], history: [], notice: null, paused: false, thinking: false, lastDecision: null, pendingRobotClaim: null });
      } catch (error) { set({ notice: '旧牌局存档失败，当前练习已保留。' }); throw error; }
      finally { lifecycleBusy = false; }
    },
    restart: () => {
      const state = get(), game = state.game;
      if (lifecycleBusy || restricted() || state.activeMatch?.status === 'completed' || currentMatchBoard(state.activeMatch)?.imps != null) { set({ notice: '本场比赛不允许重打已结算牌局。' }); return; }
      invalidateMain(); resetCardingContexts('local'); if (game) save({ cloudRobots: state.cloudRobots, game: replay({ ...recordPrefix(toRecord(game), 0), ...boardAgreement(state.activeMatch?.config.biddingSystem ?? state.biddingSystem), ...(state.activeMatch?.config.agreementVersion ? { agreementVersion: state.activeMatch.config.agreementVersion } : {}) }), gameSystem: state.activeMatch?.config.biddingSystem ?? state.biddingSystem, undo: [], notice: null, paused: false, thinking: false, lastDecision: null, pendingRobotClaim: null });
    },
    nextBoard: () => {
      const state = get(); if (!state.game || !isFinished(state.game)) return;
      if (lifecycleBusy) return;
      if (state.activeMatch) {
        const match = state.activeMatch;
        if (match.status === 'completed') return;
        if (match.mode === 'imp' && match.boards[match.currentBoard - 1].imps === null) { set({ notice: '参考桌尚未结束，请等待双桌结算。' }); scheduleReference(); return; }
        invalidate(); resetCardingContexts();
        const next = appendBoard(match);
        save({ activeMatch: next, game: replay(next.boards[next.currentBoard - 1].main), gameSystem: next.config.biddingSystem,
          history: [...state.history, state.game], undo: [], notice: null, paused: false, lastDecision: null, referenceError: null }); return;
      }
      invalidate(); resetCardingContexts();
      save({ game: newGame(state.game.board + 1, randomSeed(), boardAgreement(state.biddingSystem)), gameSystem: state.biddingSystem, undo: [], history: [...state.history, state.game], notice: null, paused: false, thinking: false, lastDecision: null, pendingRobotClaim: null });
    },
    call: call => humanAction(game => applyCall(game, game.turn, call)),
    play: cardId => humanAction(game => playCard(game, game.turn, cardId)),
    claim: async tricks => {
      await restoration;
      const state = get(); const game = state.game;
      if (!game || game.phase !== 'play' || controllerFor(game) !== 'S' || state.thinking || isTrickPaused(state.trickPause, game)) return { accepted: false, message: '当前不能声称，请等待轮到你方行动。' };
      if (!Number.isInteger(tricks) || tricks < 0 || tricks > 13 - game.completedTricks.length) return { accepted: false, message: '声称墩数不合法。' };
      if (lifecycleBusy || state.activeMatch?.status === 'completed') return { accepted: false, message: '比赛已结算。' };
      const snapshot = tricks > 0 ? exposeClaimHand(game, 'S') : game, token = epoch;
      await save({ game: snapshot, thinking: true });
      try {
        const guaranteed = await adjudicateClaim(snapshot, 'S');
        const current = get();
        if (!positionMatches(snapshot, token) || current.game?.phase !== 'play') {
          if (token === epoch) set({ thinking: false }); return { accepted: false, message: '牌局位置已经变化，请重新声称。' };
        }
        if (tricks > guaranteed) {
          set({ thinking: false });
          return { accepted: false, message: '声称未成立。可继续打牌，已亮出的牌留在桌上。' };
        }
        const remaining = 13 - snapshot.completedTricks.length;
        save({ game: applyClaim(snapshot, 'S', tricks), undo: [...state.undo, snapshot.actions.length], thinking: false, paused: false, lastDecision: null, notice: `DDS 接受声称：南北再得 ${tricks} 墩，其余 ${remaining - tricks} 墩归东西。` });
        return { accepted: true, message: '声称已接受并完成结算。' };
      } catch (error) {
        if (token === epoch) set({ thinking: false });
        return { accepted: false, message: '暂时无法核验声称，已亮出的牌留在桌上。' };
      }
    },
    acceptRobotClaim: () => {
      const state = get(); const proposal = state.pendingRobotClaim; const game = state.game;
      if (!proposal || !game || game.seed !== proposal.sourceSeed || game.actions.length !== proposal.sourceActions || game.phase !== 'play') { set({ pendingRobotClaim: null, paused: false }); return; }
      try {
        const source = proposal.source ?? 'local';
        const robotDecision = source === 'cloud' ? { source, controller: proposal.seat, reason: proposal.line ?? '核验后声称' } as const
          : { source, controller: proposal.seat } as const;
        const visibleGame = proposal.tricks > 0 ? exposeClaimHand(game, proposal.seat) : game;
        save({ game: applyAction(visibleGame, { kind: 'claim', seat: proposal.seat, tricks: proposal.tricks, robotDecision }),
          undo: [...state.undo, game.actions.length], pendingRobotClaim: null, paused: false, thinking: false, notice: null }, proposal.choice);
      } catch (error) { set({ pendingRobotClaim: null, paused: false, thinking: false, notice: error instanceof Error ? error.message : '机器人声称结算失败。' }); }
    },
    rejectRobotClaim: () => {
      const state = get(); const proposal = state.pendingRobotClaim; const game = state.game;
      if (!proposal || !game || game.seed !== proposal.sourceSeed || game.actions.length !== proposal.sourceActions) { set({ pendingRobotClaim: null, paused: false }); return; }
      const continuation = applyAction(game, proposal.action);
      (journal.declined ??= []).push({ side: sideOf(proposal.seat), actionCount: game.actions.length });
      if (proposal.feedback) getFeedbackRecorder().record(proposal.feedback, continuation, proposal.evidence);
      save({ game: continuation, pendingRobotClaim: null, paused: false, thinking: false, notice: null }, proposal.choice);
    },
    undoDecision: () => {
      const state = get(); const point = state.undo.at(-1); if (!state.game || point === undefined) return;
      if (lifecycleBusy || restricted() || state.activeMatch?.status === 'completed' || currentMatchBoard(state.activeMatch)?.imps != null) { set({ notice: '本场比赛不允许悔牌。' }); return; }
      invalidateMain(); resetCardingContexts('local');
      try {
        const game = replay(recordPrefix(toRecord(state.game), point));
        undoAIChoices(journal, point);
        cloudChoices = restoreAIChoices(journal);
        save({ game, undo: state.undo.slice(0, -1), notice: '已回到上一个玩家决策点。', paused: false, thinking: false, lastDecision: null, cloudRobotStatus: null, cloudRobotBlocked: false });
      }
      catch { set({ notice: '悔牌记录异常。当前牌局已保留，可重打本副。' }); }
    },
    stepAI: async () => {
      if (restoring) await restoration;
      const state = get(), snapshot = state.game;
      if (lifecycleBusy || !snapshot || state.paused || state.thinking || state.pendingRobotClaim || isTrickPaused(state.trickPause, snapshot) || isFinished(snapshot)) return;
      const isHumanTurn = controllerFor(snapshot) === 'S';
      const forcedCardId = forcedAutoPlayCardId(snapshot);
      if (forcedCardId) {
        await save({ game: playCard(snapshot, snapshot.turn, forcedCardId), lastDecision: null,
          cloudRobotStatus: null, cloudRobotBlocked: false, cloudRobotCanUseLocal: false,
          ...(isHumanTurn ? { undo: [...state.undo, snapshot.actions.length], notice: null } : {}) });
        return;
      }
      if (isHumanTurn || state.cloudRobotBlocked) return;
      const token = epoch;
      set({ thinking: true });
      if (state.cloudRobots && !restricted()) await stepCloudRobot(state, snapshot, token);
      else await stepLocalRobot(state, snapshot, token, true);
    },
    setDelay: delay => { if ([0, 250, 650, 1100].includes(delay)) save({ delay }); },
    setBiddingSystem: system => { if (!get().activeMatch && (system === 'sayc' || system === 'two-over-one' || system === 'precision')) save({ biddingSystem: system }); },
    setPlayStrength: () => { save({ playStrength: 'challenge' }); },
    setPaused: (paused, pauseReference = paused) => {
      if (paused) invalidateMain(false);
      referencePaused = pauseReference;
      if (pauseReference) invalidateReference();
      set({ paused });
      if (!pauseReference) scheduleReference();
    },
    clearNotice: () => set({ notice: null, userActionNotice: null })
  };
});

/** Route-level guard also covers direct analysis URLs while a competition is underway. */
export function canReviewGame(game: GameState): boolean {
  const match = useGame.getState().activeMatch;
  if (!match) return true;
  const matching = match.boards.find(board => {
    const main = replay(board.main);
    return (main.seed === game.seed && main.board === game.board) || (main.dealer === game.dealer && main.vulnerability === game.vulnerability && JSON.stringify(main.initialHands) === JSON.stringify(game.initialHands));
  });
  if (!matching) return true;
  if (match.mode === 'imp') return matching.scoreNS !== null && matching.referenceScoreNS !== null;
  return match.assisted || matching.scoreNS !== null;
}
export function eligibleCompletedGames(): GameState[] {
  const state = useGame.getState();
  const games = [...state.history, ...(state.game && isFinished(state.game) ? [state.game] : [])];
  return games.filter(game => isFinished(game) && canReviewGame(game));
}

// Migration never rewrites the old raw key, nor the independent analysis/editor libraries.
export const migrationReady: Promise<void> = (async () => {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw) {
      const { decodeSession } = await import('../persistence/session');
      const old = decodeSession(raw);
      localStorage.setItem(`${LEGACY_STORAGE_KEY}.backup.v3.6`, raw);
      await library.archiveLegacySession(old);
    }
  } catch { useGame.setState({ notice: '旧牌局迁移未完成，原始存档已保留；可稍后重试。' }); }
})();
