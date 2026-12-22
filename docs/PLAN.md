# PeerMesh phased delivery plan

PeerMesh will be built as a Windows-first, local-first desktop application for trusted friends to share CPU and eventually GPU capacity. The same application runs as a Host or a Provider. Providers retain local control of admission, resource budgets, session expiry and Stop.

## Release sequence

| Phase | Deliverable | Gate |
|---|---|---|
| 1. Foundation | Electron desktop, React screens, local identity, worker probe, SQLite state | Two independent desktop profiles launch and report real worker status |
| 2. Networking | LAN discovery and verified, explicit pairing | Two physical Windows peers connect over an encrypted route |
| 3. Sharing | Exclusive renewable leases, CPU/RAM/time policy, visible Stop | Competing host denied, resource limits measured, worker terminated on Stop |
| 4. CPU execution | Versioned workload registry, partitioning, journal, result commit, input transfer | Three approved providers return unique valid partitions matching a local baseline |
| 5. Reliability | Retry, restart reconciliation, round-robin and predicted placement | Fault injection passes and repeated benchmarks establish actual performance |
| 6. Intelligence | Validated planning, official optional ChatGPT authorization, CLI/SDK | Eligible-account authorization tested, deterministic fallback continues offline |
| 7. Expansion | WAN invites/direct/relay, GPU inference, additional workloads | Real cross-network and GPU compatibility/correctness tests pass |
| 8. Release | Signed Windows package, QA/CI, security review, documentation, pilot | Private alpha gates first, then release-readiness gates for public beta |

The blueprint's initial seven-day sprint targets a controlled LAN alpha, with later milestones contingent on evidence. The indicative public-beta timeline is 8–12 weeks of solo development. The tracker records actual progress and blockers, and supersedes calendar estimates for readiness.

After Phase 5, package a private LAN alpha for consenting friends using the verified CPU workload and documented limits. Phases 6 and 7 can proceed once the core LAN and safety gates pass. Public beta includes the additional release gates in Phase 8.

## Engineering approach

- Start with one real vertical slice. Pair a provider, approve one bounded CPU task, commit its result and stop safely. Increase to multiple workers and fault recovery once the slice works.
- Keep the renderer restricted. The Electron main process owns identity, network access, policy, SQLite, local process execution and result export. Python independently validates the registered workload.
- Keep the network replaceable. The current development transport uses mutual TLS certificates and fingerprint-pinned local discovery. The LAN workflow uses a single-use four-digit PIN with OPAQUE authentication, TLS session binding and provider approval. High-entropy invitations remain supported by the existing protocol. The js-libp2p compatibility spike passed and remote routing remains planned.
- Persist durable state before dispatch. Use stable task IDs and unique attempt IDs. Retry only unfinished idempotent work within the bounded policy.
- Use deterministic placement and plan validation. Optional AI can propose bounded plans only through the same validated execution interface.
- Run automated unit, protocol, worker and loopback tests each change. Physical-device tests are required for LAN discovery, Windows resource enforcement, multi-machine performance, GPU and WAN paths.

## Starting milestone

The current development version has a verified direct TLS CPU prototype, normal Python subprocess execution, local mDNS discovery and a functioning Electron renderer. Two independent desktop profiles passed the smoke test. The user confirmed physical LAN pairing and execution on separate Windows computers, with an exported result matching a deterministic reference. Pairing failure tests and the isolated libp2p compatibility experiment also passed. The next networking gate is integrating the versioned libp2p adapter while preserving the tested connection path and trusted identities, followed by physical-device validation. Provider safety and larger multi-provider acceptance tests remain priority gates.

All remaining engineering tasks and acceptance checks are tracked in [TODO.md](../TODO.md). Complete phase gates in order, and keep security, correctness and provider consent ahead of advanced compatibility or release polish.
