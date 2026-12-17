# 🚀 The Latent Bazaar

**Decentralized Credit-Based Compute Marketplace for Mobile Cinematic AI (`v0.4.0` · Cloud Dynasty Architecture)**

---

## 📌 What is this project?

**The Latent Bazaar** is an open-source, decentralized, mobile-first compute marketplace coordinator and Android worker suite built under **Cloud Dynasty Architecture**. It helps developers, researchers, and creators pool idle smartphone compute power to execute distributed image and video-frame AI workloads (`tiny_conv`, `grayscale_pixel`, `seeded_hash`, and `onnx_mobile` scaffolding) using an internal, non-monetary credit economy—with Proof-of-Compute verification, Ed25519 cryptographic signatures, majority quorum consensus, and atomic credit ledger persistence.

---

## 🎯 Problem Statement

Many users and developers face challenges such as:

- **High cloud GPU costs**: Centralized GPU rentals make experimental image and video-frame AI rendering expensive for independent creators, students, and researchers.
- **Underutilized mobile hardware**: Billions of smartphones sit idle for hours daily while packing capable multi-core CPUs, NPUs, and GPUs.
- **Cryptocurrency friction**: Many decentralized compute networks force speculative tokens or complex wallet onboarding before a single frame can be rendered.
- **Untrusted remote execution**: Distributed nodes can return fabricated hashes, skip computation, or go offline mid-task without deterministic verification and fault recovery.
- **Battery and thermal risk**: Unbounded background jobs on mobile devices risk overheating or draining user batteries.

---

## ✨ Features

- **Five-Phone Closed Credit Loop**: Five smartphones connect, register Ed25519 peer records, claim decomposed frame tasks, pass Proof-of-Compute checks, earn internal credits, and re-spend earned credits to dispatch subsequent render jobs.
- **Deterministic AI Workloads**: Supports `tiny_conv` (8-channel CNN stem), `grayscale_pixel` (deterministic RGB-to-luma conversion), `seeded_hash` (deterministic fingerprint), and `onnx_mobile` worker capability support.
- **Proof-of-Compute & Quorum Tournaments**: Supports `seeded` (`SHA-256(output || seed)`), `redundant`, and `hybrid` verification modes with majority quorum consensus (`GET /quorum/:jobId`) and automatic node reputation updates.
- **Ed25519 Identity & Signed Job Manifests**: Cryptographically signs peer records (`POST /peers/record`) and job manifests (`GET /jobs/:jobId/manifest`, `POST /manifests/verify`) indexing content-addressed frame CIDs (`bafy-...`).
- **CID Stream Transfer Hub & MP4 Video Reassembly**: Transfers frame payloads over a TCP length-prefixed `StreamHub` (`src/stream.ts`) with HTTP fallback (`/stream/put`, `/stream/get`) and reassembles completed frames into downloadable `.mp4` video via FFmpeg (`GET /jobs/:jobId/video`).
- **Mobile Energy & Fault Guards**: Enforces `>= 15%` battery and `nominal`/`fair` thermal limits before allowing task claims, expires stale 45-second leases automatically, and reclaims tasks immediately when a phone drops offline.
- **Atomic File-Backed Credit Ledger**: Persists all `mint`, `spend`, and `earn` transactions safely via temp-file-and-rename JSON snapshots (`data/latent_bazaar_state.json`) with `/ledger/export` and `/ledger/import`.
- **Cloud Dynasty Operator Console & Android Worker**: Includes a web dashboard (`public/`) with in-browser image/video frame extraction plus a Kotlin/Gradle Android worker (`android-worker/`).

---

## 🛠️ Tech Stack

- **Coordinator Runtime**: Node.js 22 (ESM), TypeScript (`7.x`), Express (`v5.3.0`), `tsx`
- **Cryptography & Verification**: Node.js native `crypto` (Ed25519 keypairs/signatures, SHA-256 seeded challenges & CID generation)
- **Media Reassembly**: FFmpeg (`libx264`, `yuv420p`) + HTML5 Canvas in-browser frame extraction
- **Transport & Persistence**: TCP length-prefixed binary framing (`StreamHub`), REST/JSON over HTTP (`0.0.0.0:3000`), atomic JSON file ledger (`data/latent_bazaar_state.json`)
- **Mobile Worker**: Kotlin & Gradle under `android-worker/` (`ComputeForegroundService.kt`, `TinyConvRunner.kt`, `OnnxMobileRunner.kt`, `StreamTransferClient.kt`)
- **Frontend Console**: Vanilla HTML5, CSS3 (Cloud Dynasty Celestial Sovereignty palette), and modular JavaScript (`public/index.html`, `public/app.js`)

---

## 📥 Installation

### Prerequisites

- **Node.js 22+** and **npm**
- **FFmpeg** installed on system `PATH` (for `/jobs/:jobId/video` `.mp4` export)
- **Android Studio + ADB** *(optional, only required to build/pair physical Android devices via `android-worker/`)*

### Setup Steps

```bash
# 1. Clone the repository
git clone https://github.com/Vedrathod21/The-Latent-Bazaar.git
cd The-Latent-Bazaar

# 2. Install dependencies
npm install

# 3. Run type-check and build
npm run lint
npm run build

# 4. Start the coordinator server (http://0.0.0.0:3000)
npm run dev
```

*(Optional for local USB-connected Android testing)*:

```bash
adb reverse tcp:3000 tcp:3000
```

---

## 🚀 How to Use

1. **Open the Web Console**: Navigate to `http://127.0.0.1:3000` in your browser.
2. **Run the Five-Phone MVP**: Click **Run 5-Phone Render** (or **Run Step 1**) to enroll `phone-01` through `phone-05`, verify Ed25519 peer records, execute `tiny_conv` across 5 frames, and credit `2.00` credits to each node.
3. **Re-Spend Earned Credits**: Click **Spend & Render #2** to watch `phone-01` act as a creator and spend its earned `2.00` credits on a new render job.
4. **Upload Custom Images or Video**: Open **Creator Studio**, upload images or an `.mp4`/`.webm` video (sliced into frames in-browser), choose a workload and PoC mode, and click **Dispatch Render Job**.
5. **Inspect Manifests, Quorum & Video Export**: Open **Verification & Quorum** to verify Ed25519 job manifests and per-frame consensus, or export completed jobs as `.mp4` via FFmpeg.
6. **Run Automated Verification**:

```bash
npm test   # Executes the 15-point MVP acceptance suite in scripts/verify_mvp.mjs
```

---

## 🏗️ Project Architecture

The project follows a modular architecture:

- **Input Layer:** Creator Studio web interface (`public/index.html`, `public/app.js`), in-browser image/video frame extractor, REST job submission (`POST /jobs`), Ed25519 signed peer registration (`POST /peers/record`), and Android node enrollment/heartbeats (`POST /nodes/register`).
- **Processing Layer:** Distributed task decomposition and lease scheduler (`src/server.ts`, `src/store.ts`), TCP/HTTP CID payload transfer (`src/stream.ts`), deterministic compute kernels (`src/workload.ts`), and Kotlin mobile execution runners (`android-worker/`).
- **Logic Layer:** Proof-of-Compute cryptographic challenge validation (`src/challenge.ts`), majority quorum tournament evaluation & reputation scoring (`src/quorum.ts`), Ed25519 manifest signing/verification (`src/identity.ts`, `src/manifest.ts`), battery (`>= 15%`) and thermal (`nominal`/`fair`) safety guards, and double-entry style internal credit accounting (`src/persistence.ts`).
- **Output Layer:** Verified frame output storage & CID retrieval (`GET /tasks/:taskId/output`), FFmpeg H.264 `.mp4` video reassembly (`GET /jobs/:jobId/video`), atomic JSON credit ledger snapshots (`GET /ledger/export`), and live telemetry tables in the Cloud Dynasty web console.

For deeper technical documentation, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/API.md`](docs/API.md), and [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

---

## 💡 Why use this project?

- **Zero mandatory cryptocurrency**: Demonstrates a practical, non-monetary credit economy where contributors and creators share the exact same compute unit.
- **Verifiable by design**: Combines cryptographic seeds, redundant replicas, spot-checks, and Ed25519 signed manifests so dishonest outputs are rejected and re-queued automatically.
- **Mobile-first safety**: Protects contributor devices with battery and thermal gating plus automatic lease reclamation when phones disconnect.
- **Full end-to-end testability**: Ships with a 15-check automated acceptance suite (`scripts/verify_mvp.mjs`), fault-injection controls, and persistent local state out of the box.

---

## ❓ Frequently Asked Questions (FAQ)

### What is this project?
The Latent Bazaar is a decentralized, credit-based mobile compute marketplace coordinator and Android worker prototype that lets smartphones execute verifiable image and video-frame AI tasks in exchange for internal compute credits.

### Is this project free?
Yes. The Latent Bazaar is completely open-source and operates using internal, non-monetary compute credits with no mandatory cryptocurrency or payment gateways.

### How can I install it?
Install Node.js 22+ and FFmpeg, clone the repository, run `npm install`, and start the coordinator with `npm run dev` on port `3000`. See the **📥 Installation** section above or [`FAQ.md`](FAQ.md) for full details.

### Can developers contribute?
Yes! Contributions across the TypeScript coordinator, verification protocol, frontend studio, documentation, and `android-worker/` Kotlin module are welcome. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a Pull Request.

### Is it suitable for beginners?
Yes. Developers can run the interactive 5-phone simulation and automated 15-check test suite locally within minutes—no physical phone farm or blockchain wallet required—while experienced engineers can inspect Ed25519 manifests, TCP framing, and Android ONNX worker code.

*(Read more in [`FAQ.md`](FAQ.md).)*

---

## 🤝 Contributing

Contributions make open-source compute infrastructure stronger for everyone. Please follow the workflow and coding standards in [`CONTRIBUTING.md`](CONTRIBUTING.md) when submitting improvements, bug fixes, or documentation updates.

---

## 🐛 Issues and Feedback

Found a bug, verification mismatch, or UI issue? Open an issue using our structured template at [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md) with reproduction steps and logs.

---

## 📄 License

This project is developed as an open-source initiative under **Cloud Dynasty** (`latent-bazaar-coordinator`, `v0.4.0`). Please refer to the repository metadata and author guidelines for usage and contribution terms.

---

## ⭐ Support

If you find **The Latent Bazaar** useful:

- Star the repository on GitHub to support open-source mobile compute research.
- Share feedback or connect with the author via [`AUTHOR/ABOUT.md`](AUTHOR/ABOUT.md).
- Run `npm test` after making changes and help expand mobile device testing!
