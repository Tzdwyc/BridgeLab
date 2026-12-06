import type { PlayAdviceRequest } from '../play-advisor-types';

/** Only a declarer controlling their own hand or the exposed dummy is eligible. */
export function isDeclarerChallenge(request: PlayAdviceRequest): boolean {
  const o = request.observation;
  return request.strength === 'challenge' && o.phase === 'play'
    && o.seat === o.contract.declarer
    && (o.actingSeat === o.seat || (o.dummy?.seat === o.contract.dummy && o.actingSeat === o.contract.dummy));
}
