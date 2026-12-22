import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { generateIdentity } from '../packages/network/identity.mjs';
import { DirectTransport } from '../packages/network/transport.mjs';
import { beginPinLogin, challengePin, createPairingPin, finishPinLogin, verifyPinLogin } from '../packages/network/pin.mjs';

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

test('PIN authentication proof is bound to the actual TLS connection', async () => {
  const host = generateIdentity(), provider = generateIdentity();
  const accepted = [];
  const server = await new DirectTransport(provider).listen(channel => accepted.push(channel), 0, '127.0.0.1');
  const target = { addresses: ['127.0.0.1'], port: server.address().port, fingerprint: provider.fingerprint };
  const clients = [];
  try {
    for (let i = 0; i < 2; i++) clients.push(await new DirectTransport(host).dial(target));
    for (let i = 0; accepted.length < 2 && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(accepted.length, 2);
    const registration = createPairingPin(provider.fingerprint);
    const login = beginPinLogin(registration.pin);
    const challenge = challengePin(registration, login.startLoginRequest, provider.fingerprint);
    const finish = finishPinLogin(login, challenge.loginResponse, clients[0].socket, host.fingerprint, provider.fingerprint);
    assert.equal(verifyPinLogin(challenge.serverLoginState, finish.request, finish.proof, accepted[1].socket, host.fingerprint, provider.fingerprint), false);
    assert.equal(verifyPinLogin(challenge.serverLoginState, finish.request, finish.proof, accepted[0].socket, host.fingerprint, provider.fingerprint), true);
  } finally {
    for (const channel of [...clients, ...accepted]) channel.close();
    await new Promise(resolve => server.close(resolve));
  }
});
