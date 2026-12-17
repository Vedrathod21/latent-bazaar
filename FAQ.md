# 🧑‍🔬 Frequently Asked Questions (FAQ)

---

## General Questions

### What is The Latent Bazaar?
**The Latent Bazaar** (`v0.4.0`, Cloud Dynasty Architecture) is an open-source, decentralized, mobile-first compute marketplace coordinator and Android worker system. It connects creators who need distributed image and video-frame AI processing with smartphone nodes that contribute idle compute power in exchange for internal, non-monetary compute credits.

### Why was this project created?
Centralized cloud GPU infrastructure is expensive and concentrated, while billions of smartphones spend most of each day idle. The Latent Bazaar was created to prove a lightweight, open-source, credit-based alternative where everyday mobile devices can execute verifiable, energy-safe AI frame workloads and earn credits they can later spend on their own renders.

### Who can use this project?
- **Creators & Indie Filmmakers**: Split image batches or `.mp4`/`.webm` video frames into distributed compute tasks and export rendered `.mp4` output.
- **Mobile Contributors**: Enroll Android devices (`android-worker/`) with battery (`>= 15%`) and thermal (`nominal`/`fair`) protections to earn internal credits.
- **Developers & Researchers**: Study or extend Proof-of-Compute challenges, majority quorum tournaments, Ed25519 signed job manifests, CID stream transfer, and Kotlin/ONNX mobile execution.

---

## Installation Questions

### How do I install this project?
Run the following commands from the repository root:

```bash
git clone https://github.com/Vedrathod21/The-Latent-Bazaar.git
cd The-Latent-Bazaar
npm install
npm run lint
npm run build
npm run dev
```

Once started, open `http://127.0.0.1:3000` in your browser or run `npm test` to verify all 15 MVP acceptance checks.

### What are the requirements?
- **Node.js 22+** and **npm**
- **FFmpeg** (with `libx264`) on your system `PATH` for `.mp4` video reassembly (`GET /jobs/:jobId/video`)
- **Modern Web Browser** (for the Cloud Dynasty Creator Studio & frame extraction)
- **Android Studio + ADB** *(optional, only required to build or connect physical devices running `android-worker/`)*

---

## Technical Questions

### Which technologies are used?
- **Backend Coordinator**: Node.js 22 (ESM), TypeScript, Express v5, native `crypto` (Ed25519 & SHA-256)
- **Verification & Scheduling**: Seeded PoC challenges (`src/challenge.ts`), majority quorum tournaments (`src/quorum.ts`), 45-second lease reaper & atomic JSON ledger persistence (`src/store.ts`, `src/persistence.ts`)
- **Data Plane & Video**: TCP length-prefixed CID `StreamHub` (`src/stream.ts`), HTTP `/stream/*` fallback, and FFmpeg (`libx264`) video export
- **Frontend Console**: HTML5, CSS3 (Cloud Dynasty Celestial Sovereignty design tokens), Vanilla JavaScript (`public/index.html`, `public/app.js`)
- **Android Worker**: Kotlin + Gradle (`android-worker/`) with `ComputeForegroundService.kt`, `TinyConvRunner.kt`, `OnnxMobileRunner.kt`, and `StreamTransferClient.kt`

### Can I modify the source code?
Yes. The codebase is modular and structured cleanly across `src/` (coordinator & protocol), `public/` (web console), `android-worker/` (Kotlin mobile worker), and `scripts/` (acceptance tests). After modifying TypeScript files, run `npm run lint`, `npm run build`, and `npm test` to ensure zero regressions.

### Does it support APIs?
Yes. The coordinator exposes a complete REST/JSON API on port `3000`, including:
- Health & worker config (`GET /health`, `GET /worker/config`)
- Node & Ed25519 peer discovery (`POST /nodes/register`, `POST /peers/record`, `GET /peers/discover`)
- Job dispatch, signed manifests & FFmpeg export (`POST /jobs`, `GET /jobs/:jobId/manifest`, `POST /manifests/verify`, `GET /jobs/:jobId/video`)
- Task claiming, PoC completion & quorum (`POST /tasks/claim`, `POST /tasks/:taskId/complete`, `GET /quorum/:jobId`)
- Stream hub & ledger snapshots (`POST /stream/put`, `GET /stream/get`, `GET /ledger/export`, `POST /ledger/import`)

Full endpoint contracts are documented in [`docs/API.md`](docs/API.md).

---

## Contribution Questions

### How can I contribute?
1. Fork the repository and create a feature branch.
2. Make clean, well-tested changes following [`CONTRIBUTING.md`](CONTRIBUTING.md).
3. Run `npm run lint`, `npm run build`, and `npm test` before submitting your Pull Request.

### How can I report bugs?
Open a GitHub Issue using the template in [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md) and include clear reproduction steps, environment details, and error logs or screenshots.

### Support
- Review technical architecture in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/PROTOCOL.md`](docs/PROTOCOL.md).
- Connect with the creator via [`AUTHOR/ABOUT.md`](AUTHOR/ABOUT.md) or star the repository to support ongoing development.
