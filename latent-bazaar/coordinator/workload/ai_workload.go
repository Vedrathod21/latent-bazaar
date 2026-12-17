package workload

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"math"
)

// AIWorkloadType identifies the compute payload class.
type AIWorkloadType string

const (
	// WorkloadSeededHash — deterministic seed-bound fingerprint (strong PoC primitive).
	WorkloadSeededHash AIWorkloadType = "seeded_hash"
	// WorkloadTinyConv — pure-Go tiny convolution feature extractor (mobile-CPU friendly).
	// Simulates a lightweight vision backbone without external model files.
	WorkloadTinyConv AIWorkloadType = "tiny_conv"
	// WorkloadONNXPlaceholder — reserved for ONNX Runtime Mobile integration on device.
	WorkloadONNXPlaceholder AIWorkloadType = "onnx_mobile"
)

// TinyConvResult is the output of the pure-Go mobile-friendly vision workload.
type TinyConvResult struct {
	FeatureHash string    `json:"feature_hash"` // SHA-256 of feature vector
	Features    []float64 `json:"-"`            // optional; not sent over wire by default
	Width       int       `json:"width"`
	Height      int       `json:"height"`
}

// RunSeededHash binds image bytes to a secret seed — worker must possess seed
// and process the image to produce the correct digest.
func RunSeededHash(image []byte, seed []byte) string {
	h := sha256.New()
	h.Write(image)
	h.Write(seed)
	return hex.EncodeToString(h.Sum(nil))
}

// RunTinyConv performs a deterministic, allocation-light "feature extraction"
// that exercises CPU in a way similar to a tiny CNN stem:
// 1. Treat PNG/JPEG bytes as a stream of pixels (raw bytes for MVP).
// 2. Apply a fixed 3-tap kernel + ReLU + global average pool.
// 3. Hash the resulting feature vector.
// This is intentionally implementable on Android without native libs.
func RunTinyConv(image []byte) *TinyConvResult {
	if len(image) == 0 {
		h := sha256.Sum256([]byte("empty"))
		return &TinyConvResult{FeatureHash: hex.EncodeToString(h[:]), Width: 0, Height: 0}
	}

	// Derive pseudo dimensions from length for determinism.
	w := int(math.Sqrt(float64(len(image))))
	if w < 8 {
		w = 8
	}
	h := len(image) / w
	if h < 1 {
		h = 1
	}

	// Fixed kernel (matches a simple edge-ish filter).
	kernel := []float64{-1, 0, 1}

	// 8 output channels via different phase offsets.
	const channels = 8
	features := make([]float64, channels)

	for c := 0; c < channels; c++ {
		var sum float64
		var count int
		offset := c * 3
		for y := 1; y < h-1; y++ {
			for x := 1; x < w-1; x++ {
				idx := y*w + x
				if idx+1 >= len(image) {
					break
				}
				// 1D convolution along x using neighboring bytes.
				var acc float64
				for k := -1; k <= 1; k++ {
					pi := idx + k
					if pi < 0 || pi >= len(image) {
						continue
					}
					// Mix channel phase into sample.
					sample := float64(image[(pi+offset)%len(image)])
					acc += sample * kernel[k+1]
				}
				// ReLU
				if acc < 0 {
					acc = 0
				}
				sum += acc
				count++
			}
		}
		if count > 0 {
			features[c] = sum / float64(count)
		}
	}

	// Hash features for compact, comparable output.
	buf := make([]byte, channels*8)
	for i, f := range features {
		binary.LittleEndian.PutUint64(buf[i*8:], math.Float64bits(f))
	}
	digest := sha256.Sum256(buf)
	return &TinyConvResult{
		FeatureHash: hex.EncodeToString(digest[:]),
		Features:    features,
		Width:       w,
		Height:      h,
	}
}

// CombineSeededTiny runs TinyConv then binds the feature hash to the seed.
// This is the recommended v0.3 "real" mobile AI workload for PoC.
func CombineSeededTiny(image []byte, seed []byte) string {
	res := RunTinyConv(image)
	h := sha256.New()
	h.Write([]byte(res.FeatureHash))
	h.Write(seed)
	return hex.EncodeToString(h.Sum(nil))
}
