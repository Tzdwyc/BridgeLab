export type CloudReasoningEffort = 'low' | 'medium' | 'high';
export const DEFAULT_CLOUD_REASONING: CloudReasoningEffort = 'high';

export interface CloudConfig {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  remember: boolean;
  reasoningEffort: CloudReasoningEffort;
  reasoningApplies: boolean;
  testedModels?: string[];
}

export interface CloudConfigInput {
  baseUrl: string;
  model: string;
  key?: string;
  remember: boolean;
  reasoningEffort: CloudReasoningEffort;
}

export interface CloudMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface CloudUsage { inputTokens?: number; outputTokens?: number; cachedTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number }
export interface CloudUsageTotals extends CloudUsage { requests: number; cacheReports: number }
export interface CloudDecisionReply { ok: true; content: string; usage?: CloudUsage }

export class CloudError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'CloudError';
  }
}

interface ConfigReply { ok: true; config: CloudConfig }
interface StatusReply extends ConfigReply { session: string }
interface TestReply { ok: true; usage?: CloudUsage; config?: CloudConfig }
interface ModelsReply { ok: true; models: string[] }

let session: string | undefined;
let configGeneration = 0;
let effectiveConfig: CloudConfig | undefined;
let usage: CloudUsageTotals = { requests: 0, cacheReports: 0 };
const usageListeners = new Set<() => void>();
const configListeners = new Set<() => void>();
const modelId = /^[a-z0-9][a-z0-9._:/@+-]{0,255}$/i;

export function getCloudDecisionWaitMs(): number {
  if (effectiveConfig && !effectiveConfig.reasoningApplies) return 5_000;
  const effort = effectiveConfig?.reasoningEffort ?? DEFAULT_CLOUD_REASONING;
  return effort === 'high' ? 12_000 : effort === 'medium' ? 8_000 : 5_000;
}

export function getCloudUsage(): Readonly<CloudUsageTotals> {
  return usage;
}

export function getCloudConfigGeneration(): number {
  return configGeneration;
}

export function getCloudConfig(): Readonly<CloudConfig> | undefined {
  return effectiveConfig;
}

export function subscribeCloudConfig(listener: () => void): () => void {
  configListeners.add(listener);
  return () => { configListeners.delete(listener); };
}

export function subscribeCloudUsage(listener: () => void): () => void {
  usageListeners.add(listener);
  return () => { usageListeners.delete(listener); };
}

const tokenFields = ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens', 'reasoningTokens'] as const;

export function normalizeCloudUsage(value: unknown): CloudUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const result: CloudUsage = {};
  for (const field of tokenFields) {
    const amount = (value as Record<string, unknown>)[field];
    if (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0) result[field] = amount;
  }
  return Object.keys(result).length ? result : undefined;
}

function reportUsage(value: CloudUsage | undefined, generation: number) {
  if (generation !== configGeneration) return;
  const next = { ...usage, requests: usage.requests + 1,
    cacheReports: usage.cacheReports + Number(value?.cachedTokens !== undefined) };
  for (const field of tokenFields) {
    const amount = value?.[field];
    if (amount !== undefined) next[field] = (next[field] ?? 0) + amount;
  }
  usage = next;
  for (const listener of usageListeners) listener();
}

function resetUsage() {
  configGeneration++;
  usage = { requests: 0, cacheReports: 0 };
  for (const listener of usageListeners) listener();
}

async function request<T>(path: 'status' | 'config' | 'clear' | 'test' | 'models' | 'decide',
  body: unknown, signal?: AbortSignal): Promise<T> {
  if (path !== 'status' && !session) await cloudStatus(signal);
  if (signal?.aborted) throw new CloudError('cancelled');
  if (typeof location !== 'undefined' && location.protocol === 'file:') throw new CloudError('unavailable');
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (path !== 'status' && session) headers.set('X-BridgeLab-Model-Session', session);
  let response: Response;
  try {
    response = await fetch(`/api/model/${path}`, { method: 'POST', headers, signal,
      cache: 'no-store', redirect: 'error', body: JSON.stringify(body) });
  } catch {
    throw new CloudError(signal?.aborted ? 'cancelled' : 'network');
  }
  let result: Record<string, unknown>;
  try {
    const data: unknown = await response.json();
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error();
    result = data as Record<string, unknown>;
  } catch {
    throw new CloudError(signal?.aborted ? 'cancelled' : response.status === 404 ? 'unavailable' : 'invalid_response');
  }
  if (signal?.aborted) throw new CloudError('cancelled');
  if (!response.ok || result.ok !== true) {
    const code = typeof result.code === 'string' && /^[a-z][a-z0-9_-]{0,47}$/i.test(result.code)
      ? result.code : 'invalid_response';
    if (/session/i.test(code)) session = undefined;
    throw new CloudError(code);
  }
  return result as T;
}

function applyConfigReply(result: ConfigReply): void {
  const config = result.config;
  if (!config || typeof config.baseUrl !== 'string' || typeof config.model !== 'string'
      || typeof config.hasKey !== 'boolean' || typeof config.remember !== 'boolean') {
    throw new CloudError('invalid_response');
  }
  const effort = config.reasoningEffort ?? DEFAULT_CLOUD_REASONING;
  const testedModels = config.testedModels ?? [];
  if (effort !== 'low' && effort !== 'medium' && effort !== 'high'
      || config.reasoningApplies !== undefined && typeof config.reasoningApplies !== 'boolean') {
    throw new CloudError('invalid_response');
  }
  if (!Array.isArray(testedModels) || testedModels.length > 512
      || testedModels.some(model => typeof model !== 'string' || !modelId.test(model))) {
    throw new CloudError('invalid_response');
  }
  const { baseUrl, model, hasKey, remember } = config;
  result.config = { baseUrl, model, hasKey, remember, reasoningEffort: effort,
    reasoningApplies: config.reasoningApplies === true, testedModels: hasKey ? [...new Set(testedModels)] : [] };
  effectiveConfig = result.config;
  for (const listener of configListeners) listener();
}

export async function cloudStatus(signal?: AbortSignal): Promise<StatusReply> {
  const result = await request<StatusReply>('status', {}, signal);
  applyConfigReply(result);
  if (typeof result.session !== 'string' || result.session.length === 0) throw new CloudError('invalid_response');
  session = result.session;
  return result;
}

export async function saveCloudConfig(config: CloudConfigInput, signal?: AbortSignal): Promise<ConfigReply> {
  const { baseUrl, model, key, remember, reasoningEffort } = config;
  const result = await request<ConfigReply>('config', { baseUrl, model, ...(key === undefined ? {} : { key }), remember, reasoningEffort }, signal);
  applyConfigReply(result);
  resetUsage();
  return result;
}

export async function clearCloudConfig(signal?: AbortSignal): Promise<ConfigReply> {
  const result = await request<ConfigReply>('clear', {}, signal);
  applyConfigReply(result);
  resetUsage();
  return result;
}

export async function listCloudModels(draft: { baseUrl?: string; key?: string } = {}, signal?: AbortSignal): Promise<string[]> {
  const { models } = await request<ModelsReply>('models', draft, signal);
  if (!Array.isArray(models) || models.length > 512
      || models.some(model => typeof model !== 'string' || !modelId.test(model))) {
    throw new CloudError('invalid_response');
  }
  return [...new Set(models)].sort((left, right) => left.localeCompare(right));
}

export async function testCloudConnection(signal?: AbortSignal): Promise<TestReply> {
  const generation = configGeneration;
  const result = await request<TestReply>('test', {}, signal);
  const config = result.config && generation === configGeneration ? { ok: true as const, config: result.config } : undefined;
  if (config) applyConfigReply(config);
  const stats = normalizeCloudUsage(result.usage);
  reportUsage(stats, generation);
  return { ok: true, ...(stats && { usage: stats }), ...(config && { config: config.config }) };
}

export async function cloudDecide(messages: readonly CloudMessage[], signal?: AbortSignal,
  purpose?: 'robot' | 'hint', model?: string): Promise<CloudDecisionReply> {
  const generation = configGeneration;
  const result = await request<CloudDecisionReply>('decide', {
    messages: messages.map(({ role, content }) => ({ role, content })),
    ...(purpose === 'robot' && { purpose }),
    ...(model !== undefined && { model }),
  }, signal);
  if (typeof result.content !== 'string') throw new CloudError('invalid_response');
  const stats = normalizeCloudUsage(result.usage);
  reportUsage(stats, generation);
  return { ok: true, content: result.content, ...(stats && { usage: stats }) };
}
