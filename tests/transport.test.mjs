import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { generateIdentity } from '../packages/network/identity.mjs';
import { DirectTransport } from '../packages/network/transport.mjs';

test('real TLS loopback peers verify fingerprints and exchange validated frames', async () => {
  const host = generateIdentity(), provider = generateIdentity();
  let accepted;
  const server = await new DirectTransport(provider).listen(channel => { accepted = channel; }, 0, '127.0.0.1');
  const invitation = { addresses: ['127.0.0.1'], port: server.address().port, fingerprint: provider.fingerprint };
  const channels = [];
  try {
    const channel = await new DirectTransport(host).dial(invitation);
    channels.push(channel);
    for (let i = 0; !accepted && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(accepted);
    channels.push(accepted);
    assert.equal(channel.fingerprint, provider.fingerprint);
    assert.equal(accepted.fingerprint, host.fingerprint);
    const pending = once(accepted, 'message');
    const token = randomBytes(32).toString('base64url');
    channel.send({ type: 'PAIR', alias: 'Host', token });
    assert.deepEqual((await pending)[0], { v: 1, seq: 1, type: 'PAIR', alias: 'Host', token });
    const reply = once(channel, 'message');
    accepted.send({ type: 'PENDING' });
    assert.equal((await reply)[0].type, 'PENDING');
    const closed = once(accepted, 'closed');
    channel.socket.write(JSON.stringify({ v: 1, seq: 1, type: 'PENDING' }) + '\n');
    await closed;
    await assert.rejects(new DirectTransport(host).dial({ ...invitation, fingerprint: '0'.repeat(64) }), /fingerprint/);
  } finally {
    for (const channel of channels) channel.close();
    accepted?.close(); await new Promise(resolve => server.close(resolve));
  }
});
