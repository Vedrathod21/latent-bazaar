import crypto from 'node:crypto';
import express, { Request, Response } from 'express';
import { ChallengeType, generateSeed, shouldSpotCheck } from './challenge.js';
import { PeerRecord, verifyRecord } from './identity.js';
import { defaultQuorumConfig, QuorumResult, runTournament } from './quorum.js';
import {
  DEFAULT_REDUNDANCY,
  FrameInput,
  JobRecord,
  LEASE_CLEANUP_INTERVAL_MS,
  NodeRecord,
  SPOT_CHECK_RATE,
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
  runSeededHash,
} from './workload.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const store = new Store();
const streamHub = new StreamHub();

const leaseTimer = setInterval(() => {
  store.expireLeases();
}, LEASE_CLEANUP_INTERVAL_MS);
leaseTimer.unref();

void streamHub.listen('127.0.0.1', 0);

const app = express();
app.use(express.json({ limit: '16mb' }));

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function shortId(): string {
  return crypto.randomUUID().slice(0, 8);
}

function paramStr(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

// Root landing console for AI Studio browser preview
app.get('/', (_req: Request, res: Response) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Latent Bazaar Coordinator v0.4.0</title>
  <style>
    body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 2rem auto; max-width: 900px; padding: 0 1rem; background: #0d1117; color: #e6edf3; line-height: 1.5; }
    h1, h2 { color: #58a6ff; margin-bottom: 0.4rem; }
    .meta { color: #8b949e; margin-bottom: 1.5rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem; margin: 1rem 0; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 0.9rem; }
    .val { font-size: 1.4rem; font-weight: bold; color: #3fb950; }
    button { background: #238636; color: #fff; border: 0; border-radius: 6px; padding: 0.55rem 0.9rem; cursor: pointer; font-family: inherit; margin-right: 0.5rem; }
    button:hover { background: #2ea043; }
    pre { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; overflow: auto; max-height: 360px; font-size: 0.85rem; }
    a { color: #58a6ff; }
  </style>
</head>
<body>
  <h1>LATENT BAZAAR COORDINATOR v0.4.0</h1>
  <div class="meta">Cloud Dynasty · PoC Quorum · Signed Peers · Stream Transfer · TinyConv Workload</div>
  <div class="grid">
    <div class="card"><div>Nodes</div><div class="val" id="n-count">0</div></div>
    <div class="card"><div>Jobs</div><div class="val" id="j-count">0</div></div>
    <div class="card"><div>Peers</div><div class="val" id="p-count">0</div></div>
    <div class="card"><div>Ledger Txs</div><div class="val" id="t-count">0</div></div>
  </div>
  <div>
    <button onclick="runSmoke()">Run 5-Phone PoC Simulation</button>
    <button onclick="refresh()">Refresh State</button>
  </div>
  <h2>Endpoints</h2>
  <p>
    <a href="/health">/health</a> ·
    <a href="/nodes">/nodes</a> ·
    <a href="/jobs">/jobs</a> ·
    <a href="/peers">/peers</a> ·
    <a href="/ledger">/ledger</a> ·
    <a href="/stream/info">/stream/info</a>
  </p>
  <h2>Live Output</h2>
  <pre id="out">Loading coordinator state...</pre>
  <script>
    async function refresh() {
      const [h, n, j, p, l] = await Promise.all([
        fetch('/health').then(r => r.json()),
        fetch('/nodes').then(r => r.json()),
        fetch('/jobs').then(r => r.json()),
        fetch('/peers').then(r => r.json()),
        fetch('/ledger').then(r => r.json()),
      ]);
      document.getElementById('n-count').textContent = n.count;
      document.getElementById('j-count').textContent = j.count;
      document.getElementById('p-count').textContent = p.count;
      document.getElementById('t-count').textContent = l.count;
      document.getElementById('out').textContent = JSON.stringify({ health: h, nodes: n.nodes, jobs: j.jobs, ledger_count: l.count }, null, 2);
    }
    async function runSmoke() {
      const res = await fetch('/sim/smoke', { method: 'POST' }).then(r => r.json());
      document.getElementById('out').textContent = JSON.stringify(res, null, 2);
      refresh();
    }
    refresh();
  </script>
</body>
</html>`);
});

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'Latent Bazaar Coordinator',
    version: '0.4.0',
    brand: 'Cloud Dynasty',
    features: [
      'persistent_ledger',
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
      'stream_transfer',
      'majority_quorum',
      'challenge_tournaments',
      'onnx_workload',
    ],
    lease_seconds: store.leaseSeconds,
    poc_modes: ['seeded', 'redundant', 'hybrid'],
    workloads: ['seeded_hash', 'tiny_conv'],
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
  } else {
    node = {
      node_id: nodeId,
      device,
      credits: 0,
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

  res.json({ message: 'node registered', node });
});

app.get('/nodes', (_req: Request, res: Response) => {
  const nodes = Array.from(store.nodes.values());
  res.json({ count: nodes.length, nodes });
});

app.get('/nodes/:nodeId', (req: Request, res: Response) => {
  const node = store.nodes.get(paramStr(req.params.nodeId));
  if (!node) {
    res.status(404).json({ error: 'node not found' });
    return;
  }
  res.json(node);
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

  const jobId = `job-${shortId()}`;
  const job: JobRecord = {
    job_id: jobId,
    type,
    status: 'running',
    workload,
    tasks: new Map<string, TaskRecord>(),
    created_at: new Date().toISOString(),
    creator_id: creatorId,
    total_credits: credits,
    awarded_credits: 0,
    poc_mode: pocMode,
  };
  const creditsPer = credits / frames.length;

  frames.forEach((frame, idx) => {
    const taskId = `${jobId}-task-${String(idx + 1).padStart(4, '0')}`;
    const seed = generateSeed();
    const task: TaskRecord = {
      task_id: taskId,
      job_id: jobId,
      frame_name: frame.name,
      image_base64: frame.image_base64,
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

  store.jobs.set(jobId, job);
  res.status(201).json({
    message: 'job created',
    job_id: jobId,
    tasks: job.tasks.size,
    credits,
    workload,
    poc_mode: pocMode,
  });
});

app.get('/jobs', (_req: Request, res: Response) => {
  const jobs = Array.from(store.jobs.values()).map((j) => ({
    job_id: j.job_id,
    type: j.type,
    status: j.status,
    workload: j.workload,
    poc_mode: j.poc_mode,
    task_count: j.tasks.size,
    total_credits: j.total_credits,
    awarded_credits: j.awarded_credits,
    created_at: j.created_at,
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
      status: t.status,
      assigned_to: t.assigned_to,
      output_sha256: t.output_sha256,
      result_hash: t.result_hash,
      credits: t.credits,
      is_challenge: t.is_challenge,
      challenge_type: t.challenge_type,
      poc_verified: t.poc_verified,
      workload: t.workload,
      lease_expires_at: t.lease_expires_at,
      completed_at: t.completed_at,
    };
  }
  res.json({
    job_id: job.job_id,
    type: job.type,
    status: job.status,
    workload: job.workload,
    poc_mode: job.poc_mode,
    created_at: job.created_at,
    completed_at: job.completed_at,
    total_credits: job.total_credits,
    awarded_credits: job.awarded_credits,
    task_count: job.tasks.size,
    tasks: safeTasks,
  });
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
    res.json({ message: 'no pending tasks', task: null });
    return;
  }

  res.json({ message: 'task claimed', task: claimed });
});

app.post('/tasks/:taskId/complete', (req: Request, res: Response) => {
  const taskId = paramStr(req.params.taskId);
  const body = req.body ?? {};
  const nodeId: string = body.node_id ?? '';
  const outputBase64: string = body.output_base64 ?? '';
  const outputSha256: string = body.output_sha256 ?? '';
  const resultHash: string = body.result_hash ?? '';

  if (!nodeId || !outputBase64 || !outputSha256) {
    res.status(400).json({ error: 'node_id, output_base64, output_sha256 required' });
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

  const outBytes = Buffer.from(outputBase64, 'base64');
  if (sha256Hex(outBytes) !== outputSha256) {
    res.status(400).json({ error: 'output hash mismatch' });
    return;
  }

  let pocOK = true;
  if (task.seed && resultHash && task.image_base64) {
    const imgBytes = Buffer.from(task.image_base64, 'base64');
    const seedBytes = Buffer.from(task.seed, 'hex');
    const expected =
      task.workload === AIWorkloadType.SeededHash
        ? runSeededHash(imgBytes, seedBytes)
        : combineSeededTiny(imgBytes, seedBytes);
    if (expected !== resultHash) {
      pocOK = false;
      res.status(400).json({
        error: 'proof-of-compute result_hash mismatch — seeded workload verification failed',
      });
      return;
    }
  }

  const nowIso = new Date().toISOString();
  task.status = 'completed';
  task.output_base64 = outputBase64;
  task.output_sha256 = outputSha256;
  task.result_hash = resultHash;
  task.completed_at = nowIso;
  task.lease_expires_at = undefined;
  task.poc_verified = pocOK;

  const node = store.nodes.get(nodeId)!;
  if (typeof body.battery_pct === 'number') node.battery_pct = body.battery_pct;
  if (typeof body.thermal_state === 'string' && body.thermal_state !== '') {
    node.thermal_state = body.thermal_state;
  }
  node.status = 'online';
  node.last_seen = nowIso;

  let earned = 0;
  const job = store.jobs.get(task.job_id)!;

  if (!task.is_challenge) {
    node.credits += task.credits;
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
  } else if (task.parent_task_id) {
    const parent = store.tasks.get(task.parent_task_id);
    if (parent && parent.status === 'completed') {
      let match = Boolean(parent.result_hash && parent.result_hash === task.result_hash);
      if (!match && parent.output_sha256) {
        match = parent.output_sha256 === task.output_sha256;
      }
      task.poc_verified = match;
      if (match) {
        node.reputation += 0.05;
      } else {
        node.reputation = Math.max(0, node.reputation - 0.15);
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

  res.json({
    message: 'task completed',
    task_id: taskId,
    credits_earned: earned,
    node_balance: node.credits,
    job_status: job.status,
    poc_verified: pocOK,
    is_challenge: task.is_challenge,
    reputation: node.reputation,
  });
});

app.get('/ledger', (_req: Request, res: Response) => {
  res.json({
    transactions: store.transactions,
    count: store.transactions.length,
    persistent: false,
  });
});

app.get('/peers', (_req: Request, res: Response) => {
  const peers = store.peers.list();
  res.json({
    peers,
    count: peers.length,
    note: 'v0.4 in-process registry; production path replaces with libp2p peerstore + DHT',
  });
});

app.post('/peers', (req: Request, res: Response) => {
  const body = req.body ?? {};
  if (!body.peer_id) {
    res.status(400).json({ error: 'peer_id required' });
    return;
  }
  const peer = store.peers.upsert(body);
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

// Built-in 5-phone simulation endpoint mirroring simulator/five_phone_sim.py
app.post('/sim/smoke', async (_req: Request, res: Response) => {
  const baseUrl = `http://127.0.0.1:${PORT}`;
  const nodes = ['phone-01', 'phone-02', 'phone-03', 'phone-04', 'phone-05'];

  for (let i = 0; i < nodes.length; i++) {
    const nodeId = nodes[i];
    await fetch(`${baseUrl}/nodes/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: nodeId,
        device: 'Android-Sim',
        battery_pct: 88,
        thermal_state: 'nominal',
        peer_id: `peer-${nodeId}`,
        capabilities: ['cpu', 'tiny_conv', 'seeded_hash'],
        addrs: [`/ip4/10.0.0.${i + 1}/tcp/4001`],
      }),
    });
  }

  const colors = [
    [200, 60, 60],
    [60, 200, 60],
    [60, 60, 200],
    [200, 200, 60],
    [200, 60, 200],
  ];
  const frames = colors.map((c, idx) => {
    const buf = Buffer.alloc(192);
    for (let j = 0; j < 64; j++) {
      buf[j * 3] = c[0];
      buf[j * 3 + 1] = c[1];
      buf[j * 3 + 2] = c[2];
    }
    return { name: `f000${idx + 1}.png`, image_base64: buf.toString('base64') };
  });

  const jobRes = await fetch(`${baseUrl}/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'image',
      frames,
      credits: 10.0,
      workload: 'tiny_conv',
      poc_mode: 'hybrid',
      creator_id: 'creator-v4',
    }),
  }).then((r) => r.json() as Promise<{ job_id: string; tasks: number }>);

  const workerLogs: unknown[] = [];
  await Promise.all(
    nodes.map(async (nodeId) => {
      let idle = 0;
      while (idle < 5) {
        const claim = await fetch(`${baseUrl}/tasks/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            battery_pct: 80,
            thermal_state: 'nominal',
          }),
        }).then((r) => r.json() as Promise<{ task: TaskRecord | null }>);
        if (!claim.task) {
          idle++;
          continue;
        }
        idle = 0;
        const t = claim.task;
        const raw = Buffer.from(t.image_base64 ?? '', 'base64');
        const out = Buffer.from(raw);
        if (out.length > 20) {
          out[10] = (out[10] + 1) % 256;
          out[15] = (out[15] + 2) % 256;
        }
        const outSha = sha256Hex(out);
        const resultHash = combineSeededTiny(raw, Buffer.from(t.seed ?? '', 'hex'));
        const done = await fetch(`${baseUrl}/tasks/${t.task_id}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            node_id: nodeId,
            output_base64: out.toString('base64'),
            output_sha256: outSha,
            result_hash: resultHash,
            battery_pct: 80,
            thermal_state: 'nominal',
          }),
        }).then((r) => r.json());
        workerLogs.push({ node_id: nodeId, task_id: t.task_id, result: done });
      }
    }),
  );

  const quorum = await fetch(`${baseUrl}/quorum/${jobRes.job_id}`).then((r) => r.json());
  res.json({ job: jobRes, quorum, completed_tasks: workerLogs.length });
});

app.listen(PORT, HOST, () => {
  console.log(`Latent Bazaar Coordinator v0.4.0 listening on http://${HOST}:${PORT}`);
});
