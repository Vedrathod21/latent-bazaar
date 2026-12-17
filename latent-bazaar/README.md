# Latent Bazaar

**Version:** MVP v0.4.0 · **Cloud Dynasty**

## v0.4 Highlights (Verified)

| Feature | Status |
|---------|--------|
| Signed peer records (ed25519) | ✅ `POST /peers/record` |
| Stream transfer (libp2p-ready framing) | ✅ `/stream/put|get|info` |
| Majority quorum + challenge tournaments | ✅ `GET /quorum/{job_id}` |
| ONNX tiny_stem model + Mobile scaffold | ✅ `ai-workload/onnx/` + Kotlin runner |
| Real-device integration pack | ✅ `scripts/device/` |
| Prior: PoC seeded/redundant, leases, ledger, battery/thermal | ✅ |

## Quick start

```bash
cd coordinator && go mod tidy && go run .
python3 tests/test_v04.py
python3 tests/test_coordinator.py
python3 simulator/five_phone_sim.py
# Quorum:
curl -s http://127.0.0.1:8080/quorum/<job_id> | jq .
```

## Honest scope

- Stream hub uses TCP length-prefixed frames with protocol IDs matching future libp2p streams; full go-libp2p host is the production swap.
- ONNX Android path is a scaffold (Gradle dep + assets); sim uses onnxruntime CPU.
- Device pack is a checklist + smoke scripts — run on real hardware to complete acceptance.

## License
MIT
