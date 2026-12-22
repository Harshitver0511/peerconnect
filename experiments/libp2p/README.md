# libp2p compatibility experiment

This experiment evaluates js-libp2p 3.6.0 against the PeerMesh Windows runtime. Install the isolated dependency set and run from the repository root.

```powershell
npm ci --prefix experiments/libp2p
npm test --prefix experiments/libp2p
```

The tests use actual local libp2p nodes and the application's real identity generator and validated control message schema. The installed Electron 45.8.2 executable can also run the suite using its embedded Node.js runtime.

## Results

All three tests passed on the development computer with system Node.js 24 and with Electron 45.8.2's embedded Node runtime.

| Check | Result |
|---|---|
| TCP + Noise + Yamux | Three concurrent registered streams shared one authenticated connection |
| Device identity compatibility | Imported the existing RSA private key and verified its public key matches the certificate; peer ID persisted on restart |
| Reconnect | Stopped and restarted the provider with the existing key, then established a new stream |
| mDNS | A second local node discovered the expected peer ID and advertised addresses |
| Circuit relay | An explicitly configured local relay forwarded a bounded encrypted stream; the connection reported a relay route and limits |

The experiment verifies runtime and transport feasibility on one computer. The desktop currently uses the direct TLS transport verified by the physical LAN test. Integrate a versioned libp2p transport adapter, bind each existing certificate to the authenticated libp2p public key, preserve trusted identity and exercise the same session and workload integration suite before enabling it in the desktop. Cross-device discovery, network reachability, reconnect and relay behavior across different NATs require physical testing.

## Documentation used

- [js-libp2p v3 stream and handler migration guide](https://github.com/libp2p/js-libp2p/blob/main/doc/migrations/v2.0.0-v3.0.0.md)
- [js-libp2p configuration](https://github.com/libp2p/js-libp2p/blob/main/doc/CONFIGURATION.md)
- [Circuit relay transport and server API](https://libp2p.github.io/js-libp2p/modules/_libp2p_circuit-relay-v2.html)
