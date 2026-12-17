package identity

import (
	"testing"
	"time"
)

func TestSignVerify(t *testing.T) {
	kp, err := GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	rec, err := NewSignedRecord(kp, "peer-1", "phone-01", []string{"/ip4/127.0.0.1/tcp/4001"}, []string{"cpu"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyRecord(rec); err != nil {
		t.Fatal(err)
	}
	rec.NodeID = "tampered"
	if err := VerifyRecord(rec); err == nil {
		t.Fatal("expected verify fail after tamper")
	}
}
