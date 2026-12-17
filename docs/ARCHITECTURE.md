# Latent Bazaar Architecture (`v0.4.0`)

## Overview

Latent Bazaar implements a six-layer decentralized mobile compute marketplace in Node.js 22 / TypeScript + Kotlin Android:

1. **Creator Layer (`public/`)**: In-browser media frame extraction (images & `.mp4`/`.webm`), credit budget submission, output inspection, and FFmpeg `.mp4` download.
2. **Marketplace Control Layer (`src/server.ts`, `src/store.ts`)**: Node registry, job registry, Ed25519 manifest issuance, and unified non-monetary credit accounting.
3. **Distributed Scheduler Layer (`src/server.ts`, `src/store.ts`)**: Frame task decomposition, primary + redundant + spot-check fanout, capability awareness, 45s lease management, and automatic offline/expired-lease task reassignment.
4. **Mobile Compute Layer (`android-worker/`, `src/workload.ts`)**: Deterministic compute kernels (`tiny_conv`, `grayscale_pixel`, `seeded_hash`, `onnx_mobile`) guarded by battery (`>= 15%`) and thermal thresholds (`nominal` / `fair`).
5. **Verification Layer (`src/challenge.ts`, `src/quorum.ts`)**: Seeded execution challenges (`SHA-256(output || seed)`), redundant replicas, probabilistic spot-checks, and majority quorum tournaments updating provider reputation.
6. **Credit Ledger Layer (`src/store.ts`, `src/persistence.ts`)**: Atomic temp-file-and-rename JSON persistence (`data/latent_bazaar_state.json`) with snapshot export/import (`/ledger/export`, `/ledger/import`).

## Data & Media Plane

- **Control Plane**: REST/JSON over HTTP (`0.0.0.0:3000`).
- **Stream Data Plane**: `src/stream.ts` (`StreamHub`) indexes frame payloads by `bafy-...` CIDs over TCP 4-byte length-prefixed frames (`/latentbazaar/transfer/1.0.0`) with `/stream/put` and `/stream/get` HTTP endpoints.
- **Video Reassembly**: `GET /jobs/:jobId/video` invokes `ffmpeg` (`libx264`, `yuv420p`) over completed primary frame outputs to produce a downloadable `.mp4`.
