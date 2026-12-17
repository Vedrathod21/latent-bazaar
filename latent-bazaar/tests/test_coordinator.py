#!/usr/bin/env python3
"""Latent Bazaar Coordinator Tests v0.4"""
import base64, hashlib, json, sys, urllib.request, urllib.error
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ai-workload"))
from tiny_conv import combine_seeded_tiny

COORD = "http://127.0.0.1:8080"

def http(method, path, data=None):
    url = COORD + path
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())
    except Exception as e:
        return 0, {"error": str(e)}

def tiny():
    return base64.b64encode(bytes(range(64))).decode()

def process(task):
    raw = base64.b64decode(task["image_base64"])
    out = bytearray(raw)
    if len(out) > 10:
        out[10] = (out[10] + 1) % 256
    out = bytes(out)
    seed = task.get("seed") or ""
    rh = combine_seeded_tiny(raw, seed) if seed else hashlib.sha256(raw).hexdigest()
    return base64.b64encode(out).decode(), hashlib.sha256(out).hexdigest(), rh

def test_health():
    code, d = http("GET", "/health")
    assert code == 200 and "0.4" in d.get("version", "")
    assert "stronger_poc" in d.get("features", [])
    print("  PASS  health v0.3")

def test_peers():
    http("POST", "/nodes/register", {
        "node_id": "p2p-node", "peer_id": "peer-test-1",
        "capabilities": ["cpu"], "addrs": ["/ip4/127.0.0.1/tcp/4001"],
        "battery_pct": 90,
    })
    code, d = http("GET", "/peers")
    assert code == 200 and d.get("count", 0) >= 1
    print("  PASS  p2p-registry")

def test_seeded_poc():
    http("POST", "/nodes/register", {"node_id": "w1", "battery_pct": 90, "peer_id": "peer-w1"})
    code, job = http("POST", "/jobs", {
        "type": "image",
        "frames": [{"name": "a.png", "image_base64": tiny()}],
        "credits": 2.0, "workload": "tiny_conv", "poc_mode": "seeded",
    })
    assert code == 201, job
    code, claim = http("POST", "/tasks/claim", {"node_id": "w1", "battery_pct": 90})
    task = claim.get("task")
    assert task and task.get("seed")
    out_b64, out_sha, rh = process(task)
    code, done = http("POST", f"/tasks/{task['task_id']}/complete", {
        "node_id": "w1", "output_base64": out_b64, "output_sha256": out_sha, "result_hash": rh,
    })
    assert code == 200, done
    assert done.get("poc_verified") is True
    print("  PASS  seeded-poc-verified")

def test_bad_poc_rejected():
    http("POST", "/nodes/register", {"node_id": "w2", "battery_pct": 90})
    code, job = http("POST", "/jobs", {
        "frames": [{"name": "b.png", "image_base64": tiny()}],
        "credits": 1.0, "workload": "tiny_conv", "poc_mode": "seeded",
    })
    claim = http("POST", "/tasks/claim", {"node_id": "w2", "battery_pct": 90})[1]
    task = claim.get("task")
    if not task:
        print("  SKIP  bad-poc (no task)")
        return
    out_b64, out_sha, _ = process(task)
    code, res = http("POST", f"/tasks/{task['task_id']}/complete", {
        "node_id": "w2", "output_base64": out_b64, "output_sha256": out_sha,
        "result_hash": "0" * 64,  # wrong
    })
    assert code == 400
    print("  PASS  bad-poc-rejected")

def test_battery():
    http("POST", "/nodes/register", {"node_id": "low", "battery_pct": 10})
    http("POST", "/jobs", {"frames": [{"name": "c.png", "image_base64": tiny()}], "credits": 1})
    code, res = http("POST", "/tasks/claim", {"node_id": "low", "battery_pct": 10})
    assert res.get("task") is None and res.get("reason") == "battery_low"
    print("  PASS  battery-refusal")

def main():
    print("Latent Bazaar Tests v0.4")
    print("-" * 40)
    if http("GET", "/health")[0] != 200:
        print("Coordinator not running")
        return 1
    test_health()
    test_peers()
    test_seeded_poc()
    test_bad_poc_rejected()
    test_battery()
    print("-" * 40)
    print("All tests passed.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
