import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ManifestFrameEntry {
  name: string;
  cid: string;
  sha256: string;
  size: number;
}

export interface JobManifest {
  manifest_id: string;
  job_id: string;
  creator_id: string;
  type: string;
  workload: string;
  poc_mode: string;
  total_credits: number;
  frames: ManifestFrameEntry[];
  issued_at: string;
  expires_at: string;
  public_key: string;
  signature: string;
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function loadOrCreateManifestKeys(): { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject } {
  const envPriv = process.env.LB_MANIFEST_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n');
  const envPub = process.env.LB_MANIFEST_PUBLIC_KEY_PEM?.replace(/\\n/g, '\n');
  if (envPriv && envPub) {
    try {
      return {
        privateKey: crypto.createPrivateKey(envPriv),
        publicKey: crypto.createPublicKey(envPub),
      };
    } catch {
      // Fall through to keystore file / ephemeral generation
    }
  }

  const defaultDir =
    process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
      ? path.join(os.tmpdir(), 'latent-bazaar')
      : path.resolve(process.cwd(), 'data');
  const statePath = process.env.LB_STATE_PATH || path.join(defaultDir, 'latent_bazaar_state.json');
  const keyPath = path.join(path.dirname(statePath), 'coordinator_ed25519.json');

  try {
    if (fs.existsSync(keyPath)) {
      const parsed = JSON.parse(fs.readFileSync(keyPath, 'utf8')) as {
        private_pem?: string;
        public_pem?: string;
      };
      if (parsed.private_pem && parsed.public_pem) {
        return {
          privateKey: crypto.createPrivateKey(parsed.private_pem),
          publicKey: crypto.createPublicKey(parsed.public_pem),
        };
      }
    }
  } catch {
    // Regenerate on unreadable keystore
  }

  const generated = crypto.generateKeyPairSync('ed25519');
  try {
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    const tmp = `${keyPath}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify(
        {
          alg: 'ed25519',
          created_at: new Date().toISOString(),
          public_pem: generated.publicKey.export({ format: 'pem', type: 'spki' }),
          private_pem: generated.privateKey.export({ format: 'pem', type: 'pkcs8' }),
        },
        null,
        2,
      ),
      { encoding: 'utf8', mode: 0o600 },
    );
    fs.renameSync(tmp, keyPath);
  } catch {
    // Fallback to in-memory keypair if directory is read-only
  }
  return generated;
}

const manifestKeys = loadOrCreateManifestKeys();
const rawPublicKeyB64 = manifestKeys.publicKey
  .export({ format: 'der', type: 'spki' })
  .subarray(ED25519_SPKI_PREFIX.length)
  .toString('base64');

export function getCoordinatorPublicKey(): string {
  return rawPublicKeyB64;
}

export function computeCid(data: Buffer): string {
  const digest = crypto.createHash('sha256').update(data).digest('hex');
  return `bafy-${digest.slice(0, 24)}`;
}

function manifestPayloadBytes(m: JobManifest): Buffer {
  const canonical: JobManifest = {
    manifest_id: m.manifest_id,
    job_id: m.job_id,
    creator_id: m.creator_id,
    type: m.type,
    workload: m.workload,
    poc_mode: m.poc_mode,
    total_credits: m.total_credits,
    frames: m.frames,
    issued_at: m.issued_at,
    expires_at: m.expires_at,
    public_key: m.public_key,
    signature: '',
  };
  return Buffer.from(JSON.stringify(canonical), 'utf8');
}

export function createJobManifest(params: {
  job_id: string;
  creator_id: string;
  type: string;
  workload: string;
  poc_mode: string;
  total_credits: number;
  frames: ManifestFrameEntry[];
  ttlMs?: number;
}): JobManifest {
  const now = Date.now();
  const ttlMs = params.ttlMs ?? 3600_000;
  const manifest: JobManifest = {
    manifest_id: `man-${crypto.randomUUID().slice(0, 8)}`,
    job_id: params.job_id,
    creator_id: params.creator_id,
    type: params.type,
    workload: params.workload,
    poc_mode: params.poc_mode,
    total_credits: params.total_credits,
    frames: params.frames,
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + ttlMs).toISOString(),
    public_key: rawPublicKeyB64,
    signature: '',
  };
  const sig = crypto.sign(null, manifestPayloadBytes(manifest), manifestKeys.privateKey);
  manifest.signature = sig.toString('base64');
  return manifest;
}

export function verifyJobManifest(manifest: JobManifest): void {
  if (!manifest.public_key || !manifest.signature) {
    throw new Error('missing manifest public_key or signature');
  }
  const pubRaw = Buffer.from(manifest.public_key, 'base64');
  if (pubRaw.length !== 32) {
    throw new Error('invalid manifest public key length');
  }
  const sig = Buffer.from(manifest.signature, 'base64');
  if (sig.length === 0) {
    throw new Error('invalid manifest signature encoding');
  }
  const keyObj = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]),
    format: 'der',
    type: 'spki',
  });
  const ok = crypto.verify(null, manifestPayloadBytes(manifest), keyObj, sig);
  if (!ok) {
    throw new Error('manifest signature verification failed');
  }
  const expMs = Date.parse(manifest.expires_at);
  if (!Number.isNaN(expMs) && Date.now() > expMs) {
    throw new Error('manifest expired');
  }
}
