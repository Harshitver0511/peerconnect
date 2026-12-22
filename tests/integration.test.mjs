import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MeshController } from '../packages/core/controller.mjs';
import { generateIdentity } from '../packages/network/identity.mjs';
import { bridgeRuntime } from './bridge-runtime.mjs';

async function until(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for integration condition');
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

test('host and two local providers approve, run actual Python workers and reduce a CPU job', { timeout: 90000 }, async () => {
  mkdirSync('.runtime', { recursive: true });
  const root = mkdtempSync(join('.runtime', 'peermesh-integration-'));
  const controllers = [];
  function make(name) {
    const directory = join(root, name); mkdirSync(directory);
    const runtime = process.env.PEERMESH_TEST_BRIDGE ? bridgeRuntime(directory) : {};
    const controller = new MeshController({ directory, deviceAlias: name, identity: generateIdentity(), discovery: false, listenAddress: '127.0.0.1', dialAddresses: () => ['127.0.0.1'], ...runtime });
    controller.setCaps({ ...controller.settings, pluggedOnly: false });
    controllers.push(controller); return controller;
  }
  try {
    const host = make('Host'), providerA = make('Provider-A'), providerB = make('Provider-B'), competingHost = make('Other-Host');
    for (const provider of [providerA, providerB]) {
      await provider.setRole('share'); await provider.startSharing();
      const invitation = provider.snapshot().share.invitation;
      await host.connect(invitation);
      await until(() => provider.snapshot().pairing);
      if (provider === providerA) {
        await competingHost.connect(invitation);
        await until(() => competingHost.snapshot().nodes.length === 0);
      }
      provider.approvePairing(provider.snapshot().pairing.id, true);
      await until(() => host.snapshot().nodes.some(node => node.alias === provider.alias && node.caps));
    }
    const params = { samples: 100000, partitions: 4, seed: 42 };
    host.previewJob(params, false);
    host.confirmJob(host.snapshot().plan.id);
    await until(() => host.snapshot().jobs[0]?.state !== 'active', 45000);
    const distributed = host.snapshot().jobs[0];
    assert.equal(distributed.state, 'completed', JSON.stringify(distributed.tasks));
    assert.equal(new Set(distributed.tasks.map(task => task.attempts.at(-1).peer)).size, 2);
    assert.equal(distributed.result.samples, params.samples);
    host.submit(params, true);
    await until(() => host.snapshot().jobs[0]?.state !== 'active', 45000);
    assert.deepEqual(host.snapshot().jobs[0].result, distributed.result);
    host.submit({ samples: 8_000_000, partitions: 2, seed: 43 });
    await until(() => host.snapshot().jobs[0].tasks.some(task => task.state === 'running' && task.attempts.at(-1).peer === providerA.identity.fingerprint));
    await providerA.stopSharing();
    await until(() => host.snapshot().nodes.length === 1);
    await until(() => host.snapshot().jobs[0].state !== 'active', 45000);
    const recovered = host.snapshot().jobs[0];
    assert.equal(recovered.state, 'completed');
    assert.equal(recovered.result.samples, 8_000_000);
    assert.ok(recovered.tasks.some(task => task.attempts.length > 1));
  } finally {
    await Promise.allSettled(controllers.map(controller => controller.close()));
    rmSync(root, { recursive: true, force: true });
  }
});
