"""Run tiny_stem.onnx and return feature vector + hash."""
import hashlib, struct
from pathlib import Path
import numpy as np

MODEL = Path(__file__).with_name("tiny_stem.onnx")

def run(image_bytes: bytes, size=32):
    import onnxruntime as ort
    # Build a crude HxWx3 from bytes
    arr = np.frombuffer(image_bytes[: size * size * 3], dtype=np.uint8)
    if arr.size < size * size * 3:
        arr = np.pad(arr, (0, size * size * 3 - arr.size))
    img = arr.reshape(size, size, 3).astype(np.float32) / 255.0
    chw = np.transpose(img, (2, 0, 1))[None, ...]  # 1,3,H,W
    sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    feats = sess.run(None, {"input": chw})[0].flatten()
    buf = b"".join(struct.pack("<f", float(x)) for x in feats)
    return feats, hashlib.sha256(buf).hexdigest()

if __name__ == "__main__":
    f, h = run(b"\x80" * 4096)
    print("features", f[:4], "hash", h)
