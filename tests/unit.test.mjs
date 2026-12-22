import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { partitionJob } from '../packages/core/controller.mjs';
import { caps, decodeInvite, defaultCaps, encodeInvite, jobInput, messageSchema, pairingPin, result } from '../packages/protocol/contracts.mjs';
import { deterministicPlan, validatePlan } from '../packages/ai/planner.mjs';

test('partitioning preserves total samples and produces unique stable task IDs', () => {
  const tasks = partitionJob({ samples: 10003, partitions: 4, seed: 2 ** 32 - 2 });
  assert.equal(tasks.reduce((sum, item) => sum + item.task.samples, 0), 10003);
  assert.equal(new Set(tasks.map(item => item.id)).size, 4);
  assert.deepEqual(tasks.map(item => item.task.seed), [4294967294, 4294967295, 0, 1]);
  assert.ok(tasks.every(item => item.state === 'queued'));
});

test('job, caps, message and result schemas reject invalid inputs', () => {
  assert.equal(jobInput.safeParse({ samples: 200000000, partitions: 1, seed: 0 }).success, false);
  assert.equal(caps.safeParse({ ...defaultCaps, cpuPercent: 41 }).success, false);
  assert.equal(result.safeParse({ samples: 10, hits: 11, durationMs: 1 }).success, false);
  const offer = { v: 1, seq: 1, type: 'OFFER', sessionId: randomUUID(), epoch: 1, taskId: randomUUID(), attemptId: randomUUID(), task: { template: 'monte_carlo_pi@1', samples: 1000, seed: 1 } };
  assert.equal(messageSchema.safeParse(offer).success, true);
  assert.equal(messageSchema.safeParse({ ...offer, v: 2 }).success, false);
  assert.equal(messageSchema.safeParse({ ...offer, task: { ...offer.task, shell: 'echo bad' } }).success, false);
});

test('invitation expiry and address schema are enforced', () => {
  const value = { v: 1, token: randomBytes(32).toString('base64url'), fingerprint: 'a'.repeat(64), alias: 'Provider', addresses: ['127.0.0.1'], port: 9999, expires: Date.now() + 5000 };
  assert.deepEqual(decodeInvite(encodeInvite(value)), value);
  assert.throws(() => decodeInvite(encodeInvite({ ...value, expires: Date.now() - 1 })), /expired/);
  assert.throws(() => encodeInvite({ ...value, addresses: ['999.0.0.1'] }));
});

test('deterministic plan is validated against current approved peer IDs', () => {
  const peer = 'a'.repeat(64);
  const plan = deterministicPlan({ samples: 10000, partitions: 2, seed: 1 }, false, [peer]);
  assert.deepEqual(validatePlan(plan, [peer]), plan);
  assert.throws(() => validatePlan(plan, []), /availability/);
  assert.throws(() => validatePlan({ ...plan, preferredPeerIds: ['b'.repeat(64)] }, [peer]), /availability/);
  assert.throws(() => validatePlan({ ...plan, template: 'shell' }, [peer]));
});

test('four-digit pairing PINs preserve leading zeroes and wire messages cannot carry a raw PIN', () => {
  assert.equal(pairingPin.parse('0007'), '0007');
  for (const value of [7, '123', '12345', '12ab']) assert.equal(pairingPin.safeParse(value).success, false);
  assert.equal(messageSchema.safeParse({ v: 1, seq: 1, type: 'PIN_START', alias: 'Host', pin: '1234', request: 'a'.repeat(128) }).success, false);
});
