import type { Card } from '../../../core/types';
import type { PlayObservation } from '../../observation';
import type { BiddingSystem } from '../../systems';
import { sendAttitude } from '../../defensive-attitude';
import { chooseDirectSafetyCard } from './fast-play';

/** Existing public agreement only: the sender sees its own hand and public play. */
export function chooseDirectProxyCard(obs: PlayObservation, system: BiddingSystem = 'two-over-one'): Card {
  const preferred = chooseDirectSafetyCard(obs, system);
  const sent = sendAttitude(obs, preferred.id);
  const card = obs.legalCards.find(value => value.id === sent.cardId);
  if (!card) throw new Error('Direct proxy produced an illegal card');
  return card;
}
