package p2p

import (
	"sync"
	"time"
)

// Peer is a lightweight peer descriptor. In a full libp2p deployment this
// maps to a peer.ID + multiaddrs. For v0.3 we provide an in-process registry
// and HTTP-advertised endpoints so the data plane can evolve independently.
type Peer struct {
	PeerID       string    `json:"peer_id"`
	NodeID       string    `json:"node_id"`       // Latent Bazaar node id
	Addrs        []string  `json:"addrs"`         // e.g. "/ip4/10.0.0.5/tcp/4001"
	Protocols    []string  `json:"protocols"`     // e.g. "/latentbazaar/transfer/1.0.0"
	LastSeen     time.Time `json:"last_seen"`
	Capabilities []string  `json:"capabilities"`  // gpu, npu, cpu, ai-onnx
	RelayOnly    bool      `json:"relay_only"`
}

// Registry is a simple peer store. Production path: replace with libp2p
// peerstore + DHT / mDNS / Rendezvous.
type Registry struct {
	mu    sync.RWMutex
	peers map[string]*Peer // key: peer_id
}

func NewRegistry() *Registry {
	return &Registry{peers: make(map[string]*Peer)}
}

func (r *Registry) Upsert(p *Peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p.LastSeen = time.Now()
	r.peers[p.PeerID] = p
}

func (r *Registry) Get(peerID string) (*Peer, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	p, ok := r.peers[peerID]
	return p, ok
}

func (r *Registry) List() []*Peer {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]*Peer, 0, len(r.peers))
	for _, p := range r.peers {
		out = append(out, p)
	}
	return out
}

func (r *Registry) RemoveStale(maxAge time.Duration) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	cutoff := time.Now().Add(-maxAge)
	n := 0
	for id, p := range r.peers {
		if p.LastSeen.Before(cutoff) {
			delete(r.peers, id)
			n++
		}
	}
	return n
}

// TransferHint tells a worker how to fetch/push large payloads.
// v0.3: prefer direct HTTP(S) between peers when both advertised;
// fall back to coordinator relay. Future: libp2p streams.
type TransferHint struct {
	Mode     string   `json:"mode"` // "direct", "relay", "libp2p"
	URLs     []string `json:"urls,omitempty"`
	PeerID   string   `json:"peer_id,omitempty"`
	Protocol string   `json:"protocol,omitempty"`
}
