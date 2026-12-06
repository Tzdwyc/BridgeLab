import { execFile } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { checkServerIdentity, connect as connectTLS } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const helper = fileURLToPath(new URL('./model-system-proxy.ps1', import.meta.url));

export function transportFault(code) {
  return Object.assign(new Error(code), { modelCode: code });
}

export function classifyTransportError(error) {
  if (error?.modelCode) return error.modelCode;
  if (error?.code === 'ETIMEDOUT' || error?.code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (/^(?:ERR_(?:TLS|SSL|OSSL)_|CERT_|CRL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(?:GET|VERIFY)_)/u.test(error?.code ?? '')) return 'tls';
  return 'network';
}

export function parseSystemProxy(value) {
  const result = value.trim();
  if (result === 'DIRECT') return null;
  let proxy;
  try { proxy = new URL(result); }
  catch { throw transportFault('proxy'); }
  if (!['http:', 'https:'].includes(proxy.protocol) || !proxy.hostname
      || proxy.username || proxy.password || proxy.pathname !== '/' || proxy.search || proxy.hash) {
    throw transportFault('proxy');
  }
  return proxy;
}

export async function windowsSystemProxy(url, signal, robot = false) {
  if (process.platform !== 'win32') return null;
  const executable = join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await run(executable, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, url.origin + '/',
    ], { windowsHide: true, timeout: robot ? 0 : 5000, maxBuffer: 4096, signal });
    return parseSystemProxy(stdout);
  } catch {
    throw transportFault('proxy');
  }
}

export function openProxyTunnel(proxy, authority, signal) {
  const request = proxy.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const fail = () => reject(transportFault('proxy'));
    const connect = request(proxy, {
      method: 'CONNECT',
      path: authority,
      headers: { Host: authority },
      agent: false,
      rejectUnauthorized: true,
      signal,
    });
    connect.once('connect', (response, socket, head) => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        socket.destroy();
        fail();
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    connect.once('error', fail);
    connect.end();
  });
}

export function secureProxyTunnel(tunnel, hostname, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const connection = connectTLS({
      socket: tunnel,
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      checkServerIdentity(_name, certificate) {
        return checkServerIdentity(hostname, certificate);
      },
    });
    const abort = () => connection.destroy(signal.reason);
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    connection.once('error', reject);
    connection.once('close', () => {
      cleanup();
      reject(transportFault('network'));
    });
    connection.once('secureConnect', () => {
      cleanup();
      resolve(connection);
    });
  });
}
