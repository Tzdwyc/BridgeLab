import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as resolveDNS } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { classifyTransportError, openProxyTunnel, secureProxyTunnel,
  transportFault as createFault, windowsSystemProxy } from './model-proxy.mjs';
import { windowsCredentialStore, windowsTestedModelStore } from './model-windows-store.mjs';
import { chatError, chatStreamJSON } from './model-chat-compat.mjs';

const requestLimit = 64 * 1024;
const responseLimit = 128 * 1024;
const robotResponseLimit = 32 * 1024 * 1024;
const robotOutputTokens = 200_000;
const timeoutMs = 15_000;
const decisionTimeoutMs = 30_000;
const sessionHeader = 'x-bridgelab-model-session';
const defaultEffort = 'high';
const efforts = new Set(['low', 'medium', 'high']);
const reasoningModels = /^(?:gpt-[56](?:\.\d+)?(?:-(?:mini|nano|luna|terra|sol|astra))?|o(?:1|3|4)(?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/i;
const openAI128kOutputModels = /^gpt-6\.2-(?:sol|astra)(?:-\d{4}-\d{2}-\d{2})?$/i;
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,255}$/;
const modelCountLimit = 512;
const testedModelLimit = 512;
const chatErrorStatuses = new Set([400, 403, 404, 413, 422]);
const emptyConfig = Object.freeze({ baseUrl: '', endpoint: '', model: '', key: '',
  remember: false, reasoningEffort: defaultEffort });
const probeMessages = [{ role: 'user', content: 'Reply with only OK.' }];
const routes = new Set(['/api/model/status', '/api/model/config', '/api/model/clear',
  '/api/model/test', '/api/model/decide', '/api/model/models']);
const forbidden = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) forbidden.addSubnet(address, prefix);
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) {
  forbidden.addSubnet(address, prefix, 'ipv6');
}

function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !forbidden.check(address);
  // Only global unicast, excluding reserved/transition ranges above.
  return family === 6 && /^[23]/i.test(address) && !forbidden.check(address, 'ipv6');
}

export function normalizeModelEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1024 || !/^https:\/\//i.test(value)
      || /[\s\\?#\u0000-\u001f\u007f]/u.test(value)) throw createFault('config');
  const url = new URL(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.username || url.password || !hostname
      || (!isIP(hostname) && (!hostname.includes('.') || /\.(?:local|localhost|internal|test|example|invalid|onion)$/i.test(hostname)))
      || (isIP(hostname) && !publicAddress(hostname))) throw createFault('config');
  const path = url.pathname.replace(/\/+$/, '');
  return url.origin + (path.endsWith('/chat/completions') ? path : path + '/chat/completions');
}

function validatedConfig(input, current) {
  if (!object(input) || typeof input.remember !== 'boolean' || typeof input.model !== 'string'
      || input.model.trim().length < 1 || input.model.trim().length > 256 || /[\u0000-\u001f\u007f]/u.test(input.model)
      || Object.keys(input).some(key => !['baseUrl', 'model', 'key', 'remember', 'reasoningEffort'].includes(key))) {
    throw createFault('config');
  }
  const reasoningEffort = Object.hasOwn(input, 'reasoningEffort') ? input.reasoningEffort : current.reasoningEffort;
  if (!efforts.has(reasoningEffort)) throw createFault('config');
  const { baseUrl, endpoint, key } = modelConnection(input, current);
  return { baseUrl, endpoint, model: input.model.trim(), key, reasoningEffort,
    remember: input.remember && Boolean(key) };
}

function modelConnection(input, current) {
  const baseUrl = Object.hasOwn(input, 'baseUrl') ? input.baseUrl : current.baseUrl;
  let endpoint;
  try { endpoint = normalizeModelEndpoint(baseUrl); }
  catch { throw createFault('config'); }
  const key = Object.hasOwn(input, 'key') ? input.key : endpoint === current.endpoint ? current.key : '';
  if (typeof key !== 'string' || key.length > 4096 || !/^[\x21-\x7e]*$/.test(key)) throw createFault('config');
  return { baseUrl: baseUrl.replace(/\/+$/, ''), endpoint, key };
}

function reasoningApplies(endpoint, model) {
  return Boolean(endpoint && new URL(endpoint).origin === 'https://api.openai.com' && reasoningModels.test(model));
}

function waitForDNS(hostname, lookup, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(createFault('timeout'));
    const abort = () => reject(createFault('timeout'));
    signal.addEventListener('abort', abort, { once: true });
    lookup(hostname, { all: true }).then(resolve, () => reject(createFault('dns')))
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createModelRequest(method, { resolveProxy = windowsSystemProxy, lookup = resolveDNS } = {}) {
  return async (url, body, key, signal, robot = false) => {
    const proxy = await resolveProxy(url, signal, robot);
    const responseBytes = robot ? robotResponseLimit : responseLimit;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(hostname);
    // Only this fixed provider origin may delegate DNS resolution to the operating-system proxy.
    const officialProxy = proxy && hostname === 'api.openai.com' && !url.port;
    const addresses = officialProxy ? [] : family ? [{ address: hostname, family }]
      : await waitForDNS(hostname, lookup, signal);
    if (!officialProxy && !addresses.length) throw createFault('dns');
    if (addresses.some(({ address }) => !publicAddress(address))) throw createFault('address_blocked');
    signal.throwIfAborted();
    if (!proxy) {
      return sendHTTPS(method, url, body, key, signal, responseBytes, {
        agent: false,
        lookup(_hostname, options, done) {
          if (options.all) done(null, addresses);
          else done(null, addresses[0].address, addresses[0].family);
        },
      });
    }
    const target = officialProxy ? hostname : addresses[0].address;
    const authority = (isIP(target) === 6 ? `[${target}]` : target) + ':' + (url.port || '443');
    const tunnel = await openProxyTunnel(proxy, authority, signal);
    try {
      const connection = await secureProxyTunnel(tunnel, hostname, signal);
      signal.throwIfAborted();
      return await sendHTTPS(method, url, body, key, signal, responseBytes, { createConnection: () => connection });
    } finally {
      tunnel.destroy();
    }
  };
}

export const createModelPost = options => createModelRequest('POST', options);
const postHTTPS = createModelPost();
const getHTTPS = createModelRequest('GET');

function sendHTTPS(method, url, body, key, signal, responseBytes, connection) {
  return new Promise((resolve, reject) => {
    const call = request(url, {
      ...connection,
      method,
      defaultPort: 443,
      rejectUnauthorized: true,
      signal,
      headers: { Accept: method === 'POST' ? 'application/json, text/event-stream' : 'application/json',
        Authorization: 'Bearer ' + key,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
    }, response => {
      const status = response.statusCode ?? 0;
      if (status !== 200 && !(method === 'POST' && chatErrorStatuses.has(status))) {
        response.destroy();
        resolve({ status, body: '' });
        return;
      }
      const limit = status === 200 ? responseBytes : responseLimit;
      const chunks = [];
      let length = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        length += chunk.byteLength;
        if (length > limit) {
          if (status === 200) reject(createFault('invalid'));
          else resolve({ status, body: '' });
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }));
    });
    call.on('error', reject);
    call.end(body);
  });
}

function object(input) {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}

function decisionMessages(messages) {
  if (!Array.isArray(messages) || !messages.length
      || messages.at(-1)?.role !== 'user') throw createFault('invalid');
  return messages.map((message, index) => {
    if (!object(message) || Object.keys(message).length !== 2
        || typeof message.content !== 'string' || !message.content.trim()
        || !['system', 'user', 'assistant'].includes(message.role)
        || message.role === 'system' && index !== 0
        || message.role === 'assistant' && messages[index - 1]?.role !== 'user') throw createFault('invalid');
    return { role: message.role, content: message.content };
  });
}

function reportedCount(...counts) {
  return counts.find(count => Number.isSafeInteger(count) && count >= 0);
}

async function requestModelJSON(url, body, key, exchange, clientSignal,
  { budgetMs = timeoutMs, robot = false, decision = false } = {}) {
  const timeout = robot ? null : AbortSignal.timeout(budgetMs);
  const signal = timeout && clientSignal ? AbortSignal.any([timeout, clientSignal])
    : timeout ?? clientSignal ?? new AbortController().signal;
  try {
    const response = await exchange(url, body, key, signal, robot);
    const { status } = response;
    const chatFailure = chatError(response, decision);
    if (chatFailure.code) return { ok: false, code: chatFailure.code };
    if (status === 401 || status === 403) return { ok: false, code: 'auth' };
    if (status === 402 || status === 429) return { ok: false, code: 'quota' };
    if (status >= 300 && status < 400) return { ok: false, code: 'config' };
    if (status === 408 || status === 504) return { ok: false, code: 'timeout' };
    if (status === 400 || status === 404 || status === 422) return { ok: false, code: 'config' };
    if (status !== 200) return { ok: false, code: 'network' };
    if (Object.hasOwn(response, 'data')) return { ok: true, data: response.data };
    try { return { ok: true, data: JSON.parse(response.body) }; }
    catch { return { ok: false, code: 'invalid' }; }
  } catch (error) {
    return { ok: false, code: timeout?.aborted ? 'timeout' : classifyTransportError(error) };
  }
}

export async function requestModelList(config, get = getHTTPS, clientSignal) {
  if (!config.key || !config.endpoint) return { ok: false, code: 'config' };
  const modelsPath = config.endpoint.slice(0, -'/chat/completions'.length) + '/models';
  const result = await requestModelJSON(new URL(modelsPath), undefined, config.key, get, clientSignal);
  if (!result.ok) return result;
  if (!Array.isArray(result.data?.data)) return { ok: false, code: 'invalid' };
  const models = new Set();
  for (const item of result.data.data) {
    const id = item?.id;
    if (typeof id === 'string' && modelId.test(id) && !id.includes(config.key)) models.add(id);
    if (models.size >= modelCountLimit) break;
  }
  return { ok: true, models: [...models].sort() };
}

export async function requestChatCompletion(config, messages, post = postHTTPS, clientSignal, options) {
  if (!config.key || !config.model || !config.endpoint) return { ok: false, code: 'config' };
  const url = new URL(config.endpoint);
  const official = url.hostname.toLowerCase() === 'api.openai.com';
  const robotTokens = options?.robot
    ? (url.origin === 'https://api.openai.com' && openAI128kOutputModels.test(config.model) ? 128_000 : robotOutputTokens)
    : undefined;
  const useReasoning = reasoningApplies(config.endpoint, config.model);
  const requestBody = {
    model: config.model,
    messages,
    ...(useReasoning ? { reasoning_effort: config.reasoningEffort ?? defaultEffort } : {}),
  };
  const output = robotTokens ?? (official ? (useReasoning ? 2048 : 512) : 256);
  const exchange = async (endpoint, _body, key, signal, robot) => {
    const saved = options?.compatibility?.get(config.model);
    const profile = { stream: false, tokenField: official ? 'max_completion_tokens' : 'max_tokens', ...saved };
    let budget = Math.min(output, profile.limit ?? output);
    let response;
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted();
      const body = JSON.stringify({ ...requestBody, stream: profile.stream,
        ...(profile.tokenField ? { [profile.tokenField]: budget } : {}) });
      response = await post(endpoint, body, key, signal, robot);
      if (response.status === 200) {
        let payload;
        try {
          payload = profile.stream && !response.body.trimStart().startsWith('{')
            ? chatStreamJSON(response.body) : JSON.parse(response.body);
        } catch {
          throw createFault('invalid');
        }
        if (!official && options?.probe && profile.tokenField && budget === output && attempt < 3) {
          const first = payload?.choices?.[0];
          const extended = Math.min(4096, profile.limit ?? 4096);
          const content = first?.message?.content;
          if (first?.finish_reason === 'length' && !(typeof content === 'string' && content.trim()) && extended > budget) {
            budget = extended;
            continue;
          }
        }
        if (!official && options?.compatibility && typeof payload?.choices?.[0]?.message?.content === 'string'
            && payload.choices[0].message.content.trim()
            && (profile.stream || profile.limit || profile.tokenField !== 'max_tokens')) {
          options.compatibility.set(config.model, profile);
        }
        return { status: 200, data: payload };
      }
      if (official || attempt === 3) return response;
      const rejection = chatError(response, options?.decision);
      if (rejection.stream && !profile.stream) profile.stream = true;
      else if (profile.tokenField && rejection.limit && rejection.limit < budget) {
        profile.limit = rejection.limit;
        budget = rejection.limit;
      } else if (Object.hasOwn(rejection, 'tokenField') && rejection.tokenField !== profile.tokenField) {
        profile.tokenField = rejection.tokenField;
      } else return response;
    }
    return response;
  };
  const result = await requestModelJSON(url, undefined, config.key, exchange, clientSignal, options);
  if (!result.ok) return result;
  const content = result.data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) return { ok: false, code: 'invalid' };
  // A provider can echo a credential. Keep that credential out of every browser response.
  if (content.includes(config.key) || content.includes('Bearer ')) return { ok: false, code: 'invalid' };
  const rawUsage = result.data.usage;
  const usage = {};
  for (const [name, count] of Object.entries({
    inputTokens: rawUsage?.prompt_tokens,
    outputTokens: rawUsage?.completion_tokens,
    cachedTokens: reportedCount(rawUsage?.prompt_tokens_details?.cached_tokens, rawUsage?.prompt_cache_hit_tokens),
    cacheWriteTokens: reportedCount(rawUsage?.prompt_tokens_details?.cache_write_tokens, rawUsage?.prompt_cache_write_tokens),
    reasoningTokens: rawUsage?.completion_tokens_details?.reasoning_tokens,
  })) {
    if (Number.isSafeInteger(count) && count >= 0) usage[name] = count;
  }
  return { ok: true, content, ...(Object.keys(usage).length ? { usage } : {}) };
}

function loopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function sameOrigin(req) {
  const { socket, headers } = req;
  if (!loopback(socket.remoteAddress) || !loopback(socket.localAddress)) return false;
  const { host, origin } = headers;
  const suffix = socket.localPort === 80 ? '' : ':' + socket.localPort;
  return ['127.0.0.1', 'localhost', '[::1]'].some(name => host === name + suffix && origin === 'http://' + host);
}

function hasSession(header, sessionDigest) {
  if (typeof header !== 'string' || header.length !== 43) return false;
  return timingSafeEqual(createHash('sha256').update(header).digest(), sessionDigest);
}

function writeJSON(res, status, result) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(JSON.stringify(result));
}

function readJSON(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    req.on('error', reject);
    req.on('data', chunk => {
      length += chunk.byteLength;
      if (length > limit) {
        reject(createFault('invalid'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (length > limit) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(createFault('invalid')); }
    });
  });
}

function connectionBinding(config) {
  return createHash('sha256').update(JSON.stringify([config.endpoint, config.key])).digest('base64url');
}

function selectableModel(model, key) {
  return typeof model === 'string' && modelId.test(model) && !model.includes(key);
}

export function createModelRouter({ credentials, testedModelsStore, post, get } = {}) {
  if (!credentials) {
    credentials = windowsCredentialStore();
    testedModelsStore ??= windowsTestedModelStore();
  }
  const session = randomBytes(32).toString('base64url');
  const sessionDigest = createHash('sha256').update(session).digest();
  let config = emptyConfig;
  let testedModels = [];
  let compatibility = new Map();
  let connectionGeneration = 0;
  let pending = Promise.resolve().then(async () => {
    const saved = await credentials.load();
    if (saved) config = validatedConfig(saved, emptyConfig);
    if (!config.key || !config.remember) return;
    const tested = await testedModelsStore?.load();
    if (tested?.binding === connectionBinding(config) && Array.isArray(tested.models)) {
      testedModels = [...new Set(tested.models.filter(model => selectableModel(model, config.key)))].slice(0, testedModelLimit);
    }
  }).catch(() => {});
  const publicConfig = () => ({ baseUrl: config.baseUrl, model: config.model,
    hasKey: Boolean(config.key), remember: config.remember, reasoningEffort: config.reasoningEffort,
    reasoningApplies: reasoningApplies(config.endpoint, config.model),
    ...(testedModels.length > 0 && { testedModels }) });

  async function persistTestedModels() {
    try {
      if (config.remember && testedModels.length > 0) {
        await testedModelsStore?.save({ binding: connectionBinding(config), models: testedModels });
      } else {
        await testedModelsStore?.clear();
      }
    } catch {
      // An unavailable sidecar leaves the current session usable. Its binding prevents restoring tests for another connection.
    }
  }

  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  return async function modelRouter(req, res, pathname) {
    const fail = (status, code) => writeJSON(res, status, { ok: false, code });
    async function withClientSignal(operation) {
      const controller = new AbortController();
      const canceled = () => controller.abort();
      if (res.destroyed) return { ok: false, code: 'network' };
      res.once('close', canceled);
      try {
        return await operation(controller.signal);
      } finally {
        res.off('close', canceled);
      }
    }

    try {
      if (!sameOrigin(req) || req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
        return fail(403, 'invalid');
      }
      if (!routes.has(pathname) || req.url !== pathname) return fail(404, 'invalid');
      if (req.method !== 'POST') return fail(405, 'invalid');
      const type = req.headers['content-type'];
      const size = Number(req.headers['content-length']);
      const isDecision = pathname === '/api/model/decide';
      const limit = isDecision ? Infinity : requestLimit;
      if (Number.isFinite(size) && size > limit) return fail(413, 'invalid');
      if (typeof type !== 'string' || !/^application\/json(?:\s*;|$)/i.test(type)) return fail(415, 'invalid');
      if (pathname !== '/api/model/status' && !hasSession(req.headers[sessionHeader], sessionDigest)) {
        return fail(401, 'session');
      }
      const input = await readJSON(req, limit);
      if (!object(input)) return fail(400, 'invalid');
      await pending;
      if (pathname === '/api/model/config') {
        const result = await serialize(async () => {
          const updated = validatedConfig(input, config);
          try {
            if (updated.remember) {
              const { endpoint, ...saved } = updated;
              await credentials.save(saved);
            } else await credentials.clear();
          } catch { throw createFault('config'); }
          const changedConnection = updated.endpoint !== config.endpoint || updated.key !== config.key;
          const changedRemember = updated.remember !== config.remember;
          if (changedConnection) {
            connectionGeneration++;
            testedModels = [];
            compatibility = new Map();
          }
          config = updated;
          if (changedConnection || changedRemember) await persistTestedModels();
          return publicConfig();
        });
        return writeJSON(res, 200, { ok: true, config: result });
      }
      if (isDecision) {
        if (Object.keys(input).some(name => name !== 'messages' && name !== 'purpose' && name !== 'model')
          || Object.hasOwn(input, 'purpose') && input.purpose !== 'robot') return fail(400, 'invalid');
        const messages = decisionMessages(input.messages);
        const robot = input.purpose === 'robot';
        const model = Object.hasOwn(input, 'model') ? input.model : config.model;
        if (Object.hasOwn(input, 'model') && !testedModels.includes(model)) return fail(400, 'tested_model_required');
        const selectedConfig = { ...config, model };
        return writeJSON(res, 200, await withClientSignal(signal => requestChatCompletion(selectedConfig, messages, post, signal,
          { budgetMs: decisionTimeoutMs, robot, decision: true, compatibility })));
      }
      if (pathname === '/api/model/models') {
        if (Object.keys(input).some(name => name !== 'baseUrl' && name !== 'key')) return fail(400, 'invalid');
        const draft = modelConnection(input, config);
        return writeJSON(res, 200, await withClientSignal(signal => requestModelList(draft, get, signal)));
      }
      if (Object.keys(input).length) return fail(400, 'invalid');
      if (pathname === '/api/model/status') return writeJSON(res, 200, { ok: true, session, config: publicConfig() });
      if (pathname === '/api/model/clear') {
        await serialize(async () => {
          try { await credentials.clear(); } catch { throw createFault('config'); }
          config = emptyConfig;
          connectionGeneration++;
          testedModels = [];
          compatibility = new Map();
          await persistTestedModels();
        });
        return writeJSON(res, 200, { ok: true, config: publicConfig() });
      }
      const probed = config;
      const generation = connectionGeneration;
      const result = await withClientSignal(signal => requestChatCompletion(probed, probeMessages, post, signal,
        { compatibility, probe: true }));
      if (!result.ok) return writeJSON(res, 200, result);
      const updated = await serialize(async () => {
        if (generation !== connectionGeneration) return null;
        if (selectableModel(probed.model, probed.key) && testedModels[0] !== probed.model) {
          testedModels = [probed.model, ...testedModels.filter(model => model !== probed.model)].slice(0, testedModelLimit);
          await persistTestedModels();
        }
        return publicConfig();
      });
      if (!updated) return fail(409, 'config');
      return writeJSON(res, 200, { ok: true, config: updated, ...(result.usage ? { usage: result.usage } : {}) });
    } catch (error) {
      return fail(400, error.modelCode || 'invalid');
    }
  };
}
