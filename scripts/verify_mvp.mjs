import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = process.env.COORDINATOR_URL || 'http://127.0.0.1:3000';

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function grayscale(buf) {
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i + 2 < buf.length; i += 3) {
    const lum = Math.round(0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2]);
    out[i] = lum;
    out[i + 1] = lum;
    out[i + 2] = lum;
  }
  return out;
}

async function main() {
  console.log('Latent Bazaar MVP Acceptance Verification');
  console.log('='.repeat(48));

  // Reset state for deterministic run
  await req('POST', '/sim/reset', {});

  // 1. Coordinator health
  const health = await req('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  console.log('[PASS] 1. Coordinator health endpoint online');

  // 2. Register 5 Android nodes
  for (let i = 1; i <= 5; i++) {
    const nid = `phone-0${i}`;
    const reg = await req('POST', '/nodes/register', {
      node_id: nid,
      device: `Android-Pixel-${i}`,
      battery_pct: 90 - i * 2,
      thermal_state: 'nominal',
      peer_id: `peer-${nid}`,
      capabilities: ['cpu', 'tiny_conv', 'grayscale_pixel', 'seeded_hash'],
    });
    assert.equal(reg.status, 200);
  }
  const nodes = await req('GET', '/nodes');
  assert.equal(nodes.data.count, 5);
  console.log('[PASS] 2. Five Android nodes registered');

  // 3. Battery/thermal guard + task claim
  const imgSample = Buffer.from([120, 40, 200, 60, 180, 90, 240, 30, 10]);
  const imgJob = await req('POST', '/jobs', {
    type: 'image',
    creator_id: 'creator-01',
    credits: 2.0,
    workload: 'grayscale_pixel',
    poc_mode: 'seeded',
    frames: [{ name: 'frame1.png', image_base64: imgSample.toString('base64') }],
  });
  assert.equal(imgJob.status, 201);

  const lowBat = await req('POST', '/tasks/claim', { node_id: 'phone-01', battery_pct: 10 });
  assert.equal(lowBat.data.reason, 'battery_low');
  assert.equal(lowBat.data.task, null);

  const claim1 = await req('POST', '/tasks/claim', { node_id: 'phone-01', battery_pct: 88, thermal_state: 'nominal' });
  assert.ok(claim1.data.task);
  console.log('[PASS] 3. Battery guard enforced & task claimed');

  // 4 & 8. Reject invalid output hash / PoC mismatch, then accept valid grayscale output
  const badHash = await req('POST', `/tasks/${claim1.data.task.task_id}/complete`, {
    node_id: 'phone-01',
    output_base64: imgSample.toString('base64'),
    output_sha256: 'deadbeef',
  });
  assert.equal(badHash.status, 400);

  const raw1 = Buffer.from(claim1.data.task.image_base64, 'base64');
  const out1 = grayscale(raw1);
  const seed1 = Buffer.from(claim1.data.task.seed, 'hex');
  const resultHash1 = crypto.createHash('sha256').update(out1).update(seed1).digest('hex');

  // Wrong PoC result_hash must reject & re-queue
  const badPoc = await req('POST', `/tasks/${claim1.data.task.task_id}/complete`, {
    node_id: 'phone-01',
    output_base64: out1.toString('base64'),
    output_sha256: sha256(out1),
    result_hash: '0'.repeat(64),
  });
  assert.equal(badPoc.status, 400);
  assert.equal(badPoc.data.requeued, true);

  // Re-claim on phone-02 after rejection and complete validly
  const reclaim = await req('POST', '/tasks/claim', { node_id: 'phone-02', battery_pct: 86, thermal_state: 'nominal' });
  assert.ok(reclaim.data.task);
  const validDone = await req('POST', `/tasks/${reclaim.data.task.task_id}/complete`, {
    node_id: 'phone-02',
    output_base64: out1.toString('base64'),
    output_sha256: sha256(out1),
    result_hash: resultHash1,
  });
  assert.equal(validDone.status, 200);
  assert.equal(validDone.data.credits_earned, 2.0);
  assert.equal(validDone.data.job_status, 'completed');

  const outFetch = await req('GET', `/tasks/${reclaim.data.task.task_id}/output`);
  assert.equal(outFetch.status, 200);
  assert.equal(outFetch.data.output_sha256, sha256(out1));
  console.log('[PASS] 4,6,7,8,10. Image grayscale job, output retrieval, hash validation & invalid rejection verified');

  // 5 & 9 & 11 & 12. 5-phone video-frame simulation + offline failure recovery + spend earned credits
  const videoFrames = Array.from({ length: 5 }, (_, idx) => ({
    name: `video_f000${idx + 1}.png`,
    image_base64: Buffer.from([10 + idx, 50, 100, 150, 200, 250, 30, 60, 90]).toString('base64'),
  }));
  const vidJob = await req('POST', '/jobs', {
    type: 'video',
    creator_id: 'creator-01',
    credits: 10.0,
    workload: 'tiny_conv',
    poc_mode: 'hybrid',
    frames: videoFrames,
  });
  assert.equal(vidJob.status, 201);

  // Simulate phone-05 claiming a task then dropping offline -> task reassigned
  const c5 = await req('POST', '/tasks/claim', { node_id: 'phone-05', battery_pct: 80 });
  assert.ok(c5.data.task);
  const off5 = await req('POST', '/nodes/phone-05/offline', {});
  assert.ok(off5.data.reclaimed_tasks.includes(c5.data.task.task_id));

  // Process remaining video tasks across active phones
  const processed = await req('POST', '/sim/process-job', { job_id: vidJob.data.job_id });
  assert.equal(processed.status, 200);
  assert.equal(processed.data.job.status, 'completed');
  assert.equal(processed.data.quorum.all_clear_majority, true);

  // Phone-02 spends its earned credits to trigger another render
  const acc2 = await req('GET', '/accounts/phone-02');
  assert.ok(acc2.data.balance >= 2.0);
  const respend = await req('POST', '/sim/run', {
    creator_id: 'phone-02',
    frame_count: 1,
    credits: 2.0,
    workload: 'tiny_conv',
    poc_mode: 'seeded',
  });
  assert.equal(respend.status, 200);
  assert.equal(respend.data.job.status, 'completed');

  // 13. Signed Ed25519 Job Manifest verification + tamper rejection
  const manifestRes = await req('GET', `/jobs/${vidJob.data.job_id}/manifest`);
  assert.equal(manifestRes.status, 200);
  assert.ok(manifestRes.data.manifest_id);
  assert.equal(manifestRes.data.frames.length, 5);
  assert.ok(manifestRes.data.frames[0].cid.startsWith('bafy-'));

  const verifyOk = await req('POST', '/manifests/verify', manifestRes.data);
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.data.valid, true);

  const tampered = { ...manifestRes.data, total_credits: 9999 };
  const verifyTamper = await req('POST', '/manifests/verify', tampered);
  assert.equal(verifyTamper.status, 400);
  assert.equal(verifyTamper.data.valid, false);

  // 14. P2P capability discovery & CID-referenced stream transfer completion
  const disc = await req('GET', '/peers/discover?capability=tiny_conv&exclude_node=phone-05');
  assert.equal(disc.status, 200);
  assert.ok(disc.data.count >= 4);
  assert.ok(disc.data.stream_hub_addr);

  const cidSample = Buffer.from([20, 40, 60, 80, 100, 120, 140, 160, 180]);
  const cidJob = await req('POST', '/jobs', {
    type: 'image',
    creator_id: 'creator-01',
    credits: 2.0,
    workload: 'grayscale_pixel',
    poc_mode: 'seeded',
    frames: [{ name: 'cid_frame.png', image_base64: cidSample.toString('base64') }],
  });
  assert.equal(cidJob.status, 201);

  const cidClaim = await req('POST', '/tasks/claim', { node_id: 'phone-03', battery_pct: 84, thermal_state: 'nominal' });
  assert.ok(cidClaim.data.task);
  assert.ok(cidClaim.data.task.input_cid.startsWith('bafy-'));
  assert.equal(cidClaim.data.transfer_hint.mode, 'stream');

  const streamIn = await req(
    'GET',
    `/stream/get?cid=${encodeURIComponent(cidClaim.data.task.input_cid)}&addr=${encodeURIComponent(cidClaim.data.transfer_hint.addr)}`,
  );
  assert.equal(streamIn.status, 200);
  const rawFromStream = Buffer.from(streamIn.data.data_base64, 'base64');
  const outCidBuf = grayscale(rawFromStream);
  const outCid = `bafy-${sha256(outCidBuf).slice(0, 24)}`;
  const putOut = await req('POST', '/stream/put', {
    cid: outCid,
    data_base64: outCidBuf.toString('base64'),
  });
  assert.equal(putOut.status, 200);

  const seedCid = Buffer.from(cidClaim.data.task.seed, 'hex');
  const resultHashCid = crypto.createHash('sha256').update(outCidBuf).update(seedCid).digest('hex');
  const cidComplete = await req('POST', `/tasks/${cidClaim.data.task.task_id}/complete`, {
    node_id: 'phone-03',
    output_cid: outCid,
    output_sha256: sha256(outCidBuf),
    result_hash: resultHashCid,
  });
  assert.equal(cidComplete.status, 200);
  assert.equal(cidComplete.data.output_cid, outCid);

  // 15. FFmpeg video reassembly from distributed completed frames
  const vidExportRes = await fetch(`${BASE}/jobs/${vidJob.data.job_id}/video?fps=2`);
  assert.equal(vidExportRes.status, 200);
  assert.ok((vidExportRes.headers.get('content-type') || '').includes('video/mp4'));
  const mp4Bytes = Buffer.from(await vidExportRes.arrayBuffer());
  assert.ok(mp4Bytes.length > 256);
  assert.ok(mp4Bytes.subarray(0, 32).includes(Buffer.from('ftyp')));

  console.log('[PASS] 5,9,11,12,13,14,15. Video frames, fault recovery, credit re-spend, signed manifests, P2P discovery, CID stream & MP4 reassembly verified');
  console.log('All 15 MVP acceptance checks PASSED.');

  await req('POST', '/sim/reset', {});
}

main().catch((err) => {
  console.error('ACCEPTANCE TEST FAILED:', err);
  process.exit(1);
});
