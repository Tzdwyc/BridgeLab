import { adviseCandidate, createCandidateRuntime } from './nt-executable/runtime/candidate';
import { compactProductAdvice } from './nt-executable/runtime/product-advice';
import { type PlayAdviceRequest } from './play-advisor-types';

type Request = { id: number; request: PlayAdviceRequest };
const scope = self as unknown as { onmessage: (event: MessageEvent<Request>) => void; postMessage: (value: unknown) => void };
const runtime = createCandidateRuntime();
scope.onmessage = async event => {
  const { id, request } = event.data;
  try {
    const result = await adviseCandidate(request, runtime,
      progress => scope.postMessage({ id, progress: compactProductAdvice(progress) }));
    scope.postMessage({ id, result: compactProductAdvice(result) });
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : '实战分析失败' });
  }
};
