# Latent Bazaar Coordinator API (`v0.4.0`)

Base URL: `http://127.0.0.1:3000`

## Health & Worker Config

- `GET /health` — Coordinator status, supported PoC modes, workloads, and persistence state.
- `GET /worker/config` — Pairing base URL, lease seconds, and battery/thermal safety thresholds.

## Nodes & P2P Peers

- `POST /nodes/register` — Enroll or heartbeat an Android compute node (`node_id`, `device`, `battery_pct`, `thermal_state`, `peer_id`, `capabilities`, `addrs`).
- `GET /nodes` / `GET /nodes/:nodeId` — List registered nodes and current balances.
- `POST /nodes/:nodeId/offline` — Mark node offline and immediately reclaim leased tasks back to `pending`.
- `POST /peers/record` — Register an Ed25519 signed peer record.
- `GET /peers` — List registered peers and active `stream_hub_addr`.
- `GET /peers/discover?capability=&protocol=&exclude_node=` — Filter available P2P peers by capability/protocol.

## Jobs, Manifests & Video Export

- `POST /jobs` — Debit creator credits, index input frames into `StreamHub`, generate tasks, and issue an Ed25519 signed `JobManifest`.
- `GET /jobs` / `GET /jobs/:jobId` — List jobs or inspect tasks, CIDs, and manifest.
- `GET /jobs/:jobId/manifest` — Fetch Ed25519 signed job manifest.
- `POST /manifests/verify` — Cryptographically verify a `JobManifest` signature and expiration.
- `GET /jobs/:jobId/video?fps=2` — Reassemble completed primary output frames into `video/mp4` via FFmpeg.

## Task Execution & Quorum

- `POST /tasks/claim` — Claim a pending task if battery `>= 15%` and thermal is `nominal`/`fair`; returns `task` + `transfer_hint`.
- `POST /tasks/:taskId/complete` — Submit `output_base64` or `output_cid`, `output_sha256`, and `result_hash`. Re-queues on invalid hash/PoC.
- `POST /tasks/reclaim` — Expire stale task leases.
- `GET /tasks/:taskId/output` — Retrieve completed task output bytes, CID, and SHA-256.
- `GET /quorum/:jobId` — Compute majority quorum tournament consensus per frame group.

## Stream Hub & Credit Ledger

- `GET /stream/info`, `POST /stream/put`, `GET /stream/get?cid=&addr=` — Store and fetch CID-addressed blobs via local TCP stream hub or HTTP fallback.
- `GET /accounts`, `GET /accounts/:accountId` — Query creator/node credit balances.
- `GET /ledger`, `GET /ledger/export`, `POST /ledger/import` — Inspect, download, or restore persistent ledger snapshots.
- `POST /sim/run`, `POST /sim/process-job`, `POST /sim/reset` — Interactive 5-phone experiment simulation endpoints.
