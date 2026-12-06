import type { PlayObservation } from '../observation';

declare const longSuitStoreBrand: unique symbol;
export interface LongSuitPlanningStore { readonly [longSuitStoreBrand]: true }
export interface LongSuitPlanningDiagnostics {
  version: 'long-suit-entry-v002-research';
  enabled: boolean;
  source: string;
  formalCardId: string;
  selected: string;
  [name: string]: unknown;
}
export function createLongSuitPlanningStore(): LongSuitPlanningStore;
/** Pure public-observation selector; no DDS, model training, or new deals. */
export function decideLongSuitPlanning(observation: PlayObservation, v364CardId: string,
  store: LongSuitPlanningStore): { cardId: string; longSuitPlanning: LongSuitPlanningDiagnostics };
