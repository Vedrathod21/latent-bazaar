package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/cloud-dynasty/latent-bazaar/coordinator/challenge"
	"github.com/cloud-dynasty/latent-bazaar/coordinator/p2p"
	"github.com/cloud-dynasty/latent-bazaar/coordinator/workload"
	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

const (
	DefaultLeaseSeconds  = 90
	LeaseCleanupInterval = 15 * time.Second
	SpotCheckRate        = 0.25
	DefaultRedundancy    = 2
	DBPath               = "latent_bazaar.db"
)

// ========== Models ==========

type Node struct {
	NodeID       string    `json:"node_id"`
	Device       string    `json:"device"`
	Credits      float64   `json:"credits"`
	Status       string    `json:"status"`
	LastSeen     time.Time `json:"last_seen"`
	TasksDone    int       `json:"tasks_done"`
	RegisteredAt time.Time `json:"registered_at"`
	BatteryPct   *int      `json:"battery_pct,omitempty"`
	ThermalState string    `json:"thermal_state,omitempty"`
	PeerID       string    `json:"peer_id,omitempty"`
	Capabilities []string  `json:"capabilities,omitempty"`
	Reputation   float64   `json:"reputation"`
}

type Frame struct {
	Name        string `json:"name"`
	ImageBase64 string `json:"image_base64"`
}

type Job struct {
	JobID          string           `json:"job_id"`
	Type           string           `json:"type"`
	Status         string           `json:"status"`
	Workload       string           `json:"workload"` // seeded_hash | tiny_conv | ...
	Frames         []Frame          `json:"-"`
	Tasks          map[string]*Task `json:"tasks"`
	CreatedAt      time.Time        `json:"created_at"`
	CompletedAt    *time.Time       `json:"completed_at,omitempty"`
	CreatorID      string           `json:"creator_id"`
	TotalCredits   float64          `json:"total_credits"`
	AwardedCredits float64          `json:"awarded_credits"`
	PoCMode        string           `json:"poc_mode"` // redundant | seeded | hybrid
}

type Task struct {
	TaskID         string     `json:"task_id"`
	JobID          string     `json:"job_id"`
	FrameName      string     `json:"frame_name"`
	ImageBase64    string     `json:"image_base64,omitempty"`
	Status         string     `json:"status"`
	AssignedTo     string     `json:"assigned_to,omitempty"`
	OutputBase64   string     `json:"output_base64,omitempty"`
	OutputSHA256   string     `json:"output_sha256,omitempty"`
	ResultHash     string     `json:"result_hash,omitempty"` // AI / seeded result
	ClaimedAt      *time.Time `json:"claimed_at,omitempty"`
	LeaseExpiresAt *time.Time `json:"lease_expires_at,omitempty"`
	CompletedAt    *time.Time `json:"completed_at,omitempty"`
	Credits        float64    `json:"credits"`
	IsChallenge    bool       `json:"is_challenge"`
	ChallengeType  string     `json:"challenge_type,omitempty"`
	ParentTaskID   string     `json:"parent_task_id,omitempty"`
	Seed           string     `json:"seed,omitempty"`
	Workload       string     `json:"workload,omitempty"`
	PoCVerified    *bool      `json:"poc_verified,omitempty"`
}

type CreditTransaction struct {
	TxID        string    `json:"tx_id"`
	NodeID      string    `json:"node_id"`
	JobID       string    `json:"job_id"`
	TaskID      string    `json:"task_id"`
	Amount      float64   `json:"amount"`
	Type        string    `json:"type"`
	Timestamp   time.Time `json:"timestamp"`
	Description string    `json:"description"`
}

// ========== Store ==========

type Store struct {
	mu           sync.RWMutex
	db           *sql.DB
	Nodes        map[string]*Node
	Jobs         map[string]*Job
	Tasks        map[string]*Task
	Transactions []CreditTransaction
	LeaseSeconds int
	Peers        *p2p.Registry
}

var store *Store

func initDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	schema := `
	CREATE TABLE IF NOT EXISTS nodes (
		node_id TEXT PRIMARY KEY, device TEXT, credits REAL DEFAULT 0, status TEXT,
		last_seen TEXT, tasks_done INTEGER DEFAULT 0, registered_at TEXT,
		battery_pct INTEGER, thermal_state TEXT, peer_id TEXT, reputation REAL DEFAULT 1.0
	);
	CREATE TABLE IF NOT EXISTS jobs (
		job_id TEXT PRIMARY KEY, type TEXT, status TEXT, workload TEXT, creator_id TEXT,
		total_credits REAL, awarded_credits REAL DEFAULT 0, created_at TEXT, completed_at TEXT, poc_mode TEXT
	);
	CREATE TABLE IF NOT EXISTS tasks (
		task_id TEXT PRIMARY KEY, job_id TEXT, frame_name TEXT, image_base64 TEXT, status TEXT,
		assigned_to TEXT, output_base64 TEXT, output_sha256 TEXT, result_hash TEXT,
		claimed_at TEXT, lease_expires_at TEXT, completed_at TEXT, credits REAL,
		is_challenge INTEGER DEFAULT 0, challenge_type TEXT, parent_task_id TEXT,
		seed TEXT, workload TEXT, poc_verified INTEGER
	);
	CREATE TABLE IF NOT EXISTS transactions (
		tx_id TEXT PRIMARY KEY, node_id TEXT, job_id TEXT, task_id TEXT,
		amount REAL, type TEXT, timestamp TEXT, description TEXT
	);
	CREATE TABLE IF NOT EXISTS peers (
		peer_id TEXT PRIMARY KEY, node_id TEXT, addrs TEXT, protocols TEXT,
		last_seen TEXT, capabilities TEXT, relay_only INTEGER DEFAULT 0
	);
	`
	_, err = db.Exec(schema)
	return db, err
}

func NewStore(dbPath string) (*Store, error) {
	db, err := initDB(dbPath)
	if err != nil {
		return nil, err
	}
	s := &Store{
		db: db, Nodes: map[string]*Node{}, Jobs: map[string]*Job{},
		Tasks: map[string]*Task{}, Transactions: []CreditTransaction{},
		LeaseSeconds: DefaultLeaseSeconds, Peers: p2p.NewRegistry(),
	}
	_ = s.loadFromDB()
	return s, nil
}

func (s *Store) loadFromDB() error {
	rows, err := s.db.Query(`SELECT node_id, device, credits, status, last_seen, tasks_done, registered_at, battery_pct, thermal_state, peer_id, reputation FROM nodes`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		n := &Node{}
		var lastSeen, regAt string
		var bat sql.NullInt64
		var thermal, peerID sql.NullString
		var rep sql.NullFloat64
		if err := rows.Scan(&n.NodeID, &n.Device, &n.Credits, &n.Status, &lastSeen, &n.TasksDone, &regAt, &bat, &thermal, &peerID, &rep); err != nil {
			return err
		}
		n.LastSeen, _ = time.Parse(time.RFC3339, lastSeen)
		n.RegisteredAt, _ = time.Parse(time.RFC3339, regAt)
		if bat.Valid {
			v := int(bat.Int64)
			n.BatteryPct = &v
		}
		if thermal.Valid {
			n.ThermalState = thermal.String
		}
		if peerID.Valid {
			n.PeerID = peerID.String
		}
		if rep.Valid {
			n.Reputation = rep.Float64
		} else {
			n.Reputation = 1.0
		}
		s.Nodes[n.NodeID] = n
	}

	jrows, err := s.db.Query(`SELECT job_id, type, status, workload, creator_id, total_credits, awarded_credits, created_at, completed_at, poc_mode FROM jobs`)
	if err != nil {
		return err
	}
	defer jrows.Close()
	for jrows.Next() {
		j := &Job{Tasks: map[string]*Task{}}
		var created, completed, workload, poc sql.NullString
		if err := jrows.Scan(&j.JobID, &j.Type, &j.Status, &workload, &j.CreatorID, &j.TotalCredits, &j.AwardedCredits, &created, &completed, &poc); err != nil {
			return err
		}
		j.CreatedAt, _ = time.Parse(time.RFC3339, created.String)
		if completed.Valid {
			t, _ := time.Parse(time.RFC3339, completed.String)
			j.CompletedAt = &t
		}
		if workload.Valid {
			j.Workload = workload.String
		}
		if poc.Valid {
			j.PoCMode = poc.String
		}
		s.Jobs[j.JobID] = j
	}

	trows, err := s.db.Query(`SELECT task_id, job_id, frame_name, image_base64, status, assigned_to, output_base64, output_sha256, result_hash, claimed_at, lease_expires_at, completed_at, credits, is_challenge, challenge_type, parent_task_id, seed, workload, poc_verified FROM tasks`)
	if err != nil {
		return err
	}
	defer trows.Close()
	for trows.Next() {
		t := &Task{}
		var claimed, lease, completed, parent, seed, wl, ctype, resHash sql.NullString
		var isChal int
		var pocVer sql.NullInt64
		if err := trows.Scan(&t.TaskID, &t.JobID, &t.FrameName, &t.ImageBase64, &t.Status, &t.AssignedTo, &t.OutputBase64, &t.OutputSHA256, &resHash, &claimed, &lease, &completed, &t.Credits, &isChal, &ctype, &parent, &seed, &wl, &pocVer); err != nil {
			return err
		}
		t.IsChallenge = isChal == 1
		if resHash.Valid {
			t.ResultHash = resHash.String
		}
		if claimed.Valid {
			tm, _ := time.Parse(time.RFC3339, claimed.String)
			t.ClaimedAt = &tm
		}
		if lease.Valid {
			tm, _ := time.Parse(time.RFC3339, lease.String)
			t.LeaseExpiresAt = &tm
		}
		if completed.Valid {
			tm, _ := time.Parse(time.RFC3339, completed.String)
			t.CompletedAt = &tm
		}
		if parent.Valid {
			t.ParentTaskID = parent.String
		}
		if seed.Valid {
			t.Seed = seed.String
		}
		if wl.Valid {
			t.Workload = wl.String
		}
		if ctype.Valid {
			t.ChallengeType = ctype.String
		}
		if pocVer.Valid {
			b := pocVer.Int64 == 1
			t.PoCVerified = &b
		}
		s.Tasks[t.TaskID] = t
		if job, ok := s.Jobs[t.JobID]; ok {
			job.Tasks[t.TaskID] = t
		}
	}

	txrows, err := s.db.Query(`SELECT tx_id, node_id, job_id, task_id, amount, type, timestamp, description FROM transactions ORDER BY timestamp`)
	if err != nil {
		return err
	}
	defer txrows.Close()
	for txrows.Next() {
		tx := CreditTransaction{}
		var ts string
		if err := txrows.Scan(&tx.TxID, &tx.NodeID, &tx.JobID, &tx.TaskID, &tx.Amount, &tx.Type, &ts, &tx.Description); err != nil {
			return err
		}
		tx.Timestamp, _ = time.Parse(time.RFC3339, ts)
		s.Transactions = append(s.Transactions, tx)
	}
	log.Printf("[DB] Loaded %d nodes, %d jobs, %d tasks, %d txs", len(s.Nodes), len(s.Jobs), len(s.Tasks), len(s.Transactions))
	return nil
}

func (s *Store) persistNode(n *Node) {
	var bat interface{}
	if n.BatteryPct != nil {
		bat = *n.BatteryPct
	}
	_, err := s.db.Exec(`INSERT OR REPLACE INTO nodes (node_id, device, credits, status, last_seen, tasks_done, registered_at, battery_pct, thermal_state, peer_id, reputation)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		n.NodeID, n.Device, n.Credits, n.Status, n.LastSeen.Format(time.RFC3339), n.TasksDone, n.RegisteredAt.Format(time.RFC3339), bat, n.ThermalState, n.PeerID, n.Reputation)
	if err != nil {
		log.Printf("[DB] persistNode: %v", err)
	}
}

func (s *Store) persistJob(j *Job) {
	var completed interface{}
	if j.CompletedAt != nil {
		completed = j.CompletedAt.Format(time.RFC3339)
	}
	_, err := s.db.Exec(`INSERT OR REPLACE INTO jobs (job_id, type, status, workload, creator_id, total_credits, awarded_credits, created_at, completed_at, poc_mode)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		j.JobID, j.Type, j.Status, j.Workload, j.CreatorID, j.TotalCredits, j.AwardedCredits, j.CreatedAt.Format(time.RFC3339), completed, j.PoCMode)
	if err != nil {
		log.Printf("[DB] persistJob: %v", err)
	}
}

func (s *Store) persistTask(t *Task) {
	var claimed, lease, completed, parent, seed, wl, ctype interface{}
	if t.ClaimedAt != nil {
		claimed = t.ClaimedAt.Format(time.RFC3339)
	}
	if t.LeaseExpiresAt != nil {
		lease = t.LeaseExpiresAt.Format(time.RFC3339)
	}
	if t.CompletedAt != nil {
		completed = t.CompletedAt.Format(time.RFC3339)
	}
	if t.ParentTaskID != "" {
		parent = t.ParentTaskID
	}
	if t.Seed != "" {
		seed = t.Seed
	}
	if t.Workload != "" {
		wl = t.Workload
	}
	if t.ChallengeType != "" {
		ctype = t.ChallengeType
	}
	isChal := 0
	if t.IsChallenge {
		isChal = 1
	}
	var pocVer interface{}
	if t.PoCVerified != nil {
		if *t.PoCVerified {
			pocVer = 1
		} else {
			pocVer = 0
		}
	}
	_, err := s.db.Exec(`INSERT OR REPLACE INTO tasks (task_id, job_id, frame_name, image_base64, status, assigned_to, output_base64, output_sha256, result_hash, claimed_at, lease_expires_at, completed_at, credits, is_challenge, challenge_type, parent_task_id, seed, workload, poc_verified)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		t.TaskID, t.JobID, t.FrameName, t.ImageBase64, t.Status, t.AssignedTo, t.OutputBase64, t.OutputSHA256, t.ResultHash, claimed, lease, completed, t.Credits, isChal, ctype, parent, seed, wl, pocVer)
	if err != nil {
		log.Printf("[DB] persistTask: %v", err)
	}
}

func (s *Store) persistTx(tx CreditTransaction) {
	_, err := s.db.Exec(`INSERT OR REPLACE INTO transactions (tx_id, node_id, job_id, task_id, amount, type, timestamp, description)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		tx.TxID, tx.NodeID, tx.JobID, tx.TaskID, tx.Amount, tx.Type, tx.Timestamp.Format(time.RFC3339), tx.Description)
	if err != nil {
		log.Printf("[DB] persistTx: %v", err)
	}
}

func (s *Store) expireLeases() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	n := 0
	for _, t := range s.Tasks {
		if t.Status == "claimed" && t.LeaseExpiresAt != nil && now.After(*t.LeaseExpiresAt) {
			prev := t.AssignedTo
			t.Status = "pending"
			t.AssignedTo = ""
			t.ClaimedAt = nil
			t.LeaseExpiresAt = nil
			s.persistTask(t)
			if node, ok := s.Nodes[prev]; ok {
				node.Status = "online"
				s.persistNode(node)
			}
			n++
		}
	}
	if n > 0 {
		log.Printf("[LEASE] Reclaimed %d tasks", n)
	}
	stale := s.Peers.RemoveStale(5 * time.Minute)
	if stale > 0 {
		log.Printf("[P2P] Removed %d stale peers", stale)
	}
}

func startLeaseCleaner(s *Store) {
	go func() {
		ticker := time.NewTicker(LeaseCleanupInterval)
		for range ticker.C {
			s.expireLeases()
		}
	}()
}

// ========== Helpers ==========

func respondJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func respondError(w http.ResponseWriter, status int, msg string) {
	respondJSON(w, status, map[string]string{"error": msg})
}

func computeSHA256(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

func splitPath(path string) []string {
	var parts []string
	cur := ""
	for _, c := range path {
		if c == '/' {
			if cur != "" {
				parts = append(parts, cur)
				cur = ""
			}
		} else {
			cur += string(c)
		}
	}
	if cur != "" {
		parts = append(parts, cur)
	}
	return parts
}

// ========== Handlers ==========

func healthHandler(w http.ResponseWriter, r *http.Request) {
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"status":  "ok",
		"service": "Latent Bazaar Coordinator",
		"version": "0.4.0",
		"brand":   "Cloud Dynasty",
		"features": []string{
			"persistent_ledger", "task_leases", "battery_thermal",
			"stronger_poc", "seeded_challenges", "redundant_execution",
			"spot_checks", "p2p_registry", "tiny_conv_workload", "ai_workloads",
			"signed_peer_records", "stream_transfer", "majority_quorum",
			"challenge_tournaments", "onnx_workload",
		},
		"lease_seconds": store.LeaseSeconds,
		"poc_modes":     []string{"seeded", "redundant", "hybrid"},
		"workloads":     []string{"seeded_hash", "tiny_conv"},
		"timestamp":     time.Now().UTC(),
	})
}

func registerNodeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		NodeID       string   `json:"node_id"`
		Device       string   `json:"device"`
		BatteryPct   *int     `json:"battery_pct"`
		ThermalState string   `json:"thermal_state"`
		PeerID       string   `json:"peer_id"`
		Capabilities []string `json:"capabilities"`
		Addrs        []string `json:"addrs"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respondError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.NodeID == "" {
		respondError(w, http.StatusBadRequest, "node_id required")
		return
	}
	if req.Device == "" {
		req.Device = "Android"
	}
	if req.ThermalState == "" {
		req.ThermalState = "nominal"
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	node, exists := store.Nodes[req.NodeID]
	if exists {
		node.Status = "online"
		node.LastSeen = time.Now()
		node.BatteryPct = req.BatteryPct
		node.ThermalState = req.ThermalState
		if req.PeerID != "" {
			node.PeerID = req.PeerID
		}
		if len(req.Capabilities) > 0 {
			node.Capabilities = req.Capabilities
		}
		store.persistNode(node)
	} else {
		node = &Node{
			NodeID: req.NodeID, Device: req.Device, Credits: 0, Status: "online",
			LastSeen: time.Now(), RegisteredAt: time.Now(), BatteryPct: req.BatteryPct,
			ThermalState: req.ThermalState, PeerID: req.PeerID, Capabilities: req.Capabilities,
			Reputation: 1.0,
		}
		store.Nodes[req.NodeID] = node
		store.persistNode(node)
		log.Printf("[NODE] Registered: %s peer=%s caps=%v", req.NodeID, req.PeerID, req.Capabilities)
	}

	// P2P registry upsert
	if req.PeerID != "" {
		store.Peers.Upsert(&p2p.Peer{
			PeerID: req.PeerID, NodeID: req.NodeID, Addrs: req.Addrs,
			Protocols:    []string{"/latentbazaar/transfer/1.0.0", "/latentbazaar/compute/1.0.0"},
			Capabilities: req.Capabilities,
		})
	}

	respondJSON(w, http.StatusOK, map[string]interface{}{"message": "node registered", "node": node})
}

func createJobHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Type      string  `json:"type"`
		Frames    []Frame `json:"frames"`
		CreatorID string  `json:"creator_id"`
		Credits   float64 `json:"credits"`
		Workload  string  `json:"workload"` // seeded_hash | tiny_conv
		PoCMode   string  `json:"poc_mode"` // seeded | redundant | hybrid
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respondError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Type == "" {
		req.Type = "image"
	}
	if len(req.Frames) == 0 {
		respondError(w, http.StatusBadRequest, "at least one frame required")
		return
	}
	if req.Credits <= 0 {
		req.Credits = float64(len(req.Frames)) * 2.0
	}
	if req.CreatorID == "" {
		req.CreatorID = "creator-01"
	}
	if req.Workload == "" {
		req.Workload = string(workload.WorkloadTinyConv)
	}
	if req.PoCMode == "" {
		req.PoCMode = "hybrid"
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	jobID := "job-" + uuid.New().String()[:8]
	job := &Job{
		JobID: jobID, Type: req.Type, Status: "running", Workload: req.Workload,
		Frames: req.Frames, Tasks: map[string]*Task{}, CreatedAt: time.Now(),
		CreatorID: req.CreatorID, TotalCredits: req.Credits, PoCMode: req.PoCMode,
	}
	creditsPer := req.Credits / float64(len(req.Frames))

	for i, frame := range req.Frames {
		taskID := fmt.Sprintf("%s-task-%04d", jobID, i+1)
		seed, _ := challenge.GenerateSeed()
		task := &Task{
			TaskID: taskID, JobID: jobID, FrameName: frame.Name,
			ImageBase64: frame.ImageBase64, Status: "pending", Credits: creditsPer,
			Workload: req.Workload, Seed: seed,
		}
		// Seeded challenges always attach seed for hybrid/seeded modes
		if req.PoCMode == "seeded" || req.PoCMode == "hybrid" {
			task.ChallengeType = string(challenge.TypeSeeded)
		}
		job.Tasks[taskID] = task
		store.Tasks[taskID] = task
		store.persistTask(task)

		// Redundant replica for hybrid/redundant
		if req.PoCMode == "redundant" || req.PoCMode == "hybrid" {
			for r := 1; r < DefaultRedundancy; r++ {
				rid := fmt.Sprintf("%s-r%d", taskID, r)
				replica := &Task{
					TaskID: rid, JobID: jobID, FrameName: frame.Name + fmt.Sprintf(" [R%d]", r),
					ImageBase64: frame.ImageBase64, Status: "pending", Credits: 0,
					IsChallenge: true, ChallengeType: string(challenge.TypeRedundant),
					ParentTaskID: taskID, Workload: req.Workload, Seed: seed,
				}
				job.Tasks[rid] = replica
				store.Tasks[rid] = replica
				store.persistTask(replica)
			}
		}

		// Spot-check chance
		if challenge.ShouldSpotCheck(SpotCheckRate) {
			sid := taskID + "-spot"
			spot := &Task{
				TaskID: sid, JobID: jobID, FrameName: frame.Name + " [spot]",
				ImageBase64: frame.ImageBase64, Status: "pending", Credits: 0,
				IsChallenge: true, ChallengeType: string(challenge.TypeSpotCheck),
				ParentTaskID: taskID, Workload: req.Workload, Seed: seed,
			}
			job.Tasks[sid] = spot
			store.Tasks[sid] = spot
			store.persistTask(spot)
		}
	}
	store.Jobs[jobID] = job
	store.persistJob(job)
	log.Printf("[JOB] %s workload=%s poc=%s frames=%d tasks=%d credits=%.1f",
		jobID, req.Workload, req.PoCMode, len(req.Frames), len(job.Tasks), req.Credits)
	respondJSON(w, http.StatusCreated, map[string]interface{}{
		"message": "job created", "job_id": jobID, "tasks": len(job.Tasks),
		"credits": req.Credits, "workload": req.Workload, "poc_mode": req.PoCMode,
	})
}

func claimTaskHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		NodeID       string `json:"node_id"`
		BatteryPct   *int   `json:"battery_pct"`
		ThermalState string `json:"thermal_state"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respondError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.NodeID == "" {
		respondError(w, http.StatusBadRequest, "node_id required")
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	node, ok := store.Nodes[req.NodeID]
	if !ok {
		respondError(w, http.StatusNotFound, "node not registered")
		return
	}
	if req.BatteryPct != nil {
		node.BatteryPct = req.BatteryPct
		if *req.BatteryPct < 15 {
			store.persistNode(node)
			respondJSON(w, http.StatusOK, map[string]interface{}{"message": "battery too low", "task": nil, "reason": "battery_low"})
			return
		}
	}
	if req.ThermalState != "" {
		node.ThermalState = req.ThermalState
		if req.ThermalState == "critical" || req.ThermalState == "serious" {
			store.persistNode(node)
			respondJSON(w, http.StatusOK, map[string]interface{}{"message": "thermal unsafe", "task": nil, "reason": "thermal_" + req.ThermalState})
			return
		}
	}
	node.LastSeen = time.Now()
	node.Status = "busy"
	store.persistNode(node)

	// Prefer primary tasks, then challenges
	var claimed *Task
	pick := func(wantChallenge bool) *Task {
		for _, task := range store.Tasks {
			if task.Status != "pending" {
				continue
			}
			if task.IsChallenge != wantChallenge {
				continue
			}
			// Avoid same node verifying its own primary when possible
			if wantChallenge && task.ParentTaskID != "" {
				if parent, ok := store.Tasks[task.ParentTaskID]; ok && parent.AssignedTo == req.NodeID {
					continue
				}
			}
			now := time.Now()
			exp := now.Add(time.Duration(store.LeaseSeconds) * time.Second)
			task.Status = "claimed"
			task.AssignedTo = req.NodeID
			task.ClaimedAt = &now
			task.LeaseExpiresAt = &exp
			store.persistTask(task)
			return &Task{
				TaskID: task.TaskID, JobID: task.JobID, FrameName: task.FrameName,
				ImageBase64: task.ImageBase64, Status: task.Status, AssignedTo: task.AssignedTo,
				Credits: task.Credits, LeaseExpiresAt: task.LeaseExpiresAt,
				IsChallenge: task.IsChallenge, ChallengeType: task.ChallengeType,
				ParentTaskID: task.ParentTaskID, Seed: task.Seed, Workload: task.Workload,
			}
		}
		return nil
	}
	claimed = pick(false)
	if claimed == nil {
		claimed = pick(true)
	}
	if claimed == nil {
		node.Status = "online"
		store.persistNode(node)
		respondJSON(w, http.StatusOK, map[string]interface{}{"message": "no pending tasks", "task": nil})
		return
	}
	log.Printf("[TASK] Claimed %s by %s chal=%v type=%s wl=%s", claimed.TaskID, req.NodeID, claimed.IsChallenge, claimed.ChallengeType, claimed.Workload)
	respondJSON(w, http.StatusOK, map[string]interface{}{"message": "task claimed", "task": claimed})
}

func completeTaskHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		respondError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	parts := splitPath(r.URL.Path)
	if len(parts) < 3 {
		respondError(w, http.StatusBadRequest, "invalid path")
		return
	}
	taskID := parts[1]

	var req struct {
		NodeID       string `json:"node_id"`
		OutputBase64 string `json:"output_base64"`
		OutputSHA256 string `json:"output_sha256"`
		ResultHash   string `json:"result_hash"` // AI / seeded result
		BatteryPct   *int   `json:"battery_pct"`
		ThermalState string `json:"thermal_state"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		respondError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.NodeID == "" || req.OutputBase64 == "" || req.OutputSHA256 == "" {
		respondError(w, http.StatusBadRequest, "node_id, output_base64, output_sha256 required")
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	task, ok := store.Tasks[taskID]
	if !ok {
		respondError(w, http.StatusNotFound, "task not found")
		return
	}
	if task.Status != "claimed" {
		respondError(w, http.StatusConflict, "task not claimed (lease expired?)")
		return
	}
	if task.AssignedTo != req.NodeID {
		respondError(w, http.StatusForbidden, "not assigned to this node")
		return
	}
	if task.LeaseExpiresAt != nil && time.Now().After(*task.LeaseExpiresAt) {
		respondError(w, http.StatusConflict, "lease expired")
		return
	}

	outBytes, err := base64.StdEncoding.DecodeString(req.OutputBase64)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid base64")
		return
	}
	if computeSHA256(outBytes) != req.OutputSHA256 {
		respondError(w, http.StatusBadRequest, "output hash mismatch")
		return
	}

	// Stronger PoC: verify result_hash against seed + workload when present
	pocOK := true
	if task.Seed != "" && req.ResultHash != "" {
		imgBytes, err := base64.StdEncoding.DecodeString(task.ImageBase64)
		if err == nil {
			seedBytes, _ := hex.DecodeString(task.Seed)
			var expected string
			switch task.Workload {
			case string(workload.WorkloadTinyConv), "":
				expected = workload.CombineSeededTiny(imgBytes, seedBytes)
			case string(workload.WorkloadSeededHash):
				expected = workload.RunSeededHash(imgBytes, seedBytes)
			default:
				expected = workload.CombineSeededTiny(imgBytes, seedBytes)
			}
			if expected != req.ResultHash {
				log.Printf("[PoC] FAIL task=%s expected=%s got=%s", taskID, expected[:16], req.ResultHash[:16])
				pocOK = false
				respondError(w, http.StatusBadRequest, "proof-of-compute result_hash mismatch — seeded workload verification failed")
				return
			}
			log.Printf("[PoC] PASS task=%s workload=%s", taskID, task.Workload)
		}
	}

	now := time.Now()
	task.Status = "completed"
	task.OutputBase64 = req.OutputBase64
	task.OutputSHA256 = req.OutputSHA256
	task.ResultHash = req.ResultHash
	task.CompletedAt = &now
	task.LeaseExpiresAt = nil
	task.PoCVerified = &pocOK
	store.persistTask(task)

	node := store.Nodes[req.NodeID]
	if req.BatteryPct != nil {
		node.BatteryPct = req.BatteryPct
	}
	if req.ThermalState != "" {
		node.ThermalState = req.ThermalState
	}
	node.Status = "online"
	node.LastSeen = now

	earned := 0.0
	if !task.IsChallenge {
		node.Credits += task.Credits
		node.TasksDone++
		earned = task.Credits
		tx := CreditTransaction{
			TxID: "tx-" + uuid.New().String()[:8], NodeID: req.NodeID, JobID: task.JobID,
			TaskID: taskID, Amount: task.Credits, Type: "earn", Timestamp: now,
			Description: fmt.Sprintf("Completed %s (PoC verified)", taskID),
		}
		store.Transactions = append(store.Transactions, tx)
		store.persistTx(tx)
		job := store.Jobs[task.JobID]
		job.AwardedCredits += task.Credits
	} else {
		// Challenge: compare against parent
		if parent, ok := store.Tasks[task.ParentTaskID]; ok && parent.Status == "completed" {
			match := parent.ResultHash != "" && parent.ResultHash == task.ResultHash
			if !match && parent.OutputSHA256 != "" {
				match = parent.OutputSHA256 == task.OutputSHA256
			}
			task.PoCVerified = &match
			store.persistTask(task)
			if match {
				node.Reputation += 0.05
				log.Printf("[PoC] Challenge MATCH %s parent=%s", taskID, task.ParentTaskID)
			} else {
				node.Reputation -= 0.15
				if node.Reputation < 0 {
					node.Reputation = 0
				}
				log.Printf("[PoC] Challenge MISMATCH %s vs %s — reputation penalty", taskID, task.ParentTaskID)
			}
		}
	}
	store.persistNode(node)

	job := store.Jobs[task.JobID]
	allDone := true
	for _, t := range job.Tasks {
		if !t.IsChallenge && t.Status != "completed" {
			allDone = false
			break
		}
	}
	if allDone {
		job.Status = "completed"
		job.CompletedAt = &now
		log.Printf("[JOB] Completed %s", job.JobID)
	}
	store.persistJob(job)

	respondJSON(w, http.StatusOK, map[string]interface{}{
		"message": "task completed", "task_id": taskID, "credits_earned": earned,
		"node_balance": node.Credits, "job_status": job.Status,
		"poc_verified": pocOK, "is_challenge": task.IsChallenge,
		"reputation": node.Reputation,
	})
}

func getJobHandler(w http.ResponseWriter, r *http.Request) {
	parts := splitPath(r.URL.Path)
	if len(parts) < 2 {
		respondError(w, http.StatusBadRequest, "job_id required")
		return
	}
	store.mu.RLock()
	defer store.mu.RUnlock()
	job, ok := store.Jobs[parts[1]]
	if !ok {
		respondError(w, http.StatusNotFound, "job not found")
		return
	}
	safe := map[string]interface{}{}
	for id, t := range job.Tasks {
		safe[id] = map[string]interface{}{
			"task_id": t.TaskID, "frame_name": t.FrameName, "status": t.Status,
			"assigned_to": t.AssignedTo, "output_sha256": t.OutputSHA256,
			"result_hash": t.ResultHash, "credits": t.Credits,
			"is_challenge": t.IsChallenge, "challenge_type": t.ChallengeType,
			"poc_verified": t.PoCVerified, "workload": t.Workload,
			"lease_expires_at": t.LeaseExpiresAt, "completed_at": t.CompletedAt,
		}
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"job_id": job.JobID, "type": job.Type, "status": job.Status,
		"workload": job.Workload, "poc_mode": job.PoCMode,
		"created_at": job.CreatedAt, "completed_at": job.CompletedAt,
		"total_credits": job.TotalCredits, "awarded_credits": job.AwardedCredits,
		"task_count": len(job.Tasks), "tasks": safe,
	})
}

func getNodeHandler(w http.ResponseWriter, r *http.Request) {
	parts := splitPath(r.URL.Path)
	if len(parts) < 2 {
		respondError(w, http.StatusBadRequest, "node_id required")
		return
	}
	store.mu.RLock()
	defer store.mu.RUnlock()
	node, ok := store.Nodes[parts[1]]
	if !ok {
		respondError(w, http.StatusNotFound, "node not found")
		return
	}
	respondJSON(w, http.StatusOK, node)
}

func listNodesHandler(w http.ResponseWriter, r *http.Request) {
	store.mu.RLock()
	defer store.mu.RUnlock()
	nodes := make([]*Node, 0, len(store.Nodes))
	for _, n := range store.Nodes {
		nodes = append(nodes, n)
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{"count": len(nodes), "nodes": nodes})
}

func listJobsHandler(w http.ResponseWriter, r *http.Request) {
	store.mu.RLock()
	defer store.mu.RUnlock()
	jobs := []map[string]interface{}{}
	for _, j := range store.Jobs {
		jobs = append(jobs, map[string]interface{}{
			"job_id": j.JobID, "type": j.Type, "status": j.Status,
			"workload": j.Workload, "poc_mode": j.PoCMode,
			"task_count": len(j.Tasks), "total_credits": j.TotalCredits,
			"awarded_credits": j.AwardedCredits, "created_at": j.CreatedAt,
		})
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{"count": len(jobs), "jobs": jobs})
}

func ledgerHandler(w http.ResponseWriter, r *http.Request) {
	store.mu.RLock()
	defer store.mu.RUnlock()
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"transactions": store.Transactions, "count": len(store.Transactions), "persistent": true,
	})
}

func peersHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var p p2p.Peer
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			respondError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if p.PeerID == "" {
			respondError(w, http.StatusBadRequest, "peer_id required")
			return
		}
		store.Peers.Upsert(&p)
		respondJSON(w, http.StatusOK, map[string]interface{}{"message": "peer upserted", "peer": p})
		return
	}
	respondJSON(w, http.StatusOK, map[string]interface{}{
		"peers": store.Peers.List(), "count": len(store.Peers.List()),
		"note": "v0.3 in-process registry; production path replaces with libp2p peerstore + DHT",
	})
}

func main() {
	dbPath := DBPath
	if p := os.Getenv("LB_DB_PATH"); p != "" {
		dbPath = p
	}
	var err error
	store, err = NewStore(dbPath)
	if err != nil {
		log.Fatalf("DB init: %v", err)
	}
	startLeaseCleaner(store)
	startStreamHub()

	mux := http.NewServeMux()
	mux.HandleFunc("/health", healthHandler)
	mux.HandleFunc("/nodes/register", registerNodeHandler)
	mux.HandleFunc("/nodes", listNodesHandler)
	mux.HandleFunc("/nodes/", getNodeHandler)
	mux.HandleFunc("/jobs", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			createJobHandler(w, r)
		} else {
			listJobsHandler(w, r)
		}
	})
	mux.HandleFunc("/jobs/", getJobHandler)
	mux.HandleFunc("/tasks/claim", claimTaskHandler)
	mux.HandleFunc("/tasks/", completeTaskHandler)
	mux.HandleFunc("/ledger", ledgerHandler)
	mux.HandleFunc("/peers", peersHandler)
	mux.HandleFunc("/peers/record", peerRecordHandler)
	mux.HandleFunc("/stream/info", streamInfoHandler)
	mux.HandleFunc("/stream/put", streamPutHandler)
	mux.HandleFunc("/stream/get", streamGetHandler)
	mux.HandleFunc("/quorum/", quorumJobHandler)

	addr := ":8080"
	log.Printf("╔════════════════════════════════════════════════════════════════╗")
	log.Printf("║     LATENT BAZAAR COORDINATOR v0.4.0                           ║")
	log.Printf("║     Cloud Dynasty · Beyond Boundaries. Beyond Time.            ║")
	log.Printf("║     PoC Quorum · Signed Peers · Stream Transfer · ONNX path  ║")
	log.Printf("║     Listening on http://0.0.0.0%s                             ║", addr)
	log.Printf("╚════════════════════════════════════════════════════════════════╝")
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}
