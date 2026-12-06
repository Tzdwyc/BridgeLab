import { useEffect, useState } from 'react';
import type { RoomSnapshot } from '../online/protocol';
import { TRICK_PAUSE_MS } from '../controller/trick-pause';

/** The deadline remains transient; reload/replay never starts an old pause. */
export function useTrickPause(until: number | undefined): boolean {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = window.setTimeout(() => refresh(value => value + 1), Math.max(0, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  return !!until && Date.now() < until;
}

/** Each connected client sees a newly completed trick for one second, even
 * when its polling response arrives after another client's response. */
export function useLanTrickPause(snapshot: RoomSnapshot, connected: boolean): boolean {
  const identity = `${snapshot.roomCode}:${snapshot.board}:${connected}`;
  const count = snapshot.completedTricks.length;
  const [seen, setSeen] = useState(() => ({ identity, count,
    until: connected && snapshot.trickPause ? Date.now() + snapshot.trickPause.remainingMs : 0 }));
  let current = seen;
  if (seen.identity !== identity || seen.count !== count) {
    const newlyCompleted = connected && seen.identity === identity && count === seen.count + 1;
    current = { identity, count, until: newlyCompleted ? Date.now() + TRICK_PAUSE_MS
      : connected && snapshot.trickPause ? Date.now() + snapshot.trickPause.remainingMs : 0 };
    setSeen(current);
  }
  return useTrickPause(current.until);
}
