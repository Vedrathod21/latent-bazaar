"""
Latent Bazaar v0.3 — TinyConv + Seeded PoC workload (Python mirror of Go)
Must stay byte-compatible with coordinator/workload/ai_workload.go
"""
import hashlib
import struct
import math

def run_tiny_conv(image: bytes) -> str:
    if not image:
        return hashlib.sha256(b"empty").hexdigest()
    w = int(math.sqrt(len(image)))
    if w < 8:
        w = 8
    h = max(1, len(image) // w)
    kernel = [-1.0, 0.0, 1.0]
    channels = 8
    features = []
    for c in range(channels):
        total = 0.0
        count = 0
        offset = c * 3
        for y in range(1, h - 1):
            for x in range(1, w - 1):
                idx = y * w + x
                if idx + 1 >= len(image):
                    break
                acc = 0.0
                for k in (-1, 0, 1):
                    pi = idx + k
                    if 0 <= pi < len(image):
                        sample = float(image[(pi + offset) % len(image)])
                        acc += sample * kernel[k + 1]
                if acc < 0:
                    acc = 0.0
                total += acc
                count += 1
        features.append(total / count if count else 0.0)
    buf = b"".join(struct.pack("<d", f) for f in features)
    return hashlib.sha256(buf).hexdigest()

def combine_seeded_tiny(image: bytes, seed_hex: str) -> str:
    feat = run_tiny_conv(image)
    seed = bytes.fromhex(seed_hex)
    h = hashlib.sha256()
    h.update(feat.encode("ascii"))
    h.update(seed)
    return h.hexdigest()

def run_seeded_hash(image: bytes, seed_hex: str) -> str:
    seed = bytes.fromhex(seed_hex)
    h = hashlib.sha256()
    h.update(image)
    h.update(seed)
    return h.hexdigest()
