package challenge

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
)

// ChallengeType defines verification strategies for proof-of-compute.
type ChallengeType string

const (
	// Redundant: N independent executions; majority hash wins.
	TypeRedundant ChallengeType = "redundant"
	// Seeded: coordinator injects a secret seed into the workload so output
	// is deterministic only if the worker actually ran the prescribed function.
	TypeSeeded ChallengeType = "seeded"
	// SpotCheck: random subset of completed tasks are re-executed by another node.
	TypeSpotCheck ChallengeType = "spot_check"
)

// Challenge describes a verification requirement attached to a job/task.
type Challenge struct {
	ID           string        `json:"id"`
	Type         ChallengeType `json:"type"`
	Seed         string        `json:"seed,omitempty"`          // hex seed for seeded challenges
	Redundancy   int           `json:"redundancy,omitempty"`    // N for redundant
	ParentTaskID string        `json:"parent_task_id,omitempty"`
	RequiredHash string        `json:"required_hash,omitempty"` // known-answer for seeded (optional)
}

// GenerateSeed returns a cryptographically random 16-byte hex seed.
func GenerateSeed() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// SeededExpectedHash is a deterministic helper used by the coordinator
// (and honest workers) for the seeded image workload.
// Workload: SHA256(image_bytes || seed_bytes) as the "AI" fingerprint.
// This is intentionally simple but forces the worker to process the image
// with the secret seed — returning a pre-image without the seed fails.
func SeededExpectedHash(imageBytes []byte, seedHex string) (string, error) {
	seed, err := hex.DecodeString(seedHex)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write(imageBytes)
	h.Write(seed)
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ShouldSpotCheck returns true with approximately rate probability (0..1).
func ShouldSpotCheck(rate float64) bool {
	if rate <= 0 {
		return false
	}
	if rate >= 1 {
		return true
	}
	// random in [0,1)
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return false
	}
	return float64(n.Int64())/1_000_000.0 < rate
}

// MajorityHash picks the hash that appears most often among results.
// Returns hash, count, and whether a clear majority exists (count > len/2).
func MajorityHash(hashes []string) (winner string, count int, clear bool) {
	freq := map[string]int{}
	for _, h := range hashes {
		if h == "" {
			continue
		}
		freq[h]++
	}
	for h, c := range freq {
		if c > count {
			winner = h
			count = c
		}
	}
	clear = count > len(hashes)/2
	return
}

func NewRedundant(parentTaskID string, n int) *Challenge {
	return &Challenge{
		ID:           fmt.Sprintf("chal-red-%s", parentTaskID),
		Type:         TypeRedundant,
		Redundancy:   n,
		ParentTaskID: parentTaskID,
	}
}

func NewSeeded(parentTaskID, seed string) *Challenge {
	return &Challenge{
		ID:           fmt.Sprintf("chal-seed-%s", parentTaskID),
		Type:         TypeSeeded,
		Seed:         seed,
		ParentTaskID: parentTaskID,
	}
}

func NewSpotCheck(parentTaskID string) *Challenge {
	return &Challenge{
		ID:           fmt.Sprintf("chal-spot-%s", parentTaskID),
		Type:         TypeSpotCheck,
		ParentTaskID: parentTaskID,
	}
}
