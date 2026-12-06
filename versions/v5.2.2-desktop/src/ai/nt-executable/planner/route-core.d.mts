import type { PlayObservation } from '../../observation';
import type { Card, Seat, Suit } from '../../../core/types';
export interface Entry { cardId: string; suit: Suit; leadId: string }
export interface Route {
  suit: Suit; longSeat: Seat; shortSeat: Seat; L: Card[]; S: Card[]; U: Card[];
  entries: Entry[]; established: boolean; publicMasters: Card[]; oneMissingTop: boolean;
  setupLosers: number; projectedLongWinners: number; loserBudget: number;
  hardFacts: Record<string, unknown>; assumptions: string[]; risks: string[];
}
export interface Facts {
  team: Seat[]; opponents: Seat[]; hands: Partial<Record<Seat, Card[]>>;
  identity: string; voids: Record<Seat, number>; master: (card: Card) => boolean;
  outside: (suit: Suit) => Card[]; topFor: (suit: Suit, seat: Seat) => Card[];
}
export interface Action { cardId: string; kind: string; reason: string }
export interface Transfer {
  identity: string; rootHistory: string[]; rootPly: number;
  leadSeat: Seat; leadId: string; suit: Suit; receiverSeat: Seat; receiverId: string;
  sourcePlanId: string; kind: string; knownHands: Partial<Record<Seat, string[]>>;
}
export function normalizePublicProofObservation(obs: PlayObservation): PlayObservation;
export function historyKeys(obs: PlayObservation): string[];
export function publicPlays(obs: PlayObservation): Array<{ seat: Seat; card: Card }>;
export function publicVoids(obs: PlayObservation): Record<Seat, number>;
export function prefix(a: string[], b: string[]): boolean;
export function canonical(value: unknown): string;
export function publicFacts(obs: PlayObservation): Facts;
export function candidates(obs: PlayObservation, facts: Facts, prior?: { suit: Suit; longSeat: Seat } | null): Route[];
export function choose(obs: PlayObservation, facts: Facts, route: Route, formal: string): Action | null;
export function directCashCount(obs: PlayObservation, facts: Facts): number;
export function registerTransfer(obs: PlayObservation, facts: Facts, route: Route, action: Action, id: string): Transfer | null;
export function reception(obs: PlayObservation, facts: Facts, transfer: Transfer | null): {
  status: string; cardId?: string; reason?: string;
};
