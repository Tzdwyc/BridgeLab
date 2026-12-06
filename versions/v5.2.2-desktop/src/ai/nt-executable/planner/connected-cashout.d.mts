import type { PlayObservation } from '../../observation';
export const CONNECTED_CASHOUT_LIMITS: { readonly maxNodes: number };
export function proveConnectedCashout(obs: PlayObservation, preferredId: string): {
  status: string; reason: string; nodes: number;
};
