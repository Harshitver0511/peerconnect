import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { LanDiscovery } from '../packages/network/discovery.mjs';

test('actual mDNS advertisement reaches a separate local discovery instance', { timeout: 12000 }, async () => {
  const fingerprint = randomBytes(32).toString('hex');
  const errors = [];
  const provider = new LanDiscovery(error => { if (error) errors.push(error); });
  const host = new LanDiscovery(error => { if (error) errors.push(error); });
  try {
    provider.publish('PeerMesh discovery test', fingerprint, 54321);
    const deadline = Date.now() + 8000;
    while (!host.peers.has(fingerprint) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(host.peers.has(fingerprint), errors.join('; ') || 'mDNS advertisement timed out');
    assert.equal(host.peers.get(fingerprint).alias, 'PeerMesh discovery test');
    assert.equal(host.peers.get(fingerprint).port, 54321);
    assert.equal(host.peers.get(fingerprint).supportsPin, true);
    assert.ok(host.peers.get(fingerprint).addresses.length > 0);
  } finally {
    provider.close(); host.close();
  }
});
