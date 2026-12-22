# PeerMesh

PeerMesh is a local-first desktop project for distributing registered computational workloads across consenting computers. The starting development version supports Monte Carlo Pi CPU jobs, explicit pairing and resource-limited provider sessions.

## Project roadmap

- [Engineering blueprint](PeerMesh_Engineering_Blueprint.pdf)
- [Phased delivery plan](docs/PLAN.md)
- [Living implementation TODO](TODO.md)

## Windows development setup

Prerequisites used during development are Node.js 24 and Python 3.13. Install the Python telemetry dependency and JavaScript packages in a normal Windows terminal.

```powershell
npm ci
python -m pip install -r worker/requirements.txt
```

The development launcher uses the pinned Electron 45.8.2 npm dependency, downloading the runtime on first use if needed. Set `PEERMESH_ELECTRON` to override the executable path. The previously cached development runtime remains a fallback when the npm dependency is unavailable.

```powershell
npm run dev
```

The separate direct Windows renderer build is available in environments where Vite cannot spawn esbuild.

```powershell
npm run build:windows
python scripts/launch.py --profile=host
```

For development on one computer, launch separate profiles in additional terminals.

```powershell
python scripts/launch.py --profile=provider-a
python scripts/launch.py --profile=provider-b
```

Each profile keeps a separate local encrypted identity and SQLite journal under `.peermesh-dev/`. Set `PEERMESH_PYTHON` to a Python executable path if Python is unavailable on `PATH`.

## Try the first workload

1. Open Share mode on a provider. Set its resource limits and select **Start sharing**.
2. Copy the single-use invitation and communicate the device fingerprints with your intended friend.
3. Open Host mode on the other instance or device. Go to **Peers**, paste the invitation and select **Connect securely**.
4. Verify the host fingerprint in the provider's approval dialog and explicitly approve the request. Repeat with other providers if available.
5. In **Jobs**, select the Monte Carlo Pi workload, enter samples, partitions and seed, review the plan and confirm it.
6. Compare the result with the local baseline using the same parameters. Stop sharing at any time from the provider console or tray.

The desktop smoke tests verify Electron startup, restricted renderer IPC, role changes, alias editing, worker readiness and encrypted identity persistence. The normal integration test verifies real TLS loopback connections, two approved providers and actual Python worker processes. Physical-device LAN operation remains the next gate.

## Verification commands

```powershell
npm run lint
npm test
npm run build:windows
npm run test:integration
npm run test:loopback
npm run test:desktop
npm run test:discovery
npm run benchmark
```

`test:integration` exercises the normal Node-to-Python subprocess integration. `test:loopback` uses a dedicated Python test supervisor when Node subprocess creation is restricted, while running the real peer channels, SQLite operations and workers. Both coordinate multiple local providers. `test:desktop` runs actual Electron instances. `test:discovery` verifies local mDNS advertisements. The benchmark is a local serial baseline.

## Repository structure

| Path | Purpose |
|---|---|
| `apps/desktop/` | Electron main, restricted preload and React interface |
| `packages/protocol/` | Wire schemas, bounds, invitations and job contracts |
| `packages/network/` | Device certificate identity, TLS transport and mDNS discovery |
| `packages/core/` | Local store, exclusive leasing, scheduling, recovery and worker supervisor |
| `packages/ai/` | Typed deterministic plan and validator |
| `worker/` | Python registry, telemetry, Job Object enforcement and SQLite bridge |
| `workloads/` | Versioned workload manifests |
| `tests/` | Unit, protocol and integration checks |
| `scripts/` | Development build and launch tools |

## Development maturity

This is an early development prototype. The current approved workload is deterministic Monte Carlo Pi. Direct TLS is the provisional transport pending the libp2p compatibility investigation. Physical LAN, measured hardware limits, durable reconnection, file transfer, WAN, GPU adapters, official ChatGPT sign-in and signed installers are tracked as open work. See [TODO.md](TODO.md) for the status and release gates.
