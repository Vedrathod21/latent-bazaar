package identity

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
)

// PeerRecord is a signed identity binding node_id ↔ peer_id ↔ addrs.
// Compatible in spirit with libp2p signed peer records.
type PeerRecord struct {
	PeerID       string    `json:"peer_id"`
	NodeID       string    `json:"node_id"`
	Addrs        []string  `json:"addrs"`
	Capabilities []string  `json:"capabilities"`
	Seq          uint64    `json:"seq"`
	IssuedAt     time.Time `json:"issued_at"`
	ExpiresAt    time.Time `json:"expires_at"`
	PublicKeyB64 string    `json:"public_key"` // ed25519 public key
	SignatureB64 string    `json:"signature"`
}

type KeyPair struct {
	Public  ed25519.PublicKey
	Private ed25519.PrivateKey
}

func GenerateKeyPair() (*KeyPair, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return &KeyPair{Public: pub, Private: priv}, nil
}

func (k *KeyPair) PublicB64() string {
	return base64.StdEncoding.EncodeToString(k.Public)
}

func payloadBytes(r *PeerRecord) ([]byte, error) {
	// Sign without the signature field
	copy := *r
	copy.SignatureB64 = ""
	return json.Marshal(copy)
}

func SignRecord(r *PeerRecord, priv ed25519.PrivateKey) error {
	r.PublicKeyB64 = base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey))
	payload, err := payloadBytes(r)
	if err != nil {
		return err
	}
	sig := ed25519.Sign(priv, payload)
	r.SignatureB64 = base64.StdEncoding.EncodeToString(sig)
	return nil
}

func VerifyRecord(r *PeerRecord) error {
	if r.PublicKeyB64 == "" || r.SignatureB64 == "" {
		return errors.New("missing public key or signature")
	}
	pub, err := base64.StdEncoding.DecodeString(r.PublicKeyB64)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return errors.New("invalid public key")
	}
	sig, err := base64.StdEncoding.DecodeString(r.SignatureB64)
	if err != nil {
		return errors.New("invalid signature encoding")
	}
	payload, err := payloadBytes(r)
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), payload, sig) {
		return errors.New("signature verification failed")
	}
	if time.Now().After(r.ExpiresAt) {
		return errors.New("record expired")
	}
	return nil
}

func NewSignedRecord(kp *KeyPair, peerID, nodeID string, addrs, caps []string, ttl time.Duration) (*PeerRecord, error) {
	r := &PeerRecord{
		PeerID: peerID, NodeID: nodeID, Addrs: addrs, Capabilities: caps,
		Seq: uint64(time.Now().UnixNano()), IssuedAt: time.Now(), ExpiresAt: time.Now().Add(ttl),
	}
	if err := SignRecord(r, kp.Private); err != nil {
		return nil, err
	}
	return r, nil
}
