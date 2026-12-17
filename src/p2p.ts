export interface Peer {
  peer_id: string;
  node_id: string;
  addrs: string[];
  protocols: string[];
  last_seen: string;
  capabilities: string[];
  relay_only: boolean;
  stream_addr?: string;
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
      stream_addr: peer.stream_addr,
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

  discover(filter?: { capability?: string; protocol?: string; excludeNodeId?: string }): Peer[] {
    const cap = filter?.capability?.trim();
    const proto = filter?.protocol?.trim();
    const excludeNode = filter?.excludeNodeId?.trim();
    return Array.from(this.peers.values()).filter((p) => {
      if (excludeNode && p.node_id === excludeNode) return false;
      if (cap && !p.capabilities.includes(cap)) return false;
      if (proto && !p.protocols.includes(proto)) return false;
      return true;
    });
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
