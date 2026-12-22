import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MeshController } from '../packages/core/controller.mjs';
import { generateIdentity } from '../packages/network/identity.mjs';
import { decodeInvite, encodeInvite } from '../packages/protocol/contracts.mjs';
import { bridgeRuntime } from './bridge-runtime.mjs';

async function until(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for integration condition');
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

function fixture() {
  mkdirSync('.runtime', { recursive: true });
  const root = mkdtempSync(join('.runtime', 'peermesh-integration-'));
  const controllers = [];
  function make(name, identity = generateIdentity(), options = {}) {
    const directory = join(root, name); mkdirSync(directory, { recursive: true });
    const runtime = process.env.PEERMESH_TEST_BRIDGE ? bridgeRuntime(directory) : {};
    const controller = new MeshController({ directory, deviceAlias: name, identity, discovery: false, listenAddress: '127.0.0.1', dialAddresses: () => ['127.0.0.1'], ...runtime, ...options });
    controller.setCaps({ ...controller.settings, pluggedOnly: false });
    controllers.push(controller); return controller;
  }
  async function close() {
    await Promise.allSettled(controllers.map(controller => controller.close()));
    rmSync(root, { recursive: true, force: true });
  }
  return { make, close };
}

test('host and two local providers approve, run actual Python workers and reduce a CPU job', { timeout: 90000 }, async () => {
  const { make, close } = fixture();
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
    await close();
  }
});

test('invitation limits, explicit approval, certificate changes and revocation are enforced', { timeout: 90000 }, async () => {
  const { make, close } = fixture();
  try {
    const host = make('Host'), provider = make('Provider'), changedHost = make('Replacement');
    changedHost.setAlias(host.alias);
    await provider.setRole('share');
    await provider.startSharing();

    // An expired invitation cannot become a pending approval request.
    const expired = provider.snapshot().share.invitation;
    provider.share.invitation.deadline = performance.now() - 1;
    await host.connect(expired);
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(provider.snapshot().pairing, null);
    provider.newInvitation();

    // TLS fingerprint rejection happens before transmitting a pairing token.
    const invitation = decodeInvite(provider.snapshot().share.invitation);
    await assert.rejects(host.connect(encodeInvite({ ...invitation, fingerprint: '0'.repeat(64) })), /fingerprint/);
    assert.equal(provider.share.invitation.attempts, 0);

    // Five invalid attempts exhaust the provider's single-use invitation.
    for (let i = 0; i < 5; i++) {
      const invalid = encodeInvite({ ...invitation, token: randomBytes(32).toString('base64url') });
      await host.connect(invalid);
      await until(() => host.snapshot().nodes.length === 0);
      assert.equal(provider.snapshot().pairing, null);
    }
    assert.equal(provider.share.invitation.attempts, 5);
    await host.connect(encodeInvite(invitation));
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(provider.snapshot().pairing, null);
    assert.equal(provider.snapshot().knownPeers.length, 0);

    // A human decline neither grants sharing nor saves trust.
    provider.newInvitation();
    await host.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    provider.approvePairing(provider.snapshot().pairing.id, false);
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(provider.snapshot().knownPeers.length, 0);

    // An approved host gets an exclusive lease and establishes local trust.
    provider.newInvitation();
    await host.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    provider.approvePairing(provider.snapshot().pairing.id, true);
    await until(() => host.snapshot().nodes.some(node => node.caps));
    assert.equal(provider.snapshot().knownPeers[0].fingerprint, host.identity.fingerprint);
    await provider.stopSharing();
    await until(() => host.snapshot().nodes.length === 0);

    // A device with the same display name and a different certificate is untrusted.
    await provider.startSharing();
    await changedHost.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    assert.equal(provider.snapshot().pairing.alias, host.alias);
    assert.equal(provider.snapshot().pairing.fingerprint, changedHost.identity.fingerprint);
    assert.notEqual(provider.snapshot().pairing.fingerprint, host.identity.fingerprint);
    assert.equal(provider.snapshot().share.host, null);
    provider.approvePairing(provider.snapshot().pairing.id, false);
    await until(() => changedHost.snapshot().nodes.length === 0);

    // A stale session epoch terminates the authenticated connection.
    provider.newInvitation();
    await host.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    provider.approvePairing(provider.snapshot().pairing.id, true);
    await until(() => host.snapshot().nodes.some(node => node.caps));
    const node = host.nodes.get(provider.identity.fingerprint);
    node.channel.send({ type: 'HEARTBEAT', ...node.session, epoch: node.session.epoch + 1 });
    await until(() => host.snapshot().nodes.length === 0 && provider.snapshot().share === null);

    // Local monotonic lease expiry revokes sharing even when the connection is open.
    await provider.startSharing();
    await host.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    provider.approvePairing(provider.snapshot().pairing.id, true);
    await until(() => host.snapshot().nodes.some(node => node.caps));
    provider.share.lease.deadline = performance.now() - 1;
    provider.tick();
    await until(() => host.snapshot().nodes.length === 0 && provider.snapshot().share === null);

    // Revoke removes persisted trust and the active connection.
    await provider.startSharing();
    await host.connect(provider.snapshot().share.invitation);
    await until(() => provider.snapshot().pairing);
    provider.approvePairing(provider.snapshot().pairing.id, true);
    await until(() => host.snapshot().nodes.some(node => node.caps));
    await provider.revokePeer(host.identity.fingerprint);
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(provider.snapshot().knownPeers.length, 0);
    await provider.close();
    const restarted = make('Provider', provider.identity);
    assert.equal(restarted.snapshot().knownPeers.length, 0);
    assert.equal(restarted.snapshot().share, null);
  } finally {
    await close();
  }
});

test('discovered computers pair using a four-digit PIN and execute a distributed job', { timeout: 120000 }, async () => {
  const { make, close } = fixture();
  try {
    const options = { discovery: true, listenAddress: '0.0.0.0' };
    const host = make('PIN-Host', generateIdentity(), options);
    const first = make('PIN-Provider-A', generateIdentity(), options);
    const second = make('PIN-Provider-B', generateIdentity(), options);
    second.setAlias(first.alias);
    for (const provider of [first, second]) {
      await provider.setRole('share');
      await provider.startSharing();
      assert.match(provider.snapshot().share.pin, /^\d{4}$/);
    }
    const discovered = () => host.snapshot().nearby.filter(peer => [first.identity.fingerprint, second.identity.fingerprint].includes(peer.fingerprint));
    await until(() => discovered().length === 2);
    assert.ok(discovered().every(peer => peer.supportsPin && peer.port > 0 && peer.addresses.length));
    assert.equal(new Set(discovered().map(peer => peer.fingerprint)).size, 2);

    const expiredPin = first.snapshot().share.pin;
    first.share.invitation.deadline = performance.now() - 1;
    await host.connectPin({ fingerprint: first.identity.fingerprint, pin: expiredPin });
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(first.snapshot().pairing, null);
    first.newInvitation();
    assert.notEqual(first.snapshot().share.pin, expiredPin);

    // Separate devices with matching display names are selectable by identity.
    const oldPin = first.snapshot().share.pin;
    const incorrectPin = oldPin === '0000' ? '0001' : '0000';
    for (let i = 0; i < 5; i++) {
      await host.connectPin({ fingerprint: first.identity.fingerprint, pin: incorrectPin });
      await until(() => host.snapshot().nodes.length === 0);
      assert.equal(first.snapshot().pairing, null);
    }
    assert.equal(first.snapshot().share.pin, null);
    assert.equal(first.snapshot().share.attemptsRemaining, 0);
    await host.connectPin({ fingerprint: first.identity.fingerprint, pin: oldPin });
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(first.snapshot().pairing, null);

    first.newInvitation();
    assert.notEqual(first.snapshot().share.pin, oldPin);
    await host.connectPin({ fingerprint: first.identity.fingerprint, pin: oldPin });
    await until(() => host.snapshot().nodes.length === 0);
    assert.equal(first.snapshot().pairing, null);

    for (const provider of [first, second]) {
      await host.connectPin({ fingerprint: provider.identity.fingerprint, pin: provider.snapshot().share.pin });
      await until(() => provider.snapshot().pairing !== null);
      assert.equal(provider.snapshot().share.pin, null);
      assert.equal(provider.snapshot().share.host, null);
      provider.approvePairing(provider.snapshot().pairing.id, true);
      await until(() => host.snapshot().nodes.some(node => node.fingerprint === provider.identity.fingerprint && node.caps));
    }
    const params = { samples: 100000, partitions: 4, seed: 42 };
    host.previewJob(params, false);
    host.confirmJob(host.snapshot().plan.id);
    await until(() => host.snapshot().jobs[0]?.state !== 'active', 45000);
    const job = host.snapshot().jobs[0];
    assert.equal(job.state, 'completed');
    assert.equal(new Set(job.tasks.map(task => task.attempts.at(-1).peer)).size, 2);
    assert.equal(job.result.samples, params.samples);
    host.submit(params, true);
    await until(() => host.snapshot().jobs[0]?.state !== 'active', 45000);
    assert.deepEqual(host.snapshot().jobs[0].result, job.result);

    await first.stopSharing();
    await until(() => !host.snapshot().nearby.some(peer => peer.fingerprint === first.identity.fingerprint));
    assert.ok(host.snapshot().nearby.some(peer => peer.fingerprint === second.identity.fingerprint));
  } finally {
    await close();
  }
});
