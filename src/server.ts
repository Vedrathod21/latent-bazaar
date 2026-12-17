import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import express, { Request, Response } from 'express';

const execFileAsync = promisify(execFile);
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

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const store = new Store();
const streamHub = new StreamHub();

const leaseTimer = setInterval(() => {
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
}, LEASE_CLEANUP_INTERVAL_MS);
leaseTimer.unref();

void streamHub.listen('127.0.0.1', 0);

// Hydrate streamHub with any persisted task blobs on startup
for (const t of store.tasks.values()) {
  if (t.input_cid && t.image_base64) {
    streamHub.put(t.input_cid, Buffer.from(t.image_base64, 'base64'));
  }
  if (t.output_cid && t.output_base64) {
    streamHub.put(t.output_cid, Buffer.from(t.output_base64, 'base64'));
  }
}

const app = express();
app.use(express.json({ limit: '16mb' }));
app.use(express.static(path.resolve(process.cwd(), 'public')));

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

function paramStr(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'Latent Bazaar Coordinator',
    version: '0.4.0',
    brand: 'Cloud Dynasty',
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
      mode: 'atomic_json_file',
      saved_at: store.lastSavedAt,
    },
    manifest_public_key: getCoordinatorPublicKey(),
    timestamp: new Date().toISOString(),
  });
});

app.post('/nodes/register', (req: Request, res: Response) => {
  const body = req.body ?? {};
  const nodeId: string = body.node_id ?? '';
  if (!nodeId) {
    res.status(400).json({ error: 'node_id required' });
    return;
  }
  const device: string = body.device || 'Android';
  const thermalState: string = body.thermal_state || 'nominal';
  const batteryPct: number | undefined =
    typeof body.battery_pct === 'number' ? body.battery_pct : undefined;
  const peerId: string = body.peer_id || '';
  const capabilities: string[] = Array.isArray(body.capabilities) ? body.capabilities : [];
  const addrs: string[] = Array.isArray(body.addrs) ? body.addrs : [];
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
  res.json({ message: 'node registered', node });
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
  const nodeId = paramStr(req.params.nodeId);
  const node = store.nodes.get(nodeId);
  if (!node) {
    res.status(404).json({ error: 'node not found' });
    return;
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
  res.json({ message: 'node marked offline', node_id: nodeId, reclaimed_tasks: reclaimed });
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
  const body = req.body ?? {};
  const frames: FrameInput[] = Array.isArray(body.frames) ? body.frames : [];
  if (frames.length === 0) {
    res.status(400).json({ error: 'at least one frame required' });
    return;
  }
  const type: string = body.type || 'image';
  const credits: number =
    typeof body.credits === 'number' && body.credits > 0 ? body.credits : frames.length * 2.0;
  const creatorId: string = body.creator_id || 'creator-01';
  const workload: string = body.workload || AIWorkloadType.TinyConv;
  const pocMode: string = body.poc_mode || 'hybrid';

  if (!store.nodes.has(creatorId)) {
    store.ensureAccount(creatorId, STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
  }
  const balanceBefore = store.getBalance(creatorId);
  if (!store.debitAccount(creatorId, credits)) {
    res.status(402).json({
      error: `insufficient credits for ${creatorId}: need ${credits}, have ${balanceBefore.toFixed(2)}`,
      creator_id: creatorId,
      required: credits,
      available: balanceBefore,
    });
    return;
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
  res.status(201).json({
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
  });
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
  const job = store.jobs.get(paramStr(req.params.jobId));
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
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
  res.json({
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
  });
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
      const blob = streamHub.get(t.output_cid);
      if (blob) buffers.push(blob);
    }
  }
  if (buffers.length === 0) {
    res.status(409).json({ error: 'no completed frame outputs available for video assembly' });
    return;
  }

  const fps = Math.min(30, Math.max(1, Number(req.query.fps) || 2));
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lb-video-'));
  try {
    const outPath = path.join(tmpDir, 'output.mp4');
    const isPng = buffers[0].length >= 4 && buffers[0][0] === 0x89 && buffers[0][1] === 0x50 && buffers[0][2] === 0x4e && buffers[0][3] === 0x47;
    const isJpg = buffers[0].length >= 2 && buffers[0][0] === 0xff && buffers[0][1] === 0xd8;

    if (isPng || isJpg) {
      const ext = isPng ? 'png' : 'jpg';
      for (let i = 0; i < buffers.length; i++) {
        await fs.writeFile(path.join(tmpDir, `frame-${String(i + 1).padStart(4, '0')}.${ext}`), buffers[i]);
      }
      await execFileAsync('ffmpeg', [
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
      await execFileAsync('ffmpeg', [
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
    res.status(500).json({ error: err instanceof Error ? err.message : 'ffmpeg assembly failed' });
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
  const jobId = paramStr(req.params.jobId);
  if (!jobId) {
    res.status(400).json({ error: 'job_id required' });
    return;
  }
  const job = store.jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'job not found' });
    return;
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

  res.json({
    job_id: jobId,
    avg_score: tournament.avg_score,
    all_clear_majority: tournament.all_clear,
    rounds: outRounds,
    config: cfg,
  });
}

app.get('/jobs/:jobId/quorum', handleQuorum);
app.get('/quorum/:jobId', handleQuorum);

app.post('/tasks/claim', (req: Request, res: Response) => {
  const body = req.body ?? {};
  const nodeId: string = body.node_id ?? '';
  if (!nodeId) {
    res.status(400).json({ error: 'node_id required' });
    return;
  }
  const node = store.nodes.get(nodeId);
  if (!node) {
    res.status(404).json({ error: 'node not registered' });
    return;
  }

  if (typeof body.battery_pct === 'number') {
    node.battery_pct = body.battery_pct;
    if (body.battery_pct < 15) {
      res.json({ message: 'battery too low', task: null, reason: 'battery_low' });
      return;
    }
  }
  if (typeof body.thermal_state === 'string' && body.thermal_state !== '') {
    node.thermal_state = body.thermal_state;
    if (body.thermal_state === 'critical' || body.thermal_state === 'serious') {
      res.json({
        message: 'thermal unsafe',
        task: null,
        reason: `thermal_${body.thermal_state}`,
      });
      return;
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
    res.json({ message: 'no pending tasks', task: null });
    return;
  }

  const parentJob = store.jobs.get(claimed.job_id);
  const peerCandidates = store.peers
    .discover({ capability: claimed.workload, excludeNodeId: nodeId })
    .map((p) => ({ peer_id: p.peer_id, addrs: p.addrs, stream_addr: p.stream_addr }));

  store.persist();
  res.json({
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
  });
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
  const taskId = paramStr(req.params.taskId);
  const body = req.body ?? {};
  const nodeId: string = body.node_id ?? '';
  let outputBase64: string = body.output_base64 ?? '';
  let outputCid: string = body.output_cid ?? '';
  const outputSha256: string = body.output_sha256 ?? '';
  const resultHash: string = body.result_hash ?? '';

  if (!nodeId || !outputSha256 || (!outputBase64 && !outputCid)) {
    res.status(400).json({ error: 'node_id, output_sha256, and output_base64 or output_cid required' });
    return;
  }

  const task = store.tasks.get(taskId);
  if (!task) {
    res.status(404).json({ error: 'task not found' });
    return;
  }
  if (task.status !== 'claimed') {
    res.status(409).json({ error: 'task not claimed (lease expired?)' });
    return;
  }
  if (task.assigned_to !== nodeId) {
    res.status(403).json({ error: 'not assigned to this node' });
    return;
  }
  if (task.lease_expires_at && Date.now() > Date.parse(task.lease_expires_at)) {
    res.status(409).json({ error: 'lease expired' });
    return;
  }

  let outBytes: Buffer;
  if (!outputBase64 && outputCid) {
    const streamed = streamHub.get(outputCid);
    if (!streamed) {
      res.status(404).json({ error: `output_cid ${outputCid} not found in stream hub` });
      return;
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
    res.status(400).json({ error: 'output hash mismatch' });
    return;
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
      res.status(400).json({
        error: 'proof-of-compute result_hash mismatch — seeded workload verification failed',
        reputation: node.reputation,
        requeued: true,
      });
      return;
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
  res.json({
    message: 'task completed',
    task_id: taskId,
    output_cid: task.output_cid ?? null,
    credits_earned: earned,
    node_balance: store.getBalance(nodeId),
    job_status: job.status,
    poc_verified: pocOK,
    is_challenge: task.is_challenge,
    reputation: node.reputation,
  });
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
    persistent: true,
    storage_mode: 'atomic_json_file',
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
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host') || `127.0.0.1:${PORT}`;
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
  const excludeNodeId = typeof req.query.exclude_node === 'string' ? req.query.exclude_node : undefined;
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
  const rec = req.body as PeerRecord;
  try {
    verifyRecord(rec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'verification failed';
    res.status(401).json({ error: `invalid peer record: ${msg}` });
    return;
  }
  store.peers.upsert({
    peer_id: rec.peer_id,
    node_id: rec.node_id,
    addrs: rec.addrs,
    protocols: [PROTOCOL_TRANSFER, PROTOCOL_COMPUTE],
    capabilities: rec.capabilities,
  });
  store.persist();
  res.json({
    message: 'signed peer record accepted',
    peer_id: rec.peer_id,
    node_id: rec.node_id,
    seq: rec.seq,
  });
});

app.get('/stream/info', (_req: Request, res: Response) => {
  res.json({
    protocol: PROTOCOL_TRANSFER,
    addr: streamHub.addr(),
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
  if (remote) {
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
  const data = streamHub.get(cid);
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
  res.json({ message: 'coordinator state reset', starter_creator: 'creator-01', balance: STARTER_CREATOR_CREDITS });
});

// Interactive 5-phone simulation endpoint supporting creator spend, workloads, and fault injection
app.post('/sim/run', async (req: Request, res: Response) => {
  const baseUrl = `http://127.0.0.1:${PORT}`;
  const body = req.body ?? {};
  const creatorId: string = body.creator_id || 'creator-01';
  const frameCount: number = Math.min(10, Math.max(1, Number(body.frame_count) || 5));
  const credits: number = Number(body.credits) > 0 ? Number(body.credits) : frameCount * 2.0;
  const workload: string = ['seeded_hash', 'grayscale_pixel', 'onnx_mobile'].includes(body.workload)
    ? body.workload
    : 'tiny_conv';
  const pocMode: string = ['seeded', 'redundant', 'hybrid'].includes(body.poc_mode)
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
    await fetch(`${baseUrl}/peers/record`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(signed),
    });
    await fetch(`${baseUrl}/nodes/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: nodeId,
        device: `Android-Phone-0${i + 1}`,
        battery_pct: 92 - i * 4,
        thermal_state: 'nominal',
        peer_id: `peer-${nodeId}`,
        capabilities: ['cpu', 'tiny_conv', 'seeded_hash'],
        addrs: [`/ip4/10.0.0.${i + 1}/tcp/4001`],
      }),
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
    return { name: `scene_f${String(idx + 1).padStart(4, '0')}.png`, image_base64: buf.toString('base64') };
  });

  const jobResp = await fetch(`${baseUrl}/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'image',
      frames,
      credits,
      workload,
      poc_mode: pocMode,
      creator_id: creatorId,
    }),
  });
  const jobJson = (await jobResp.json()) as { job_id?: string; tasks?: number; error?: string };
  if (!jobResp.ok || !jobJson.job_id) {
    res.status(jobResp.status).json(jobJson);
    return;
  }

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
        const claim = await fetch(`${baseUrl}/tasks/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            battery_pct: currentNode?.battery_pct ?? 82,
            thermal_state: 'nominal',
          }),
        }).then((r) => r.json() as Promise<{ task: TaskRecord | null }>);

        if (!claim.task) {
          idle++;
          continue;
        }
        idle = 0;
        const t = claim.task;

        if (injectedOfflineOnce && nodeId === 'phone-05') {
          injectedOfflineOnce = false;
          const off = await fetch(`${baseUrl}/nodes/${nodeId}/offline`, { method: 'POST' }).then((r) => r.json());
          workerLogs.push({ node_id: nodeId, task_id: t.task_id, simulated_offline: off });
          break;
        }

        const raw = Buffer.from(t.image_base64 ?? '', 'base64');
        let out: Buffer;
        if (t.workload === 'grayscale_pixel') {
          out = runGrayscalePixel(raw);
        } else {
          out = Buffer.from(raw);
          if (out.length > 20) {
            out[10] = (out[10] + 1) % 256;
            out[15] = (out[15] + 2) % 256;
          }
        }
        const outSha = sha256Hex(out);
        const seedBuf = Buffer.from(t.seed ?? '', 'hex');
        let resultHash: string;
        if (t.workload === 'seeded_hash') {
          resultHash = runSeededHash(raw, seedBuf);
        } else if (t.workload === 'grayscale_pixel') {
          resultHash = runSeededHash(out, seedBuf);
        } else {
          resultHash = combineSeededTiny(raw, seedBuf);
        }

        if (injectedInvalidOnce && nodeId === 'phone-03' && !t.is_challenge) {
          injectedInvalidOnce = false;
          resultHash = '0'.repeat(64);
        }

        const done = await fetch(`${baseUrl}/tasks/${t.task_id}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            output_base64: out.toString('base64'),
            output_sha256: outSha,
            result_hash: resultHash,
            battery_pct: currentNode?.battery_pct ?? 82,
            thermal_state: 'nominal',
          }),
        }).then((r) => r.json());

        workerLogs.push({ node_id: nodeId, task_id: t.task_id, result: done });
      }
    }),
  );

  const quorum = await fetch(`${baseUrl}/quorum/${jobJson.job_id}`).then((r) => r.json());
  const jobDetail = await fetch(`${baseUrl}/jobs/${jobJson.job_id}`).then((r) => r.json());
  res.json({
    job: jobDetail,
    quorum,
    completed_events: workerLogs.length,
    worker_logs: workerLogs,
  });
});

app.post('/sim/process-job', async (req: Request, res: Response) => {
  const baseUrl = `http://127.0.0.1:${PORT}`;
  const jobId: string = req.body?.job_id ?? '';
  if (!jobId || !store.jobs.has(jobId)) {
    res.status(404).json({ error: 'job not found' });
    return;
  }

  const nodes = ['phone-01', 'phone-02', 'phone-03', 'phone-04', 'phone-05'];
  for (let i = 0; i < nodes.length; i++) {
    const nodeId = nodes[i];
    if (!store.nodes.has(nodeId)) {
      await fetch(`${baseUrl}/nodes/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: nodeId,
          device: `Android-Phone-0${i + 1}`,
          battery_pct: 92 - i * 4,
          thermal_state: 'nominal',
          peer_id: `peer-${nodeId}`,
          capabilities: ['cpu', 'tiny_conv', 'seeded_hash', 'grayscale_pixel'],
          addrs: [`/ip4/10.0.0.${i + 1}/tcp/4001`],
        }),
      });
    }
  }

  const workerLogs: unknown[] = [];
  await Promise.all(
    nodes.map(async (nodeId) => {
      let idle = 0;
      while (idle < 5) {
        const claim = await fetch(`${baseUrl}/tasks/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ node_id: nodeId, battery_pct: 85, thermal_state: 'nominal' }),
        }).then((r) => r.json() as Promise<{ task: TaskRecord | null }>);
        if (!claim.task) {
          idle++;
          continue;
        }
        idle = 0;
        const t = claim.task;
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

        const done = await fetch(`${baseUrl}/tasks/${t.task_id}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            output_base64: out.toString('base64'),
            output_sha256: outSha,
            result_hash: resultHash,
            battery_pct: 85,
            thermal_state: 'nominal',
          }),
        }).then((r) => r.json());
        workerLogs.push({ node_id: nodeId, task_id: t.task_id, result: done });
      }
    }),
  );

  const quorum = await fetch(`${baseUrl}/quorum/${jobId}`).then((r) => r.json());
  const jobDetail = await fetch(`${baseUrl}/jobs/${jobId}`).then((r) => r.json());
  res.json({ job: jobDetail, quorum, completed_events: workerLogs.length });
});

app.post('/sim/smoke', async (req: Request, res: Response) => {
  const forward = await fetch(`http://127.0.0.1:${PORT}/sim/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req.body ?? {}),
  });
  const data = await forward.json();
  res.status(forward.status).json(data);
});

app.listen(PORT, HOST, () => {
  store.ensureAccount('creator-01', STARTER_CREATOR_CREDITS, `tx-${shortId()}`);
  console.log(`Latent Bazaar Coordinator v0.4.0 listening on http://${HOST}:${PORT}`);
});
