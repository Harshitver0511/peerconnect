import { z } from 'zod';
import { isIP } from 'node:net';

export const MAX_FRAME = 64 * 1024;
export const HEARTBEAT_MS = 3000;
export const LEASE_MS = 30000;
export const uuid = z.string().uuid();
export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const alias = z.string().trim().min(1).max(48);
export const pairingPin = z.string().regex(/^\d{4}$/, 'Enter the four-digit PIN');
export const pinConnection = z.strictObject({ fingerprint, pin: pairingPin });
const opaqueRequest = length => z.string().length(length).regex(/^[a-zA-Z0-9_-]+$/);
export const caps = z.strictObject({
  cpuSlots: z.literal(1), ramMiB: z.number().int().min(128).max(2048),
  cpuPercent: z.number().int().min(1).max(40), durationMinutes: z.number().int().min(1).max(60),
  pluggedOnly: z.boolean(),
});
export const defaultCaps = { cpuSlots: 1, ramMiB: 512, cpuPercent: 25, durationMinutes: 60, pluggedOnly: true };
export const telemetry = z.strictObject({
  status: z.literal('ready'), python: z.string().max(32), machine: z.string().max(32), os: z.string().max(32),
  cpuSlots: z.number().int().positive(), cpuPercent: z.number().min(0).max(100).nullable(),
  ramMiB: z.number().int().positive().nullable(), availableRamMiB: z.number().int().nonnegative().nullable(),
  pluggedIn: z.boolean().nullable(), batteryPercent: z.number().min(0).max(100).nullable(),
  gpuEnabled: z.literal(false), templates: z.array(z.literal('monte_carlo_pi@1')).max(1),
});
export const task = z.strictObject({ template: z.literal('monte_carlo_pi@1'), samples: z.number().int().min(1).max(20_000_000), seed: z.number().int().min(0).max(2 ** 32 - 1) });
export const result = z.strictObject({ samples: z.number().int().positive(), hits: z.number().int().nonnegative(), durationMs: z.number().int().positive() }).refine(x => x.hits <= x.samples);
export const invite = z.strictObject({
  v: z.literal(1), token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/), fingerprint,
  alias, addresses: z.array(z.string().refine(value => isIP(value) === 4)).min(1).max(16),
  port: z.number().int().min(1).max(65535), expires: z.number().int().positive(),
});
const base = { v: z.literal(1), seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) };
const message = (type, payload) => z.strictObject({ ...base, type: z.literal(type), ...payload });
const session = { sessionId: uuid, epoch: z.number().int().positive() };
const attempt = { ...session, taskId: uuid, attemptId: uuid };
export const messageSchema = z.discriminatedUnion('type', [
  message('PAIR', { token: invite.shape.token, alias }),
  message('PIN_START', { alias, request: opaqueRequest(128) }),
  message('PIN_CHALLENGE', { response: opaqueRequest(427) }),
  message('PIN_FINISH', { request: opaqueRequest(86), proof: fingerprint }),
  message('PENDING', {}),
  message('DENY', { reason: z.string().max(256) }),
  message('GRANT', { ...session, alias, caps, telemetry }),
  message('HEARTBEAT', session),
  message('STATUS', { ...session, paused: z.boolean(), busy: z.boolean(), telemetry }),
  message('OFFER', { ...attempt, task }),
  message('ACCEPT', attempt),
  message('RESULT', { ...attempt, result }),
  message('RESULT_ACK', attempt),
  message('ERROR', { ...attempt, reason: z.string().max(256) }),
  message('CANCEL', attempt),
  message('REVOKE', { ...session, reason: z.string().max(256) }),
]);

export const jobInput = z.strictObject({ samples: z.number().int().min(1000).max(200_000_000), partitions: z.number().int().min(1).max(64), seed: z.number().int().min(0).max(2 ** 32 - 1) }).refine(x => Math.ceil(x.samples / x.partitions) <= 20_000_000 && x.partitions <= x.samples, 'Each partition must contain 1–20 million samples.');

export function encodeInvite(value) { return 'peermesh:' + Buffer.from(JSON.stringify(invite.parse(value))).toString('base64url'); }
export function decodeInvite(value) {
  if (typeof value !== 'string' || !value.startsWith('peermesh:') || value.length > 4096) throw new Error('Invalid PeerMesh invitation');
  const parsed = invite.parse(JSON.parse(Buffer.from(value.slice(9), 'base64url').toString('utf8')));
  if (parsed.expires <= Date.now()) throw new Error('Invitation expired');
  return parsed;
}
