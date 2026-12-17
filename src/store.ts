import { JobManifest } from './manifest.js';
import { PeerRegistry } from './p2p.js';
import { PersistedState, StatePersistence } from './persistence.js';

export const DEFAULT_LEASE_SECONDS = 90;
export const LEASE_CLEANUP_INTERVAL_MS = 15_000;
export const SPOT_CHECK_RATE = 0.25;
export const DEFAULT_REDUNDANCY = 2;
export const STARTER_CREATOR_CREDITS = 20.0;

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
  input_cid?: string;
  status: string;
  assigned_to?: string;
  output_base64?: string;
  output_cid?: string;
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
  manifest?: JobManifest;
}

export interface CreditTransaction {
  tx_id: string;
  node_id: string;
  job_id: string;
  task_id: string;
  amount: number;
  type: 'mint' | 'spend' | 'earn';
  timestamp: string;
  description: string;
}

export interface VerificationEvent {
  event_id: string;
  timestamp: string;
  task_id: string;
  job_id: string;
  node_id: string;
  outcome: 'poc_pass' | 'poc_reject' | 'challenge_match' | 'challenge_mismatch' | 'task_reassigned';
  detail: string;
}

export class Store {
  readonly nodes = new Map<string, NodeRecord>();
  readonly accounts = new Map<string, number>();
  readonly jobs = new Map<string, JobRecord>();
  readonly tasks = new Map<string, TaskRecord>();
  readonly transactions: CreditTransaction[] = [];
  readonly verificationEvents: VerificationEvent[] = [];
  readonly leaseSeconds = DEFAULT_LEASE_SECONDS;
  readonly peers = new PeerRegistry();
  private readonly persistence: StatePersistence;
  lastSavedAt: string | null = null;

  constructor(persistence = new StatePersistence()) {
    this.persistence = persistence;
    this.restore();
  }

  getPersistencePath(): string {
    return this.persistence.getPath();
  }

  exportSnapshot(): PersistedState {
    const accountsObj: Record<string, number> = {};
    for (const [k, v] of this.accounts.entries()) {
      accountsObj[k] = v;
    }
    const serializedJobs = Array.from(this.jobs.values()).map((j) => ({
      job_id: j.job_id,
      type: j.type,
      status: j.status,
      workload: j.workload,
      task_ids: Array.from(j.tasks.keys()),
      created_at: j.created_at,
      completed_at: j.completed_at,
      creator_id: j.creator_id,
      total_credits: j.total_credits,
      awarded_credits: j.awarded_credits,
      poc_mode: j.poc_mode,
      manifest: j.manifest,
    }));
    return {
      version: '0.4.0',
      saved_at: new Date().toISOString(),
      nodes: Array.from(this.nodes.values()),
      accounts: accountsObj,
      jobs: serializedJobs,
      tasks: Array.from(this.tasks.values()),
      transactions: [...this.transactions],
      verification_events: [...this.verificationEvents],
      peers: this.peers.list(),
    };
  }

  importSnapshot(snap: PersistedState): void {
    this.nodes.clear();
    this.accounts.clear();
    this.jobs.clear();
    this.tasks.clear();
    this.transactions.length = 0;
    this.verificationEvents.length = 0;
    this.peers.clear();

    for (const [k, v] of Object.entries(snap.accounts ?? {})) {
      this.accounts.set(k, v);
    }
    for (const n of snap.nodes ?? []) {
      this.nodes.set(n.node_id, n);
    }
    for (const t of snap.tasks ?? []) {
      this.tasks.set(t.task_id, t);
    }
    for (const j of snap.jobs ?? []) {
      const taskMap = new Map<string, TaskRecord>();
      for (const tid of j.task_ids ?? []) {
        const task = this.tasks.get(tid);
        if (task) taskMap.set(tid, task);
      }
      this.jobs.set(j.job_id, {
        job_id: j.job_id,
        type: j.type,
        status: j.status,
        workload: j.workload,
        tasks: taskMap,
        created_at: j.created_at,
        completed_at: j.completed_at,
        creator_id: j.creator_id,
        total_credits: j.total_credits,
        awarded_credits: j.awarded_credits,
        poc_mode: j.poc_mode,
        manifest: j.manifest,
      });
    }
    for (const tx of snap.transactions ?? []) {
      this.transactions.push(tx);
    }
    for (const ev of snap.verification_events ?? []) {
      this.verificationEvents.push(ev);
    }
    for (const peer of snap.peers ?? []) {
      this.peers.upsert(peer);
    }
    this.lastSavedAt = snap.saved_at ?? new Date().toISOString();
  }

  restore(): boolean {
    const snap = this.persistence.load();
    if (!snap) return false;
    this.importSnapshot(snap);
    return true;
  }

  persist(): void {
    const snap = this.exportSnapshot();
    this.lastSavedAt = snap.saved_at;
    this.persistence.save(snap);
  }

  resetAll(): void {
    this.nodes.clear();
    this.accounts.clear();
    this.jobs.clear();
    this.tasks.clear();
    this.transactions.length = 0;
    this.verificationEvents.length = 0;
    this.peers.clear();
    this.persistence.clear();
    this.lastSavedAt = null;
  }

  getBalance(accountId: string): number {
    return this.accounts.get(accountId) ?? 0;
  }

  ensureAccount(accountId: string, initialSeed = 0, txId?: string): number {
    if (!this.accounts.has(accountId)) {
      this.accounts.set(accountId, initialSeed);
      if (initialSeed > 0 && txId) {
        this.transactions.push({
          tx_id: txId,
          node_id: accountId,
          job_id: '-',
          task_id: '-',
          amount: initialSeed,
          type: 'mint',
          timestamp: new Date().toISOString(),
          description: `Starter creator grant for ${accountId}`,
        });
      }
      this.persist();
    }
    return this.accounts.get(accountId)!;
  }

  creditAccount(accountId: string, amount: number): number {
    const next = (this.accounts.get(accountId) ?? 0) + amount;
    this.accounts.set(accountId, next);
    const node = this.nodes.get(accountId);
    if (node) {
      node.credits = next;
    }
    this.persist();
    return next;
  }

  debitAccount(accountId: string, amount: number): boolean {
    const cur = this.accounts.get(accountId) ?? 0;
    if (cur + 1e-9 < amount) {
      return false;
    }
    const next = Math.max(0, Number((cur - amount).toFixed(6)));
    this.accounts.set(accountId, next);
    const node = this.nodes.get(accountId);
    if (node) {
      node.credits = next;
    }
    this.persist();
    return true;
  }

  reclaimNodeTasks(nodeId: string): string[] {
    const reclaimed: string[] = [];
    for (const task of this.tasks.values()) {
      if (task.status === 'claimed' && task.assigned_to === nodeId) {
        task.status = 'pending';
        task.assigned_to = undefined;
        task.claimed_at = undefined;
        task.lease_expires_at = undefined;
        reclaimed.push(task.task_id);
      }
    }
    const node = this.nodes.get(nodeId);
    if (node) {
      node.status = 'offline';
    }
    if (reclaimed.length > 0 || node) {
      this.persist();
    }
    return reclaimed;
  }

  expireLeases(forceAll = false): string[] {
    const now = Date.now();
    const reclaimed: string[] = [];
    for (const task of this.tasks.values()) {
      if (
        task.status === 'claimed' &&
        (forceAll || (task.lease_expires_at && now > Date.parse(task.lease_expires_at)))
      ) {
        const prev = task.assigned_to;
        task.status = 'pending';
        task.assigned_to = undefined;
        task.claimed_at = undefined;
        task.lease_expires_at = undefined;
        reclaimed.push(task.task_id);
        if (prev) {
          const node = this.nodes.get(prev);
          if (node && node.status === 'busy') {
            node.status = 'online';
          }
        }
      }
    }
    if (!forceAll) {
      this.peers.removeStale(5 * 60_000);
    }
    if (reclaimed.length > 0) {
      this.persist();
    }
    return reclaimed;
  }
}
