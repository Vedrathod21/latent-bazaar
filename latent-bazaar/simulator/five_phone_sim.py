#!/usr/bin/env python3
"""Latent Bazaar v0.3 — Multi-device simulator with stronger PoC + AI workload."""
import base64, hashlib, io, json, sys, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ai-workload"))
from tiny_conv import combine_seeded_tiny, run_tiny_conv

try:
    from PIL import Image
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

COORD = "http://127.0.0.1:8080"
NODES = [f"phone-{i:02d}" for i in range(1, 6)]

def http_json(method, path, data=None):
    url = COORD + path
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"error": str(e), "status": e.code}
    except Exception as e:
        return {"error": str(e)}

def create_image(color=(80, 140, 200), size=(48, 48)):
    if HAS_PIL:
        img = Image.new("RGB", size, color)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return base64.b64encode(buf.getvalue()).decode()
    return base64.b64encode(bytes([color[0], color[1], color[2]] * 64)).decode()

def process_task(task):
    img_b64 = task["image_base64"]
    raw = base64.b64decode(img_b64)
    # Deterministic visual transform (grayscale-ish)
    out = bytearray(raw)
    if len(out) > 20:
        out[10] = (out[10] + 1) % 256
        out[15] = (out[15] + 2) % 256
    out_bytes = bytes(out)
    out_b64 = base64.b64encode(out_bytes).decode()
    out_sha = hashlib.sha256(out_bytes).hexdigest()
    seed = task.get("seed") or ""
    wl = task.get("workload") or "tiny_conv"
    if seed:
        result_hash = combine_seeded_tiny(raw, seed)
    else:
        result_hash = run_tiny_conv(raw)
    return out_b64, out_sha, result_hash

def register(node_id, battery=85):
    return http_json("POST", "/nodes/register", {
        "node_id": node_id, "device": "Android-Sim",
        "battery_pct": battery, "thermal_state": "nominal",
        "peer_id": f"peer-{node_id}",
        "capabilities": ["cpu", "tiny_conv", "seeded_hash"],
        "addrs": [f"/ip4/10.0.0.{int(node_id[-2:])}/tcp/4001"],
    })

def worker(node_id, max_idle=15, battery=80):
    idle = 0
    while idle < max_idle:
        res = http_json("POST", "/tasks/claim", {
            "node_id": node_id, "battery_pct": battery, "thermal_state": "nominal",
        })
        if res.get("reason"):
            idle += 1
            time.sleep(0.2)
            continue
        task = res.get("task")
        if not task:
            idle += 1
            time.sleep(0.25)
            continue
        idle = 0
        tid = task["task_id"]
        print(f"  [{node_id}] Claim {tid} chal={task.get('is_challenge')} wl={task.get('workload')}")
        time.sleep(0.08)
        out_b64, out_sha, result_hash = process_task(task)
        done = http_json("POST", f"/tasks/{tid}/complete", {
            "node_id": node_id, "output_base64": out_b64, "output_sha256": out_sha,
            "result_hash": result_hash, "battery_pct": battery, "thermal_state": "nominal",
        })
        if "error" in done:
            print(f"  [{node_id}] FAIL {tid}: {done.get('error')}")
        else:
            print(f"  [{node_id}] ✓ {tid} +{done.get('credits_earned')} PoC={done.get('poc_verified')} rep={done.get('reputation')}")
    print(f"  [{node_id}] done")

def main():
    print("=" * 66)
    print("  LATENT BAZAAR v0.3 — MULTI-DEVICE + PoC + AI WORKLOAD")
    print("  Cloud Dynasty")
    print("=" * 66)
    h = http_json("GET", "/health")
    if "error" in h:
        print("Coordinator down:", h)
        return 1
    print(f"[OK] v{h.get('version')} features={h.get('features')}")

    print("\n--- Register 5 peers ---")
    for n in NODES:
        r = register(n, battery=88)
        print(f"  {n}: {r.get('message')}")

    peers = http_json("GET", "/peers")
    print(f"[P2P] peers registered: {peers.get('count')}")

    print("\n--- Create hybrid PoC job (tiny_conv) ---")
    colors = [(200, 60, 60), (60, 200, 60), (60, 60, 200), (200, 200, 60), (200, 60, 200)]
    frames = [{"name": f"f{i+1:04d}.png", "image_base64": create_image(c)} for i, c in enumerate(colors)]
    job = http_json("POST", "/jobs", {
        "type": "image", "frames": frames, "credits": 10.0,
        "workload": "tiny_conv", "poc_mode": "hybrid", "creator_id": "creator-v3",
    })
    if "error" in job:
        print("Job fail:", job)
        return 1
    job_id = job["job_id"]
    print(f"[OK] {job_id} tasks={job['tasks']} workload={job.get('workload')} poc={job.get('poc_mode')}")

    print("\n--- Workers ---")
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(lambda n: worker(n), NODES))

    print("\n--- Job status ---")
    j = http_json("GET", f"/jobs/{job_id}")
    print(json.dumps({
        "status": j.get("status"), "awarded": j.get("awarded_credits"),
        "workload": j.get("workload"), "poc_mode": j.get("poc_mode"),
        "task_count": j.get("task_count"),
    }, indent=2))

    # PoC stats
    tasks = j.get("tasks") or {}
    primary_ok = sum(1 for t in tasks.values() if not t.get("is_challenge") and t.get("status") == "completed")
    chal_ok = sum(1 for t in tasks.values() if t.get("is_challenge") and t.get("poc_verified") is True)
    chal_fail = sum(1 for t in tasks.values() if t.get("is_challenge") and t.get("poc_verified") is False)
    print(f"Primary completed: {primary_ok}  Challenge MATCH: {chal_ok}  MISMATCH: {chal_fail}")

    print("\n--- Nodes ---")
    for n in sorted(http_json("GET", "/nodes").get("nodes", []), key=lambda x: x["node_id"]):
        if n["node_id"].startswith("phone-"):
            print(f"  {n['node_id']}: credits={n['credits']} rep={n.get('reputation', 1):.2f} peer={n.get('peer_id')}")

    print("\n" + "=" * 66)
    criteria = [
        ("v0.3 coordinator", "0.3" in str(h.get("version", ""))),
        ("P2P registry has peers", (peers.get("count") or 0) >= 5),
        ("Hybrid job created", job.get("tasks", 0) > 5),
        ("Primary tasks done", primary_ok >= 5),
        ("Credits awarded", (j.get("awarded_credits") or 0) >= 8),
        ("Stronger PoC features present", "stronger_poc" in (h.get("features") or [])),
    ]
    ok = all(c[1] for c in criteria)
    for name, passed in criteria:
        print(f"  [{'PASS' if passed else 'FAIL'}] {name}")
    print("\n✅ v0.3 SIM OK" if ok else "\n❌ failures")
    return 0 if ok else 1

if __name__ == "__main__":
    raise SystemExit(main())
