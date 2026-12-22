import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fingerprint, jobInput, uuid } from '../protocol/contracts.mjs';

export const planSchema = z.strictObject({
  id: uuid,
  action: z.literal('schedule'),
  template: z.literal('monte_carlo_pi@1'),
  params: jobInput,
  local: z.boolean(),
  preferredPeerIds: z.array(fingerprint).max(8),
  reason: z.string().min(1).max(256),
  expires: z.number().int().positive(),
});

export function deterministicPlan(input, local, availablePeers) {
  if (typeof local !== 'boolean') throw new Error('Invalid execution mode');
  const params = jobInput.parse(input);
  return planSchema.parse({
    id: randomUUID(), action: 'schedule', template: 'monte_carlo_pi@1', params, local,
    preferredPeerIds: local ? [] : availablePeers,
    reason: local ? 'Run seeded partitions serially on the approved local worker.' : 'Queue seeded partitions and assign them to available approved providers within their resource limits.',
    expires: Date.now() + 120000,
  });
}

export function validatePlan(plan, availablePeers) {
  const checked = planSchema.parse(plan);
  if (checked.expires <= Date.now()) throw new Error('Plan expired. Generate a new preview.');
  if (checked.local && checked.preferredPeerIds.length) throw new Error('Local plan cannot assign remote providers');
  if (!checked.local && (!checked.preferredPeerIds.length || checked.preferredPeerIds.some(id => !availablePeers.includes(id)))) throw new Error('Provider availability changed. Generate a new preview.');
  if (new Set(checked.preferredPeerIds).size !== checked.preferredPeerIds.length) throw new Error('Duplicate preferred peer');
  return checked;
}
