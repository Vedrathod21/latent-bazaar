const tabTitles = {
  overview: 'Five-Phone MVP',
  creator: 'Creator Studio',
  nodes: 'Nodes & Peers',
  verification: 'Verification & Quorum',
  ledger: 'Credit Ledger',
};

let activeTab = 'overview';
let lastJobId = null;

function showBanner(msg, kind = 'success') {
  const el = document.getElementById('banner');
  el.textContent = msg;
  el.className = `banner visible ${kind}`;
}

function clearBanner() {
  const el = document.getElementById('banner');
  el.className = 'banner';
}

function setTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  document.querySelectorAll('.section').forEach((s) => {
    s.classList.toggle('active', s.id === `tab-${tab}`);
  });
  document.getElementById('crumb').textContent = tabTitles[tab] || tab;
}

document.querySelectorAll('.nav button').forEach((btn) => {
  btn.addEventListener('click', () => setTab(btn.dataset.tab));
});

async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function statusClass(status) {
  if (status === 'online' || status === 'completed' || status === 'nominal' || status === 'poc_pass' || status === 'challenge_match') {
    return 'status-ok';
  }
  if (status === 'offline' || status === 'poc_reject' || status === 'challenge_mismatch' || status === 'critical') {
    return 'status-bad';
  }
  return 'status-warn';
}

async function refreshAll() {
  const [nodesRes, jobsRes, peersRes, accountsRes, ledgerRes, verRes, workerCfg] = await Promise.all([
    api('/nodes'),
    api('/jobs'),
    api('/peers'),
    api('/accounts'),
    api('/ledger'),
    api('/verification'),
    api('/worker/config'),
  ]);

  const nodes = nodesRes.nodes || [];
  const jobs = jobsRes.jobs || [];
  const peers = peersRes.peers || [];
  const accounts = accountsRes.accounts || [];
  const txs = ledgerRes.transactions || [];
  const events = verRes.events || [];
  const counts = verRes.counts || {};

  // KPIs
  const onlineCount = nodes.filter((n) => n.status !== 'offline').length;
  document.getElementById('kpi-nodes').textContent = `${onlineCount} / ${Math.max(5, nodes.length)}`;
  document.getElementById('kpi-peers').textContent = `${peers.length} signed P2P peers`;

  const doneJobs = jobs.filter((j) => j.status === 'completed').length;
  const totalTasks = jobs.reduce((acc, j) => acc + (j.task_count || 0), 0);
  document.getElementById('kpi-jobs').textContent = String(doneJobs);
  document.getElementById('kpi-tasks').textContent = `${totalTasks} tasks scheduled`;

  const awardedSum = jobs.reduce((acc, j) => acc + (j.awarded_credits || 0), 0);
  const creatorAcc = accounts.find((a) => a.account_id === 'creator-01');
  document.getElementById('kpi-credits').textContent = awardedSum.toFixed(2);
  document.getElementById('kpi-creator-bal').textContent = `creator-01: ${(creatorAcc?.balance ?? 20).toFixed(2)} cr`;

  document.getElementById('kpi-poc').textContent = `${counts.poc_pass || 0} pass`;
  document.getElementById('kpi-rejects').textContent = `${counts.poc_reject || 0} rejected · ${counts.task_reassigned || 0} reassigned`;

  // Overview Nodes table
  const nodesBody = document.getElementById('overview-nodes-body');
  if (nodes.length === 0) {
    nodesBody.innerHTML = '<tr><td colspan="8" class="empty">No compute phones connected yet. Click "Run 5-Phone Render" to connect phones 01–05.</td></tr>';
  } else {
    nodesBody.innerHTML = nodes
      .slice()
      .sort((a, b) => a.node_id.localeCompare(b.node_id))
      .map((n) => `
        <tr>
          <td class="mono">${escapeHtml(n.node_id)}</td>
          <td>${escapeHtml(n.device)}</td>
          <td class="${statusClass(n.status)}">${escapeHtml(n.status)}</td>
          <td class="num mono">${n.battery_pct ?? '-'}%</td>
          <td class="${statusClass(n.thermal_state)}">${escapeHtml(n.thermal_state || 'nominal')}</td>
          <td class="num mono">${n.tasks_done}</td>
          <td class="num mono">${Number(n.reputation).toFixed(2)}</td>
          <td class="num mono">${Number(n.credits).toFixed(2)} cr</td>
        </tr>
      `)
      .join('');
  }

  // Step 2 button state (phone-01 spend earned credits)
  const phone1 = accounts.find((a) => a.account_id === 'phone-01');
  const step2Btn = document.getElementById('btn-step2');
  if (phone1 && phone1.balance >= 2) {
    step2Btn.disabled = false;
    step2Btn.textContent = `Spend 2.0 cr (${phone1.balance.toFixed(1)} avail)`;
  } else {
    step2Btn.disabled = true;
    step2Btn.textContent = 'Need Step 1 First';
  }

  // Creator select dropdown
  const creatorSelect = document.getElementById('f-creator');
  const prevVal = creatorSelect.value;
  creatorSelect.innerHTML = accounts
    .map((a) => `<option value="${escapeHtml(a.account_id)}">${escapeHtml(a.account_id)} (${a.balance.toFixed(2)} cr)</option>`)
    .join('');
  if (prevVal && accounts.some((a) => a.account_id === prevVal)) {
    creatorSelect.value = prevVal;
  }

  // Accounts table
  document.getElementById('accounts-body').innerHTML = accounts
    .map((a) => `
      <tr>
        <td class="mono">${escapeHtml(a.account_id)}</td>
        <td>${a.is_node ? 'Compute Node / Creator' : 'Creator'}</td>
        <td class="num mono">${a.balance.toFixed(2)} cr</td>
      </tr>
    `)
    .join('');

  // Jobs table
  const jobsBody = document.getElementById('jobs-body');
  if (jobs.length === 0) {
    jobsBody.innerHTML = '<tr><td colspan="8" class="empty">No jobs submitted yet.</td></tr>';
  } else {
    jobsBody.innerHTML = jobs
      .slice()
      .reverse()
      .map((j) => `
        <tr>
          <td class="mono">${escapeHtml(j.job_id)}</td>
          <td class="mono">${escapeHtml(j.creator_id)}</td>
          <td class="mono">${escapeHtml(j.workload)}</td>
          <td class="mono">${escapeHtml(j.poc_mode)}</td>
          <td class="${statusClass(j.status)}">${escapeHtml(j.status)}</td>
          <td class="num mono">${j.task_count}</td>
          <td class="num mono">${Number(j.total_credits).toFixed(2)}</td>
          <td class="num mono">${Number(j.awarded_credits).toFixed(2)}</td>
        </tr>
      `)
      .join('');
  }

  // Peers table
  const peersBody = document.getElementById('peers-body');
  if (peers.length === 0) {
    peersBody.innerHTML = '<tr><td colspan="5" class="empty">No P2P peers registered yet.</td></tr>';
  } else {
    peersBody.innerHTML = peers
      .map((p) => `
        <tr>
          <td class="mono">${escapeHtml(p.peer_id)}</td>
          <td class="mono">${escapeHtml(p.node_id)}</td>
          <td class="mono">${escapeHtml((p.addrs || []).join(', '))}</td>
          <td class="mono">${escapeHtml((p.capabilities || []).join(', '))}</td>
          <td class="mono">${new Date(p.last_seen).toLocaleTimeString()}</td>
        </tr>
      `)
      .join('');
  }

  // Verification log
  const verBody = document.getElementById('verification-body');
  if (events.length === 0) {
    verBody.innerHTML = '<tr><td colspan="5" class="empty">No verification events recorded yet.</td></tr>';
  } else {
    verBody.innerHTML = events
      .slice(0, 30)
      .map((ev) => `
        <tr>
          <td class="mono">${new Date(ev.timestamp).toLocaleTimeString()}</td>
          <td class="mono ${statusClass(ev.outcome)}">${escapeHtml(ev.outcome)}</td>
          <td class="mono">${escapeHtml(ev.node_id)}</td>
          <td class="mono">${escapeHtml(ev.task_id)}</td>
          <td>${escapeHtml(ev.detail)}</td>
        </tr>
      `)
      .join('');
  }

  // Android worker config display
  const coordInput = document.getElementById('android-coord-url');
  if (coordInput) {
    coordInput.value = window.location.origin;
  }
  const cfgNote = document.getElementById('android-config-note');
  if (cfgNote && workerCfg) {
    cfgNote.textContent = `Workloads: ${(workerCfg.supported_workloads || []).join(', ')} · Safety: battery >= ${workerCfg.safety_thresholds?.min_battery_pct ?? 15}%, thermal blocks ${(workerCfg.safety_thresholds?.blocked_thermal_states || []).join('/')}`;
  }

  // Ledger persistence meta
  const persistMeta = document.getElementById('ledger-persist-meta');
  if (persistMeta) {
    const savedLabel = ledgerRes.saved_at ? `Last persisted: ${new Date(ledgerRes.saved_at).toLocaleTimeString()}` : 'Ready to persist';
    persistMeta.textContent = `File-backed ledger (${ledgerRes.count} entries) · ${savedLabel}`;
  }

  // Ledger table
  const ledgerBody = document.getElementById('ledger-body');
  if (txs.length === 0) {
    ledgerBody.innerHTML = '<tr><td colspan="7" class="empty">No ledger transactions yet.</td></tr>';
  } else {
    ledgerBody.innerHTML = txs
      .slice()
      .reverse()
      .map((t) => `
        <tr>
          <td class="mono">${escapeHtml(t.tx_id)}</td>
          <td class="mono ${t.type === 'spend' ? 'status-warn' : 'status-ok'}">${escapeHtml(t.type)}</td>
          <td class="mono">${escapeHtml(t.node_id)}</td>
          <td class="mono">${escapeHtml(t.job_id)}</td>
          <td class="num mono">${t.amount >= 0 ? '+' : ''}${Number(t.amount).toFixed(2)}</td>
          <td>${escapeHtml(t.description)}</td>
          <td class="mono">${new Date(t.timestamp).toLocaleTimeString()}</td>
        </tr>
      `)
      .join('');
  }

  // Latest job detail & quorum
  if (!lastJobId && jobs.length > 0) {
    lastJobId = jobs[jobs.length - 1].job_id;
  }
  if (lastJobId) {
    try {
      const [jobDetail, quorum] = await Promise.all([
        api(`/jobs/${lastJobId}`),
        api(`/quorum/${lastJobId}`),
      ]);
      renderLatestJob(jobDetail, quorum);
    } catch {
      lastJobId = null;
    }
  } else {
    document.getElementById('latest-job-meta').textContent = 'No render job executed yet.';
    document.getElementById('latest-job-frames').innerHTML = '<div class="empty">Run Step 1 to inspect the 5 distributed frames and quorum tournament scores.</div>';
    document.getElementById('quorum-detail').innerHTML = '<div class="empty">Run a job to inspect per-frame tournament consensus.</div>';
  }
}

function renderLatestJob(job, quorum) {
  document.getElementById('latest-job-meta').textContent =
    `${job.job_id} · creator=${job.creator_id} · workload=${job.workload} · avg quorum=${Number(quorum.avg_score).toFixed(2)} · clear=${quorum.all_clear_majority}`;

  const primaryTasks = Object.values(job.tasks || {}).filter((t) => !t.is_challenge);
  const colors = ['#d64840', '#34a853', '#3b82f6', '#eab308', '#a855f7'];
  const framesEl = document.getElementById('latest-job-frames');
  framesEl.className = 'frames-strip';
  framesEl.innerHTML = primaryTasks
    .map((t, i) => `
      <div class="frame-item">
        <div class="frame-swatch" style="background:${colors[i % colors.length]};"></div>
        <div class="frame-meta mono">${escapeHtml(t.frame_name)}</div>
        <div class="frame-meta mono">${escapeHtml(t.assigned_to || 'pending')}</div>
        <div class="frame-meta ${t.poc_verified ? 'status-ok' : 'status-warn'}">${t.poc_verified ? 'PoC verified' : t.status}</div>
      </div>
    `)
    .join('');

  const qEl = document.getElementById('quorum-detail');
  const rounds = quorum.rounds || [];
  if (rounds.length === 0) {
    qEl.innerHTML = '<div class="empty">No completed rounds for this job yet.</div>';
  } else {
    qEl.className = 'table-wrap';
    qEl.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Task Group</th>
            <th>Winner Hash</th>
            <th class="num">Votes</th>
            <th class="num">Score</th>
            <th>Majority</th>
            <th>Supporters</th>
          </tr>
        </thead>
        <tbody>
          ${rounds
            .map((r) => `
              <tr>
                <td class="mono">${escapeHtml(r.group_id)}</td>
                <td class="mono">${escapeHtml((r.decision.winner_hash || '').slice(0, 16))}...</td>
                <td class="num mono">${r.decision.votes} / ${r.decision.total}</td>
                <td class="num mono">${Number(r.decision.score).toFixed(2)}</td>
                <td class="${r.decision.clear_majority ? 'status-ok' : 'status-warn'}">${r.decision.clear_majority ? 'Clear' : 'Pending'}</td>
                <td class="mono">${escapeHtml((r.decision.supporters || []).join(', '))}</td>
              </tr>
            `)
            .join('')}
        </tbody>
      </table>
    `;
  }
}

async function runSim(payload, label) {
  clearBanner();
  try {
    const res = await api('/sim/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    lastJobId = res.job.job_id;
    showBanner(`${label} completed (${res.job.job_id} · awarded ${res.job.awarded_credits} cr · quorum ${Number(res.quorum.avg_score).toFixed(2)}).`, 'success');
    await refreshAll();
  } catch (err) {
    showBanner(err.message, 'error');
  }
}

document.getElementById('btn-run-primary').addEventListener('click', () =>
  runSim({ creator_id: 'creator-01', frame_count: 5, credits: 10, workload: 'tiny_conv', poc_mode: 'hybrid' }, '5-Phone Render'),
);

document.getElementById('btn-step1').addEventListener('click', () =>
  runSim({ creator_id: 'creator-01', frame_count: 5, credits: 10, workload: 'tiny_conv', poc_mode: 'hybrid' }, 'Step 1 (5-Phone Render)'),
);

document.getElementById('btn-step2').addEventListener('click', () =>
  runSim({ creator_id: 'phone-01', frame_count: 2, credits: 2, workload: 'tiny_conv', poc_mode: 'hybrid' }, 'Step 2 (phone-01 spent earned credits)'),
);

document.getElementById('btn-fault-hash').addEventListener('click', () =>
  runSim({ creator_id: 'creator-01', frame_count: 5, credits: 10, workload: 'tiny_conv', poc_mode: 'hybrid', inject_fault: 'invalid_hash' }, 'Invalid-hash fraud test'),
);

document.getElementById('btn-fault-offline').addEventListener('click', () =>
  runSim({ creator_id: 'creator-01', frame_count: 5, credits: 10, workload: 'tiny_conv', poc_mode: 'hybrid', inject_fault: 'node_offline' }, 'Node-offline reassignment test'),
);

document.getElementById('btn-reset').addEventListener('click', async () => {
  clearBanner();
  lastJobId = null;
  await api('/sim/reset', { method: 'POST' });
  showBanner('Network reset. creator-01 initialized with 20.00 starter credits.', 'success');
  await refreshAll();
});

document.getElementById('job-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await runSim(
    {
      creator_id: document.getElementById('f-creator').value,
      frame_count: Number(document.getElementById('f-frames').value),
      credits: Number(document.getElementById('f-credits').value),
      workload: document.getElementById('f-workload').value,
      poc_mode: document.getElementById('f-poc').value,
      inject_fault: document.getElementById('f-fault').value,
    },
    'Custom Render Job',
  );
});

document.getElementById('node-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearBanner();
  try {
    const nodeId = document.getElementById('n-id').value.trim();
    await api('/nodes/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: nodeId,
        device: document.getElementById('n-device').value.trim() || 'Android',
        battery_pct: Number(document.getElementById('n-bat').value),
        thermal_state: document.getElementById('n-therm').value,
        peer_id: `peer-${nodeId}`,
        capabilities: ['cpu', 'tiny_conv', 'seeded_hash'],
        addrs: ['/ip4/10.0.0.99/tcp/4001'],
      }),
    });
    document.getElementById('n-id').value = '';
    showBanner(`Registered node ${nodeId}.`, 'success');
    await refreshAll();
  } catch (err) {
    showBanner(err.message, 'error');
  }
});

document.getElementById('btn-android-handshake').addEventListener('click', async () => {
  clearBanner();
  try {
    await api('/nodes/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: 'android-device-01',
        device: 'Android-Kotlin-Worker',
        battery_pct: 91,
        thermal_state: 'nominal',
        peer_id: 'peer-android-device-01',
        capabilities: ['cpu', 'tiny_conv', 'seeded_hash', 'onnx_mobile'],
        addrs: ['/ip4/192.168.1.42/tcp/4001'],
      }),
    });
    showBanner('Android worker handshake succeeded (android-device-01 registered with onnx_mobile & tiny_conv capabilities).', 'success');
    await refreshAll();
  } catch (err) {
    showBanner(err.message, 'error');
  }
});

document.getElementById('ledger-import-file').addEventListener('change', async (e) => {
  const input = e.target;
  const file = input.files && input.files[0];
  if (!file) return;
  clearBanner();
  try {
    const text = await file.text();
    const snap = JSON.parse(text);
    const res = await api('/ledger/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snap),
    });
    showBanner(`Snapshot restored (${res.nodes} nodes, ${res.jobs} jobs, ${res.transactions} transactions).`, 'success');
    await refreshAll();
  } catch (err) {
    showBanner(`Import failed: ${err.message}`, 'error');
  } finally {
    input.value = '';
  }
});

refreshAll().catch((err) => showBanner(err.message, 'error'));
