import { advisePlay, createPlayAdvisorRuntime } from './play-advisor-core';
import type { PlayAdviceRequest, PlayDecision } from './play-advisor-types';
import { isDeclarerChallenge } from './public-planning/eligibility';
import { createPublicPlanningStore, decidePublicPlanning, type PublicPlanningDiagnostics } from './public-planning/selection.mjs';
import { createLongSuitPlanningStore, decideLongSuitPlanning, type LongSuitPlanningDiagnostics } from './long-suit-entry/long-suit-planner-v002.mjs';

/** Original advisor, original certificates, and one opaque long-suit store per worker. */
export function createPublicPlanningAdvisorRuntime() {
  return { formal: createPlayAdvisorRuntime(), store: createPublicPlanningStore(), longStore: createLongSuitPlanningStore() };
}

export async function advisePlayWithPublicPlanning(request: PlayAdviceRequest,
  runtime: ReturnType<typeof createPublicPlanningAdvisorRuntime>,
  onProgress?: (decision: PlayDecision) => void): Promise<PlayDecision & {
    publicPlanning?: PublicPlanningDiagnostics; longSuitPlanning?: LongSuitPlanningDiagnostics }> {
  const enabled = isDeclarerChallenge(request);
  // Capture only the natural public observation before awaiting the original call.
  const observation = enabled ? structuredClone(request.observation) : null;
  // Exactly one original call. Its candidate scores and all progress stay formal.
  const baseline = await advisePlay(enabled ? { ...request, timeoutMs: 2500 } : request,
    undefined, { ...runtime.formal, onProgress });
  if (!observation) return baseline;
  const selected = await decidePublicPlanning(observation, baseline.cardId, runtime.store);
  const v364 = { ...baseline, ...selected };
  // Existing complete certificates take priority and invalidate stale long-suit continuity.
  if (selected.publicPlanning.source === 'certificate') {
    runtime.longStore = createLongSuitPlanningStore();
    return v364;
  }
  const longSuit = decideLongSuitPlanning(observation, v364.cardId, runtime.longStore);
  return { ...v364, ...longSuit };
}
