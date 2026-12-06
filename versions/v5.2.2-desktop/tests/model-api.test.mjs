import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { createServer as createHTTPSServer } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { promisify } from 'node:util';
import { createModelPost, createModelRequest, createModelRouter, normalizeModelEndpoint,
  requestChatCompletion, requestModelList } from '../scripts/model-api.mjs';
import { parseSystemProxy } from '../scripts/model-proxy.mjs';
import { windowsCredentialStore } from '../scripts/model-windows-store.mjs';

const placeholderKey = 'BRIDGELAB-MOCK-ONLY-33002';
const openAI = 'https://api.openai.com/v1';
const deepSeek = 'https://api.deepseek.com';
const generic = 'https://provider.example.org/v1';
const probe = [{ role: 'user', content: 'mock probe' }];
const vettedAddress = { address: '93.184.215.14', family: 4 };
const run = promisify(execFile);

function modelConfig(baseUrl) {
  return { endpoint: normalizeModelEndpoint(baseUrl), model: 'mock', key: placeholderKey };
}

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

test('normalizes HTTPS Chat Completions and rejects unsafe endpoint syntax', () => {
  assert.equal(normalizeModelEndpoint(openAI + '/'), openAI + '/chat/completions');
  assert.equal(normalizeModelEndpoint(deepSeek + '/chat/completions'), deepSeek + '/chat/completions');
  for (const endpoint of [
    'http://api.openai.com/v1', 'https://user:pass@api.openai.com',
    'https://api.openai.com/v1?key=hidden', 'https://api.openai.com/v1#fragment',
    'https://127.0.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
    'https://169.254.169.254', 'https://192.168.1.1', 'https://0x7f000001',
    'https://localhost', 'https://gateway.internal', ' https://api.openai.com',
  ]) assert.throws(() => normalizeModelEndpoint(endpoint), { modelCode: 'config' });
});

test('recognizes explicit Windows proxy and bypass results without accepting proxy credentials', () => {
  assert.equal(parseSystemProxy('DIRECT\r\n'), null);
  assert.equal(parseSystemProxy('http://127.0.0.1:7890/\r\n').origin, 'http://127.0.0.1:7890');
  assert.equal(parseSystemProxy('https://proxy.example.org:8443').origin, 'https://proxy.example.org:8443');
  for (const address of ['broken', 'socks://localhost:7890', 'http://user:pass@localhost',
    'http://localhost/next', 'http://localhost?query=secret', 'http://localhost#fragment']) {
    assert.throws(() => parseSystemProxy(address), { modelCode: 'proxy' });
  }
});

test('direct and proxy transport reject private or mixed DNS results before connecting', async () => {
  for (const proxy of [null, new URL('http://127.0.0.1:1/')]) {
    const resolveProxy = async () => proxy;
    const privateAddress = { address: '192.168.1.3', family: 4 };
    for (const addresses of [[privateAddress], [vettedAddress, privateAddress]]) {
      const post = createModelPost({ resolveProxy, lookup: async () => addresses });
      const get = createModelRequest('GET', { resolveProxy, lookup: async () => addresses });
      assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, post),
        { ok: false, code: 'address_blocked' });
      assert.deepEqual(await requestModelList(modelConfig(generic), get), { ok: false, code: 'address_blocked' });
      assert.deepEqual(await requestChatCompletion(modelConfig('https://api.openai.com:444/v1'), probe, post),
        { ok: false, code: 'address_blocked' });
    }
    const empty = createModelPost({ resolveProxy, lookup: async () => [] });
    assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, empty), { ok: false, code: 'dns' });
    const failed = createModelPost({ resolveProxy, lookup: async () => { throw Error('DNS failed'); } });
    assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, failed), { ok: false, code: 'dns' });
  }
});

test('only the default official OpenAI origin delegates DNS to the system proxy', async t => {
  const proxy = createServer();
  const port = await listen(t, proxy);
  const calls = [];
  proxy.on('connect', (req, socket, head) => {
    calls.push({ target: req.url, host: req.headers.host, auth: req.headers.authorization,
      proxyAuth: req.headers['proxy-authorization'], bytes: head.length });
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
  });
  const post = createModelPost({
    resolveProxy: async () => new URL('http://127.0.0.1:' + port),
    lookup: async () => { throw Error('DNS unavailable'); },
  });
  assert.deepEqual(await requestChatCompletion(modelConfig(openAI), probe, post), { ok: false, code: 'proxy' });
  assert.deepEqual(calls, [{ target: 'api.openai.com:443', host: 'api.openai.com:443',
    auth: undefined, proxyAuth: undefined, bytes: 0 }]);
});

test('CONNECT pins a public address and sends credentials only inside verified TLS', { timeout: 30_000 }, async t => {
  const requests = [];
  const largeContent = '选择'.repeat(25_000);
  const upstream = createHTTPSServer({ cert: mockCertificate, key: mockPrivateKey }, (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization,
        sni: req.socket.servername, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null });
      if (req.url.startsWith('/redirect/')) {
        res.writeHead(302, { Location: 'https://also.example.org' });
        res.end();
        return;
      }
      const content = req.url.startsWith('/large/') ? largeContent : 'proxy works';
      const result = req.method === 'GET' ? { data: [{ id: 'mock-proxy-model' }] }
        : { choices: [{ message: { content } }] };
      res.end(JSON.stringify(result));
    });
  });
  const upstreamPort = await listen(t, upstream);
  const proxy = createServer();
  const proxyPort = await listen(t, proxy);
  const tunnels = [];
  proxy.on('connect', (req, socket, head) => {
    const observation = { target: req.url, host: req.headers.host, auth: req.headers.authorization,
      proxyAuth: req.headers['proxy-authorization'], data: [head] };
    tunnels.push(observation);
    const upstreamSocket = connect(upstreamPort, '127.0.0.1');
    socket.on('error', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => socket.destroy());
    socket.once('close', () => upstreamSocket.destroy());
    upstreamSocket.once('close', () => socket.destroy());
    socket.on('data', chunk => observation.data.push(chunk));
    upstreamSocket.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstreamSocket.write(head);
      socket.pipe(upstreamSocket).pipe(socket);
    });
  });
  const resolveProxy = async () => new URL('http://127.0.0.1:' + proxyPort);
  const post = createModelPost({ resolveProxy, lookup: async () => [vettedAddress] });
  assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, post), { ok: false, code: 'tls' });
  assert.deepEqual(requests, []);

  const dir = await mkdtemp(join(tmpdir(), 'bridgelab-v5-mock-cert-'));
  const certPath = join(dir, 'mock-ca.pem');
  t.after(async () => { await unlink(certPath); await rmdir(dir); });
  await writeFile(certPath, mockCertificate);
  const script = `
    import { createModelPost, createModelRequest, requestChatCompletion, requestModelList } from ${JSON.stringify(
      new URL('../scripts/model-api.mjs', import.meta.url).href)};
    const transport = {
      resolveProxy: async () => new URL('http://127.0.0.1:${proxyPort}'),
      lookup: async () => [${JSON.stringify(vettedAddress)}],
    };
    const post = createModelPost(transport);
    for (const endpoint of ${JSON.stringify([
      modelConfig(generic).endpoint,
      modelConfig('https://wrong.example.org/v1').endpoint,
      modelConfig('https://provider.example.org/redirect').endpoint,
    ])}) {
      const config = { endpoint, model: 'mock', key: ${JSON.stringify(placeholderKey)} };
      console.log(JSON.stringify(await requestChatCompletion(config, ${JSON.stringify(probe)}, post)));
    }
    const get = createModelRequest('GET', transport);
    for (const endpoint of ${JSON.stringify([modelConfig(generic).endpoint,
      modelConfig('https://provider.example.org/redirect').endpoint])}) {
      console.log(JSON.stringify(await requestModelList({ endpoint, key: ${JSON.stringify(placeholderKey)} }, get)));
    }
    const large = ${JSON.stringify(modelConfig('https://provider.example.org/large'))};
    const messages = ${JSON.stringify(probe)};
    console.log(JSON.stringify(await requestChatCompletion(large, messages, post)));
    const robot = await requestChatCompletion(large, messages, post, undefined, { robot: true });
    console.log(JSON.stringify({ ok: robot.ok, length: robot.content?.length }));
  `;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script],
    { env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath }, timeout: 20_000 });
  assert.deepEqual(stdout.trim().split('\n').map(line => JSON.parse(line)), [
    { ok: true, content: 'proxy works' }, { ok: false, code: 'tls' }, { ok: false, code: 'config' },
    { ok: true, models: ['mock-proxy-model'] }, { ok: false, code: 'config' },
    { ok: false, code: 'invalid' }, { ok: true, length: largeContent.length },
  ]);
  assert.deepEqual(requests, ['/v1/chat/completions', '/redirect/chat/completions', '/v1/models', '/redirect/models',
    '/large/chat/completions', '/large/chat/completions'].map((url, index) => ({
    method: url.endsWith('/models') ? 'GET' : 'POST',
    url, host: 'provider.example.org', authorization: 'Bearer ' + placeholderKey, sni: 'provider.example.org',
    body: url.endsWith('/models') ? null : { model: 'mock', messages: probe, stream: false,
      max_tokens: index === 5 ? 200_000 : 256 },
  })));
  assert.equal(tunnels.length, 8);
  for (const { target, host, auth, proxyAuth, data } of tunnels) {
    assert.equal(target, vettedAddress.address + ':443');
    assert.equal(host, target);
    assert.equal(auth, undefined);
    assert.equal(proxyAuth, undefined);
    assert(!Buffer.concat(data).includes(Buffer.from(placeholderKey)));
  }
});

test('only supported reasoning-model IDs on default official OpenAI HTTPS receive effort', async () => {
  for (const [baseUrl, model, effort, expected] of [
    [openAI, 'gpt-5', undefined, { reasoning_effort: 'high', max_completion_tokens: 2048 }],
    [openAI, 'GPT-6.2-astra-2026-12-01', 'medium', { reasoning_effort: 'medium', max_completion_tokens: 2048 }],
    [openAI, 'o3-mini', 'low', { reasoning_effort: 'low', max_completion_tokens: 2048 }],
    [openAI, 'gpt-4.1', 'high', { max_completion_tokens: 512 }],
    [openAI, 'gpt-5-pro', 'high', { max_completion_tokens: 512 }],
    ['https://api.openai.com:444/v1', 'gpt-5', 'high', { max_completion_tokens: 512 }],
    [deepSeek, 'gpt-5', 'high', { max_tokens: 256 }],
  ]) {
    const post = async (_url, body) => {
      assert.deepEqual(JSON.parse(body), { model, messages: probe, stream: false, ...expected });
      return { status: 200, body: '{"choices":[{"message":{"content":"OK"}}]}' };
    };
    assert.deepEqual(await requestChatCompletion({ ...modelConfig(baseUrl), model, reasoningEffort: effort }, probe, post),
      { ok: true, content: 'OK' });
  }
});

test('adapts only a rejected provider parameter and keeps the full request history', async () => {
  const messages = [{ role: 'system', content: 'bridge rules' }, ...probe,
    { role: 'assistant', content: 'prior analysis' }, { role: 'user', content: 'choose an opening lead' }];
  for (const fixture of [
    { model: 'qwen3.8-flash', host: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      message: 'Range of max_tokens should be [1,131072]', expected: { max_tokens: 131072 } },
    { model: 'qwen-max', host: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      message: 'max_tokens cannot exceed 8192', expected: { max_tokens: 8192 } },
    { model: 'glm-5.4', host: 'https://api.z.ai/api/paas/v4',
      message: 'max_tokens must be at most 131,072', expected: { max_tokens: 131072 } },
    { model: 'glm-5', host: 'https://api.z.ai/api/paas/v4',
      message: 'max_tokens 参数不合法', expected: {} },
    { model: 'kimi-k3', host: 'https://api.moonshot.ai/v1',
      message: 'Unsupported parameter max_tokens. Use max_completion_tokens instead.',
      expected: { max_completion_tokens: 200000 } },
  ]) {
    let requests = [];
    const config = { ...modelConfig(fixture.host), model: fixture.model };
    const options = { robot: true, decision: true, compatibility: new Map() };
    const post = async (_url, body) => {
      const { model, messages: wire, stream, ...params } = JSON.parse(body);
      assert.equal(model, fixture.model);
      assert.deepEqual(wire, messages);
      assert.equal(stream, false);
      requests.push(params);
      if (params.max_tokens === 200000) {
        return { status: 400, body: JSON.stringify({ error: { message: fixture.message } }) };
      }
      return { status: 200, body: '{"choices":[{"message":{"content":"legal response"}}]}' };
    };
    assert.equal((await requestChatCompletion(config, messages, post, undefined, options)).ok, true);
    assert.deepEqual(requests, [{ max_tokens: 200000 }, fixture.expected]);
    requests = [];
    assert.equal((await requestChatCompletion(config, messages, post, undefined, options)).ok, true);
    assert.deepEqual(requests, [fixture.expected]);
  }

  for (const url of [deepSeek, 'https://api.minimax.io/v1']) {
    let attempts = 0;
    const post = async (_url, body) => {
      attempts++;
      assert.equal(JSON.parse(body).max_tokens, 200000);
      return { status: 200, body: '{"choices":[{"message":{"content":"legal response"}}]}' };
    };
    assert.equal((await requestChatCompletion(modelConfig(url), messages, post, undefined, { robot: true })).ok, true);
    assert.equal(attempts, 1);
  }
});

test('stream-only provider negotiation combines final content, never reasoning deltas', async () => {
  const attempts = [];
  const options = { robot: true, decision: true, compatibility: new Map() };
  const post = async (_url, body) => {
    const { stream, max_tokens: limit } = JSON.parse(body);
    attempts.push({ stream, limit });
    if (!stream) return { status: 400, body: '{"error":{"message":"only supports streaming"}}' };
    if (limit > 65536) return { status: 422, body: '{"error":{"message":"max_tokens must be <= 65536"}}' };
    const frames = [
      { choices: [{ index: 0, delta: { reasoning_content: 'private analysis' } }] },
      { choices: [{ index: 0, delta: { content: 'legal ' } }] },
      { choices: [{ index: 0, delta: { content: 'reply' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 45, completion_tokens: 23 } },
    ];
    return { status: 200, body: frames.map(frame => 'data: ' + JSON.stringify(frame) + '\r\n\r\n').join('') + 'data: [DONE]\r\n\r\n' };
  };
  const expected = { ok: true, content: 'legal reply', usage: { inputTokens: 45, outputTokens: 23 } };
  assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, post, undefined, options), expected);
  assert.deepEqual(attempts, [{ stream: false, limit: 200000 }, { stream: true, limit: 200000 }, { stream: true, limit: 65536 }]);
  attempts.length = 0;
  assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, post, undefined, options), expected);
  assert.deepEqual(attempts, [{ stream: true, limit: 65536 }]);
});

test('allows a reasoning-only connection probe to finish and does not retry account or input failures', async () => {
  const post = async (_url, body) => ({ status: 200, body: JSON.stringify({ choices: [{
    finish_reason: JSON.parse(body).max_tokens === 256 ? 'length' : 'stop',
    message: { content: JSON.parse(body).max_tokens === 256 ? null : 'OK', reasoning_content: 'private' },
  }] }) });
  assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, post, undefined, { probe: true }),
    { ok: true, content: 'OK' });
  for (const [status, code, expected] of [[401, 'auth', 'auth'], [400, 1261, 'context_length_exceeded'],
    [403, 'model_access_denied', 'model_unavailable'], [429, 'rate_limit_exceeded', 'quota'],
    [400, 'invalid_parameter', 'model_parameter']]) {
    let calls = 0;
    const reject = async () => {
      calls++;
      return { status, body: JSON.stringify({ error: { code, message: 'parameter error' } }) };
    };
    assert.deepEqual(await requestChatCompletion(modelConfig(generic), probe, reject, undefined,
      { robot: true, decision: true }), { ok: false, code: expected });
    assert.equal(calls, 1);
  }
});

test('sends 200000 robot tokens without a deadline and preserves nonrobot deadlines', { timeout: 10_000 }, async t => {
  const budgets = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => {
    budgets.push(ms);
    return timeout(ms);
  });
  const requests = [];
  const pending = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  const router = createModelRouter({
    credentials: { load: async () => null, clear: async () => {} },
    post: async (_url, body, _key, signal) => {
      const wire = JSON.parse(body);
      requests.push(wire);
      if (wire.messages.at(-1).content === 'wait for abort') {
        try {
          const upstream = Promise.withResolvers();
          signal.addEventListener('abort', () => {
            canceled.resolve();
            upstream.resolve({ status: 408, body: '' });
          }, { once: true });
          pending.resolve();
          return upstream.promise;
        } catch (error) {
          pending.reject(error);
          throw error;
        }
      }
      return { status: 200, body: '{"choices":[{"message":{"content":"OK"}}]}' };
    },
    get: async () => ({ status: 200, body: '{"data":[]}' }),
  });
  const port = await listen(t, createServer((req, res) => void router(req, res, req.url)));
  const origin = 'http://127.0.0.1:' + port;
  let session;
  async function call(route, body = {}) {
    const response = await fetch(origin + '/api/model/' + route, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json',
        ...(session && { 'X-BridgeLab-Model-Session': session }) },
      body: JSON.stringify(body),
    });
    return response.json();
  }
  session = (await call('status')).session;
  for (const [baseUrl, model, reasoningEffort, robot, field, limit] of [
    [openAI, 'gpt-6.2-sol', 'high', true, 'max_completion_tokens', 128_000],
    [openAI, 'GPT-6.2-ASTRA-2026-12-01', 'medium', true, 'max_completion_tokens', 128_000],
    [openAI, 'gpt-5', 'high', false, 'max_completion_tokens', 2048],
    [openAI, 'mock-compatible-model', 'high', true, 'max_completion_tokens', 200_000],
    [generic, 'gpt-6.2-sol', 'high', true, 'max_tokens', 200_000],
    [generic, 'gpt-5', 'high', false, 'max_tokens', 256],
  ]) {
    assert.equal((await call('config', { baseUrl, model, reasoningEffort, remember: false, key: placeholderKey })).ok, true);
    budgets.length = 0;
    assert.equal((await call('decide', { messages: probe, ...(robot && { purpose: 'robot' }) })).ok, true);
    assert.deepEqual(budgets, robot ? [] : [30_000]);
    const body = requests.at(-1);
    assert.equal(body[field], limit);
    assert.equal(Object.hasOwn(body, field === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens'), false);
    assert.equal(Object.hasOwn(body, 'purpose'), false);
  }
  budgets.length = 0;
  const caller = request(origin + '/api/model/decide', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
      'X-BridgeLab-Model-Session': session },
  });
  const unexpectedResponse = new Promise((_, reject) => {
    caller.once('response', response => {
      let body = '';
      response.on('data', chunk => { body += chunk.toString(); });
      response.once('end', () => reject(new Error(`Unexpected response to pending robot request: ${response.statusCode} ${body}`)));
    });
    caller.on('error', reject);
  });
  const decision = JSON.stringify({ purpose: 'robot', messages: [{ role: 'user', content: 'wait for abort' }] });
  caller.setHeader('Content-Length', Buffer.byteLength(decision));
  caller.end(decision);
  await Promise.race([pending.promise, unexpectedResponse]);
  caller.destroy();
  await canceled.promise;
  assert.deepEqual(budgets, []);
  await call('config', { baseUrl: openAI, model: 'gpt-5', reasoningEffort: 'high', remember: false, key: placeholderKey });
  budgets.length = 0;
  assert.equal((await call('decide', { messages: probe, purpose: 'hint' })).code, 'invalid');
  assert.equal((await call('decide', { messages: probe, purpose: 'robot', timeoutMs: 120_000 })).code, 'invalid');
  assert.deepEqual(budgets, []);
  assert.equal((await call('test')).ok, true);
  assert.equal((await call('models')).ok, true);
  assert.deepEqual(budgets, [15_000, 15_000]);
});

test('loopback router authenticates actions, forwards full decisions, binds key and normalizes mock replies', async t => {
  const calls = [];
  const listings = [];
  let listingStatus = 200;
  let listData = { data: [
    { id: 'gpt-5-mini' }, { id: 'gpt-4.1' }, { id: 'gpt-5-mini', ignored: placeholderKey },
    { id: 'echo-' + placeholderKey }, { id: 'unsafe <markup>' }, { id: 'x'.repeat(257) }, { id: 7 },
  ] };
  let statusCode = 200;
  let providerError;
  let content = 'mock reply';
  let usage = { prompt_tokens: 20, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 6 } };
  let saved = null;
  let holdPost;
  const router = createModelRouter({
    credentials: {
      load: async () => saved,
      save: async data => { saved = data; },
      clear: async () => { saved = null; },
    },
    post: async (url, body, key, signal) => {
      calls.push({ url: url.href, body: JSON.parse(body) });
      assert.equal(key, placeholderKey);
      assert.equal(signal.aborted, false);
      await holdPost?.();
      return { status: statusCode, body: JSON.stringify(providerError
        ? { error: providerError } : { choices: [{ message: { content } }], usage }) };
    },
    get: async (url, body, key, signal) => {
      listings.push({ url: url.href, body, key });
      assert.equal(signal.aborted, false);
      return { status: listingStatus, body: JSON.stringify(listData) };
    },
  });
  const server = createServer((req, res) => void router(req, res, req.url.split('?')[0]));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let session;
  async function call(route, data = {}, headers = {}, method = 'POST') {
    const payload = method === 'POST' ? JSON.stringify(data) : '';
    const result = await new Promise((resolve, reject) => {
      const client = request(origin + '/api/model/' + route, {
        method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Origin: origin,
          ...(session ? { 'X-BridgeLab-Model-Session': session } : {}), ...headers },
      }, response => {
        const chunks = [];
        response.on('error', reject);
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ response, text: Buffer.concat(chunks).toString('utf8') }));
      });
      client.on('error', reject);
      client.end(payload);
    });
    const { response, text } = result;
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert(!text.includes(placeholderKey));
    return { status: response.statusCode, body: JSON.parse(text) };
  }

  assert.equal((await call('status', {}, { Origin: 'https://lookalike.example' })).status, 403);
  assert.equal((await call('status', {}, { Host: 'lookalike.example' })).status, 403);
  assert.equal((await call('status', {}, {}, 'OPTIONS')).status, 405);
  assert.equal((await call('clear')).status, 401);
  assert.equal((await call('models', { baseUrl: openAI, key: placeholderKey })).status, 401);
  assert.equal((await call('status', {}, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('status?unexpected=1')).status, 404);
  const initial = (await call('status')).body;
  session = initial.session;
  assert.match(session, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(initial.config, { baseUrl: '', model: '', hasKey: false, remember: false,
    reasoningEffort: 'high', reasoningApplies: false });
  assert.equal((await call('models', { baseUrl: 'https://127.0.0.1', key: placeholderKey })).body.code, 'config');
  assert.equal((await call('models', { baseUrl: openAI, key: placeholderKey, model: 'gpt-5' })).body.code, 'invalid');
  assert.equal((await call('models', { baseUrl: openAI })).body.code, 'config');
  assert.deepEqual(listings, []);
  assert.deepEqual((await call('models', { baseUrl: openAI + '/chat/completions////', key: placeholderKey })).body,
    { ok: true, models: ['gpt-4.1', 'gpt-5-mini'] });
  assert.deepEqual(listings, [{ url: openAI + '/models', body: undefined, key: placeholderKey }]);
  assert.equal(saved, null);
  assert.deepEqual((await call('status')).body.config, initial.config);
  assert.equal((await call('config', { baseUrl: openAI, model: 'mock', key: placeholderKey,
    remember: false }, { 'X-BridgeLab-Model-Session': 'wrong' })).status, 401);
  assert.equal((await call('decide', { messages: [{ role: 'assistant', content: 'no user turn' }] })).status, 400);
  assert.equal((await call('status', { excess: 'x'.repeat(70_000) })).status, 413);
  assert.equal((await call('config', { baseUrl: openAI, model: 'mock', key: placeholderKey,
    remember: false })).body.config.hasKey, true);
  assert.equal(saved, null);
  const verified = (await call('test')).body;
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.usage, { inputTokens: 20, outputTokens: 9, cachedTokens: 6 });
  assert.deepEqual(verified.config.testedModels, ['mock']);
  assert.deepEqual((await call('status')).body.config, verified.config);
  assert.deepEqual(calls[0], { url: openAI + '/chat/completions', body: {
    model: 'mock', messages: [{ role: 'user', content: 'Reply with only OK.' }],
    stream: false, max_completion_tokens: 512,
  } });
  assert.equal((await call('models', { baseUrl: deepSeek })).body.code, 'config');
  assert.equal(listings.length, 1);
  assert.deepEqual((await call('models')).body, { ok: true, models: ['gpt-4.1', 'gpt-5-mini'] });
  assert.deepEqual((await call('models', { baseUrl: openAI + '/chat/completions/' })).body,
    { ok: true, models: ['gpt-4.1', 'gpt-5-mini'] });
  assert.deepEqual(listings.slice(1), Array.from({ length: 2 }, () => ({
    url: openAI + '/models', body: undefined, key: placeholderKey,
  })));
  listingStatus = 401;
  assert.equal((await call('models')).body.code, 'auth');
  listingStatus = 200;
  listData = { id: 'wrong-format' };
  assert.equal((await call('models')).body.code, 'invalid');
  listData = { data: [] };
  assert.deepEqual((await call('models')).body, { ok: true, models: [] });
  listData = { data: Array.from({ length: 1001 }, (_, i) => ({ id: 'model-' + i })) };
  assert.equal((await call('models')).body.models.length, 512);
  assert.equal((await call('config', { baseUrl: openAI, model: 'gpt-5-mini', remember: true,
    reasoningEffort: 'invalid' })).body.code, 'config');
  assert.deepEqual((await call('config', { baseUrl: openAI + '/chat/completions', model: 'gpt-5-mini',
    remember: true, reasoningEffort: 'medium' })).body.config, {
    baseUrl: openAI + '/chat/completions', model: 'gpt-5-mini', hasKey: true, remember: true,
    reasoningEffort: 'medium', reasoningApplies: true, testedModels: ['mock'],
  });
  assert.equal(saved.key, placeholderKey);
  assert.equal(saved.reasoningEffort, 'medium');
  assert.equal(saved.testedModels, undefined);
  const beforeUnverified = calls.length;
  for (const model of ['gpt-4.1', 'gpt-5-mini']) {
    assert.equal((await call('decide', { messages: probe, model })).body.code, 'tested_model_required');
  }
  assert.equal(calls.length, beforeUnverified);
  statusCode = 401;
  assert.equal((await call('test')).body.code, 'auth');
  assert.deepEqual((await call('status')).body.config.testedModels, ['mock']);
  statusCode = 200;
  assert.deepEqual((await call('test')).body.config.testedModels, ['gpt-5-mini', 'mock']);
  assert.equal(calls.at(-1).body.reasoning_effort, 'medium');
  assert.equal((await call('decide', { messages: probe, purpose: 'robot', model: 'mock' })).body.ok, true);
  assert.equal(calls.at(-1).body.model, 'mock');
  assert.equal((await call('decide', { messages: probe })).body.ok, true);
  assert.equal(calls.at(-1).body.model, 'gpt-5-mini');
  let resume;
  const held = new Promise(resolve => { resume = resolve; });
  const submitted = new Promise(resolve => { holdPost = () => { resolve(); return held; }; });
  const staleTest = call('test');
  await submitted;
  const changed = (await call('config', { baseUrl: deepSeek, model: 'mock3', remember: true })).body.config;
  holdPost = undefined;
  resume();
  assert.deepEqual(await staleTest, { status: 409, body: { ok: false, code: 'config' } });
  assert.equal(changed.hasKey, false);
  assert.equal(changed.testedModels, undefined);
  assert.equal(saved, null);
  assert.equal((await call('test')).body.code, 'config');
  await call('config', { baseUrl: deepSeek, model: 'mock3', key: placeholderKey, remember: true });
  usage = {
    prompt_tokens: 42, completion_tokens: 8,
    prompt_tokens_details: { cached_tokens: 'invalid', cache_write_tokens: 0 },
    prompt_cache_hit_tokens: 23, prompt_cache_write_tokens: 9,
    completion_tokens_details: { reasoning_tokens: 2 }, ignored: placeholderKey,
  };
  const user = { role: 'user', content: 'choose' };
  const assistant = { role: 'assistant', content: ' {"choice":1} ' };
  const system = { role: 'system', content: 'mock scenario' };
  const messages = [system, user, assistant, user, { role: 'user', content: 'correction' }];
  assert.deepEqual((await call('decide', { messages })).body, {
    ok: true, content, usage: { inputTokens: 42, outputTokens: 8, cachedTokens: 23, cacheWriteTokens: 0, reasoningTokens: 2 },
  });
  assert.deepEqual(calls.at(-1).body, { model: 'mock3', messages, stream: false, max_tokens: 256 });
  const callCount = calls.length;
  const longHistory = [
    { role: 'system', content: '牌'.repeat(350_000) },
    ...Array.from({ length: 400 }, () => [user, assistant]).flat(),
    user,
  ];
  for (const invalid of [
    [user, system, user], [system, assistant, user], [user, assistant],
    [user, { ...assistant, reasoning_content: 'extra field' }, user],
    [user, { role: 'tool', content: 'invalid role' }, user],
    [user, { role: 'user', content: '   ' }],
  ]) {
    assert.equal((await call('decide', { messages: invalid })).status, 400);
  }
  assert.equal(calls.length, callCount);
  usage = { prompt_cache_miss_tokens: 21, prompt_cache_write_tokens: 1.5, completion_tokens: -8 };
  assert.deepEqual((await call('decide', { messages: longHistory })).body, { ok: true, content });
  assert.deepEqual(calls.at(-1).body.messages, longHistory);
  usage = { prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 23, prompt_cache_write_tokens: 7 };
  assert.deepEqual((await call('decide', { messages })).body.usage, { cachedTokens: 0, cacheWriteTokens: 7 });
  for (const [status, code] of [[302, 'config'], [401, 'auth'], [429, 'quota'], [504, 'timeout'], [503, 'network']]) {
    statusCode = status;
    assert.equal((await call('decide', { messages })).body.code, code);
  }
  statusCode = 400;
  providerError = { code: 'invalid_request_error', message: 'maximum context length exceeded ' + placeholderKey };
  assert.deepEqual((await call('decide', { messages })).body, { ok: false, code: 'model_parameter' });
  providerError = { code: 'context_length_exceeded', message: placeholderKey };
  assert.deepEqual((await call('decide', { messages })).body, { ok: false, code: 'context_length_exceeded' });
  assert.deepEqual((await call('test')).body, { ok: false, code: 'model_parameter' });
  statusCode = 429;
  assert.deepEqual((await call('decide', { messages })).body, { ok: false, code: 'quota' });
  providerError = undefined;
  statusCode = 200;
  content = placeholderKey;
  assert.equal((await call('decide', { messages })).body.code, 'invalid');
  assert.deepEqual((await call('clear')).body.config, initial.config);
  assert.equal(saved, null);
});

test('Windows CurrentUser DPAPI reads legacy settings, persists new effort, and clears both generations', {
  skip: process.platform !== 'win32',
}, async t => {
  const appData = await mkdtemp(join(tmpdir(), 'bridgelab-v5-dpapi-'));
  const original = process.env.LOCALAPPDATA;
  const legacy = join(appData, 'BridgeLab', 'model-v5.dpapi');
  const file = join(appData, 'BridgeLab', 'model-v501.dpapi');
  const tested = join(appData, 'BridgeLab', 'model-tested-v1.dpapi');
  process.env.LOCALAPPDATA = appData;
  try {
    const config = { baseUrl: openAI, model: 'gpt-5', key: placeholderKey, remember: true };
    await windowsCredentialStore().save(config);
    await rename(file, legacy);
    const ciphertext = await readFile(legacy);
    assert(!ciphertext.includes(Buffer.from(placeholderKey)));
    assert(!ciphertext.includes(Buffer.from(openAI)));
    assert.deepEqual(await windowsCredentialStore().load(), config);

    async function startRouter() {
      const router = createModelRouter({ post: async () => ({ status: 200,
        body: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }) }) });
      const port = await listen(t, createServer((req, res) => void router(req, res, req.url)));
      const origin = 'http://127.0.0.1:' + port;
      return async (route, body = {}, session) => {
        const response = await fetch(origin + '/api/model/' + route, { method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json', ...(session && { 'X-BridgeLab-Model-Session': session }) },
          body: JSON.stringify(body) });
        return response.json();
      };
    }
    const call = await startRouter();
    const first = await call('status');
    assert.deepEqual(first.config, { baseUrl: openAI, model: 'gpt-5', hasKey: true, remember: true,
      reasoningEffort: 'high', reasoningApplies: true });
    assert.deepEqual((await call('test', {}, first.session)).config.testedModels, ['gpt-5']);
    assert(!((await readFile(tested)).includes(Buffer.from('gpt-5'))));
    assert.deepEqual(await windowsCredentialStore().load(), config);
    const restarted = await startRouter();
    const restored = await restarted('status');
    assert.deepEqual(restored.config.testedModels, ['gpt-5']);
    const rotated = { ...config, key: placeholderKey + '-ROTATED' };
    await windowsCredentialStore().save(rotated);
    const rotatedCall = await startRouter();
    const rotatedStatus = await rotatedCall('status');
    assert.equal(rotatedStatus.config.testedModels, undefined);
    assert.equal((await rotatedCall('clear', {}, rotatedStatus.session)).ok, true);
    await assert.rejects(stat(tested), { code: 'ENOENT' });

    const updated = { ...config, model: 'gpt-5-mini', reasoningEffort: 'medium' };
    await writeFile(legacy, ciphertext);
    await windowsCredentialStore().save(updated);
    assert.deepEqual(await readFile(legacy), ciphertext);
    assert.deepEqual(await windowsCredentialStore().load(), updated);
    await writeFile(file, 'corrupted');
    assert.equal(await windowsCredentialStore().load(), null);
    await windowsCredentialStore().clear();
    assert.equal(await windowsCredentialStore().load(), null);
    await assert.rejects(stat(file), { code: 'ENOENT' });
    await assert.rejects(stat(legacy), { code: 'ENOENT' });
  } finally {
    if (original === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = original;
    for (const stored of [file, legacy, tested]) {
      await unlink(stored).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(join(appData, 'BridgeLab')).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(appData);
  }
});

// Mock-only certificate and disposable test key for provider.example.org.
const [mockCertificate, mockPrivateKey] = `-----BEGIN CERTIFICATE-----
MIIBZDCCAQmgAwIBAgIUNhr7dyW30tI1FhLjiR7Yx5DpAPkwCgYIKoZIzj0EAwIw
HjEcMBoGA1UEAwwTQnJpZGdlTGFiIG1vY2sgb25seTAgFw0yMDAxMDEwMDAwMDBa
GA8yMDUwMDEwMTAwMDAwMFowHjEcMBoGA1UEAwwTQnJpZGdlTGFiIG1vY2sgb25s
eTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABO6vY0jRw4EIX3yeCsLQH3bR20ov
mV4rEF8IwkqSMQ39/wpouf+s+2r0kvJ65o9zi135ZeVIB0JOXLqfNCIkiYujIzAh
MB8GA1UdEQQYMBaCFHByb3ZpZGVyLmV4YW1wbGUub3JnMAoGCCqGSM49BAMCA0kA
MEYCIQDxOA1m+cIRIZj4bgOzy/ogMmvsIdJQ+xCrWkj6l9xO7gIhANmrywQN2gCT
/OSToWBqwKxAajfyPZUy5pNbahvB1f4x
-----END CERTIFICATE-----
-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg3XiaauwvHS+mJjwC
u+Vk74XT2phGJzZm9n8im/sNrLuhRANCAATur2NI0cOBCF98ngrC0B920dtKL5le
KxBfCMJKkjEN/f8KaLn/rPtq9JLyeuaPc4td+WXlSAdCTly6nzQiJImL
-----END PRIVATE KEY-----
`.split(/(?=-----BEGIN PRIVATE KEY-----)/u);
