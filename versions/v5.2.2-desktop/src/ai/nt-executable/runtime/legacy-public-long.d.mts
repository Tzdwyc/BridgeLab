import type { PlayObservation } from '../../observation';
export type LegacyPublicStore = object;
export interface LegacyPublicDecision { cardId: string; longSuitPlanning: Record<string, unknown> }
export interface LegacyStoreSnapshot {
  schema: 'owned-public-long-store-v1'; plan: unknown; pendingTransfer: unknown;
  accepted: Array<[string, { result: LegacyPublicDecision; plan: unknown; pendingTransfer: unknown }]>;
}
export interface LegacyCompactPublicState {
  auditVersion: 'owned-public-long-state-v2'; acceptedDigestVersion: 'owned-public-accepted-chain-v2';
  plan: unknown; pendingTransfer: unknown; acceptedCount: number; acceptedDigest: string;
  acceptedTail: { index: number; entryDigest: string; previousDigest: string } | null;
}
export interface LegacyCompactInspection { checkpointId: string; publicState: LegacyCompactPublicState }
export function createLongSuitPlanningStore(): LegacyPublicStore;
export function decideLongSuitPlanning(obs: PlayObservation, formalCardId: string, store: LegacyPublicStore): LegacyPublicDecision;
export function snapshotLongSuitPlanningStore(store: LegacyPublicStore): LegacyStoreSnapshot;
export function forkLongSuitPlanningStore(snapshot: LegacyStoreSnapshot): LegacyPublicStore;
export function cloneLongSuitPlanningStore(store: LegacyPublicStore): LegacyPublicStore;
export function inspectLongSuitPlanningStoreCompact(store: LegacyPublicStore): LegacyCompactInspection;
export function describeLongSuitPlanningSnapshot(snapshot: LegacyStoreSnapshot): LegacyCompactInspection;
