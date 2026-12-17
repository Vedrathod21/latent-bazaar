import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobManifest } from './manifest.js';
import { Peer } from './p2p.js';
import {
  CreditTransaction,
  NodeRecord,
  TaskRecord,
  VerificationEvent,
} from './store.js';

export function isServerlessRuntime(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

export function resolveDataDir(): string {
  if (isServerlessRuntime()) {
    return path.join(os.tmpdir(), 'latent-bazaar');
  }
  return path.resolve(process.cwd(), 'data');
}

export interface SerializedJob {
  job_id: string;
  type: string;
  status: string;
  workload: string;
  task_ids: string[];
  created_at: string;
  completed_at?: string;
  creator_id: string;
  total_credits: number;
  awarded_credits: number;
  poc_mode: string;
  manifest?: JobManifest;
}

export interface PersistedState {
  version: string;
  saved_at: string;
  nodes: NodeRecord[];
  accounts: Record<string, number>;
  jobs: SerializedJob[];
  tasks: TaskRecord[];
  transactions: CreditTransaction[];
  verification_events: VerificationEvent[];
  peers: Peer[];
}

export class StatePersistence {
  private readonly filePath: string;

  constructor(filePath?: string) {
    const resolved =
      filePath ||
      process.env.LB_STATE_PATH ||
      path.join(resolveDataDir(), 'latent_bazaar_state.json');
    this.filePath = resolved;
  }

  getPath(): string {
    return this.filePath;
  }

  load(): PersistedState | null {
    try {
      if (!fs.existsSync(this.filePath)) {
        return null;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return null;
      return JSON.parse(raw) as PersistedState;
    } catch (err) {
      console.warn('[Persistence] Failed to load state:', err);
      return null;
    }
  }

  save(state: PersistedState): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.warn('[Persistence] Failed to save state:', err);
    }
  }

  clear(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        fs.unlinkSync(this.filePath);
      }
    } catch (err) {
      console.warn('[Persistence] Failed to clear state:', err);
    }
  }
}
