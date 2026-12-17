# Architecture — MVP v0.3

## Control plane
Go coordinator + SQLite: jobs, tasks, leases, credits, reputation, peer registry.

## Proof-of-compute
1. **Seeded**: coordinator generates seed; expected `result_hash = H(workload(image), seed)`.
2. **Redundant**: replica tasks; compare `result_hash` / output hash.
3. **Spot-check**: random extra verification tasks; reputation ±.

## Compute
- Simulator & Android FG service execute `tiny_conv` (Python/Go/Kotlin-portable algorithm).
- Future: ONNX Runtime Mobile for real diffusion / vision models.

## Data plane
- Today: HTTP registry + coordinator relay for blobs.
- Target: libp2p `/latentbazaar/transfer/1.0.0` and `/compute/1.0.0` (see protocol/P2P.md).
