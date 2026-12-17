import crypto from 'node:crypto';

export interface PeerRecord {
  peer_id: string;
  node_id: string;
  addrs: string[];
  capabilities: string[];
  seq: number;
  issued_at: string;
  expires_at: string;
  public_key: string;
  signature: string;
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function payloadBytes(record: PeerRecord): Buffer {
  const copy: PeerRecord = {
    peer_id: record.peer_id,
    node_id: record.node_id,
    addrs: record.addrs ?? [],
    capabilities: record.capabilities ?? [],
    seq: record.seq,
    issued_at: record.issued_at,
    expires_at: record.expires_at,
    public_key: record.public_key,
    signature: '',
  };
  return Buffer.from(JSON.stringify(copy), 'utf8');
}

export function verifyRecord(record: PeerRecord): void {
  if (!record.public_key || !record.signature) {
    throw new Error('missing public key or signature');
  }
  const pubRaw = Buffer.from(record.public_key, 'base64');
  if (pubRaw.length !== 32) {
    throw new Error('invalid public key');
  }
  const sig = Buffer.from(record.signature, 'base64');
  if (sig.length === 0) {
    throw new Error('invalid signature encoding');
  }

  const keyObj = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]),
    format: 'der',
    type: 'spki',
  });

  const payload = payloadBytes(record);
  const ok = crypto.verify(null, payload, keyObj, sig);
  if (!ok) {
    throw new Error('signature verification failed');
  }

  const expiresMs = Date.parse(record.expires_at);
  if (!Number.isNaN(expiresMs) && Date.now() > expiresMs) {
    throw new Error('record expired');
  }
}

export function createSignedRecord(
  peerId: string,
  nodeId: string,
  addrs: string[],
  capabilities: string[],
  ttlMs = 3600_000,
): PeerRecord {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(ED25519_SPKI_PREFIX.length);
  const now = Date.now();
  const rec: PeerRecord = {
    peer_id: peerId,
    node_id: nodeId,
    addrs,
    capabilities,
    seq: now,
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + ttlMs).toISOString(),
    public_key: rawPub.toString('base64'),
    signature: '',
  };
  const sig = crypto.sign(null, payloadBytes(rec), privateKey);
  rec.signature = sig.toString('base64');
  return rec;
}
