import { sameCall } from '../core/auction';
import type { Call } from '../core/types';
import { getSLModelState, type SLBidTrace, type SLProfileId } from './neural/browser-model';
import type { BiddingObservation } from './observation';
import type { BiddingSystem } from './systems';

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;
type BidResult = { call: Call; trace: SLBidTrace | null };
export type BiddingAdvice = BidResult & { warning?: string };
export interface BiddingAdviceRequest {
  mode: 'full' | 'rules';
  observation: BiddingObservation;
  system: BiddingSystem;
  profileId: SLProfileId;
  pageUrl: string;
}
export type BiddingAdviceReply = { result: BidResult } | { error: string };

const selectionTimeout = 18_000;
const ruleTimeout = 2_000;

export class BiddingAdvisorClient {
  private worker: WorkerLike | null = null;
  private generation = 0;
  private finish: ((reply: BiddingAdviceReply) => void) | null = null;

  constructor(private readonly createWorker: () => WorkerLike = () =>
    new Worker(new URL('./bidding-advisor-worker.ts', import.meta.url), { type: 'module' })) {}

  async suggest(observation: BiddingObservation, system: BiddingSystem): Promise<BiddingAdvice> {
    if (this.finish) this.cancel();
    const generation = ++this.generation;
    const request = { observation, system, profileId: getSLModelState().profileId,
      pageUrl: typeof document === 'undefined' ? '' : document.baseURI };
    try {
      const result = await this.legalAdvice({ ...request, mode: 'full' }, selectionTimeout);
      if (generation !== this.generation) throw new Error('机器人叫牌已取消');
      return result;
    } catch (error) {
      if (generation !== this.generation) throw error;
      this.stopWorker();
      const reason = error instanceof Error ? error.message : '机器人叫牌失败';
      try {
        const result = await this.legalAdvice({ ...request, mode: 'rules' }, ruleTimeout);
        if (generation !== this.generation) throw new Error('机器人叫牌已取消');
        return { ...result, warning: `${reason}，已使用体系规则继续。` };
      } catch (fallbackError) {
        if (generation !== this.generation) throw fallbackError;
        this.stopWorker();
        const pass = observation.legalCalls.find(call => call.kind === 'pass');
        if (!pass) throw new Error('当前叫牌位置没有合法的备用叫品。');
        return { call: pass, trace: null, warning: `${reason}，体系规则未返回合法叫品，本步以 Pass 继续。` };
      }
    }
  }

  cancel() {
    ++this.generation;
    this.finish?.({ error: '机器人叫牌已取消' });
    this.stopWorker();
  }

  private stopWorker() {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = worker.onerror = null;
    worker.terminate();
  }

  private async legalAdvice(request: BiddingAdviceRequest, deadline: number): Promise<BidResult> {
    const result = await this.send(request, deadline);
    if (!result?.call || !request.observation.legalCalls.some(call => sameCall(call, result.call))) {
      throw new Error('机器人未返回合法叫品');
    }
    return result;
  }

  private send(request: BiddingAdviceRequest, deadline: number): Promise<BidResult> {
    return new Promise((resolve, reject) => {
      const worker = this.worker ??= this.createWorker();
      const finish = (reply: BiddingAdviceReply) => {
        if (this.finish !== finish) return;
        this.finish = null;
        clearTimeout(timer);
        if ('error' in reply) reject(new Error(reply.error));
        else resolve(reply.result);
      };
      const timer = setTimeout(() => finish({ error: '机器人叫牌超时' }), deadline);
      this.finish = finish;
      worker.onmessage = event => {
        const reply = event.data;
        finish(reply && typeof reply === 'object' ? reply as BiddingAdviceReply : { error: '机器人未返回叫品' });
      };
      worker.onerror = () => finish({ error: '机器人叫牌未能完成' });
      try { worker.postMessage(request); }
      catch { finish({ error: '无法启动机器人叫牌' }); }
    });
  }
}
