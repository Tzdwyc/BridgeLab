/** Presentation only. Call after advice completes, never from the policy/runtime. */
export const PRODUCT_PLANNING_MAX_BYTES = 8192;
type RecordValue = Record<string, unknown>;
const absent = Symbol('absent');
function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return absent;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : absent;
}
function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function productPlanningExtraBytes(summary: unknown): number {
  return new TextEncoder().encode(JSON.stringify({ executablePlanning: summary })).byteLength;
}
function summarize(extra: unknown): RecordValue {
  const result: RecordValue = { presentationVersion: 'executable-planning-summary-v1', metadataOnly: true,
    fullTraceOmitted: true, metadataTruncated: false, malformedExtra: false };
  const bad = () => { result.malformedExtra = true; };
  const fields = (source: unknown, names: string, maxString = 128): RecordValue => {
    const output: RecordValue = {};
    for (const key of names.split(' ')) {
      const value = own(source, key);
      if (value === absent) continue;
      if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) output[key] = value;
      else if (typeof value === 'string') {
        output[key] = value.slice(0, maxString);
        if (value.length > maxString) result.metadataTruncated = true;
      } else bad();
    }
    return output;
  };
  const array = (source: unknown, key: string, limit: number, strings: boolean): unknown[] | undefined => {
    const values = own(source, key);
    if (values === absent) return undefined;
    if (!Array.isArray(values)) { bad(); return undefined; }
    if (values.length > limit) result.metadataTruncated = true;
    const output: unknown[] = [];
    for (let index = 0; index < Math.min(values.length, limit); index++) {
      const value = own(values, String(index));
      if (value === null || typeof value === 'number' && Number.isFinite(value)) output.push(value);
      else if (strings && typeof value === 'string') {
        output.push(value.slice(0, 96)); if (value.length > 96) result.metadataTruncated = true;
      } else { bad(); output.push(null); }
    }
    return output;
  };
  if (!record(extra)) { bad(); return result; }
  Object.assign(result, fields(extra,
    'version source status reason v365CardId rawCoreCardId override actualPly programId selectedAtPly continued actionAuthority delegatedToActualBaseline programEnded endedStatus previousProgramId certificateProtected anchorRetained ordinaryUnknown comparisonCompleted requestedHypothesisCount returnedHypothesisCount selectedOuterWorldCount hypotheticalLayoutCount sampleSource sampleAttempts wallMs hypothesisCountPolicy surrogateModel simulatedAnchorIsNotActualV365Continuation actualDefenseUnchanged pointWinnerPlanId evidenceRejected sameStartRejected legacyMirrorFailure'));
  for (const [key, names] of [
    ['ordinaryDelegation', 'cardId source reason support cacheHit policyKey status'],
    ['selectionEvidence', 'version selectedPlanId anchorPlanId comparisonComplete validEqualSupport support selectedMadeCount anchorMadeCount fullAdvantage supported reason'],
    ['sameStartEvidence', 'version selectedPlanId baselineCardId actualProgramCardId validEqualSupport support sameActualStart modeledStartConsistent supported reason'],
    ['legacyMirror', 'version eligible status structuralFailure reason certificateReset actualCardId formalCardId mirroredCardId diagnosticsMatch callIndex inputObservationId previousLineageId lineageId'],
  ]) {
    const value = own(extra, key);
    if (value === absent) continue;
    if (value === null) { result[key] = null; continue; }
    if (!record(value)) { bad(); continue; }
    const summary = fields(value, names);
    for (const name of key === 'selectionEvidence' ? ['perWorldDelta', 'leaveOneOutAdvantages']
      : key === 'sameStartEvidence' ? ['modeledRootCardIds'] : []) {
      const values = array(value, name, 8, name === 'modeledRootCardIds');
      if (values) summary[name] = values;
    }
    result[key] = summary;
  }
  const evaluation = own(extra, 'evaluation');
  if (evaluation !== absent) {
    if (!record(evaluation)) bad();
    else {
      const summary = fields(evaluation, 'complete requestedWorldCount completedWorldCount requestedSimulationCount simulationCount terminalSimulationCount anchorPlanId selectedPlanId doneReason model');
      const plans = own(evaluation, 'perPlan');
      if (Array.isArray(plans)) {
        if (plans.length > 3) result.metadataTruncated = true;
        summary.perPlan = [];
        for (let index = 0; index < Math.min(plans.length, 3); index++) {
          const plan = own(plans, String(index));
          if (!record(plan)) { bad(); continue; }
          const row = fields(plan, 'planId');
          const metrics = own(plan, 'metrics');
          if (metrics === null) row.metrics = null;
          else if (record(metrics)) row.metrics = fields(metrics, 'madeCount pairedIMP scoreSum trickSum');
          else bad();
          (summary.perPlan as unknown[]).push(row);
        }
      } else if (plans !== absent) bad();
      result.evaluation = summary;
    }
  }
  const observer = own(extra, 'observerPolicy');
  if (observer !== absent) {
    if (!record(observer)) bad();
    else {
      const summary = fields(observer, 'observerCalls cacheHits ddsSolves fullSupport oneSupport forcedChoices empty incomplete runtimeErrors structuralErrors physicalFallbacks');
      const counts = array(observer, 'supportDistribution', 9, false);
      if (counts) summary.supportDistribution = counts;
      result.observerPolicy = summary;
    }
  }
  // Only fresh summary objects are shortened. Original advice and runtime aliases are never touched.
  const shorten = (value: RecordValue, limit: number) => {
    for (const key of Object.keys(value)) {
      const item = value[key];
      if (typeof item === 'string') value[key] = item.slice(0, limit);
      else if (Array.isArray(item)) {
        for (let index = 0; index < item.length; index++) {
          if (typeof item[index] === 'string') item[index] = item[index].slice(0, limit);
          else if (record(item[index])) shorten(item[index], limit);
        }
      } else if (record(item)) shorten(item, limit);
    }
  };
  for (const limit of [64, 32, 16, 8, 0]) {
    if (productPlanningExtraBytes(result) <= PRODUCT_PLANNING_MAX_BYTES) return result;
    result.metadataTruncated = true; shorten(result, limit);
  }
  return { presentationVersion: 'executable-planning-summary-v1', metadataOnly: true,
    fullTraceOmitted: true, metadataTruncated: true, malformedExtra: true };
}

/** Preserve every pre-existing field/descriptor. Replace ONLY the newly added diagnostic property. */
export function compactProductAdvice<T>(advice: T): T {
  if (!record(advice)) return advice;
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(advice);
  const extra = descriptors.executablePlanning;
  if (extra) descriptors.executablePlanning = { value: summarize('value' in extra ? extra.value : undefined),
    enumerable: extra.enumerable, configurable: true, writable: true };
  const output = Object.create(Object.getPrototypeOf(advice), descriptors);
  return output as T;
}
