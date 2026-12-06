import type { GameState, PlayedCard } from '../core/types';

export const TRICK_PAUSE_MS = 1000;

/** Transient presentation state. Never stored in a game record or replay. */
export interface TrickPause {
  key: string;
  until: number;
  plays: PlayedCard[];
}

export function trickPositionKey(game: GameState): string {
  return `${game.seed}:${game.board}:${game.actions.length}`;
}

export function completedTrickPause(previous: GameState | null, next: GameState, now = Date.now()): TrickPause | null {
  if (!previous || previous.seed !== next.seed || previous.board !== next.board
      || previous.phase !== 'play' || previous.currentTrick.length !== 3
      || next.actions.length !== previous.actions.length + 1
      || next.completedTricks.length !== previous.completedTricks.length + 1
      || next.currentTrick.length !== 0) return null;
  const plays = next.completedTricks.at(-1)?.plays;
  return plays?.length === 4 ? { key: trickPositionKey(next), until: now + TRICK_PAUSE_MS, plays } : null;
}

export function isTrickPaused(pause: TrickPause | null, game: GameState | null, now = Date.now()): boolean {
  return !!pause && !!game && pause.key === trickPositionKey(game) && now < pause.until;
}
