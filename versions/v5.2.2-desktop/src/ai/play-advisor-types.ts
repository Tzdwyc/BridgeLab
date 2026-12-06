import { type Card, type Hands, type Seat, type Suit } from '../core/types';
import { type BiddingSystem } from './systems';
import { type PlayObservation } from './observation';
import { type AttitudeSend } from './defensive-attitude';

export type PlayStrength = 'basic' | 'standard' | 'challenge';

export interface PublicPlayModel {
  key: string;
  knownHands: Partial<Hands>;
  playedIds: string[];
  playedBySeat: Record<Seat, Card[]>;
  voids: Record<Seat, Suit[]>;
  remainingCounts: Record<Seat, number>;
}

export interface SampledDeal {
  hands: Hands;
  key: string;
}

export interface PlayCandidateEvaluation {
  cardId: string;
  expectedDeclarerTricks: number;
  makeRate: number;
  support: number;
  worstDeclarerTricks: number;
  bestDeclarerTricks: number;
}

export interface EmptyRecoveryDiagnostics {
  version: 'legacy-empty-only-v1';
  triggered: boolean;
  source: 'legacy' | 'physical-unweighted';
  recoveredSamples: number;
  legacyAttemptCountUnavailable: boolean;
}

/** Internal, bounded first-opening provenance. Never a user-facing notice. */
export interface OpeningContractDiagnostics {
  version: 'first-opening-v1';
  source: 'public-meaning' | 'legacy-archive' | 'legacy-deferred' | 'legacy-unconstrained' | 'physical-fallback';
  openingIndex: number | null;
  seat?: Seat;
  range?: { min: number; max: number };
  publicRange?: { min: number; max: number };
  reason: 'no-opening' | 'unsupported-opening' | 'archived-agreement' | 'one-suit-style-deferred'
    | 'public-opening' | 'public-range-disagreement' | 'public-meaning-unavailable' | 'invalid-public-range';
}

export interface PlayDecision {
  cardId: string;
  candidates: PlayCandidateEvaluation[];
  sampleCount: number;
  attemptedSamples: number;
  elapsedMs: number;
  engine: 'safety' | 'sampled-dds';
  fallback: boolean;
  reasonTags: string[];
  publicKey: string;
  diagnostics?: {
    status: 'complete' | 'partial' | 'safety';
    requestedSamples: number;
    completedSamples: number;
    effectiveSampleCount?: number;
    stopReason?: string;
  };
  emptyRecovery?: EmptyRecoveryDiagnostics;
  carding?: {
    contextKey: string;
    sender: AttitudeSend;
    receiver: { opportunity: boolean; informativeSamples: number; neutralSamples: number; choiceChanged: boolean };
  };
  openingContract?: OpeningContractDiagnostics;
}

export interface PlayAdviceRequest {
  observation: PlayObservation;
  system: BiddingSystem;
  strength: PlayStrength;
  timeoutMs?: number;
}
