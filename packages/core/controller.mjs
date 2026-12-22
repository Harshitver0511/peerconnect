import { EventEmitter } from 'node:events';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { performance } from 'node:perf_hooks';
import { DirectTransport } from '../network/transport.mjs';
import { LanDiscovery } from '../network/discovery.mjs';
import { beginPinLogin, challengePin, createPairingPin, finishPinLogin, verifyPinLogin } from '../network/pin.mjs';
import { LocalStore, probeWorker, runTask } from './local.mjs';
import { deterministicPlan, validatePlan } from '../ai/planner.mjs';
import { alias, caps, defaultCaps, decodeInvite, encodeInvite, HEARTBEAT_MS, jobInput, LEASE_MS, pinConnection, result, telemetry } from '../protocol/contracts.mjs';

const ATTEMPT_TIMEOUT_MS = 60000;
const MAX_ATTEMPTS = 3;
const PAIRING_MS = 120000;
const PIN_EXCHANGE_MS = 15000;
const MAX_PAIRING_ATTEMPTS = 5;
const activeStates = new Set(['queued', 'offered', 'running']);
const now = () => performance.now();
const addresses = () => [...new Set(Object.values(networkInterfaces()).flat().filter(x => x?.family === 'IPv4' && !x.internal).map(x => x.address)), '127.0.0.1'];

export function partitionJob(input) {
  const params = jobInput.parse(input);
  return Array.from({ length: params.partitions }, (_, index) => ({
    id: randomUUID(), index, state: 'queued', attempts: [],
    task: { template: 'monte_carlo_pi@1', samples: Math.floor(params.samples / params.partitions) + (index < params.samples % params.partitions ? 1 : 0), seed: (params.seed + index) >>> 0 },
  }));
}

export class MeshController extends EventEmitter {
  constructor({ directory, identity, deviceAlias, discovery = true, listenAddress = '0.0.0.0', dialAddresses = addresses, store = new LocalStore(directory), probe = probeWorker, execute = runTask }) {
    super();
    this.identity = identity;
    this.store = store;
    this.probe = probe;
    this.execute = execute;
    this.transport = new DirectTransport(identity);
    this.alias = alias.parse(this.store.get('alias', deviceAlias));
    this.role = this.store.get('role', 'host');
    this.jobs = this.store.get('jobs', []);
    this.knownPeers = this.store.get('peers', {});
    this.events = this.store.get('events', []);
    this.settings = caps.parse(this.store.get('caps', defaultCaps));
    this.store.resetLease();
    this.nodes = new Map();
    this.incoming = new Set();
    this.share = null;
    this.pending = null;
    this.localRun = null;
    this.pendingPlan = null;
    this.nextPeerIndex = 0;
    this.connecting = new Set();
    this.listenAddress = listenAddress;
    this.dialAddresses = dialAddresses;
    this.error = null;
    this.refreshWorker();
    for (const job of this.jobs) {
      for (const item of job.tasks) {
        if (item.state === 'offered' || item.state === 'running') {
          item.attempts.at(-1).state = 'interrupted';
          item.state = item.attempts.length < MAX_ATTEMPTS ? 'queued' : 'failed';
        }
      }
      this.updateJob(job);
    }
    this.saveJobs();
    if (discovery) {
      try { this.discovery = new LanDiscovery(error => { if (error) this.error = 'LAN discovery: ' + error; this.changed(); }); }
      catch (error) { this.error = 'LAN discovery unavailable: ' + error.message; }
    }
    this.lastHeartbeat = now();
    this.lastProbe = now();
    this.timer = setInterval(() => { try { this.tick(); } catch (error) { this.report(error.message); } }, 1000);
  }
  changed() { this.emit('change', this.snapshot()); }
  report(message) { this.error = message; this.changed(); }
  event(type, message) {
    this.events.unshift({ id: randomUUID(), time: new Date().toISOString(), type, message });
    this.events = this.events.slice(0, 150);
    this.store.put('events', this.events);
    this.changed();
  }
  saveJobs() { this.store.put('jobs', this.jobs); }
  refreshWorker() {
    try { this.worker = telemetry.parse(this.probe()); }
    catch (error) { this.worker = null; this.error = error.message; }
  }
  snapshot() {
    const share = this.share;
    const invitation = share?.invitation;
    const activePin = invitation && invitation.deadline > now() && invitation.attempts < MAX_PAIRING_ATTEMPTS;
    return {
      alias: this.alias, role: this.role, fingerprint: this.identity.fingerprint,
      worker: this.worker, error: this.error, caps: this.settings,
      nearby: [...(this.discovery?.peers.values() || [])].filter(peer => peer.fingerprint !== this.identity.fingerprint),
      knownPeers: Object.entries(this.knownPeers).map(([fingerprint, value]) => ({ fingerprint, ...value })),
      nodes: [...this.nodes.values()].map(node => ({ fingerprint: node.channel.fingerprint, alias: node.alias, state: !node.session ? 'Pairing' : node.paused ? 'Paused' : node.active || node.busy ? 'Busy' : 'Available', caps: node.caps, telemetry: node.telemetry, route: 'Direct TLS' })),
      share: share ? {
        state: share.stopping ? 'Stopping' : share.lease ? share.paused ? 'Paused' : share.running ? 'Busy' : 'Sharing' : 'Available',
        pin: activePin ? invitation.registration.pin : null,
        invitation: invitation?.text || null,
        expires: activePin ? invitation.expires : null,
        attemptsRemaining: activePin ? MAX_PAIRING_ATTEMPTS - invitation.attempts : 0,
        host: share.lease?.alias || null,
        hostFingerprint: share.lease?.channel.fingerprint || null,
      } : null,
      pairing: this.pending ? { id: this.pending.id, alias: this.pending.alias, fingerprint: this.pending.channel.fingerprint, expires: this.pending.expires } : null,
      jobs: this.jobs, events: this.events, plan: this.pendingPlan,
    };
  }
  setAlias(value) {
    if (this.share || this.nodes.size || this.connecting.size) throw new Error('Disconnect before changing your device name');
    this.alias = alias.parse(value); this.store.put('alias', this.alias); this.changed();
  }
  async setRole(role) {
    if (!['host', 'share'].includes(role)) throw new Error('Invalid role');
    if (role === this.role) return;
    this.dispatchSuspended = true;
    try {
      await this.stopSharing();
      this.disconnectAll();
      await this.stopLocalRun('Role changed');
      this.pendingPlan = null;
      this.role = role; this.store.put('role', role); this.changed();
    } finally { this.dispatchSuspended = false; }
  }
  setCaps(value) {
    if (this.share) throw new Error('Stop sharing before changing resource limits');
    this.settings = caps.parse(value); this.store.put('caps', this.settings); this.changed();
  }
  checkAdmission() {
    if (!this.worker) throw new Error('Python worker is unavailable');
    if (this.worker.availableRamMiB == null || this.worker.ramMiB == null) throw new Error('Memory telemetry unavailable; install psutil');
    if (this.settings.ramMiB > Math.floor(this.worker.ramMiB / 4) || this.settings.ramMiB + 512 > this.worker.availableRamMiB) throw new Error('OVER_CAP: insufficient available memory');
    if (this.settings.pluggedOnly && this.worker.pluggedIn === false) throw new Error('Plug into power to share');
  }
  async startSharing() {
    if (this.role !== 'share' || this.share) throw new Error('Switch to Share mode and stop the existing session first');
    this.refreshWorker(); this.checkAdmission();
    const share = { lease: null, running: null, paused: false, stopping: false, invitation: null, server: null };
    this.share = share;
    try {
      share.server = await this.transport.listen(channel => this.acceptChannel(channel), 0, this.listenAddress);
      if (this.share !== share) { share.server.close(); return; }
      this.discovery?.publish(this.alias, this.identity.fingerprint, share.server.address().port);
      this.newInvitation();
      this.event('share', 'Ready to share with an approved host');
    } catch (error) { await this.stopSharing(); throw error; }
  }
  newInvitation() {
    const share = this.share;
    if (!share?.server || share.lease || this.pending || share.stopping) throw new Error('Provider is not available for pairing');
    const registration = createPairingPin(this.identity.fingerprint, share.lastPin);
    share.lastPin = registration.pin;
    const value = { v: 1, token: randomBytes(32).toString('base64url'), fingerprint: this.identity.fingerprint, alias: this.alias, addresses: this.dialAddresses(), port: share.server.address().port, expires: Date.now() + PAIRING_MS };
    share.invitation = { token: value.token, text: encodeInvite(value), registration, expires: value.expires, deadline: now() + PAIRING_MS, attempts: 0 };
    this.changed();
  }
  acceptChannel(channel) {
    this.incoming.add(channel);
    const timeout = setTimeout(() => {
      if (this.pending?.channel !== channel && this.share?.lease?.channel !== channel) channel.close();
    }, PIN_EXCHANGE_MS);
    channel.on('closed', () => {
      clearTimeout(timeout); this.incoming.delete(channel);
      if (this.pending?.channel === channel) { this.pending = null; this.changed(); }
      if (this.share?.lease?.channel === channel) void this.endLease('Host disconnected').catch(error => this.report(error.message));
    });
    channel.on('fault', () => {});
    channel.on('message', message => this.providerMessage(channel, message));
  }
  deny(channel, reason) {
    channel.denied = true;
    channel.send({ type: 'DENY', reason });
    channel.socket.end();
  }
  requestApproval(channel, invitation, peerAlias) {
    this.share.invitation = null;
    this.pending = { id: randomUUID(), alias: peerAlias, channel, expires: invitation.expires, deadline: invitation.deadline };
    channel.send({ type: 'PENDING' });
    this.event('pairing', `${peerAlias} requests permission to use this device`);
  }
  providerMessage(channel, message) {
    const share = this.share;
    if (!share || share.stopping || channel.denied) { channel.close(); return; }
    if (message.type === 'PAIR' || message.type === 'PIN_START') {
      if (share.lease || this.pending) { this.deny(channel, 'Provider already has a host or pending request'); return; }
      const invitation = share.invitation;
      if (!invitation || invitation.deadline < now() || invitation.attempts >= MAX_PAIRING_ATTEMPTS) { this.deny(channel, 'PIN expired or attempt limit reached. Ask the provider for a new PIN.'); return; }
      if (channel.pinExchange) { this.deny(channel, 'A PIN exchange is already active'); return; }
      invitation.attempts++;
      this.changed();
      if (message.type === 'PAIR') {
        if (!timingSafeEqual(Buffer.from(invitation.token), Buffer.from(message.token))) { this.deny(channel, 'Invalid invitation'); return; }
        this.requestApproval(channel, invitation, message.alias);
      } else {
        try {
          const challenge = challengePin(invitation.registration, message.request, this.identity.fingerprint);
          channel.pinExchange = { invitation, alias: message.alias, serverLoginState: challenge.serverLoginState, deadline: Math.min(invitation.deadline, now() + PIN_EXCHANGE_MS) };
          channel.send({ type: 'PIN_CHALLENGE', response: challenge.loginResponse });
        } catch { this.deny(channel, 'PIN verification failed'); }
      }
      return;
    }
    if (message.type === 'PIN_FINISH') {
      const exchange = channel.pinExchange;
      channel.pinExchange = null;
      if (!exchange || exchange.invitation !== share.invitation || exchange.deadline <= now() || share.lease || this.pending) {
        this.deny(channel, 'PIN expired or already used. Ask for a new PIN.'); return;
      }
      try {
        const verified = verifyPinLogin(exchange.serverLoginState, message.request, message.proof, channel.socket, channel.fingerprint, this.identity.fingerprint);
        if (!verified) throw new Error('PIN channel binding failed');
      } catch { this.deny(channel, 'PIN verification failed'); return; }
      this.requestApproval(channel, exchange.invitation, exchange.alias);
      return;
    }
    const lease = share.lease;
    if (!lease || lease.channel !== channel || lease.sessionId !== message.sessionId || lease.epoch !== message.epoch) { channel.close(); return; }
    if (message.type === 'HEARTBEAT') {
      if (now() > lease.deadline || now() > lease.ends) { void this.endLease('Lease expired'); return; }
      lease.deadline = now() + LEASE_MS;
      channel.send({ type: 'STATUS', sessionId: lease.sessionId, epoch: lease.epoch, paused: share.paused, busy: Boolean(share.running), telemetry: this.worker });
    } else if (message.type === 'OFFER') this.executeOffer(share, message);
    else if (message.type === 'CANCEL' && share.running?.attemptId === message.attemptId && share.running.taskId === message.taskId) share.running.run.cancel();
    else if (message.type === 'REVOKE') void this.endLease('Host ended the session');
    else if (message.type !== 'RESULT_ACK') channel.close();
  }
  approvePairing(id, approved) {
    const request = this.pending;
    if (!request || request.id !== id || !this.share || this.share.lease) throw new Error('Pairing request is no longer active');
    this.pending = null;
    if (!approved || request.deadline <= now()) { this.deny(request.channel, approved ? 'PAIR_EXPIRED' : 'Provider declined'); this.changed(); return; }
    this.refreshWorker();
    try { this.checkAdmission(); } catch (error) { this.deny(request.channel, error.message); this.changed(); throw error; }
    const lease = { channel: request.channel, alias: request.alias, sessionId: randomUUID(), epoch: 1, deadline: now() + LEASE_MS, ends: now() + this.settings.durationMinutes * 60000, hostKey: request.channel.fingerprint, caps: this.settings, attempts: new Set() };
    if (!this.store.grant({ sessionId: lease.sessionId, hostKey: lease.hostKey, epoch: lease.epoch, caps: lease.caps })) { this.deny(request.channel, 'Provider already leased'); return; }
    this.share.lease = lease;
    this.remember(request.alias, request.channel.fingerprint);
    lease.channel.send({ type: 'GRANT', sessionId: lease.sessionId, epoch: lease.epoch, alias: this.alias, caps: this.settings, telemetry: this.worker });
    this.event('session', `Approved ${request.alias} for ${this.settings.durationMinutes} minutes`);
  }
  remember(name, fingerprint) {
    this.knownPeers[fingerprint] = { alias: name, lastSeen: new Date().toISOString(), trusted: true };
    this.store.put('peers', this.knownPeers);
  }
  async revokePeer(fingerprint) {
    delete this.knownPeers[fingerprint]; this.store.put('peers', this.knownPeers);
    if (this.share?.lease?.channel.fingerprint === fingerprint) await this.stopSharing();
    const node = this.nodes.get(fingerprint); if (node) this.disconnect(fingerprint);
    this.event('trust', 'Saved peer revoked');
  }
  executeOffer(share, message) {
    const { sessionId, epoch, taskId, attemptId } = message;
    const channel = share.lease.channel;
    const scope = { sessionId, epoch, taskId, attemptId };
    const reject = reason => channel.send({ type: 'ERROR', ...scope, reason });
    if (share.paused || share.running || now() > share.lease.deadline || now() > share.lease.ends) { reject('OVER_CAP: provider paused, busy or expired'); return; }
    try { this.refreshWorker(); this.checkAdmission(); } catch (error) { reject(error.message); return; }
    if (share.lease.attempts.has(attemptId)) { reject('Duplicate attempt'); return; }
    if (share.lease.attempts.size >= 4096) { reject('Session task budget exhausted'); return; }
    share.lease.attempts.add(attemptId);
    let run;
    try { run = this.execute(message.task, share.lease.caps, Math.min(ATTEMPT_TIMEOUT_MS, Math.max(1, share.lease.ends - now()))); }
    catch { reject('WORKER_FAILED: local worker could not start'); return; }
    share.running = { taskId, attemptId, run };
    channel.send({ type: 'ACCEPT', ...scope });
    this.changed();
    run.promise.then(value => {
      if (this.share === share && share.lease?.sessionId === sessionId && !share.stopping) {
        channel.send({ type: 'RESULT', ...scope, result: result.parse(value) });
      }
    }).catch(() => {
      if (this.share === share && share.lease?.sessionId === sessionId && !share.stopping) reject('WORKER_FAILED: task stopped or failed locally');
    }).finally(() => { if (share.running?.attemptId === attemptId) share.running = null; this.changed(); });
  }
  pauseSharing(paused) {
    if (!this.share?.lease || this.share.stopping) throw new Error('No active sharing session');
    if (!paused) { this.refreshWorker(); this.checkAdmission(); }
    this.share.paused = Boolean(paused);
    if (paused) this.share.running?.run.cancel('Provider paused');
    this.changed();
  }
  async endLease(reason) {
    const share = this.share;
    if (!share?.lease) return;
    if (share.ending) return share.ending;
    share.paused = true;
    const lease = share.lease;
    share.ending = (async () => {
      lease.channel.send({ type: 'REVOKE', sessionId: lease.sessionId, epoch: lease.epoch, reason });
      lease.channel.socket.end();
      if (share.running) { share.running.run.cancel(reason); await share.running.run.promise.catch(() => {}); }
      this.store.release(lease.sessionId);
      share.lease = null; share.running = null;
      this.event('session', reason);
      if (this.share === share && !share.stopping) await this.stopSharing();
    })();
    return share.ending;
  }
  async stopSharing() {
    const share = this.share;
    if (!share) return;
    share.stopping = true; share.invitation = null;
    if (this.pending) { this.deny(this.pending.channel, 'Provider stopped sharing'); this.pending = null; }
    this.discovery?.stopAdvertising();
    if (share.lease) await this.endLease('Provider stopped sharing');
    for (const channel of this.incoming) channel.close();
    share.server?.close(); this.share = null;
    this.changed();
  }
  refreshDiscovery() { this.discovery?.refresh(); this.changed(); }
  async connect(invitationText) {
    const invitation = decodeInvite(invitationText);
    return this.connectTarget(invitation, { type: 'PAIR', token: invitation.token, alias: this.alias }, null, Math.max(1, invitation.expires - Date.now()));
  }
  async connectPin(input) {
    const { fingerprint, pin } = pinConnection.parse(input);
    const peer = this.discovery?.peers.get(fingerprint);
    if (!peer) throw new Error('Computer is no longer discoverable. Refresh nearby computers.');
    if (!peer.supportsPin) throw new Error('Update PeerMesh on this computer to use PIN pairing');
    const login = beginPinLogin(pin);
    return this.connectTarget(peer, { type: 'PIN_START', alias: this.alias, request: login.startLoginRequest }, login, PAIRING_MS);
  }
  async connectTarget(target, firstMessage, pinLogin, timeoutMs) {
    if (this.role !== 'host' || this.shuttingDown) throw new Error('Switch to Host mode before connecting');
    if (target.fingerprint === this.identity.fingerprint) throw new Error('Cannot connect to your own device');
    if (this.nodes.has(target.fingerprint) || this.connecting.has(target.fingerprint)) throw new Error('Already connected or connecting');
    if (this.nodes.size + this.connecting.size >= 8) throw new Error('Cluster is full');
    this.connecting.add(target.fingerprint);
    this.error = null;
    this.changed();
    let channel;
    try { channel = await this.transport.dial(target); } finally { this.connecting.delete(target.fingerprint); this.changed(); }
    if (this.role !== 'host' || this.shuttingDown) { channel.close(); throw new Error('Host mode is no longer active'); }
    const node = { alias: target.alias, channel, session: null, lastSeen: now(), deadline: now() + timeoutMs, active: null, busy: false, paused: false, pinLogin, pinVerified: pinLogin === null };
    this.nodes.set(channel.fingerprint, node);
    channel.on('message', message => this.hostMessage(node, message));
    channel.on('closed', () => this.nodeLost(node, 'Connection closed'));
    channel.on('fault', error => this.report(error.message.slice(0, 200)));
    channel.send(firstMessage);
    this.event('pairing', `Connecting to ${node.alias}`);
  }
  hostMessage(node, message) {
    if (this.nodes.get(node.channel.fingerprint) !== node) return;
    if (message.type === 'PIN_CHALLENGE' && !node.session && node.pinLogin && !node.pinVerified) {
      const login = node.pinLogin;
      node.pinLogin = null;
      try {
        const finish = finishPinLogin(login, message.response, node.channel.socket, this.identity.fingerprint, node.channel.fingerprint);
        node.pinVerified = true;
        node.channel.send({ type: 'PIN_FINISH', request: finish.request, proof: finish.proof });
      } catch { this.report('Incorrect PIN or pairing code changed. Check the PIN on the provider.'); this.nodeLost(node, 'PIN verification failed'); }
      return;
    }
    if (message.type === 'PENDING' && !node.session && node.pinVerified) { this.event('pairing', `Waiting for ${node.alias} to approve sharing`); return; }
    if (message.type === 'DENY' && !node.session) { this.report(message.reason); this.nodeLost(node, message.reason); return; }
    if (message.type === 'GRANT' && !node.session && node.pinVerified) {
      node.session = { sessionId: message.sessionId, epoch: message.epoch }; node.alias = message.alias;
      node.caps = message.caps; node.telemetry = message.telemetry; node.lastSeen = now();
      this.remember(node.alias, node.channel.fingerprint);
      this.event('session', `${node.alias} approved sharing`); this.dispatch(); return;
    }
    if (!node.session || node.session.sessionId !== message.sessionId || node.session.epoch !== message.epoch) { node.channel.close(); return; }
    node.lastSeen = now();
    if (message.type === 'STATUS') { node.paused = message.paused; node.busy = message.busy; node.telemetry = message.telemetry; this.changed(); this.dispatch(); }
    else if (message.type === 'REVOKE') this.nodeLost(node, message.reason);
    else if (['ACCEPT', 'RESULT', 'ERROR'].includes(message.type)) this.handleTaskMessage(node, message);
    else node.channel.close();
  }
  disconnect(fingerprint) {
    const node = this.nodes.get(fingerprint);
    if (!node) return;
    if (node.session) node.channel.send({ type: 'REVOKE', ...node.session, reason: 'Host disconnected' });
    this.nodeLost(node, 'Disconnected');
  }
  disconnectAll() {
    const previous = this.dispatchSuspended;
    this.dispatchSuspended = true;
    try { for (const fingerprint of [...this.nodes.keys()]) this.disconnect(fingerprint); }
    finally { this.dispatchSuspended = previous; }
  }
  nodeLost(node, reason) {
    if (this.nodes.get(node.channel.fingerprint) !== node) return;
    node.pinLogin = null;
    this.nodes.delete(node.channel.fingerprint); node.channel.close();
    if (node.active) this.failAttempt(node, reason);
    this.event('network', `${node.alias}: ${reason}`);
    this.dispatch();
  }
  submit(input, local = false) {
    if (this.role !== 'host') throw new Error('Only Host mode can submit jobs');
    if (this.jobs.some(job => job.state === 'active')) throw new Error('Finish or cancel the current job first');
    if (!local && ![...this.nodes.values()].some(node => node.session)) throw new Error('Connect at least one approved provider');
    if (local) { this.refreshWorker(); this.checkAdmission(); }
    const params = jobInput.parse(input);
    const job = { id: randomUUID(), created: new Date().toISOString(), template: 'monte_carlo_pi@1', params, state: 'active', local: Boolean(local), tasks: partitionJob(params), result: null };
    this.jobs.unshift(job); this.saveJobs(); this.event('job', `Queued ${job.tasks.length} Monte Carlo partitions`); this.dispatch();
    return job.id;
  }
  providerEligible(node) {
    if (!node.session || node.active || node.busy || node.paused || now() - node.lastSeen > HEARTBEAT_MS * 3) return false;
    const worker = node.telemetry;
    return Boolean(worker?.templates.includes('monte_carlo_pi@1') && node.caps.cpuSlots >= 1 && node.caps.ramMiB >= 128 && worker.availableRamMiB >= node.caps.ramMiB + 512 && (!node.caps.pluggedOnly || worker.pluggedIn !== false));
  }
  eligiblePeerIds() { return [...this.nodes.values()].filter(node => this.providerEligible(node)).map(node => node.channel.fingerprint); }
  previewJob(input, local) {
    if (this.role !== 'host' || this.jobs.some(job => job.state === 'active')) throw new Error('Finish the active job in Host mode first');
    if (local) { this.refreshWorker(); this.checkAdmission(); }
    const peers = this.eligiblePeerIds();
    this.pendingPlan = validatePlan(deterministicPlan(input, local, peers), peers);
    this.changed();
  }
  confirmJob(id) {
    if (!this.pendingPlan || this.pendingPlan.id !== id) throw new Error('Preview a plan before confirming');
    const plan = validatePlan(this.pendingPlan, this.eligiblePeerIds());
    this.pendingPlan = null;
    return this.submit(plan.params, plan.local);
  }
  dismissPlan() { this.pendingPlan = null; this.changed(); }
  updateJob(job) {
    if (job.state === 'cancelled') return;
    if (job.tasks.every(task => task.state === 'completed')) {
      const samples = job.tasks.reduce((sum, task) => sum + task.result.samples, 0);
      const hits = job.tasks.reduce((sum, task) => sum + task.result.hits, 0);
      job.result = { samples, hits, pi: 4 * hits / samples }; job.state = 'completed';
    } else if (!job.tasks.some(task => activeStates.has(task.state))) job.state = 'failed';
  }
  dispatch() {
    if (this.role !== 'host' || this.shuttingDown || this.dispatchSuspended) return;
    const job = this.jobs.find(job => job.state === 'active');
    if (!job) return;
    if (job.local) {
      if (!this.localRun) { const item = job.tasks.find(item => item.state === 'queued'); if (item) this.executeLocal(job, item); }
      return;
    }
    const nodes = [...this.nodes.values()];
    const start = this.nextPeerIndex % (nodes.length || 1);
    const ordered = [...nodes.slice(start), ...nodes.slice(0, start)];
    for (const node of ordered) {
      if (!this.providerEligible(node)) continue;
      const item = job.tasks.find(item => item.state === 'queued'); if (!item) break;
      const attempt = { id: randomUUID(), peer: node.channel.fingerprint, state: 'offered', started: new Date().toISOString() };
      item.attempts.push(attempt); item.state = 'offered'; node.active = { jobId: job.id, taskId: item.id, attemptId: attempt.id, deadline: now() + ATTEMPT_TIMEOUT_MS };
      this.saveJobs();
      node.channel.send({ type: 'OFFER', ...node.session, taskId: item.id, attemptId: attempt.id, task: item.task });
      this.nextPeerIndex = (nodes.indexOf(node) + 1) % nodes.length;
    }
    this.changed();
  }
  attemptFor(node) {
    const active = node.active;
    if (!active) return null;
    const job = this.jobs.find(job => job.id === active.jobId);
    const item = job?.tasks.find(item => item.id === active.taskId);
    const attempt = item?.attempts.at(-1);
    return job && item && attempt?.id === active.attemptId ? { job, item, attempt } : null;
  }
  handleTaskMessage(node, message) {
    const current = this.attemptFor(node);
    if (!current || current.item.id !== message.taskId || current.attempt.id !== message.attemptId || current.job.state !== 'active') {
      if (message.type === 'RESULT') {
        const item = this.jobs.flatMap(job => job.tasks).find(task => task.id === message.taskId && task.state === 'completed');
        const winningAttempt = item?.attempts.at(-1);
        if (winningAttempt?.id === message.attemptId && winningAttempt.peer === node.channel.fingerprint && JSON.stringify(item.result) === JSON.stringify(message.result)) {
          node.channel.send({ type: 'RESULT_ACK', ...node.session, taskId: message.taskId, attemptId: message.attemptId });
        }
      }
      return;
    }
    const { job, item, attempt } = current;
    if (message.type === 'ACCEPT' && item.state === 'offered') { item.state = attempt.state = 'running'; this.saveJobs(); this.changed(); return; }
    if (message.type === 'ERROR') {
      if (message.reason.startsWith('OVER_CAP')) node.paused = true;
      this.failAttempt(node, message.reason); this.dispatch(); return;
    }
    if (message.type !== 'RESULT' || item.state !== 'running') return;
    if (message.result.samples !== item.task.samples) { this.failAttempt(node, 'RESULT_INVALID: sample count mismatch'); node.channel.close(); return; }
    item.result = message.result; item.state = attempt.state = 'completed'; node.active = null; node.busy = false;
    this.updateJob(job); this.saveJobs();
    node.channel.send({ type: 'RESULT_ACK', ...node.session, taskId: item.id, attemptId: attempt.id });
    this.event('result', `${node.alias} completed partition ${item.index + 1}`); this.dispatch();
  }
  failAttempt(node, reason) {
    const current = this.attemptFor(node); node.active = null;
    if (!current || current.job.state !== 'active') return;
    const { job, item, attempt } = current;
    attempt.state = 'failed'; attempt.error = reason; item.state = item.attempts.length < MAX_ATTEMPTS ? 'queued' : 'failed';
    this.updateJob(job); this.saveJobs(); this.changed();
  }
  executeLocal(job, item) {
    const attempt = { id: randomUUID(), peer: this.identity.fingerprint, state: 'running', started: new Date().toISOString() };
    item.attempts.push(attempt); item.state = 'running'; this.saveJobs();
    let run;
    try { run = this.execute(item.task, this.settings, ATTEMPT_TIMEOUT_MS); }
    catch (error) {
      attempt.state = 'failed'; attempt.error = error.message; item.state = 'failed';
      this.updateJob(job); this.saveJobs(); this.changed(); return;
    }
    this.localRun = { job, run };
    run.promise.then(value => {
      if (job.state !== 'active' || item.state !== 'running') return;
      const checked = result.parse(value);
      if (checked.samples !== item.task.samples) throw new Error('Invalid local result');
      item.result = checked; item.state = attempt.state = 'completed';
    }).catch(error => {
      if (job.state !== 'active') return;
      attempt.error = error.message; attempt.state = 'failed'; item.state = item.attempts.length < MAX_ATTEMPTS ? 'queued' : 'failed';
    }).finally(() => { this.localRun = null; this.updateJob(job); this.saveJobs(); this.changed(); this.dispatch(); });
    this.changed();
  }
  async stopLocalRun(reason) {
    if (this.localRun) {
      const { run, job } = this.localRun;
      job.state = 'cancelled';
      for (const item of job.tasks) if (activeStates.has(item.state)) item.state = 'cancelled';
      this.saveJobs(); run.cancel(reason); await run.promise.catch(() => {});
    }
  }
  async cancelJob(id) {
    const job = this.jobs.find(job => job.id === id);
    if (!job || job.state !== 'active') throw new Error('Job is no longer active');
    job.state = 'cancelled';
    for (const item of job.tasks) {
      if (activeStates.has(item.state)) {
        item.state = 'cancelled';
        const attempt = item.attempts.at(-1);
        if (attempt && activeStates.has(attempt.state)) attempt.state = 'cancelled';
      }
    }
    this.saveJobs();
    for (const node of this.nodes.values()) {
      if (node.active?.jobId === id) { node.channel.send({ type: 'CANCEL', ...node.session, taskId: node.active.taskId, attemptId: node.active.attemptId }); node.active = null; node.busy = true; }
    }
    await this.stopLocalRun('Job cancelled'); this.event('job', 'Job cancelled');
  }
  tick() {
    const time = now();
    if (time - this.lastProbe >= 10000) {
      this.refreshWorker(); this.lastProbe = time;
      if (this.share?.lease && !this.worker) void this.endLease('Worker unavailable');
      else if (this.share?.lease) {
        try { this.checkAdmission(); } catch { this.share.paused = true; this.share.running?.run.cancel('Provider resource policy changed'); }
      }
      this.changed();
    }
    if (this.pending && this.pending.deadline <= time) { this.deny(this.pending.channel, 'PAIR_EXPIRED'); this.pending = null; this.changed(); }
    if (this.share?.invitation && this.share.invitation.deadline <= time) { this.share.invitation = null; this.changed(); }
    if (this.share?.lease && (time > this.share.lease.deadline || time > this.share.lease.ends)) void this.endLease('Lease expired');
    if (time - this.lastHeartbeat >= HEARTBEAT_MS) {
      this.lastHeartbeat = time;
      for (const node of this.nodes.values()) {
        if (!node.session && time > node.deadline || node.session && time - node.lastSeen > LEASE_MS) { this.nodeLost(node, 'Lease expired'); continue; }
        if (node.session) node.channel.send({ type: 'HEARTBEAT', ...node.session });
        if (node.active && time > node.active.deadline) { this.failAttempt(node, 'Task timed out'); this.nodeLost(node, 'Task timed out'); }
      }
    }
    this.dispatch();
  }
  async close() {
    this.shuttingDown = true; clearInterval(this.timer);
    await this.stopSharing(); this.disconnectAll(); await this.stopLocalRun('Desktop closed'); this.discovery?.close();
  }
}
