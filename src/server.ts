import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express, { NextFunction, Request, Response } from 'express';

import { ChallengeType, generateSeed, shouldSpotCheck } from './challenge.js';
import { createSignedRecord, PeerRecord, verifyRecord } from './identity.js';
import {
  computeCid,
  createJobManifest,
  getCoordinatorPublicKey,
  JobManifest,
  ManifestFrameEntry,
  verifyJobManifest,
} from './manifest.js';
import { isServerlessRuntime } from './persistence.js';
import { defaultQuorumConfig, QuorumResult, runTournament } from './quorum.js';
import {
  DEFAULT_REDUNDANCY,
  FrameInput,
  JobRecord,
  LEASE_CLEANUP_INTERVAL_MS,
  NodeRecord,
  SPOT_CHECK_RATE,
  STARTER_CREATOR_CREDITS,
  Store,
  TaskRecord,
} from './store.js';
import {
  fetchStream,
  PROTOCOL_COMPUTE,
  PROTOCOL_TRANSFER,
  StreamHub,
} from './stream.js';
import {
  AIWorkloadType,
  combineSeededTiny,
  runGrayscalePixel,
  runSeededHash,
} from './workload.js';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const IS_SERVERLESS = isServerlessRuntime();
const IS_MAIN_MODULE =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

const store = new Store();
const streamHub = new StreamHub();

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

function paramStr(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

function runLeaseCleanup(): void {
  const reclaimed = store.expireLeases(false);
  for (const taskId of reclaimed) {
    const t = store.tasks.get(taskId);
    store.verificationEvents.push({
      event_id: `ev-${shortId()}`,
      timestamp: new Date().toISOString(),
      task_id: taskId,
      job_id: t?.job_id ?? '-',
      node_id: 'lease-cleaner',
      outcome: 'task_reassigned',
      detail: `Lease expired; task ${taskId} returned to pending queue`,
    });
    store.persist();
  }
}

function findStreamBlob(cid: string): Buffer | undefined {
  const direct = streamHub.get(cid);
  if (direct) return direct;
  for (const t of store.tasks.values()) {
    if (t.input_cid === cid && t.image_base64) {
      const buf = Buffer.from(t.image_base64, 'base64');
      streamHub.put(cid, buf);
      return buf;
    }
    if (t.output_cid === cid && t.output_base64) {
      const buf = Buffer.from(t.output_base64, 'base64');
      streamHub.put(cid, buf);
      return buf;
    }
  }
  return undefined;
}

// Seed starter creator account and hydrate streamHub on initialization
store.ensureAccount('creator-01', STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
for (const t of store.tasks.values()) {
  if (t.input_cid && t.image_base64) {
    streamHub.put(t.input_cid, Buffer.from(t.image_base64, 'base64'));
  }
  if (t.output_cid && t.output_base64) {
    streamHub.put(t.output_cid, Buffer.from(t.output_base64, 'base64'));
  }
}

if (IS_SERVERLESS || !IS_MAIN_MODULE) {
  streamHub.setAddr('serverless-memory');
} else if (process.env.LB_NO_LISTEN !== '1') {
  const leaseTimer = setInterval(runLeaseCleanup, LEASE_CLEANUP_INTERVAL_MS);
  leaseTimer.unref();
  void streamHub.listen('127.0.0.1', 0);
}

const publicDir = path.resolve(process.cwd(), 'public');
const app = express();
app.use(express.json({ limit: '16mb' }));
app.use(express.static(publicDir));

let lastCleanupAt = Date.now();
app.use((_req: Request, _res: Response, next: NextFunction) => {
  const now = Date.now();
  if (now - lastCleanupAt >= LEASE_CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    runLeaseCleanup();
  }
  next();
});

app.get('/', (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

interface HandlerResult {
  status: number;
  body: Record<string, unknown>;
}

function registerNodeInternal(body: Record<string, unknown>): HandlerResult {
  const nodeId = typeof body.node_id === 'string' ? body.node_id : '';
  if (!nodeId) {
    return { status: 400, body: { error: 'node_id required' } };
  }
  const device = typeof body.device === 'string' && body.device ? body.device : 'Android';
  const thermalState =
    typeof body.thermal_state === 'string' && body.thermal_state ? body.thermal_state : 'nominal';
  const batteryPct: number | undefined =
    typeof body.battery_pct === 'number' ? body.battery_pct : undefined;
  const peerId = typeof body.peer_id === 'string' ? body.peer_id : '';
  const capabilities: string[] = Array.isArray(body.capabilities)
    ? (body.capabilities as string[])
    : [];
  const addrs: string[] = Array.isArray(body.addrs) ? (body.addrs as string[]) : [];
  const now = new Date().toISOString();

  let node = store.nodes.get(nodeId);
  if (node) {
    node.status = 'online';
    node.last_seen = now;
    if (batteryPct !== undefined) node.battery_pct = batteryPct;
    node.thermal_state = thermalState;
    if (peerId) node.peer_id = peerId;
    if (capabilities.length > 0) node.capabilities = capabilities;
    node.credits = store.getBalance(nodeId);
  } else {
    store.ensureAccount(nodeId, 0);
    node = {
      node_id: nodeId,
      device,
      credits: store.getBalance(nodeId),
      status: 'online',
      last_seen: now,
      tasks_done: 0,
      registered_at: now,
      battery_pct: batteryPct,
      thermal_state: thermalState,
      peer_id: peerId || undefined,
      capabilities: capabilities.length > 0 ? capabilities : undefined,
      reputation: 1.0,
    };
    store.nodes.set(nodeId, node);
  }

  if (peerId) {
    store.peers.upsert({
      peer_id: peerId,
      node_id: nodeId,
      addrs,
      protocols: [PROTOCOL_TRANSFER, PROTOCOL_COMPUTE],
      capabilities,
    });
  }

  store.persist();
  return { status: 200, body: { message: 'node registered', node } };
}

function registerPeerRecordInternal(rec: PeerRecord): HandlerResult {
  try {
    verifyRecord(rec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'verification failed';
    return { status: 401, body: { error: `invalid peer record: ${msg}` } };
  }
  store.peers.upsert({
    peer_id: rec.peer_id,
    node_id: rec.node_id,
    addrs: rec.addrs,
    protocols: [PROTOCOL_TRANSFER, PROTOCOL_COMPUTE],
    capabilities: rec.capabilities,
  });
  store.persist();
  return {
    status: 200,
    body: {
      message: 'signed peer record accepted',
      peer_id: rec.peer_id,
      node_id: rec.node_id,
      seq: rec.seq,
    },
  };
}

function reclaimNodeTasksInternal(nodeId: string): HandlerResult {
  const node = store.nodes.get(nodeId);
  if (!node) {
    return { status: 404, body: { error: 'node not found' } };
  }
  const reclaimed = store.reclaimNodeTasks(nodeId);
  for (const taskId of reclaimed) {
    const t = store.tasks.get(taskId);
    store.verificationEvents.push({
      event_id: `ev-${shortId()}`,
      timestamp: new Date().toISOString(),
      task_id: taskId,
      job_id: t?.job_id ?? '-',
      node_id: nodeId,
      outcome: 'task_reassigned',
      detail: `Node ${nodeId} went offline; reassigned ${taskId} back to pending`,
    });
  }
  store.persist();
  return {
    status: 200,
    body: { message: 'node marked offline', node_id: nodeId, reclaimed_tasks: reclaimed },
  };
}

function createJobInternal(body: Record<string, unknown>): HandlerResult {
  const frames: FrameInput[] = Array.isArray(body.frames) ? (body.frames as FrameInput[]) : [];
  if (frames.length === 0) {
    return { status: 400, body: { error: 'at least one frame required' } };
  }
  const type = typeof body.type === 'string' && body.type ? body.type : 'image';
  const credits: number =
    typeof body.credits === 'number' && body.credits > 0 ? body.credits : frames.length * 2.0;
  const creatorId =
    typeof body.creator_id === 'string' && body.creator_id ? body.creator_id : 'creator-01';
  const workload =
    typeof body.workload === 'string' && body.workload ? body.workload : AIWorkloadType.TinyConv;
  const pocMode =
    typeof body.poc_mode === 'string' && body.poc_mode ? body.poc_mode : 'hybrid';

  if (!store.nodes.has(creatorId)) {
    store.ensureAccount(creatorId, STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
  }
  const balanceBefore = store.getBalance(creatorId);
  if (!store.debitAccount(creatorId, credits)) {
    return {
      status: 402,
      body: {
        error: `insufficient credits for ${creatorId}: need ${credits}, have ${balanceBefore.toFixed(2)}`,
        creator_id: creatorId,
        required: credits,
        available: balanceBefore,
      },
    };
  }

  const jobId = `job-${shortId()}`;
  const nowIso = new Date().toISOString();
  store.transactions.push({
    tx_id: `tx-${shortId()}`,
    node_id: creatorId,
    job_id: jobId,
    task_id: '-',
    amount: -credits,
    type: 'spend',
    timestamp: nowIso,
    description: `Submitted ${jobId} (${frames.length} frames, ${workload}, ${pocMode})`,
  });

  const job: JobRecord = {
    job_id: jobId,
    type,
    status: 'running',
    workload,
    tasks: new Map<string, TaskRecord>(),
    created_at: nowIso,
    creator_id: creatorId,
    total_credits: credits,
    awarded_credits: 0,
    poc_mode: pocMode,
  };
  const creditsPer = credits / frames.length;
  const manifestFrames: ManifestFrameEntry[] = [];

  frames.forEach((frame, idx) => {
    const rawFrame = Buffer.from(frame.image_base64 || '', 'base64');
    const inputCid = computeCid(rawFrame);
    streamHub.put(inputCid, rawFrame);
    manifestFrames.push({
      name: frame.name,
      cid: inputCid,
      sha256: sha256Hex(rawFrame),
      size: rawFrame.length,
    });

    const taskId = `${jobId}-task-${String(idx + 1).padStart(4, '0')}`;
    const seed = generateSeed();
    const task: TaskRecord = {
      task_id: taskId,
      job_id: jobId,
      frame_name: frame.name,
      image_base64: frame.image_base64,
      input_cid: inputCid,
      status: 'pending',
      credits: creditsPer,
      is_challenge: false,
      workload,
      seed,
    };
    if (pocMode === 'seeded' || pocMode === 'hybrid') {
      task.challenge_type = ChallengeType.Seeded;
    }
    job.tasks.set(taskId, task);
    store.tasks.set(taskId, task);

    if (pocMode === 'redundant' || pocMode === 'hybrid') {
      for (let r = 1; r < DEFAULT_REDUNDANCY; r++) {
        const rid = `${taskId}-r${r}`;
        const replica: TaskRecord = {
          task_id: rid,
          job_id: jobId,
          frame_name: `${frame.name} [R${r}]`,
          image_base64: frame.image_base64,
          input_cid: inputCid,
          status: 'pending',
          credits: 0,
          is_challenge: true,
          challenge_type: ChallengeType.Redundant,
          parent_task_id: taskId,
          workload,
          seed,
        };
        job.tasks.set(rid, replica);
        store.tasks.set(rid, replica);
      }
    }

    if (shouldSpotCheck(SPOT_CHECK_RATE)) {
      const sid = `${taskId}-spot`;
      const spot: TaskRecord = {
        task_id: sid,
        job_id: jobId,
        frame_name: `${frame.name} [spot]`,
        image_base64: frame.image_base64,
        input_cid: inputCid,
        status: 'pending',
        credits: 0,
        is_challenge: true,
        challenge_type: ChallengeType.SpotCheck,
        parent_task_id: taskId,
        workload,
        seed,
      };
      job.tasks.set(sid, spot);
      store.tasks.set(sid, spot);
    }
  });

  job.manifest = createJobManifest({
    job_id: jobId,
    creator_id: creatorId,
    type,
    workload,
    poc_mode: pocMode,
    total_credits: credits,
    frames: manifestFrames,
  });

  store.jobs.set(jobId, job);
  store.persist();
  return {
    status: 201,
    body: {
      message: 'job created',
      job_id: jobId,
      creator_id: creatorId,
      creator_balance: store.getBalance(creatorId),
      tasks: job.tasks.size,
      credits,
      workload,
      poc_mode: pocMode,
      manifest_id: job.manifest.manifest_id,
      manifest: job.manifest,
    },
  };
}

function getJobDetailInternal(jobId: string): HandlerResult {
  const job = store.jobs.get(jobId);
  if (!job) {
    return { status: 404, body: { error: 'job not found' } };
  }
  const safeTasks: Record<string, unknown> = {};
  for (const [id, t] of job.tasks.entries()) {
    safeTasks[id] = {
      task_id: t.task_id,
      frame_name: t.frame_name,
      input_cid: t.input_cid,
      output_cid: t.output_cid,
      status: t.status,
      assigned_to: t.assigned_to,
      output_sha256: t.output_sha256,
      result_hash: t.result_hash,
      credits: t.credits,
      is_challenge: t.is_challenge,
      challenge_type: t.challenge_type,
      parent_task_id: t.parent_task_id,
      poc_verified: t.poc_verified,
      workload: t.workload,
      lease_expires_at: t.lease_expires_at,
      completed_at: t.completed_at,
    };
  }
  return {
    status: 200,
    body: {
      job_id: job.job_id,
      creator_id: job.creator_id,
      type: job.type,
      status: job.status,
      workload: job.workload,
      poc_mode: job.poc_mode,
      created_at: job.created_at,
      completed_at: job.completed_at,
      total_credits: job.total_credits,
      awarded_credits: job.awarded_credits,
      task_count: job.tasks.size,
      manifest: job.manifest ?? null,
      tasks: safeTasks,
    },
  };
}

function computeQuorumInternal(jobId: string): HandlerResult {
  if (!jobId) {
    return { status: 400, body: { error: 'job_id required' } };
  }
  const job = store.jobs.get(jobId);
  if (!job) {
    return { status: 404, body: { error: 'job not found' } };
  }

  const groups = new Map<string, QuorumResult[]>();
  for (const t of job.tasks.values()) {
    if (t.status !== 'completed') continue;
    const key = t.parent_task_id || t.task_id;
    const hash = t.result_hash || t.output_sha256 || '';
    const list = groups.get(key) ?? [];
    list.push({
      task_id: t.task_id,
      node_id: t.assigned_to || '',
      hash,
      is_primary: !t.is_challenge,
    });
    groups.set(key, list);
  }

  const cfg = defaultQuorumConfig();
  const tournament = runTournament(groups, cfg);
  const outRounds = tournament.rounds.map((rd) => ({
    group_id: rd.group_id,
    decision: rd.decision,
  }));

  return {
    status: 200,
    body: {
      job_id: jobId,
      avg_score: tournament.avg_score,
      all_clear_majority: tournament.all_clear,
      rounds: outRounds,
      config: cfg,
    },
  };
}

function claimTaskInternal(body: Record<string, unknown>): HandlerResult {
  const nodeId = typeof body.node_id === 'string' ? body.node_id : '';
  if (!nodeId) {
    return { status: 400, body: { error: 'node_id required' } };
  }
  const node = store.nodes.get(nodeId);
  if (!node) {
    return { status: 404, body: { error: 'node not registered' } };
  }

  if (typeof body.battery_pct === 'number') {
    node.battery_pct = body.battery_pct;
    if (body.battery_pct < 15) {
      return { status: 200, body: { message: 'battery too low', task: null, reason: 'battery_low' } };
    }
  }
  if (typeof body.thermal_state === 'string' && body.thermal_state !== '') {
    node.thermal_state = body.thermal_state;
    if (body.thermal_state === 'critical' || body.thermal_state === 'serious') {
      return {
        status: 200,
        body: {
          message: 'thermal unsafe',
          task: null,
          reason: `thermal_${body.thermal_state}`,
        },
      };
    }
  }

  node.last_seen = new Date().toISOString();
  node.status = 'busy';

  const pick = (wantChallenge: boolean): TaskRecord | null => {
    for (const task of store.tasks.values()) {
      if (task.status !== 'pending') continue;
      if (task.is_challenge !== wantChallenge) continue;
      if (wantChallenge && task.parent_task_id) {
        const parent = store.tasks.get(task.parent_task_id);
        if (parent && parent.assigned_to === nodeId) {
          continue;
        }
      }
      const now = Date.now();
      const exp = new Date(now + store.leaseSeconds * 1000).toISOString();
      task.status = 'claimed';
      task.assigned_to = nodeId;
      task.claimed_at = new Date(now).toISOString();
      task.lease_expires_at = exp;
      return { ...task };
    }
    return null;
  };

  const claimed = pick(false) ?? pick(true);
  if (!claimed) {
    node.status = 'online';
    store.persist();
    return { status: 200, body: { message: 'no pending tasks', task: null } };
  }

  const parentJob = store.jobs.get(claimed.job_id);
  const peerCandidates = store.peers
    .discover({ capability: claimed.workload, excludeNodeId: nodeId })
    .map((p) => ({ peer_id: p.peer_id, addrs: p.addrs, stream_addr: p.stream_addr }));

  store.persist();
  return {
    status: 200,
    body: {
      message: 'task claimed',
      task: claimed,
      manifest_id: parentJob?.manifest?.manifest_id ?? null,
      transfer_hint: {
        mode: peerCandidates.some((p) => p.stream_addr) ? 'p2p_stream' : 'stream',
        cid: claimed.input_cid ?? null,
        addr: streamHub.addr(),
        protocol: PROTOCOL_TRANSFER,
        http_fallback: claimed.input_cid ? `/stream/get?cid=${encodeURIComponent(claimed.input_cid)}` : null,
        peers: peerCandidates,
      },
    },
  };
}

function completeTaskInternal(taskId: string, body: Record<string, unknown>): HandlerResult {
  const nodeId = typeof body.node_id === 'string' ? body.node_id : '';
  let outputBase64 = typeof body.output_base64 === 'string' ? body.output_base64 : '';
  let outputCid = typeof body.output_cid === 'string' ? body.output_cid : '';
  const outputSha256 = typeof body.output_sha256 === 'string' ? body.output_sha256 : '';
  const resultHash = typeof body.result_hash === 'string' ? body.result_hash : '';

  if (!nodeId || !outputSha256 || (!outputBase64 && !outputCid)) {
    return {
      status: 400,
      body: { error: 'node_id, output_sha256, and output_base64 or output_cid required' },
    };
  }

  const task = store.tasks.get(taskId);
  if (!task) {
    return { status: 404, body: { error: 'task not found' } };
  }
  if (task.status !== 'claimed') {
    return { status: 409, body: { error: 'task not claimed (lease expired?)' } };
  }
  if (task.assigned_to !== nodeId) {
    return { status: 403, body: { error: 'not assigned to this node' } };
  }
  if (task.lease_expires_at && Date.now() > Date.parse(task.lease_expires_at)) {
    return { status: 409, body: { error: 'lease expired' } };
  }

  let outBytes: Buffer;
  if (!outputBase64 && outputCid) {
    const streamed = findStreamBlob(outputCid);
    if (!streamed) {
      return { status: 404, body: { error: `output_cid ${outputCid} not found in stream hub` } };
    }
    outBytes = streamed;
    outputBase64 = streamed.toString('base64');
  } else {
    outBytes = Buffer.from(outputBase64, 'base64');
    if (!outputCid) {
      outputCid = computeCid(outBytes);
    }
    streamHub.put(outputCid, outBytes);
  }
  if (sha256Hex(outBytes) !== outputSha256) {
    return { status: 400, body: { error: 'output hash mismatch' } };
  }

  const node = store.nodes.get(nodeId)!;
  const nowIso = new Date().toISOString();
  let pocOK = true;
  if (task.seed && resultHash && task.image_base64) {
    const imgBytes = Buffer.from(task.image_base64, 'base64');
    const seedBytes = Buffer.from(task.seed, 'hex');
    let expected: string;
    if (task.workload === AIWorkloadType.SeededHash) {
      expected = runSeededHash(imgBytes, seedBytes);
    } else if (task.workload === AIWorkloadType.GrayscalePixel) {
      expected = runSeededHash(runGrayscalePixel(imgBytes), seedBytes);
    } else {
      expected = combineSeededTiny(imgBytes, seedBytes);
    }
    if (expected !== resultHash) {
      pocOK = false;
      node.reputation = Math.max(0, Number((node.reputation - 0.2).toFixed(2)));
      node.status = 'online';
      task.status = 'pending';
      task.assigned_to = undefined;
      task.claimed_at = undefined;
      task.lease_expires_at = undefined;
      store.verificationEvents.push({
        event_id: `ev-${shortId()}`,
        timestamp: nowIso,
        task_id: taskId,
        job_id: task.job_id,
        node_id: nodeId,
        outcome: 'poc_reject',
        detail: `Rejected invalid result_hash from ${nodeId}; reputation penalized to ${node.reputation.toFixed(2)} and task re-queued`,
      });
      store.persist();
      return {
        status: 400,
        body: {
          error: 'proof-of-compute result_hash mismatch — seeded workload verification failed',
          reputation: node.reputation,
          requeued: true,
        },
      };
    }
  }

  task.status = 'completed';
  task.output_base64 = outputBase64;
  task.output_cid = outputCid;
  task.output_sha256 = outputSha256;
  task.result_hash = resultHash;
  task.completed_at = nowIso;
  task.lease_expires_at = undefined;
  task.poc_verified = pocOK;

  if (typeof body.battery_pct === 'number') node.battery_pct = body.battery_pct;
  if (typeof body.thermal_state === 'string' && body.thermal_state !== '') {
    node.thermal_state = body.thermal_state;
  }
  node.status = 'online';
  node.last_seen = nowIso;

  let earned = 0;
  const job = store.jobs.get(task.job_id)!;

  if (!task.is_challenge) {
    store.creditAccount(nodeId, task.credits);
    node.tasks_done += 1;
    earned = task.credits;
    store.transactions.push({
      tx_id: `tx-${shortId()}`,
      node_id: nodeId,
      job_id: task.job_id,
      task_id: taskId,
      amount: task.credits,
      type: 'earn',
      timestamp: nowIso,
      description: `Completed ${taskId} (PoC verified)`,
    });
    job.awarded_credits += task.credits;
    store.verificationEvents.push({
      event_id: `ev-${shortId()}`,
      timestamp: nowIso,
      task_id: taskId,
      job_id: task.job_id,
      node_id: nodeId,
      outcome: 'poc_pass',
      detail: `${nodeId} passed seeded ${task.workload} PoC; awarded +${task.credits} credits`,
    });
  } else if (task.parent_task_id) {
    const parent = store.tasks.get(task.parent_task_id);
    if (parent && parent.status === 'completed') {
      let match = Boolean(parent.result_hash && parent.result_hash === task.result_hash);
      if (!match && parent.output_sha256) {
        match = parent.output_sha256 === task.output_sha256;
      }
      task.poc_verified = match;
      if (match) {
        node.reputation = Number((node.reputation + 0.05).toFixed(2));
        store.verificationEvents.push({
          event_id: `ev-${shortId()}`,
          timestamp: nowIso,
          task_id: taskId,
          job_id: task.job_id,
          node_id: nodeId,
          outcome: 'challenge_match',
          detail: `${nodeId} challenge replica matched ${task.parent_task_id} (+0.05 rep)`,
        });
      } else {
        node.reputation = Math.max(0, Number((node.reputation - 0.15).toFixed(2)));
        store.verificationEvents.push({
          event_id: `ev-${shortId()}`,
          timestamp: nowIso,
          task_id: taskId,
          job_id: task.job_id,
          node_id: nodeId,
          outcome: 'challenge_mismatch',
          detail: `${nodeId} challenge replica mismatched ${task.parent_task_id} (-0.15 rep)`,
        });
      }
    }
  }

  let allDone = true;
  for (const t of job.tasks.values()) {
    if (!t.is_challenge && t.status !== 'completed') {
      allDone = false;
      break;
    }
  }
  if (allDone) {
    job.status = 'completed';
    job.completed_at = nowIso;
  }

  store.persist();
  return {
    status: 200,
    body: {
      message: 'task completed',
      task_id: taskId,
      output_cid: task.output_cid ?? null,
      credits_earned: earned,
      node_balance: store.getBalance(nodeId),
      job_status: job.status,
      poc_verified: pocOK,
      is_challenge: task.is_challenge,
      reputation: node.reputation,
    },
  };
}

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'Latent Bazaar Coordinator',
    version: '0.4.0',
    brand: 'Cloud Dynasty',
    runtime: IS_SERVERLESS ? 'vercel_serverless' : 'node_server',
    features: [
      'in_memory_ledger',
      'creator_credit_spend',
      'task_leases',
      'battery_thermal',
      'stronger_poc',
      'seeded_challenges',
      'redundant_execution',
      'spot_checks',
      'p2p_registry',
      'tiny_conv_workload',
      'ai_workloads',
      'signed_peer_records',
      'signed_job_manifests',
      'peer_discovery',
      'stream_transfer',
      'majority_quorum',
      'challenge_tournaments',
      'fault_reassignment',
    ],
    lease_seconds: store.leaseSeconds,
    poc_modes: ['seeded', 'redundant', 'hybrid'],
    workloads: ['seeded_hash', 'tiny_conv', 'grayscale_pixel', 'onnx_mobile'],
    persistence: {
      mode: IS_SERVERLESS ? 'ephemeral_tmp_json' : 'atomic_json_file',
      saved_at: store.lastSavedAt,
    },
    manifest_public_key: getCoordinatorPublicKey(),
    timestamp: new Date().toISOString(),
  });
});

app.post('/nodes/register', (req: Request, res: Response) => {
  const result = registerNodeInternal((req.body ?? {}) as Record<string, unknown>);
  res.status(result.status).json(result.body);
});

app.get('/nodes', (_req: Request, res: Response) => {
  const nodes = Array.from(store.nodes.values()).map((n) => ({
    ...n,
    credits: store.getBalance(n.node_id),
  }));
  res.json({ count: nodes.length, nodes });
});

app.get('/nodes/:nodeId', (req: Request, res: Response) => {
  const node = store.nodes.get(paramStr(req.params.nodeId));
  if (!node) {
    res.status(404).json({ error: 'node not found' });
    return;
  }
  res.json({ ...node, credits: store.getBalance(node.node_id) });
});

app.post('/nodes/:nodeId/offline', (req: Request, res: Response) => {
  const result = reclaimNodeTasksInternal(paramStr(req.params.nodeId));
  res.status(result.status).json(result.body);
});

app.get('/accounts', (_req: Request, res: Response) => {
  store.ensureAccount('creator-01', STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
  const accounts = Array.from(store.accounts.entries()).map(([id, balance]) => ({
    account_id: id,
    balance: Number(balance.toFixed(4)),
    is_node: store.nodes.has(id),
  }));
  res.json({ count: accounts.length, accounts });
});

app.get('/accounts/:accountId', (req: Request, res: Response) => {
  const id = paramStr(req.params.accountId);
  const balance = store.getBalance(id);
  res.json({ account_id: id, balance: Number(balance.toFixed(4)), is_node: store.nodes.has(id) });
});

app.post('/jobs', (req: Request, res: Response) => {
  const result = createJobInternal((req.body ?? {}) as Record<string, unknown>);
  res.status(result.status).json(result.body);
});

app.get('/jobs', (_req: Request, res: Response) => {
  const jobs = Array.from(store.jobs.values()).map((j) => ({
    job_id: j.job_id,
    creator_id: j.creator_id,
    type: j.type,
    status: j.status,
    workload: j.workload,
    poc_mode: j.poc_mode,
    task_count: j.tasks.size,
    total_credits: j.total_credits,
    awarded_credits: j.awarded_credits,
    created_at: j.created_at,
    completed_at: j.completed_at,
  }));
  res.json({ count: jobs.length, jobs });
});

app.get('/jobs/:jobId', (req: Request, res: Response) => {
  const result = getJobDetailInternal(paramStr(req.params.jobId));
  res.status(result.status).json(result.body);
});

app.get('/jobs/:jobId/manifest', (req: Request, res: Response) => {
  const job = store.jobs.get(paramStr(req.params.jobId));
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
  }
  if (!job.manifest) {
    res.status(404).json({ error: 'manifest not available for job' });
    return;
  }
  res.json(job.manifest);
});

app.get('/jobs/:jobId/video', async (req: Request, res: Response) => {
  const job = store.jobs.get(paramStr(req.params.jobId));
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
  }
  const primary = Array.from(job.tasks.values())
    .filter((t) => !t.is_challenge)
    .sort((a, b) => a.task_id.localeCompare(b.task_id));

  const buffers: Buffer[] = [];
  for (const t of primary) {
    if (t.output_base64) {
      buffers.push(Buffer.from(t.output_base64, 'base64'));
    } else if (t.output_cid) {
      const blob = findStreamBlob(t.output_cid);
      if (blob) buffers.push(blob);
    }
  }
  if (buffers.length === 0) {
    res.status(409).json({ error: 'no completed frame outputs available for video assembly' });
    return;
  }

  const ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg';
  const fps = Math.min(30, Math.max(1, Number(req.query.fps) || 2));
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lb-video-'));
  try {
    const outPath = path.join(tmpDir, 'output.mp4');
    const isPng =
      buffers[0].length >= 4 &&
      buffers[0][0] === 0x89 &&
      buffers[0][1] === 0x50 &&
      buffers[0][2] === 0x4e &&
      buffers[0][3] === 0x47;
    const isJpg = buffers[0].length >= 2 && buffers[0][0] === 0xff && buffers[0][1] === 0xd8;

    if (isPng || isJpg) {
      const ext = isPng ? 'png' : 'jpg';
      for (let i = 0; i < buffers.length; i++) {
        await fs.writeFile(
          path.join(tmpDir, `frame-${String(i + 1).padStart(4, '0')}.${ext}`),
          buffers[i],
        );
      }
      await execFileAsync(ffmpegBin, [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        path.join(tmpDir, `frame-%04d.${ext}`),
        '-vf',
        'scale=max(128\\,trunc(iw/2)*2):max(128\\,trunc(ih/2)*2):flags=neighbor',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        outPath,
      ]);
    } else {
      const side = Math.max(2, Math.floor(Math.sqrt(buffers[0].length / 3)));
      const frameBytes = side * side * 3;
      const rawPath = path.join(tmpDir, 'frames.rgb');
      const normalized = buffers.map((b) => {
        const out = Buffer.alloc(frameBytes);
        b.copy(out, 0, 0, Math.min(b.length, frameBytes));
        return out;
      });
      await fs.writeFile(rawPath, Buffer.concat(normalized));
      await execFileAsync(ffmpegBin, [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        `${side}x${side}`,
        '-framerate',
        String(fps),
        '-i',
        rawPath,
        '-vf',
        'scale=128:128:flags=neighbor',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        outPath,
      ]);
    }

    const mp4 = await fs.readFile(outPath);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="${job.job_id}.mp4"`);
    res.send(mp4);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      res.status(503).json({
        error: 'FFmpeg binary is not installed in this runtime; inspect individual PNG frames or run locally with ffmpeg installed.',
      });
    } else {
      res.status(500).json({ error: err instanceof Error ? err.message : 'ffmpeg assembly failed' });
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.post('/manifests/verify', (req: Request, res: Response) => {
  const manifest = req.body as JobManifest;
  try {
    verifyJobManifest(manifest);
    res.json({
      valid: true,
      manifest_id: manifest.manifest_id,
      job_id: manifest.job_id,
      creator_id: manifest.creator_id,
      frame_count: manifest.frames?.length ?? 0,
    });
  } catch (err) {
    res.status(400).json({
      valid: false,
      error: err instanceof Error ? err.message : 'manifest verification failed',
    });
  }
});

function handleQuorum(req: Request, res: Response): void {
  const result = computeQuorumInternal(paramStr(req.params.jobId));
  res.status(result.status).json(result.body);
}

app.get('/jobs/:jobId/quorum', handleQuorum);
app.get('/quorum/:jobId', handleQuorum);

app.post('/tasks/claim', (req: Request, res: Response) => {
  const result = claimTaskInternal((req.body ?? {}) as Record<string, unknown>);
  res.status(result.status).json(result.body);
});

app.post('/tasks/reclaim', (req: Request, res: Response) => {
  const forceAll = Boolean(req.body?.force);
  const reclaimed = store.expireLeases(forceAll);
  for (const taskId of reclaimed) {
    const t = store.tasks.get(taskId);
    store.verificationEvents.push({
      event_id: `ev-${shortId()}`,
      timestamp: new Date().toISOString(),
      task_id: taskId,
      job_id: t?.job_id ?? '-',
      node_id: 'scheduler',
      outcome: 'task_reassigned',
      detail: `Reclaimed ${taskId} into pending pool`,
    });
  }
  store.persist();
  res.json({ reclaimed_count: reclaimed.length, reclaimed_tasks: reclaimed });
});

app.post('/tasks/:taskId/complete', (req: Request, res: Response) => {
  const result = completeTaskInternal(
    paramStr(req.params.taskId),
    (req.body ?? {}) as Record<string, unknown>,
  );
  res.status(result.status).json(result.body);
});

app.get('/tasks/:taskId/output', (req: Request, res: Response) => {
  const task = store.tasks.get(paramStr(req.params.taskId));
  if (!task) {
    res.status(404).json({ error: 'task not found' });
    return;
  }
  res.json({
    task_id: task.task_id,
    job_id: task.job_id,
    frame_name: task.frame_name,
    status: task.status,
    assigned_to: task.assigned_to,
    workload: task.workload,
    output_cid: task.output_cid ?? null,
    output_base64: task.output_base64 ?? null,
    output_sha256: task.output_sha256 ?? null,
    result_hash: task.result_hash ?? null,
    poc_verified: task.poc_verified ?? null,
  });
});

app.get('/ledger', (_req: Request, res: Response) => {
  res.json({
    transactions: store.transactions,
    count: store.transactions.length,
    persistent: !IS_SERVERLESS,
    storage_mode: IS_SERVERLESS ? 'ephemeral_tmp_json' : 'atomic_json_file',
    saved_at: store.lastSavedAt,
  });
});

app.get('/ledger/export', (_req: Request, res: Response) => {
  res.setHeader('Content-Disposition', 'attachment; filename="latent-bazaar-snapshot.json"');
  res.json(store.exportSnapshot());
});

app.post('/ledger/import', (req: Request, res: Response) => {
  const snap = req.body;
  if (!snap || typeof snap !== 'object' || !Array.isArray(snap.transactions)) {
    res.status(400).json({ error: 'invalid snapshot payload' });
    return;
  }
  store.importSnapshot(snap);
  store.persist();
  res.json({
    message: 'snapshot imported',
    nodes: store.nodes.size,
    jobs: store.jobs.size,
    transactions: store.transactions.length,
  });
});

app.get('/worker/config', (req: Request, res: Response) => {
  const rawProto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const proto = String(Array.isArray(rawProto) ? rawProto[0] : rawProto).split(',')[0].trim();
  const rawHost = req.headers['x-forwarded-host'] || req.get('host') || `127.0.0.1:${PORT}`;
  const host = String(Array.isArray(rawHost) ? rawHost[0] : rawHost).split(',')[0].trim();
  res.json({
    service: 'Latent Bazaar Coordinator',
    version: '0.4.0',
    coordinator_url: `${proto}://${host}`,
    lease_seconds: store.leaseSeconds,
    safety_thresholds: {
      min_battery_pct: 15,
      blocked_thermal_states: ['serious', 'critical'],
    },
    supported_workloads: ['tiny_conv', 'seeded_hash', 'grayscale_pixel', 'onnx_mobile'],
    android_project_dir: 'android-worker/',
    manifest_public_key: getCoordinatorPublicKey(),
    endpoints: {
      register: '/nodes/register',
      signed_peer: '/peers/record',
      claim: '/tasks/claim',
      complete: '/tasks/:taskId/complete',
    },
  });
});

app.get('/verification', (_req: Request, res: Response) => {
  const counts = {
    poc_pass: 0,
    poc_reject: 0,
    challenge_match: 0,
    challenge_mismatch: 0,
    task_reassigned: 0,
  };
  for (const ev of store.verificationEvents) {
    counts[ev.outcome] += 1;
  }
  res.json({
    counts,
    count: store.verificationEvents.length,
    events: store.verificationEvents.slice().reverse(),
  });
});

app.get('/peers', (_req: Request, res: Response) => {
  const peers = store.peers.list();
  res.json({
    peers,
    count: peers.length,
    stream_hub_addr: streamHub.addr(),
    note: 'v0.4 registry + capability-filtered discovery; production WAN path adds libp2p Kademlia DHT',
  });
});

app.get('/peers/discover', (req: Request, res: Response) => {
  const capability = typeof req.query.capability === 'string' ? req.query.capability : undefined;
  const protocol = typeof req.query.protocol === 'string' ? req.query.protocol : undefined;
  const excludeNodeId =
    typeof req.query.exclude_node === 'string' ? req.query.exclude_node : undefined;
  const matches = store.peers.discover({ capability, protocol, excludeNodeId });
  res.json({
    count: matches.length,
    peers: matches,
    stream_hub_addr: streamHub.addr(),
    protocols: [PROTOCOL_TRANSFER, PROTOCOL_COMPUTE],
  });
});

app.post('/peers', (req: Request, res: Response) => {
  const body = req.body ?? {};
  if (!body.peer_id) {
    res.status(400).json({ error: 'peer_id required' });
    return;
  }
  const peer = store.peers.upsert(body);
  store.persist();
  res.json({ message: 'peer upserted', peer });
});

app.post('/peers/record', (req: Request, res: Response) => {
  const result = registerPeerRecordInternal(req.body as PeerRecord);
  res.status(result.status).json(result.body);
});

app.get('/stream/info', (_req: Request, res: Response) => {
  res.json({
    protocol: PROTOCOL_TRANSFER,
    addr: streamHub.addr(),
    mode: IS_SERVERLESS ? 'serverless_memory' : 'tcp_stream',
    note: 'Length-prefixed frames; production transport = libp2p NewStream',
  });
});

app.post('/stream/put', (req: Request, res: Response) => {
  const body = req.body ?? {};
  const cid: string = body.cid ?? '';
  const dataB64: string = body.data_base64 ?? '';
  if (!cid || !dataB64) {
    res.status(400).json({ error: 'cid and data_base64 required' });
    return;
  }
  const raw = Buffer.from(dataB64, 'base64');
  streamHub.put(cid, raw);
  res.json({
    message: 'stored',
    cid,
    size: raw.length,
    fetch_hint: {
      mode: 'stream',
      addr: streamHub.addr(),
      protocol: PROTOCOL_TRANSFER,
    },
  });
});

app.get('/stream/get', async (req: Request, res: Response) => {
  const cid = typeof req.query.cid === 'string' ? req.query.cid : '';
  if (!cid) {
    res.status(400).json({ error: 'cid query required' });
    return;
  }
  const remote = typeof req.query.addr === 'string' ? req.query.addr : '';
  const canUseTcp =
    Boolean(remote) && !IS_SERVERLESS && remote !== 'serverless-memory' && !remote.endsWith(':0');

  if (canUseTcp) {
    try {
      const data = await fetchStream(remote, cid);
      res.json({
        cid,
        data_base64: data.toString('base64'),
        size: data.length,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'stream error' });
    }
    return;
  }

  const data = findStreamBlob(cid);
  if (!data) {
    res.status(404).json({ error: 'cid not found' });
    return;
  }
  res.json({
    cid,
    data_base64: data.toString('base64'),
    size: data.length,
  });
});

app.post('/sim/reset', (_req: Request, res: Response) => {
  store.resetAll();
  store.ensureAccount('creator-01', STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
  res.json({
    message: 'coordinator state reset',
    starter_creator: 'creator-01',
    balance: STARTER_CREATOR_CREDITS,
  });
});

async function runSimInternal(body: Record<string, unknown>): Promise<HandlerResult> {
  const creatorId =
    typeof body.creator_id === 'string' && body.creator_id ? body.creator_id : 'creator-01';
  const frameCount = Math.min(10, Math.max(1, Number(body.frame_count) || 5));
  const credits = Number(body.credits) > 0 ? Number(body.credits) : frameCount * 2.0;
  const workload =
    typeof body.workload === 'string' &&
    ['seeded_hash', 'grayscale_pixel', 'onnx_mobile'].includes(body.workload)
      ? body.workload
      : 'tiny_conv';
  const pocMode =
    typeof body.poc_mode === 'string' && ['seeded', 'redundant', 'hybrid'].includes(body.poc_mode)
      ? body.poc_mode
      : 'hybrid';
  const injectFault: 'none' | 'invalid_hash' | 'node_offline' =
    body.inject_fault === 'invalid_hash' || body.inject_fault === 'node_offline'
      ? body.inject_fault
      : 'none';

  const nodes = ['phone-01', 'phone-02', 'phone-03', 'phone-04', 'phone-05'];
  for (let i = 0; i < nodes.length; i++) {
    const nodeId = nodes[i];
    const signed = createSignedRecord(
      `peer-${nodeId}`,
      nodeId,
      [`/ip4/10.0.0.${i + 1}/tcp/4001`],
      ['cpu', 'tiny_conv', 'seeded_hash'],
    );
    registerPeerRecordInternal(signed);
    registerNodeInternal({
      node_id: nodeId,
      device: `Android-Phone-0${i + 1}`,
      battery_pct: 92 - i * 4,
      thermal_state: 'nominal',
      peer_id: `peer-${nodeId}`,
      capabilities: ['cpu', 'tiny_conv', 'seeded_hash'],
      addrs: [`/ip4/10.0.0.${i + 1}/tcp/4001`],
    });
  }

  const palette = [
    [214, 72, 64],
    [52, 168, 83],
    [59, 130, 246],
    [234, 179, 8],
    [168, 85, 247],
  ];
  const frames = Array.from({ length: frameCount }, (_, idx) => {
    const c = palette[idx % palette.length];
    const buf = Buffer.alloc(192);
    for (let j = 0; j < 64; j++) {
      buf[j * 3] = (c[0] + idx * 7) % 256;
      buf[j * 3 + 1] = (c[1] + j) % 256;
      buf[j * 3 + 2] = c[2];
    }
    return {
      name: `scene_f${String(idx + 1).padStart(4, '0')}.png`,
      image_base64: buf.toString('base64'),
    };
  });

  const jobResp = createJobInternal({
    type: 'image',
    frames,
    credits,
    workload,
    poc_mode: pocMode,
    creator_id: creatorId,
  });
  if (jobResp.status >= 400 || !jobResp.body.job_id) {
    return jobResp;
  }
  const jobId = String(jobResp.body.job_id);

  let injectedInvalidOnce = injectFault === 'invalid_hash';
  let injectedOfflineOnce = injectFault === 'node_offline';
  const workerLogs: unknown[] = [];

  await Promise.all(
    nodes.map(async (nodeId) => {
      let idle = 0;
      while (idle < 5) {
        const currentNode = store.nodes.get(nodeId);
        if (currentNode?.status === 'offline') {
          break;
        }
        const claim = claimTaskInternal({
          node_id: nodeId,
          battery_pct: currentNode?.battery_pct ?? 82,
          thermal_state: 'nominal',
        });
        const claimedTask = (claim.body.task as TaskRecord | null) ?? null;
        if (!claimedTask) {
          idle++;
          continue;
        }
        idle = 0;

        if (injectedOfflineOnce && nodeId === 'phone-05') {
          injectedOfflineOnce = false;
          const off = reclaimNodeTasksInternal(nodeId);
          workerLogs.push({ node_id: nodeId, task_id: claimedTask.task_id, simulated_offline: off.body });
          break;
        }

        const raw = Buffer.from(claimedTask.image_base64 ?? '', 'base64');
        let out: Buffer;
        if (claimedTask.workload === 'grayscale_pixel') {
          out = runGrayscalePixel(raw);
        } else {
          out = Buffer.from(raw);
          if (out.length > 20) {
            out[10] = (out[10] + 1) % 256;
            out[15] = (out[15] + 2) % 256;
          }
        }
        const outSha = sha256Hex(out);
        const seedBuf = Buffer.from(claimedTask.seed ?? '', 'hex');
        let resultHash: string;
        if (claimedTask.workload === 'seeded_hash') {
          resultHash = runSeededHash(raw, seedBuf);
        } else if (claimedTask.workload === 'grayscale_pixel') {
          resultHash = runSeededHash(out, seedBuf);
        } else {
          resultHash = combineSeededTiny(raw, seedBuf);
        }

        if (injectedInvalidOnce && nodeId === 'phone-03' && !claimedTask.is_challenge) {
          injectedInvalidOnce = false;
          resultHash = '0'.repeat(64);
        }

        const done = completeTaskInternal(claimedTask.task_id, {
          node_id: nodeId,
          output_base64: out.toString('base64'),
          output_sha256: outSha,
          result_hash: resultHash,
          battery_pct: currentNode?.battery_pct ?? 82,
          thermal_state: 'nominal',
        });

        workerLogs.push({ node_id: nodeId, task_id: claimedTask.task_id, result: done.body });
      }
    }),
  );

  const quorum = computeQuorumInternal(jobId);
  const jobDetail = getJobDetailInternal(jobId);
  return {
    status: 200,
    body: {
      job: jobDetail.body,
      quorum: quorum.body,
      completed_events: workerLogs.length,
      worker_logs: workerLogs,
    },
  };
}

async function processJobSimInternal(jobId: string): Promise<HandlerResult> {
  if (!jobId || !store.jobs.has(jobId)) {
    return { status: 404, body: { error: 'job not found' } };
  }

  const nodes = ['phone-01', 'phone-02', 'phone-03', 'phone-04', 'phone-05'];
  for (let i = 0; i < nodes.length; i++) {
    const nodeId = nodes[i];
    if (!store.nodes.has(nodeId)) {
      registerNodeInternal({
        node_id: nodeId,
        device: `Android-Phone-0${i + 1}`,
        battery_pct: 92 - i * 4,
        thermal_state: 'nominal',
        peer_id: `peer-${nodeId}`,
        capabilities: ['cpu', 'tiny_conv', 'seeded_hash', 'grayscale_pixel'],
        addrs: [`/ip4/10.0.0.${i + 1}/tcp/4001`],
      });
    }
  }

  const workerLogs: unknown[] = [];
  await Promise.all(
    nodes.map(async (nodeId) => {
      let idle = 0;
      while (idle < 5) {
        const claim = claimTaskInternal({
          node_id: nodeId,
          battery_pct: 85,
          thermal_state: 'nominal',
        });
        const t = (claim.body.task as TaskRecord | null) ?? null;
        if (!t) {
          idle++;
          continue;
        }
        idle = 0;
        const raw = Buffer.from(t.image_base64 ?? '', 'base64');
        const out = t.workload === 'grayscale_pixel' ? runGrayscalePixel(raw) : Buffer.from(raw);
        if (t.workload !== 'grayscale_pixel' && out.length > 20) {
          out[10] = (out[10] + 1) % 256;
          out[15] = (out[15] + 2) % 256;
        }
        const outSha = sha256Hex(out);
        const seedBuf = Buffer.from(t.seed ?? '', 'hex');
        const resultHash =
          t.workload === 'seeded_hash'
            ? runSeededHash(raw, seedBuf)
            : t.workload === 'grayscale_pixel'
              ? runSeededHash(out, seedBuf)
              : combineSeededTiny(raw, seedBuf);

        const done = completeTaskInternal(t.task_id, {
          node_id: nodeId,
          output_base64: out.toString('base64'),
          output_sha256: outSha,
          result_hash: resultHash,
          battery_pct: 85,
          thermal_state: 'nominal',
        });
        workerLogs.push({ node_id: nodeId, task_id: t.task_id, result: done.body });
      }
    }),
  );

  const quorum = computeQuorumInternal(jobId);
  const jobDetail = getJobDetailInternal(jobId);
  return {
    status: 200,
    body: { job: jobDetail.body, quorum: quorum.body, completed_events: workerLogs.length },
  };
}

// Interactive 5-phone simulation endpoints supporting creator spend, workloads, and fault injection
app.post('/sim/run', async (req: Request, res: Response) => {
  const result = await runSimInternal((req.body ?? {}) as Record<string, unknown>);
  res.status(result.status).json(result.body);
});

app.post('/sim/process-job', async (req: Request, res: Response) => {
  const jobId = typeof req.body?.job_id === 'string' ? req.body.job_id : '';
  const result = await processJobSimInternal(jobId);
  res.status(result.status).json(result.body);
});

app.post('/sim/smoke', async (req: Request, res: Response) => {
  const result = await runSimInternal((req.body ?? {}) as Record<string, unknown>);
  res.status(result.status).json(result.body);
});

if (IS_MAIN_MODULE && !IS_SERVERLESS && process.env.LB_NO_LISTEN !== '1') {
  app.listen(PORT, HOST, () => {
    console.log(`Latent Bazaar Coordinator v0.4.0 listening on http://${HOST}:${PORT}`);
  });
}

export { app };
export default app;
