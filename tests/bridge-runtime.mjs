// Integration-test adapter for environments where Node cannot create subprocesses.
// The companion Python supervisor executes the same worker and SQLite scripts.
import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const directory = process.env.PEERMESH_TEST_BRIDGE;
const wait = new Int32Array(new SharedArrayBuffer(4));

function submit(operation, payload) {
  const id = randomUUID();
  const base = join(directory, id);
  writeFileSync(base + '.tmp', JSON.stringify({ operation, payload }));
  renameSync(base + '.tmp', base + '.request');
  return base;
}

function readResponse(base) {
  const file = base + '.response';
  const response = JSON.parse(readFileSync(file, 'utf8'));
  unlinkSync(file);
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

function synchronous(operation, payload) {
  const base = submit(operation, payload);
  const deadline = Date.now() + 10000;
  while (!existsSync(base + '.response')) {
    if (Date.now() > deadline) throw new Error('Test supervisor request timed out');
    Atomics.wait(wait, 0, 0, 10);
  }
  return readResponse(base);
}

export function bridgeRuntime(databaseDirectory) {
  const call = (action, data = {}) => synchronous('store', { path: join(databaseDirectory, 'peermesh.sqlite'), action, data });
  return {
    store: {
      get: (key, fallback) => call('get', { key }) ?? fallback,
      put: (key, value) => call('put', { key, value }),
      grant: lease => call('grant', { sessionId: lease.sessionId, hostKey: lease.hostKey, epoch: lease.epoch, caps: lease.caps }),
      release: sessionId => call('release', { sessionId }),
      resetLease: () => call('reset-lease'),
    },
    probe: () => synchronous('probe', {}),
    execute: (task, caps, timeout) => {
      const base = submit('execute', { task, ramMiB: caps.ramMiB, cpuPercent: caps.cpuPercent, timeout });
      const promise = new Promise((resolve, reject) => {
        const deadline = Date.now() + timeout + 10000;
        const timer = setInterval(() => {
          if (existsSync(base + '.response')) {
            clearInterval(timer);
            try { resolve(readResponse(base)); } catch (error) { reject(error); }
          } else if (Date.now() > deadline) {
            clearInterval(timer); reject(new Error('Test supervisor task timed out'));
          }
        }, 15);
      });
      return { promise, cancel: () => writeFileSync(base + '.cancel', '') };
    },
  };
}
