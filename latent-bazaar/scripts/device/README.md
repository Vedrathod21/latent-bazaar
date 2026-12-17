# Real-device multi-phone integration pack (v0.4)

## Prerequisites
- 2–5 Android phones on the same Wi-Fi LAN
- Coordinator machine IP reachable (e.g. `192.168.1.10:8080`)
- USB debugging optional (for logcat)

## Steps
1. Start coordinator on LAN interface:
   ```bash
   LB_DB_PATH=./prod.db go run .
   # firewall: allow 8080/tcp and stream port from /stream/info
   ```
2. Set `COORDINATOR` in `ComputeForegroundService` / build config to `http://<LAN-IP>:8080`
3. Install APK on each phone; grant notification permission
4. Register each device (app does this on start) with unique `NODE_ID`
5. Submit a hybrid job from a creator client or curl
6. Watch `/jobs/{id}` and `/quorum/{id}`

## ADB helpers
```bash
./scripts/device/adb_multi_log.sh
./scripts/device/smoke_lan.sh http://192.168.1.10:8080
```

## Acceptance checklist
- [ ] All phones register with battery + peer_id
- [ ] Signed peer records accepted (`POST /peers/record`)
- [ ] Stream put/get works on LAN
- [ ] Hybrid job completes; quorum all_clear_majority=true
- [ ] Low battery phone refuses tasks
- [ ] Thermal critical refuses tasks
- [ ] Credits persist across coordinator restart
