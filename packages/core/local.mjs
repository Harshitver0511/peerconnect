import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workerDirectory = fileURLToPath(new URL('../../worker/', import.meta.url));
const python = process.env.PEERMESH_PYTHON || 'python';

function invoke(script, args, input) {
  const result = spawnSync(python, [join(workerDirectory, script), ...args], {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: 5000,
    maxBuffer: script === 'store.py' ? 64 * 1024 * 1024 : 64 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Local ${script} operation failed: ${result.error?.message || result.stderr.trim().slice(0, 200)}`);
  return JSON.parse(result.stdout);
}

export class LocalStore {
  constructor(directory) { this.path = join(directory, 'peermesh.sqlite'); }
  call(action, data = {}) { return invoke('store.py', [this.path, action], data); }
  get(key, fallback) { return this.call('get', { key }) ?? fallback; }
  put(key, value) { return this.call('put', { key, value }); }
  grant(lease) { return this.call('grant', lease); }
  release(sessionId) { return this.call('release', { sessionId }); }
  resetLease() { return this.call('reset-lease'); }
}

export function probeWorker() { return invoke('worker.py', ['ping'], null); }

export function runTask(task, caps, timeoutMs = 60000) {
  const child = spawn(python, [join(workerDirectory, 'worker.py'), 'execute'], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '', stderr = '', reason = null;
  const cancel = (message = 'Task cancelled') => { reason = message; child.kill(); };
  const timer = setTimeout(() => cancel('Task timed out'), timeoutMs);
  const promise = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.length > 4096) cancel('Worker output too large');
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1000); });
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (reason) { reject(new Error(reason)); return; }
      try {
        const value = JSON.parse(output);
        if (code !== 0 || value.error) throw new Error(value.error || stderr || 'Worker failed');
        resolve(value);
      } catch (error) { reject(error); }
    });
  });
  child.stdin.write(JSON.stringify({ task, ramMiB: caps.ramMiB, cpuPercent: caps.cpuPercent }) + '\n');
  return { promise, cancel };
}
