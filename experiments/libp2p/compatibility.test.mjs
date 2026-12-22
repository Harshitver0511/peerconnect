import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { createLibp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@libp2p/noise';
import { yamux } from '@libp2p/yamux';
import { mdns } from '@libp2p/mdns';
import { identify } from '@libp2p/identify';
import { privateKeyFromRaw } from '@libp2p/crypto/keys';
import { circuitRelayTransport, circuitRelayServer } from '@libp2p/circuit-relay-v2';
import { multiaddr } from '@multiformats/multiaddr';
import { lpStream } from '@libp2p/utils';
import { generateIdentity } from '../../packages/network/identity.mjs';
import { MAX_FRAME, messageSchema } from '../../packages/protocol/contracts.mjs';

const protocol = '/peermesh/compatibility/1';
const signal = () => AbortSignal.timeout(5000);

async function createNode(options = {}) {
  return createLibp2p({
    addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
    transports: [tcp()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    services: { identify: identify() },
    ...options,
  });
}

function importDeviceKey(identity) {
  const der = createPrivateKey(identity.key).export({ type: 'pkcs1', format: 'der' });
  const imported = privateKeyFromRaw(der);
  const publicKey = new X509Certificate(identity.cert).publicKey.export({ type: 'spki', format: 'der' });
  assert.deepEqual(Buffer.from(imported.publicKey.raw), publicKey);
  return imported;
}

async function registerProbe(node, expectedPeer, allowRelay = false) {
  await node.handle(protocol, async (stream, connection) => {
    assert.equal(connection.remotePeer.toString(), expectedPeer.toString());
    const frames = lpStream(stream, { maxDataLength: MAX_FRAME });
    const message = messageSchema.parse(JSON.parse(Buffer.from((await frames.read({ signal: signal() })).subarray()).toString('utf8')));
    assert.equal(message.type, 'PAIR');
    const response = messageSchema.parse({ v: 1, seq: 1, type: 'PENDING' });
    await frames.write(Buffer.from(JSON.stringify(response)), { signal: signal() });
    await stream.close({ signal: signal() });
  }, { maxInboundStreams: 4, maxOutboundStreams: 4, runOnLimitedConnection: allowRelay });
}

async function probe(node, address, allowRelay = false) {
  const stream = await node.dialProtocol(address, protocol, { signal: signal(), runOnLimitedConnection: allowRelay });
  try {
    const frames = lpStream(stream, { maxDataLength: MAX_FRAME });
    const message = messageSchema.parse({ v: 1, seq: 1, type: 'PAIR', alias: 'Compatibility probe', token: randomBytes(32).toString('base64url') });
    await frames.write(Buffer.from(JSON.stringify(message)), { signal: signal() });
    const response = messageSchema.parse(JSON.parse(Buffer.from((await frames.read({ signal: signal() })).subarray()).toString('utf8')));
    assert.equal(response.type, 'PENDING');
  } finally {
    await stream.close({ signal: signal() });
  }
}

async function until(predicate, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Compatibility condition timed out');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

test('Windows TCP, Noise, Yamux, existing RSA key import and reconnect', { timeout: 30000 }, async () => {
  const identity = generateIdentity();
  const provider = await createNode({ privateKey: importDeviceKey(identity) });
  const host = await createNode();
  let replacement;
  try {
    const providerId = provider.peerId.toString();
    await registerProbe(provider, host.peerId);
    const address = provider.getMultiaddrs()[0];
    await Promise.all([probe(host, address), probe(host, address), probe(host, address)]);
    assert.equal(host.getConnections(provider.peerId).length, 1);
    await host.hangUp(provider.peerId);
    await until(() => host.getConnections(provider.peerId).length === 0);
    await provider.stop();
    replacement = await createNode({ privateKey: importDeviceKey(identity) });
    assert.equal(replacement.peerId.toString(), providerId);
    await registerProbe(replacement, host.peerId);
    await probe(host, replacement.getMultiaddrs()[0]);
    console.log('Secure multiplexed TCP streams, preserved key identity and explicit reconnect passed.');
  } finally {
    await Promise.allSettled([host.stop(), provider.stop(), replacement?.stop()]);
  }
});

test('actual libp2p mDNS peer discovery on one Windows machine', { timeout: 20000 }, async () => {
  const options = () => ({ addresses: { listen: ['/ip4/0.0.0.0/tcp/0'] }, peerDiscovery: [mdns({ interval: 1000 })], start: false });
  const provider = await createNode(options());
  const host = await createNode(options());
  let discovered = false;
  host.addEventListener('peer:discovery', event => {
    if (event.detail.id.toString() === provider.peerId.toString()) discovered = event.detail.multiaddrs.length > 0;
  });
  try {
    await provider.start();
    await host.start();
    await until(() => discovered, 12000);
    console.log('Peer discovery delivered the expected peer ID and addresses.');
  } finally {
    await Promise.allSettled([host.stop(), provider.stop()]);
  }
});

test('opted-in circuit relay with end-to-end Noise and scoped protocol', { timeout: 30000 }, async () => {
  const relay = await createNode({ services: { identify: identify(), relay: circuitRelayServer() } });
  const options = () => ({ transports: [tcp(), circuitRelayTransport()] });
  const provider = await createNode(options());
  const host = await createNode(options());
  try {
    await registerProbe(provider, host.peerId, true);
    const relayAddress = relay.getMultiaddrs()[0];
    await provider.listen(multiaddr(`${relayAddress}/p2p-circuit`));
    let relayedAddress;
    await until(() => {
      relayedAddress = provider.getMultiaddrs().find(address => address.toString().includes('/p2p-circuit/'));
      return Boolean(relayedAddress);
    });
    await probe(host, relayedAddress, true);
    const connection = host.getConnections(provider.peerId).find(connection => connection.remoteAddr.toString().includes('/p2p-circuit'));
    assert.ok(connection, 'Expected a circuit relay route');
    assert.ok(connection.limits, 'Expected a time/data-limited relayed connection');
    console.log('Local relay reservation and actual relayed protocol exchange passed.');
  } finally {
    await Promise.allSettled([host.stop(), provider.stop(), relay.stop()]);
  }
});
