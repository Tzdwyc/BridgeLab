import { afterAll, beforeAll, expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DdsEngine } from '../src/analysis/engine';
import { advisePlay } from '../src/ai/play-advisor-core';
import { sampleDeals } from '../src/ai/play-sampler';
import { sampleDeals as baselineSamples } from '../../v3.3.3-desktop/src/ai/play-sampler';
import { publicPlayKey } from '../src/ai/play-public-model';
import type { PlayObservation } from '../src/ai/observation';

const file = resolve('../../experiments/play-short-policy-v1-20261109/positions.json');
const bytes = readFileSync(file);
const archived = JSON.parse(bytes.toString('utf8')).positions;
const rows: unknown[] = [];
let engine: DdsEngine;
beforeAll(async () => { engine = await DdsEngine.create(); }, 30000);
afterAll(() => writeFileSync('artifacts/v340-sequential-20261110/phase2/real-dds-evidence.json', JSON.stringify({
  boundary: 'Two already inspected public positions; local real DDS production legality/diagnostic smoke, no new policy-strength claim',
  source: file, sourceSha256: createHash('sha256').update(bytes).digest('hex'), newMotherDeals: 0, trainingCalls: 0, rows
}, null, 2) + '\n'));

for (const id of ['development-major-01--ply-14', 'development-NT-04--ply-4']) test(`real DDS returns legal advice on archived ${id}`, async () => {
  const obs = structuredClone(archived.find((entry: { id: string }) => entry.id === id).observation) as PlayObservation;
  for (const privateKey of ['seed', 'hands', 'initialHands', 'state']) expect(privateKey in obs).toBe(false);
  const started = performance.now();
  const decision = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'challenge', timeoutMs: 2500 }, engine);
  expect(decision.engine).toBe('sampled-dds');
  expect(decision.sampleCount).toBeGreaterThan(0); expect(decision.sampleCount).toBeLessThanOrEqual(24);
  expect(obs.legalCards.some(card => card.id === decision.cardId)).toBe(true);
  expect(decision.candidates.map(item => item.cardId).sort()).toEqual(obs.legalCards.map(card => card.id).sort());
  expect(decision.publicKey).toBe(publicPlayKey(obs));
  if (id.startsWith('development-NT-04')) {
    expect(decision.openingContract).toMatchObject({ source: 'legacy-deferred', range: { min: 11, max: 22 }, publicRange: { min: 12, max: 21 } });
    const old = baselineSamples(obs, 'two-over-one', 8), current = sampleDeals(obs, 'two-over-one', 8);
    expect(current.samples).toEqual(old.samples); expect(current.attempts).toBe(old.attempts);
  } else expect(decision.openingContract).toMatchObject({ source: 'public-meaning', range: { min: 5, max: 11 } });
  rows.push({ id, wallMs: performance.now() - started, decision });
}, 10000);
