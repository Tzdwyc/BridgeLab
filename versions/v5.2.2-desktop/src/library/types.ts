import type { AuctionEntry, Card, Contract, GameRecord, Seat, Vulnerability } from '../core/types';
import type { BiddingSystem } from '../ai/systems';
import type { AnalysisDocument } from '../analysis/model';
import type { Match } from '../match/engine';

export interface ManualRecord {
  hands: Record<Seat, Card[]>;
  dealer: Seat | null;
  vulnerability: Vulnerability | null;
  scenarioVulnerability?: Vulnerability | null;
  biddingSystem: BiddingSystem | null;
  contract: Contract | null;
  contractOrigin?: 'recorded' | 'scenario';
  auction: AuctionEntry[];
  plays: { seat: Seat; cardId: string }[];
}
export type SourceRevision = {
  id: string;
  createdAt: string;
} & ({ kind: 'game'; record: GameRecord; biddingExplanations?: string[] }
  | { kind: 'manual'; manual: ManualRecord });
export interface LibraryNote {
  id: string;
  revisionId: string;
  branchId: string | null;
  stage: 'board' | 'auction' | 'play';
  index: number;
  text: string;
  createdAt: string;
  updatedAt: string;
}
export interface LibraryEntry {
  id: string;
  title: string;
  sourceLabel: string;
  sourceKey?: string;
  tags: string[];
  collectionIds: string[];
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  lastReviewedAt: string | null;
  currentRevisionId: string;
  revisions: SourceRevision[];
  documents: Record<string, AnalysisDocument>;
  notes: LibraryNote[];
}
export interface LibraryCollection { id: string; name: string }
export interface LibraryState {
  version: 1;
  entries: LibraryEntry[];
  collections: LibraryCollection[];
  matches: Match[];
  migrated: boolean;
  migrationEvidence?: { date: string; errors: { key: string; message: string }[]; originalsPreserved: true };
}
