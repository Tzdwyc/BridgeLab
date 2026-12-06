import type { GameState } from '../core/types';
import type { PublicCardingContext } from '../ai/observation';
import { LOCAL_CARDING, REFERENCE_CARDING } from '../ai/defensive-attitude';

type Scope = 'local' | 'reference';
interface Activation { board: number; actions: string[]; fromPlayPly: number }

/** Session-local public activation: restored history is never retrospectively labelled a signal.
 * Reload conservatively forgets even valid earlier signals. No hidden card or deal seed is used.
 */
export function createCardingContextTracker() {
  const activations = new Map<Scope, Activation>();
  return {
    reset(scope?: Scope) { if (scope) activations.delete(scope); else activations.clear(); },
    context(game: Pick<GameState, 'board' | 'actions'>, scope: Scope = 'local'): PublicCardingContext {
      const actions = game.actions.map(action => JSON.stringify(action.kind === 'call' ? [action.kind, action.seat, action.call]
        : action.kind === 'play' ? [action.kind, action.seat, action.cardId] : [action.kind, action.seat, action.tricks]));
      const currentPly = game.actions.filter(action => action.kind === 'play').length;
      const previous = activations.get(scope);
      const extendsTrace = previous?.board === game.board && previous.actions.length <= actions.length
        && previous.actions.every((action, index) => actions[index] === action);
      // A stale observation or unannounced branch cannot move an existing board's cutoff backwards.
      const fromPlayPly = extendsTrace ? previous!.fromPlayPly
        : previous?.board === game.board ? Math.max(previous.fromPlayPly, currentPly) : currentPly;
      activations.set(scope, { board: game.board, actions, fromPlayPly });
      return { ...(scope === 'local' ? LOCAL_CARDING : REFERENCE_CARDING), fromPlayPly };
    }
  };
}

const liveContexts = createCardingContextTracker();
export const liveCardingContext = liveContexts.context;
export const resetCardingContexts = liveContexts.reset;
