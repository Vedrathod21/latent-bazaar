# Latent Bazaar P2P Data Plane — v0.3

## Current (v0.3)
- HTTP peer registry at `GET/POST /peers`
- Nodes advertise `peer_id`, multiaddr-like `addrs`, capabilities
- Large payloads still go through coordinator (base64) for MVP simplicity
- Transfer hint model prepared for direct peer fetch

## Target (libp2p)
Recommended stack:
- **Go coordinator / relay**: `github.com/libp2p/go-libp2p`
- **Android**: java-libp2p or FFI to go-libp2p mobile builds
- Protocols:
  - `/latentbazaar/transfer/1.0.0` — framed blob transfer (image/frame)
  - `/latentbazaar/compute/1.0.0` — task offer / result stream
- Discovery: mDNS (LAN MVP) + DHT / Rendezvous (WAN)
- NAT: AutoRelay + hole punching
- Identity: libp2p peer.ID bound to Latent Bazaar node_id via signed record

## Migration steps
1. Keep coordinator as control plane (jobs, credits, PoC).
2. Move blob transfer to libp2p streams; pass CIDs or peer+path in task messages.
3. Optional: bitswap or custom for frame sets.
4. Coordinator becomes lightweight scheduler + ledger + challenge oracle.

## Security
- Signed job manifests
- Peer authentication before accepting transfers
- Rate limits and reputation (already started in v0.3)
