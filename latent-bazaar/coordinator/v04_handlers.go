package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"time"

	"github.com/cloud-dynasty/latent-bazaar/coordinator/identity"
	"github.com/cloud-dynasty/latent-bazaar/coordinator/p2p"
	"github.com/cloud-dynasty/latent-bazaar/coordinator/quorum"
	"github.com/cloud-dynasty/latent-bazaar/coordinator/stream"
)

var streamHub = stream.NewHub()

func startStreamHub() {
	_ = streamHub.Listen("127.0.0.1:0")
}

func streamInfoHandler(w http.ResponseWriter, r *http.Request) {
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"protocol": stream.ProtocolTransfer,
		"addr":     streamHub.Addr(),
		"note":     "Length-prefixed frames; production transport = libp2p NewStream",
	})
}

func streamPutHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		CID  string `json:"cid"`
		Data string `json:"data_base64"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.CID == "" {
		respondError(w, http.StatusBadRequest, "cid and data_base64 required")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.Data)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid base64")
		return
	}
	streamHub.Put(req.CID, raw)
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"message": "stored", "cid": req.CID, "size": len(raw),
		"fetch_hint": map[string]string{
			"mode": "stream", "addr": streamHub.Addr(), "protocol": stream.ProtocolTransfer,
		},
	})
}

func streamGetHandler(w http.ResponseWriter, r *http.Request) {
	cid := r.URL.Query().Get("cid")
	if cid == "" {
		respondError(w, http.StatusBadRequest, "cid query required")
		return
	}
	if remote := r.URL.Query().Get("addr"); remote != "" {
		data, err := stream.Fetch(remote, cid)
		if err != nil {
			respondError(w, http.StatusBadGateway, err.Error())
			return
		}
		respondJSON(w, http.StatusOK, map[string]interface{}{
			"cid": cid, "data_base64": base64.StdEncoding.EncodeToString(data), "size": len(data),
		})
		return
	}
	data, ok := streamHub.Get(cid)
	if !ok {
		respondError(w, http.StatusNotFound, "cid not found")
		return
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"cid": cid, "data_base64": base64.StdEncoding.EncodeToString(data), "size": len(data),
	})
}

func peerRecordHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var rec identity.PeerRecord
	if err := json.NewDecoder(r.Body).Decode(&rec); err != nil {
		respondError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if err := identity.VerifyRecord(&rec); err != nil {
		respondError(w, http.StatusUnauthorized, "invalid peer record: "+err.Error())
		return
	}
	store.Peers.Upsert(&p2p.Peer{
		PeerID: rec.PeerID, NodeID: rec.NodeID, Addrs: rec.Addrs,
		Protocols:    []string{stream.ProtocolTransfer, stream.ProtocolCompute},
		Capabilities: rec.Capabilities,
		LastSeen:     time.Now(),
	})
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"message": "signed peer record accepted",
		"peer_id": rec.PeerID, "node_id": rec.NodeID, "seq": rec.Seq,
	})
}

func quorumJobHandler(w http.ResponseWriter, r *http.Request) {
	parts := splitPath(r.URL.Path)
	// Expect /jobs/{id}/quorum → parts ["jobs", "{id}", "quorum"]
	if len(parts) < 3 || parts[2] != "quorum" {
		// also allow /quorum/{job_id}
		if len(parts) >= 2 && parts[0] == "quorum" {
			// ok
		} else if len(parts) < 2 {
			respondError(w, http.StatusBadRequest, "job_id required")
			return
		}
	}
	jobID := parts[1]
	store.mu.RLock()
	defer store.mu.RUnlock()
	job, ok := store.Jobs[jobID]
	if !ok {
		respondError(w, http.StatusNotFound, "job not found")
		return
	}
	groups := map[string][]quorum.Result{}
	for _, t := range job.Tasks {
		if t.Status != "completed" {
			continue
		}
		key := t.TaskID
		if t.ParentTaskID != "" {
			key = t.ParentTaskID
		}
		h := t.ResultHash
		if h == "" {
			h = t.OutputSHA256
		}
		groups[key] = append(groups[key], quorum.Result{
			TaskID: t.TaskID, NodeID: t.AssignedTo, Hash: h, IsPrimary: !t.IsChallenge,
		})
	}
	cfg := quorum.DefaultConfig()
	rounds, avg, allClear := quorum.RunTournament(groups, cfg)
	outRounds := []map[string]interface{}{}
	for _, rd := range rounds {
		outRounds = append(outRounds, map[string]interface{}{
			"group_id": rd.GroupID,
			"decision": map[string]interface{}{
				"winner_hash":    rd.Decision.WinnerHash,
				"votes":          rd.Decision.Votes,
				"total":          rd.Decision.Total,
				"clear_majority": rd.Decision.ClearMajority,
				"score":          rd.Decision.Score,
				"supporters":     rd.Decision.Supporters,
				"dissenters":     rd.Decision.Dissenters,
			},
		})
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"job_id": jobID, "avg_score": avg, "all_clear_majority": allClear,
		"rounds": outRounds, "config": cfg,
	})
}
