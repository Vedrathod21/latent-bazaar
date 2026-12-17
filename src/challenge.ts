import crypto from 'node:crypto';

export enum ChallengeType {
  Redundant = 'redundant',
  Seeded = 'seeded',
  SpotCheck = 'spot_check',
}

export interface Challenge {
  id: string;
  type: ChallengeType;
  seed?: string;
  redundancy?: number;
  parent_task_id?: string;
  required_hash?: string;
}

export function generateSeed(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function seededExpectedHash(imageBytes: Buffer, seedHex: string): string {
  const seed = Buffer.from(seedHex, 'hex');
  return crypto.createHash('sha256').update(imageBytes).update(seed).digest('hex');
}

export function shouldSpotCheck(rate: number): boolean {
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  const n = crypto.randomInt(0, 1_000_000);
  return n / 1_000_000 < rate;
}

export function majorityHash(hashes: string[]): { winner: string; count: number; clear: boolean } {
  const freq = new Map<string, number>();
  for (const h of hashes) {
    if (!h) continue;
    freq.set(h, (freq.get(h) ?? 0) + 1);
  }
  let winner = '';
  let count = 0;
  for (const [h, c] of freq.entries()) {
    if (c > count) {
      winner = h;
      count = c;
    }
  }
  const clear = count > Math.floor(hashes.length / 2);
  return { winner, count, clear };
}
