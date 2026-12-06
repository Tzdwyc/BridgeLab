import type { Call } from '../core/types';
import type { PublicCallMeaning } from './bidding-semantics';
import type { cloudBidFacts } from './cloud-bid-context';

type BidFacts = ReturnType<typeof cloudBidFacts>;
type BidCandidate = { id: string; call: Call; meaning: PublicCallMeaning };

const nonempty = <T extends object>(value: T | undefined): T | undefined =>
  value && Object.keys(value).length ? value : undefined;

function callNote({ call, meaning }: BidCandidate, required: boolean, repliesRestricted: boolean) {
  const {
    role, roleLabel, defined, artificial, hcpRange, supportRange, suitMinimums, suitMaximums,
    stopperSources, forcing, intent, invitation, allowedShapeFamily, strictBalancedShapeFamily,
    agreedTrump, controlSuits, request, description, minorInvitationShape, longMinorNTAlternative,
    playingSourceCompensation, selfLongGameQualification, forcedPositiveSuitAnswer, weakMinorRelayQualification,
    ntBoundaryGameQualification, preemptNTResources, jointSupportFloor
  } = meaning;

  if (!defined) {
    // In a constrained turn, the ordered reply list already covers excluded IDs.
    if (repliesRestricted && !required) return undefined;
    return description ? { defined: false, description } : undefined;
  }
  if (role === 'pass' && !description && !hcpRange && !artificial && forcing === 'none') return undefined;

  const hasQualification = minorInvitationShape || longMinorNTAlternative || playingSourceCompensation
    || selfLongGameQualification || forcedPositiveSuitAnswer || weakMinorRelayQualification
    || ntBoundaryGameQualification || preemptNTResources;
  // Some natural qualifications (honor quality, alternative routes, and thresholds)
  // are expressed by the public agreement in prose alongside conservative ranges.
  const hasNaturalCondition = description && /另允许|另可|例外|有界|至少.*(?:A\/K|Q以上|荣誉|快(?:速)?赢墩)|(?:25|29|33|37)(?:\s*HCP|支持点)|二十法则|Rule of 20/u.test(description);
  const hasContextDescription = call.kind !== 'bid' || artificial || !!request || required
    || intent === 'answer' || intent === 'inquiry' || hasQualification || hasNaturalCondition;
  return {
    role,
    ...(role === 'double' || role === 'redouble' ? { roleLabel } : {}),
    ...(artificial ? { artificial: true } : {}),
    ...(hcpRange ? { hcpRange } : {}),
    ...(supportRange ? { supportRange } : {}),
    ...(nonempty(suitMinimums) ? { suitMinimums } : {}),
    ...(nonempty(suitMaximums) ? { suitMaximums } : {}),
    ...(stopperSources.length ? { stopperSources } : {}),
    ...(forcing !== 'none' ? { forcing } : {}),
    ...(intent !== 'descriptive' ? { intent } : {}),
    ...(invitation && intent !== 'invitation' ? { invitation: true } : {}),
    ...(nonempty(allowedShapeFamily) ? { allowedShapeFamily } : {}),
    ...(nonempty(strictBalancedShapeFamily) ? { strictBalancedShapeFamily } : {}),
    ...(agreedTrump ? { agreedTrump } : {}),
    ...(nonempty(controlSuits) ? { controlSuits } : {}),
    ...(jointSupportFloor ? { jointSupportFloor } : {}),
    ...(request ? { request } : {}),
    ...(description && hasContextDescription ? { description } : {}),
  };
}

function bidPriority(bidFacts: BidFacts, requiredReplies?: readonly string[]) {
  const { fitConflicts, standingContract, passVsDoubleScore } = bidFacts;
  const competingSuitScores = 'competingSuitScores' in bidFacts ? bidFacts.competingSuitScores : undefined;
  return {
    ...(requiredReplies ? { requiredReplies: [...requiredReplies] } : {}),
    ...(fitConflicts?.length ? { fitConflicts: {
      suits: fitConflicts.map(({ suit }) => suit),
      details: fitConflicts
    } } : {}),
    ...(standingContract?.partnerMayActAfterPass ? { partnerMayActAfterPass: true } : {}),
    ...(standingContract ? { standingContract: {
      level: standingContract.level,
      strain: standingContract.strain,
      doubled: standingContract.doubled,
      opponentsDeclare: standingContract.opponentsDeclare,
      leader: standingContract.leader,
      passDoesNotCloseNow: standingContract.passDoesNotCloseNow,
      ...(standingContract.opponentsDeclare ? { defensiveTricksToSet: standingContract.defensiveTricksToSet } : {}),
      ...(passVsDoubleScore ? { penaltyScoreCheck: '先核对double的约定。如果是惩罚性加倍，按bidFacts.passVsDoubleScore比较成约、宕一和宕二的条件比分，并核对可兑现防守墩。' } : {}),
      ...(competingSuitScores?.length ? { competingSuitScoreCheck: '用bidFacts.competingSuitScores比较高阶竞争成约与被加倍宕牌的条件比分，核对可信配合和预期输墩。' } : {})
    } } : {}),
    ...(!requiredReplies && !fitConflicts?.length && !standingContract
      ? { check: '用实牌核对HCP、套长和套质；有公开配合或止张时，核对其可信范围。' } : {})
  };
}

/** Format the existing offer for the model. Its legality and response constraints
 * are established by the caller and are deliberately kept separate from notes. */
export function buildCompactCloudBid(calls: readonly BidCandidate[], bidFacts: BidFacts, requiredReplies?: readonly string[]) {
  const required = new Set(requiredReplies);
  const callNotes: Record<string, object> = {};
  for (const candidate of calls) {
    const note = callNote(candidate, required.has(candidate.id), Boolean(requiredReplies));
    if (note) callNotes[candidate.id] = note;
  }
  return { legalCalls: calls.map(({ id }) => ({ id })), callNotes, priority: bidPriority(bidFacts, requiredReplies) };
}
