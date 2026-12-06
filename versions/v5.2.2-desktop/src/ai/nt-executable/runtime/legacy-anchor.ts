import type { PlayObservation } from '../../observation';
import { canonical, normalizePublicProofObservation } from '../planner/route-core.mjs';
import { traceFingerprint } from './fingerprint';
import { createLongSuitPlanningStore, decideLongSuitPlanning, snapshotLongSuitPlanningStore,
  forkLongSuitPlanningStore, inspectLongSuitPlanningStoreCompact, describeLongSuitPlanningSnapshot,
  type LegacyCompactInspection, type LegacyPublicStore, type LegacyStoreSnapshot,
  type LegacyPublicDecision } from './legacy-public-long.mjs';
export type { LegacyPublicDecision, LegacyStoreSnapshot } from './legacy-public-long.mjs';

export interface LegacyAnchorCheckpoint {
  version: 'post-root-public-legacy-anchor-v1'; checkpointId: string;
  rootObservation: PlayObservation; rootCardId: string; formalCardId: string;
  publicDiagnostic: Record<string, unknown>; state: LegacyStoreSnapshot;
  mirrorCallIndex: number; mirrorLineageId: string;
}
export interface LegacyMirrorReceipt {
  version: 'actual-public-legacy-mirror-v1'; eligible: boolean;
  status: 'not-eligible' | 'matched' | 'certificate-reset' | 'structural-failure';
  structuralFailure: boolean; reason: string; certificateReset: boolean;
  actualCardId: string; formalCardId: string | null; mirroredCardId: string | null;
  diagnosticsMatch: boolean | null; actualDiagnostic?: unknown; mirroredDiagnostic?: unknown;
  publicStateAfter?: LegacyCompactInspection['publicState'];
  callIndex: number; inputObservationId: string | null; previousLineageId: string; lineageId: string;
}
export interface LegacyMirror {
  store: LegacyPublicStore; healthy: boolean; failureReason: string | null;
  last: { observation: PlayObservation; formalCardId: string; decision: LegacyPublicDecision } | null;
  callCount: number; lineageId: string;
}
const plain = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Remove ONLY elapsedMs recursively; cacheHit, nodes and every other field remain. */
export function semanticLegacyDiagnostic(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(semanticLegacyDiagnostic);
  if (plain(value)) return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'elapsedMs')
    .map(([k, v]) => [k, semanticLegacyDiagnostic(v)]));
  return value;
}
export function createLegacyMirror(): LegacyMirror {
  return { store: createLongSuitPlanningStore(), healthy: true, failureReason: null, last: null,
    callCount: 0, lineageId: traceFingerprint('owned-public-legacy-mirror-empty-v1') };
}
export function inspectLegacyAnchorStore(store: LegacyPublicStore): LegacyCompactInspection {
  return inspectLongSuitPlanningStoreCompact(store);
}
/** Explicit full-snapshot audit boundary; never used for every modeled step. */
export function describeLegacySnapshot(snapshot: LegacyStoreSnapshot): LegacyCompactInspection {
  return describeLongSuitPlanningSnapshot(snapshot);
}

/** Mirror only B's public selector call; never read or clone B's opaque store. */
export function replayLegacyMirror(mirror: LegacyMirror, obs: PlayObservation, baseline: {
  cardId: string; publicPlanning?: unknown; longSuitPlanning?: unknown;
}, eligible = true): LegacyMirrorReceipt {
  const receipt: LegacyMirrorReceipt = { version: 'actual-public-legacy-mirror-v1', eligible,
    status: 'not-eligible', structuralFailure: !mirror.healthy, reason: 'no-original-long-selector-call',
    certificateReset: false, actualCardId: baseline.cardId, formalCardId: null, mirroredCardId: null, diagnosticsMatch: null,
    callIndex: mirror.callCount, inputObservationId: null, previousLineageId: mirror.lineageId, lineageId: mirror.lineageId };
  const lineage = (): void => {
    mirror.callCount++; receipt.callIndex = mirror.callCount;
    mirror.lineageId = traceFingerprint([receipt.previousLineageId, receipt.callIndex,
      semanticLegacyDiagnostic({ ...receipt, lineageId: undefined })]);
    receipt.lineageId = mirror.lineageId;
  };
  if (plain(baseline.publicPlanning) && baseline.publicPlanning.source === 'certificate') {
    mirror.store = createLongSuitPlanningStore(); mirror.last = null;
    receipt.status = 'certificate-reset'; receipt.reason = 'original-certificate-reset-mirrored-long-store'; receipt.certificateReset = true;
    receipt.publicStateAfter = inspectLegacyAnchorStore(mirror.store).publicState;
  }
  if (!mirror.healthy) {
    receipt.status = 'structural-failure'; receipt.structuralFailure = true; receipt.reason = mirror.failureReason!;
    if (receipt.certificateReset) lineage(); return receipt;
  }
  if (receipt.certificateReset) { lineage(); return receipt; }
  if (!eligible) return receipt;
  const fail = (reason: string): LegacyMirrorReceipt => {
    mirror.healthy = false; mirror.failureReason = reason; mirror.last = null;
    receipt.status = 'structural-failure'; receipt.structuralFailure = true; receipt.reason = reason; lineage(); return receipt;
  };
  try {
    const normalized = normalizePublicProofObservation(obs);
    receipt.inputObservationId = traceFingerprint(canonical(normalized));
    if (!plain(baseline.longSuitPlanning) || typeof baseline.longSuitPlanning.formalCardId !== 'string')
      return fail('missing-original-public-long-diagnostic');
    const formal = baseline.longSuitPlanning.formalCardId;
    receipt.formalCardId = formal; receipt.actualDiagnostic = structuredClone(baseline.longSuitPlanning);
    const mirrored = decideLongSuitPlanning(obs, formal, mirror.store);
    receipt.mirroredCardId = mirrored.cardId; receipt.mirroredDiagnostic = structuredClone(mirrored.longSuitPlanning);
    receipt.diagnosticsMatch = canonical(semanticLegacyDiagnostic(mirrored.longSuitPlanning)) ===
      canonical(semanticLegacyDiagnostic(baseline.longSuitPlanning));
    if (mirrored.cardId !== baseline.cardId || !receipt.diagnosticsMatch) return fail('public-long-mirror-selection-or-diagnostic-mismatch');
    mirror.last = { observation: normalized, formalCardId: formal, decision: structuredClone(mirrored) };
    receipt.publicStateAfter = inspectLegacyAnchorStore(mirror.store).publicState;
    receipt.status = 'matched'; receipt.structuralFailure = false; receipt.reason = 'exact-public-long-selector-matched'; lineage(); return receipt;
  } catch (error) { return fail('public-long-mirror-error:' + (error instanceof Error ? error.message : String(error))); }
}

export function checkpointLegacyMirror(mirror: LegacyMirror): LegacyAnchorCheckpoint {
  if (!mirror.healthy || !mirror.last) throw new Error('A matched post-root public mirror is required');
  const state = snapshotLongSuitPlanningStore(mirror.store);
  const inspected = inspectLegacyAnchorStore(mirror.store), last = mirror.last;
  return { version: 'post-root-public-legacy-anchor-v1', checkpointId: inspected.checkpointId,
    rootObservation: structuredClone(last.observation), rootCardId: last.decision.cardId,
    formalCardId: last.formalCardId, publicDiagnostic: structuredClone(last.decision.longSuitPlanning), state,
    mirrorCallIndex: mirror.callCount, mirrorLineageId: mirror.lineageId };
}
/** Public receipt is compact. The complete accepted-map snapshot stays internal. */
export function describeLegacyAnchorCheckpoint(checkpoint: LegacyAnchorCheckpoint): {
  version: LegacyAnchorCheckpoint['version']; checkpointId: string; rootObservationId: string;
  rootCardId: string; formalCardId: string; publicDiagnostic: Record<string, unknown>;
  mirrorCallIndex: number; mirrorLineageId: string;
  publicState: ReturnType<typeof inspectLegacyAnchorStore>['publicState'];
} {
  return { version: checkpoint.version, checkpointId: checkpoint.checkpointId,
    rootObservationId: traceFingerprint(canonical(checkpoint.rootObservation)), rootCardId: checkpoint.rootCardId,
    formalCardId: checkpoint.formalCardId, publicDiagnostic: structuredClone(checkpoint.publicDiagnostic),
    mirrorCallIndex: checkpoint.mirrorCallIndex, mirrorLineageId: checkpoint.mirrorLineageId,
    publicState: describeLongSuitPlanningSnapshot(checkpoint.state).publicState };
}
export function forkLegacyAnchor(checkpoint: LegacyAnchorCheckpoint): LegacyPublicStore {
  if (checkpoint.version !== 'post-root-public-legacy-anchor-v1') throw new Error('Unknown public anchor checkpoint');
  const root = normalizePublicProofObservation(checkpoint.rootObservation);
  if (canonical(root) !== canonical(checkpoint.rootObservation)) throw new Error('Checkpoint observation must be strictly normalized public data');
  if (!root.legalCards.some(c => c.id === checkpoint.rootCardId) || !root.legalCards.some(c => c.id === checkpoint.formalCardId))
    throw new Error('Checkpoint root cards are not legal');
  const store = forkLongSuitPlanningStore(checkpoint.state), inspected = inspectLegacyAnchorStore(store);
  if (inspected.checkpointId !== checkpoint.checkpointId) throw new Error('Public checkpoint identity mismatch');
  const entry = checkpoint.state.accepted.find(([key]) => key === canonical([root, checkpoint.formalCardId]))?.[1];
  if (!entry || entry.result.cardId !== checkpoint.rootCardId ||
      canonical([entry.plan, entry.pendingTransfer]) !== canonical([checkpoint.state.plan, checkpoint.state.pendingTransfer]))
    throw new Error('Checkpoint is not the matched post-root decision state');
  // Exact cache hits return the stored diagnostic with cacheHit=true.
  const expectedDiagnostic = checkpoint.publicDiagnostic.cacheHit === true
    ? { ...entry.result.longSuitPlanning, cacheHit: true } : entry.result.longSuitPlanning;
  if (canonical(semanticLegacyDiagnostic(expectedDiagnostic)) !== canonical(semanticLegacyDiagnostic(checkpoint.publicDiagnostic)))
    throw new Error('Checkpoint root diagnostic mismatch');
  return store;
}
export function advanceLegacyAnchor(obs: PlayObservation, formalCardId: string, store: LegacyPublicStore): LegacyPublicDecision {
  return decideLongSuitPlanning(obs, formalCardId, store);
}
