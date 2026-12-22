# PeerMesh engineering TODO

Reference: `PeerMesh_Engineering_Blueprint.pdf` v2.0. See [the phased plan](docs/PLAN.md) for milestones and acceptance gates.

Use `[x]` only for work implemented and verified within the stated scope. Source-only work and real-device tests remain open, even when the underlying code exists. Update this tracker after each development session.

## Phase 1 — Foundation (PM-01, PM-02)

Status: desktop smoke test and normal build pass; foundation gate verified on the development machine.

- [x] Read blueprint and map requirements to phases, backlog and acceptance gates.
- [x] Scaffold desktop, protocol, network, core, AI, worker, workload and test boundaries.
- [x] Build React/TypeScript Host and Share UI with overview, peers, jobs, activity and settings. Renderer bundle and type-check pass.
- [x] Create Windows development build and launch commands; pin cached React/Vite/Zod dependencies. Clean Windows offline `npm ci --ignore-scripts` passed in an isolated directory.
- [x] Implement local worker probe, CPU/RAM/battery telemetry and registry. Python worker tests pass.
- [x] Implement SQLite local state bridge and transactional writes; store tests pass.
- [x] Verify actual Electron renderer launch, restricted preload, context isolation, sandbox and IPC in normal Windows environment using desktop smoke test.
- [x] Verify persistent encrypted device key across two desktop launches using Electron safeStorage.
- [x] Verify two independent concurrently launched desktop profiles with distinct identities, alias editing and role switching through the real renderer IPC.
- [x] Pin Electron 45.8.2 in the npm development dependencies, repair the offline lockfile and verify normal Vite build and desktop smoke test with the installed runtime.
- [ ] Add Git repository and confirm supported Windows 10/11 runtime matrix on clean target machines.

Gate: interactive desktop launches, role selection works, identity persists, worker responds, renderer has no unrestricted IPC/filesystem access.

## Phase 2 — Discovery and verified pairing (PM-02, PM-03, PM-07)

Status: direct loopback transport and local mDNS advertisement verified; physical LAN and libp2p spike pending.

- [x] Implement replaceable direct TLS transport with encrypted streams and certificate fingerprint verification; real loopback TLS test passes.
- [x] Implement high-entropy single-use invitation, two-minute expiry, five invalid-token attempts, provider approval and explicit reject. Invitation/approval and competing host verified on loopback.
- [x] Version and strictly validate bounded control frames, sequence ordering, authenticated session scope; reject duplicate-sequence message and wrong fingerprint in tests.
- [ ] Test invitation expiry on provider, five failed attempts, denial, key changes and revocation across restart; schemas and runtime rules implemented.
- [x] Verify an actual mDNS advertisement reaches a separate local discovery instance using bonjour-service (`npm run test:discovery`).
- [ ] Verify cross-device mDNS discovery, peer disappearance and privacy on physical LAN.
- [ ] Validate Windows js-libp2p transport, mDNS, secure channel, stream muxing, reconnect and relay support; decide whether to adopt libp2p or package Go/Rust daemon. Direct TLS is currently the development transport.
- [ ] Investigate reviewed PIN PAKE/SAS; retain high-entropy invite with out-of-band fingerprint confirmation until tested.
- [ ] Test on two distinct consenting Windows devices and offline same-LAN connection.

Gate: verified peers connect on a real LAN; stale, malformed and unapproved requests fail.

## Phase 3 — Exclusive sharing and worker safety (PM-04, PM-05)

Status: exclusive lease, worker and stop exercised in loopback; full hardware policy pending.

- [x] Transactional exclusive provider lease with one active row, explicit grant, scoped session ID and epoch; SQLite and competing-host loopback tests pass.
- [x] Implement heartbeat, lease deadline and session-duration limit; host disconnect triggers release and worker cancellation in loopback recovery test.
- [x] Enforce registered CPU task schemas independently in Python; limit CPU and RAM with Windows Job Objects. Actual supervised worker process test passes.
- [x] Implement local CPU/RAM admission, one task per provider, GPU off, plugged-only default and configurable duration.
- [x] Demonstrate owner Stop mid-task and successful reassignment to a remaining provider in loopback integration.
- [ ] Verify pause/resume, lease expiry without socket close, cancellation cleanup and concurrent explicit Stop with separate processes/devices.
- [ ] Verify battery unplug, foreground load and thermal pause policy; implement foreground/thermal monitoring and admission thresholds. Battery telemetry and pause on unavailable resources implemented.
- [ ] Test CPU/RAM enforcement under stress, orphan process cleanup after parent crashes, and unsupported hardware; Windows Job Object configuration exercised, independent limits measurement outstanding.
- [ ] Verify Share console, resource controls, tray status, emergency stop and close-window behavior in Electron. Source implemented.
- [ ] Normalize session/permission/telemetry/event SQLite tables, persist lease deadlines and verified resume across restart; active lease row and fail-closed restart implemented.

Gate: competing host denied, owner Stop wins, no worker process survives stop or expiry, hardware limits measured.

## Phase 4 — Distributed CPU workloads (PM-06, PM-07)

Status: Monte Carlo vertical slice verified on one computer through the normal Node-to-Python subprocess path with real separate Python workers.

- [x] Versioned Monte Carlo PI registry, deterministic seed partitions, bounds, result schema and reducer.
- [x] Job/task/attempt journal persisted before offers, result commit, result ACK, stale-attempt checks and cancellation; loopback aggregate matches local seeded baseline across two approved providers.
- [x] Strictly reject unregistered template, arbitrary parameters, invalid samples and impossible result counts in unit tests.
- [ ] Add normalized jobs, tasks, attempts, and result tables with unique task-result key; current SQLite journal commits a transactional snapshot.
- [ ] Verify late and duplicate result ACK/rejection, terminal errors, result count tampering and cancellation race under replay injection; source handles current attempt and identical completed-result ACK.
- [ ] Verify job wizard preview/confirm, task progress, cancellation and JSON result export through normal desktop UI. Source implemented and bundle/type-check pass.
- [ ] Add ML parameter sweep adapter with deterministic seeds, validated inputs and reducer.
- [ ] Implement bounded blob manifests, chunk transfer, content hashes, quotas, resumable chunks, temp cleanup and cache retention.
- [ ] Package signed workload manifests, validate installed registry versions independently, verify data-transfer privacy and input file selection.
- [ ] Run host plus two or three physical providers with 12+ partitions and compare local baseline; record hardware and connection path.

Gate: physical workers return correct unique results, no unapproved code execution or arbitrary filesystem access.

## Phase 5 — Recovery and scheduling (PM-08, PM-09)

Status: deterministic placement and provider-loss recovery verified in loopback.

- [x] Implement FIFO/round-robin eligible-provider placement with per-provider task reservation and telemetry/cap filtering.
- [x] Demonstrate mid-job provider Stop/disconnect, fresh attempt, bounded retry and completion on remaining provider using actual workers.
- [x] Record local serial benchmark (five runs, 1,000,000 samples, seed 42). Median 146 ms on this development device; 785,148 hits each run. This is a local baseline.
- [ ] Test dropped heartbeat, crash, host restart reconciliation, sleep/resume and stale results. Interrupted snapshot requeue on startup implemented; same-session reconnect/reconciliation pending.
- [ ] Implement predicted-finish cost, EWMA compute and transfer estimates, reliability estimates, decision journal and tie-breaking; compare against baseline.
- [ ] Implement progress and retry error codes, actionable recovery, telemetry throughput/RTT, transfer time, cache hit metrics and rotating logs.
- [ ] Run fixed-seed 2/3-provider benchmark repeated five times vs local serial and local parallel; record medians, variance and recovery latency. No distributed speedup claimed yet.

Gate: fault injection passes with unique committed results; placement measured against baseline.

### Private LAN alpha checkpoint

- [ ] Create a development Windows package for consenting friends with reproducible install/launch, supported CPU templates and known limits.
- [ ] Smoke test the package on clean Windows machines and complete the three-provider LAN acceptance run before moving to WAN or GPU work.

## Phase 6 — Optional intelligence and local integration (PM-10)

Status: deterministic typed plan preview implemented and validated; official AI integration pending.

- [x] Typed deterministic planner, parameters and preferred peer IDs validated against current approved providers; unit tests reject unknown peers and unapproved templates.
- [x] Verify preview/confirmation and execution in loopback integration; UI review panel implemented.
- [ ] Implement official eligible ChatGPT authorization with app registration, system-browser OAuth/OIDC PKCE, state/nonce, identity-token validation, granted plan scopes, protected tokens, refresh/revoke, model discovery and disconnect.
- [ ] Implement bounded model plan/replan/advice, structured validation, per-job call/time budgets, factual explanation journal and deterministic fallback on all errors.
- [ ] Verify official docs and real eligible account consent, changed scopes, quota, unavailable AI, invalid plan and offline execution. Providers need no AI accounts.
- [ ] Implement local authenticated named-pipe/loopback CLI and Python SDK; document registered workload calls and Jupyter integration.

Gate: user-approved plans only; offline execution survives AI unavailability; official eligible-account auth tested.

## Phase 7 — Remote networking, GPU and more workloads (PM-11, PM-12)

Status: planned.

- [ ] WAN invite locator, known-peer dial routes, optional bootstrap and approved circuit relay, hole punching, route transparency and bounded reconnect/backoff.
- [ ] Validate guest Wi-Fi isolation, different NATs, hotspot, VPN, sleep/resume, relay failure and recovery with real devices.
- [ ] Capability probe for NVIDIA driver/runtime, NVML telemetry, per-device VRAM and compatible inference template, GPU opt in and memory headroom.
- [ ] Implement packaged batch inference input shards and ordered reducer; validate correctness and unsupported GPU behavior.
- [ ] Add image preprocessing, evaluate FFmpeg segment encoding and Blender frame adapters; signed manifest/version negotiation.
- [ ] Benchmark GPU workloads on compatible devices including RTX 3050 4 GB; do not aggregate VRAM for a single task.

Gate: real cross-network path and GPU workload correctness demonstrated.

## Phase 8 — Private alpha / public beta release

Status: planned; release gate remains open.

- [ ] Select open-source license; initialize Git repository, CI, lint/unit/protocol/e2e tests, dependency scanning and SBOM.
- [ ] Windows signed installer, verified bundled Python and Electron versions, standard-user install/uninstall, signed updates and rollback.
- [ ] Conduct threat model/review, parser fuzzing, process isolation/resource abuse checks, secret/redaction audit, file transfer attacks and credential protection verification.
- [ ] Publish supported workload list, version matrix, README quickstart, troubleshooting, privacy/retention, security policy and vulnerability reporting.
- [ ] Verify clean-machine install, pair, lease exclusivity, local Stop, correct output, recovery, network route, official AI authorization/fallback and usability.
- [ ] Conduct consenting-friends pilot with three providers, 12+ tasks, repeated measured benchmarks and structured logs; independent security review before public beta.
- [ ] Later evaluate Linux/macOS, additional adapters, dedicated stronger isolation and distributed model sharding.

Gate: all applicable blueprint release gates pass with real hardware and reviewed release artifacts.

## Work log

### 2026-12-22

- Reviewed 26-page blueprint. Started from empty workspace with Node.js 24.16.0 and Python 3.13.14.
- Registry access unavailable. Used locally cached React, Vite, Zod, Bonjour and forge packages plus cached Electron 34.5.8 for development. Generated Windows dependency lockfile and verified a clean offline install.
- Created functional development source for foundation, direct peer protocol, pairing, leases, registered CPU worker, job journal, deterministic plan preview and recovery.
- `npm run lint` and `npm run build:windows` pass. `npm test` passes protocol, partitioning, TLS, planner and Python worker/SQLite checks.
- Final unit run: five Node tests and five Python tests passed, including termination when the supervisor pipe closes.
- `npm run test:loopback` passes host + two providers, exclusive pairing, distributed/local seeded result match, and provider loss/retry. The test supervisor invokes real Python worker and SQLite scripts because Node subprocess creation is denied here. All TLS peers run on loopback on one computer.
- `npm run test:integration` and full Electron smoke launch blocked by managed environment (`spawn EPERM` / Chromium platform channel access denied). Full normal desktop entry point and multiple physical machines remain unverified.
- An identity-only main-process check generated an encrypted identity, but a repeat launch under the managed environment failed in Chromium. Persistence across two full desktop launches remains unverified.
- Initial milestone was to unblock Phase 1 desktop launch and Phase 2 physical LAN gates.

### 2026-12-22 — Follow-up verification

- Execution and network restrictions were lifted. Normal Vite build, type-check and ten unit tests passed. The normal `npm run test:integration` passed with two approved providers, matching distributed/local results and mid-task provider loss recovery using real Python processes.
- Installed and pinned Electron 45.8.2 through npm. Repaired missing optional-platform lock metadata from the offline install; `npm ci --dry-run` passed.
- `npm run test:desktop` passed on Electron 45.8.2 with normal renderer load, actual restricted IPC, worker readiness, role changes, alias editing, two independent concurrent profiles and persisted identity after restart.
- `npm run test:discovery` passed with a real mDNS advertisement. Registry access is available for the pending libp2p compatibility spike.
- Next milestone: pair two physical Windows computers on the same LAN, confirm fingerprints, execute the seeded CPU workload and test provider Stop. Validate the libp2p transport before remote connectivity work.
