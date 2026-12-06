import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./model-dpapi.ps1', import.meta.url));

function transform(mode, bytes, limit) {
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, mode,
    ], { windowsHide: true, timeout: 6000, stdio: ['pipe', 'pipe', 'ignore'] });
    const output = [];
    let length = 0;
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > limit) child.kill();
      else output.push(chunk);
    });
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', status => {
      const encoded = Buffer.concat(output).toString('ascii');
      if (status !== 0 || length > limit || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        reject(Error('DPAPI failed'));
        return;
      }
      resolve(Buffer.from(encoded, 'base64'));
    });
    child.stdin.end(bytes.toString('base64'));
  });
}

function windowsProtectedStore(filename, legacyFilename, encryptedLimit = 16384) {
  const home = process.env.LOCALAPPDATA;
  const directory = process.platform === 'win32' && home && isAbsolute(home)
    ? join(home, 'BridgeLab') : null;
  const file = directory && join(directory, filename);
  const legacy = directory && legacyFilename && join(directory, legacyFilename);
  return {
    async load() {
      if (!file) return null;
      try {
        const encrypted = await readFile(file).catch(error => {
          if (error.code === 'ENOENT' && legacy) return readFile(legacy);
          throw error;
        });
        if (encrypted.length > encryptedLimit) return null;
        return JSON.parse((await transform('Unprotect', encrypted, encryptedLimit * 2)).toString('utf8'));
      } catch {
        return null;
      }
    },
    async save(config) {
      if (!file) throw Error('DPAPI unavailable');
      const encrypted = await transform('Protect', Buffer.from(JSON.stringify(config), 'utf8'), encryptedLimit * 2);
      await mkdir(dirname(file), { recursive: true });
      const pending = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(pending, encrypted, { flag: 'wx' });
        await rename(pending, file);
      } finally {
        await unlink(pending).catch(() => {});
      }
    },
    async clear() {
      if (!file) return;
      // Remove the migration source before removing the current file that shadows it.
      for (const stored of legacy ? [legacy, file] : [file]) {
        try { await unlink(stored); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    },
  };
}

export function windowsCredentialStore() {
  return windowsProtectedStore('model-v501.dpapi', 'model-v5.dpapi');
}

export function windowsTestedModelStore() {
  return windowsProtectedStore('model-tested-v1.dpapi', undefined, 144_000);
}
