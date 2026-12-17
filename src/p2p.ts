export interface Peer {
  peer_id: string;
  node_id: string;
  addrs: string[];
  protocols: string[];
  last_seen: string;
  capabilities: string[];
  relay_only: boolean;
}

export class PeerRegistry {
  private peers = new Map<string, Peer>();

  upsert(peer: Partial<Peer> & { peer_id: string }): Peer {
    const record: Peer = {
      peer_id: peer.peer_id,
      node_id: peer.node_id ?? '',
      addrs: peer.addrs ?? [],
      protocols: peer.protocols ?? [],
      last_seen: new Date().toISOString(),
      capabilities: peer.capabilities ?? [],
      relay_only: Boolean(peer.relay_only),
    };
    this.peers.set(record.peer_id, record);
    return record;
  }

  get(peerId: string): Peer | undefined {
    return this.peers.get(peerId);
  }

  list(): Peer[] {
    return Array.from(this.peers.values());
  }

  removeStale(maxAgeMs: number): number {
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const [id, peer] of this.peers.entries()) {
      if (Date.parse(peer.last_seen) < cutoff) {
        this.peers.delete(id);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.peers.clear();
  }
}
