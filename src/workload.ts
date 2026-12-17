import crypto from 'node:crypto';

export enum AIWorkloadType {
  SeededHash = 'seeded_hash',
  TinyConv = 'tiny_conv',
  GrayscalePixel = 'grayscale_pixel',
  ONNXPlaceholder = 'onnx_mobile',
}

export interface TinyConvResult {
  feature_hash: string;
  features?: number[];
  width: number;
  height: number;
}

export function runSeededHash(image: Buffer, seed: Buffer): string {
  return crypto.createHash('sha256').update(image).update(seed).digest('hex');
}

export function runGrayscalePixel(image: Buffer): Buffer {
  const out = Buffer.alloc(image.length);
  for (let i = 0; i + 2 < image.length; i += 3) {
    const lum = Math.round(0.299 * image[i] + 0.587 * image[i + 1] + 0.114 * image[i + 2]);
    out[i] = lum;
    out[i + 1] = lum;
    out[i + 2] = lum;
  }
  const rem = image.length % 3;
  for (let i = image.length - rem; i < image.length; i++) {
    out[i] = image[i];
  }
  return out;
}

export function runTinyConv(image: Buffer): TinyConvResult {
  if (image.length === 0) {
    const emptyHash = crypto.createHash('sha256').update('empty').digest('hex');
    return { feature_hash: emptyHash, width: 0, height: 0 };
  }

  let w = Math.floor(Math.sqrt(image.length));
  if (w < 8) {
    w = 8;
  }
  let h = Math.floor(image.length / w);
  if (h < 1) {
    h = 1;
  }

  const kernel = [-1, 0, 1];
  const channels = 8;
  const features = new Array<number>(channels).fill(0);

  for (let c = 0; c < channels; c++) {
    let sum = 0;
    let count = 0;
    const offset = c * 3;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (idx + 1 >= image.length) {
          break;
        }
        let acc = 0;
        for (let k = -1; k <= 1; k++) {
          const pi = idx + k;
          if (pi < 0 || pi >= image.length) {
            continue;
          }
          const sample = image[(pi + offset) % image.length];
          acc += sample * kernel[k + 1];
        }
        if (acc < 0) {
          acc = 0;
        }
        sum += acc;
        count++;
      }
    }
    if (count > 0) {
      features[c] = sum / count;
    }
  }

  const buf = Buffer.alloc(channels * 8);
  for (let i = 0; i < features.length; i++) {
    buf.writeDoubleLE(features[i], i * 8);
  }
  const digest = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    feature_hash: digest,
    features,
    width: w,
    height: h,
  };
}

export function combineSeededTiny(image: Buffer, seed: Buffer): string {
  const res = runTinyConv(image);
  return crypto
    .createHash('sha256')
    .update(Buffer.from(res.feature_hash, 'utf8'))
    .update(seed)
    .digest('hex');
}
