# Latent Bazaar Protocol & Security Specification (`v0.4.0`)

## 1. Content-Addressed Frame Manifests (`src/manifest.ts`)

Every render job produces an Ed25519 signed `JobManifest`:
- `frames[]`: `{ name, cid ("bafy-<24-hex>"), sha256, size }`
- `ttlMs`: `3600000` (1 hour default expiration)
- Signed over canonical JSON (`signature: ""`) using `ed25519`.
- Workers verify manifests via `POST /manifests/verify` or locally using the embedded 32-byte `public_key`.

## 2. Proof-of-Compute Verification (`src/challenge.ts`, `src/quorum.ts`)

Output SHA-256 hashing checks byte integrity only, **not** honest execution. Latent Bazaar layers three defenses:
1. **Seeded Challenges**: Coordinator generates a random 16-byte hex seed per frame (`generateSeed()`) and expects `SHA-256(output || seed)` (or workload-specific seeded transforms like `combineSeededTiny`).
2. **Redundant Execution**: `DEFAULT_REDUNDANCY = 2` assigns replica tasks to distinct nodes.
3. **Probabilistic Spot-Checks & Majority Quorum**: `SPOT_CHECK_RATE = 0.25` spawns extra verification tasks; `runTournament` requires a `0.66` vote ratio for `clear_majority` and adjusts node reputation (`+0.05` match, `-0.15` mismatch).

## 3. Mobile Energy & Thermal Guard

- `min_battery_pct`: `15`
- `blocked_thermal_states`: `["serious", "critical"]`
- Checked both on the Android worker (`ComputeForegroundService.kt`) and server-side during `POST /tasks/claim`.

## 4. Production Security Roadmap (Pending Beyond v0.4.0)

- Add device key-attestation (Android Keystore StrongBox/TEE) and bearer auth tokens on API routes before public WAN exposure.
- Replace loopback `StreamHub` with authenticated WAN `libp2p` Noise/TLS streams + Kademlia DHT.
- *(Implemented in v0.4.0)* Coordinator Ed25519 manifest keypair persists in `data/coordinator_ed25519.json` (`0600`) across restarts and is exposed via `/health` (`manifest_public_key`).
