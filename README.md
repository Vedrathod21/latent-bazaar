# The Latent Bazaar (`v0.4.0`)

**Decentralized Credit-Based Compute Marketplace for Mobile Cinematic AI**

Latent Bazaar pairs idle smartphone compute with creators who need distributed image and video-frame rendering—using an internal, non-monetary credit unit instead of cryptocurrency or fiat gateways.

## Implemented Capabilities (MVP v0.4.0)

- **Five-Phone Credit Loop ("Pehla Kadam")**: Five phones connect, claim decomposed frame tasks, pass Proof-of-Compute verification, earn internal credits, and spend those earned credits to trigger subsequent render jobs (`POST /sim/run`, `POST /jobs`, `POST /tasks/claim`, `POST /tasks/:taskId/complete`).
- **Proof-of-Compute & Quorum Tournaments**:
  - `seeded`: Binds deterministic output bytes to per-task cryptographic seeds (`SHA-256(output || seed)`).
  - `redundant` & `hybrid`: Schedules redundant replica tasks and random spot-checks, settling majority hash consensus via `src/quorum.ts` (`GET /quorum/:jobId`) and penalizing mismatched node reputation.
  - Supported deterministic workloads (`src/workload.ts`): `tiny_conv` (8-channel CNN stem), `grayscale_pixel` (RGB luminance), and `seeded_hash`, plus `onnx_mobile` worker capability scaffolding.
- **Mobile Energy & Fault Guards**: Rejects task claims below `15%` battery or under `serious` / `critical` thermal states; expires stale leases automatically and reclaims tasks when nodes drop offline (`POST /nodes/:nodeId/offline`).
- **Ed25519 Identity, Signed Manifests & CID Stream Hub**:
  - Ed25519 signed peer records (`src/identity.ts`, `POST /peers/record`) and capability-filtered discovery (`GET /peers/discover`).
  - Ed25519 signed job manifests (`src/manifest.ts`, `GET /jobs/:jobId/manifest`, `POST /manifests/verify`) indexing frame CIDs (`bafy-...`).
  - Length-prefixed TCP stream hub (`src/stream.ts`) and HTTP fallback (`/stream/put`, `/stream/get`) supporting CID-referenced task completion (`output_cid`).
- **Atomic File-Backed Credit Ledger**: JSON persistence (`data/latent_bazaar_state.json`) via write-temp-and-rename (`src/persistence.ts`) with snapshot export/import (`GET /ledger/export`, `POST /ledger/import`).
- **Android Worker & Web Console**:
  - Web dashboard (`public/index.html`, `public/app.js`) with Five-Phone MVP stepper, image/video frame uploader, peer/stream tester, manifest verifier, quorum inspector, and ledger snapshot controls.
  - Android Kotlin/Gradle worker project under `android-worker/` (`ComputeForegroundService.kt`, `TinyConvRunner.kt`, `OnnxMobileRunner.kt`, `StreamTransferClient.kt`).

## Project Structure

- `src/server.ts` — Express v5 coordinator API & static console host (`0.0.0.0:3000`)
- `src/store.ts`, `src/persistence.ts` — State store, lease cleaner, and atomic JSON snapshot persistence
- `src/challenge.ts`, `src/quorum.ts`, `src/workload.ts` — PoC challenges, majority tournaments, deterministic kernels
- `src/identity.ts`, `src/manifest.ts`, `src/p2p.ts`, `src/stream.ts` — Ed25519 records/manifests, peer discovery, TCP CID stream hub
- `public/` — Web operator & creator studio console
- `android-worker/` — Kotlin/Gradle Android worker module
- `scripts/verify_mvp.mjs` — 14-point automated MVP acceptance test suite
- `Latent_Bazaar_MVP_v0.4_Cloud_Dynasty_Report.{docx,pdf}` — Full Cloud Dynasty architecture, audit, and specification report

## Running & Verifying

```bash
npm install
npm run lint       # tsc --noEmit
npm run build      # tsc -> dist/
npm run dev        # starts coordinator on http://0.0.0.0:3000
npm test           # runs 14 automated checks in scripts/verify_mvp.mjs
```

### Android Worker USB Tunnel (Local Dev)

```bash
adb reverse tcp:3000 tcp:3000
```

## Current Boundaries

- Stream hub (`src/stream.ts`) runs over local TCP length-prefixed framing rather than a WAN `go-libp2p` Kademlia DHT host.
- `android-worker/` Kotlin/ONNX Runtime sources are ready for Android Studio Gradle builds, and have not yet been compiled into an APK or benchmarked on physical Android devices in this workspace.
- Credit balances persist in local atomic JSON (`data/latent_bazaar_state.json`), not an external replicated database.
