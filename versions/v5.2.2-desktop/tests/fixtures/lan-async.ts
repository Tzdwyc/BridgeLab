import type { LanRoom } from '../../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS, type RoomSnapshot } from '../../src/online/protocol';

/** Exercise the real host dispatcher, then read its committed public projection.
 * Resume on an already connected seat does not schedule a second robot turn. */
export async function pollLanRobot(room: LanRoom, token: string): Promise<RoomSnapshot> {
  const requested = room.request({ kind: 'poll', token, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  if (!requested.ok) throw Error(`${requested.code}: ${requested.message}`);
  const authority = room as unknown as { pendingRobot?: unknown };
  const deadline = Date.now() + 5000;
  while (authority.pendingRobot && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
  if (authority.pendingRobot) throw Error('LAN robot did not complete within the bounded test wait');
  const completed = room.request({ kind: 'resume', token, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  if (!completed.ok) throw Error(`${completed.code}: ${completed.message}`);
  return completed.snapshot;
}
