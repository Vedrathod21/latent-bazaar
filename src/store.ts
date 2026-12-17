import { PeerRegistry } from './p2p.js';

export const DEFAULT_LEASE_SECONDS = 90;
export const LEASE_CLEANUP_INTERVAL_MS = 15_000;
export const SPOT_CHECK_RATE = 0.25;
export const DEFAULT_REDUNDANCY = 2;

export interface NodeRecord {
  node_id: string;
  device: string;
  credits: number;
  status: string;
  last_seen: string;
  tasks_done: number;
  registered_at: string;
  battery_pct?: number;
  thermal_state?: string;
  peer_id?: string;
  capabilities?: string[];
  reputation: number;
}

export interface FrameInput {
  name: string;
  image_base64: string;
}

export interface TaskRecord {
  task_id: string;
  job_id: string;
  frame_name: string;
  image_base64?: string;
  status: string;
  assigned_to?: string;
  output_base64?: string;
  output_sha256?: string;
  result_hash?: string;
  claimed_at?: string;
  lease_expires_at?: string;
  completed_at?: string;
  credits: number;
  is_challenge: boolean;
  challenge_type?: string;
  parent_task_id?: string;
  seed?: string;
  workload?: string;
  poc_verified?: boolean;
}

export interface JobRecord {
  job_id: string;
  type: string;
  status: string;
  workload: string;
  tasks: Map<string, TaskRecord>;
  created_at: string;
  completed_at?: string;
  creator_id: string;
  total_credits: number;
  awarded_credits: number;
  poc_mode: string;
}

export interface CreditTransaction {
  tx_id: string;
  node_id: string;
  job_id: string;
  task_id: string;
  amount: number;
  type: string;
  timestamp: string;
  description: string;
}

export class Store {
  readonly nodes = new Map<string, NodeRecord>();
  readonly jobs = new Map<string, JobRecord>();
  readonly tasks = new Map<string, TaskRecord>();
  readonly transactions: CreditTransaction[] = [];
  readonly leaseSeconds = DEFAULT_LEASE_SECONDS;
  readonly peers = new PeerRegistry();

  expireLeases(): void {
    const now = Date.now();
    for (const task of this.tasks.values()) {
      if (
        task.status === 'claimed' &&
        task.lease_expires_at &&
        now > Date.parse(task.lease_expires_at)
      ) {
        const prev = task.assigned_to;
        task.status = 'pending';
        task.assigned_to = undefined;
        task.claimed_at = undefined;
        task.lease_expires_at = undefined;
        if (prev) {
          const node = this.nodes.get(prev);
          if (node) {
            node.status = 'online';
          }
        }
      }
    }
    this.peers.removeStale(5 * 60_000);
  }
}
