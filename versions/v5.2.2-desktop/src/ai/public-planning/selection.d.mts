import type { PlayObservation } from '../observation';

declare const storeBrand: unique symbol;
export interface PublicPlanningStore { readonly [storeBrand]: true }
export interface PublicPlanningDiagnostics {
  version: 'public-planning-runtime-v1';
  mode: 'apply';
  enabled: boolean;
  formalCardId: string;
  selected: string;
  proposed: string;
  override: boolean;
  source: 'formal' | 'certificate' | 'conditional';
  role: 'declaring';
  conditional: boolean;
  reason: string;
  searchStats: unknown;
  reproofStats: unknown;
  certId: string | null;
  proofBudget: {
    configuredMaxMs: number;
    configuredMaxNodes: number;
    usedNodes: number;
    proofSearches: number;
    allocatedMaxMs: number;
    elapsedMs: number;
    exceededConfiguredMs: boolean;
  };
  planRetained: boolean;
  auditCertificate?: unknown;
}
export const PUBLIC_PROOF_OPTIONS: Readonly<{ maxNodes: 50000; maxMs: 500; maxRemainingTricks: 5 }>;
export function createPublicPlanningStore(): PublicPlanningStore;
/** No DDS or sampled-deal evaluation is called by this entry point. */
export function decidePublicPlanning(observation: PlayObservation, formalCardId: string,
  store: PublicPlanningStore): Promise<{ cardId: string; publicPlanning: PublicPlanningDiagnostics }>;
