package quorum

import "testing"

func TestMajority(t *testing.T) {
	results := []Result{
		{TaskID: "a", NodeID: "n1", Hash: "h1"},
		{TaskID: "b", NodeID: "n2", Hash: "h1"},
		{TaskID: "c", NodeID: "n3", Hash: "h2"},
	}
	d := EvaluateMajority(results, DefaultConfig())
	if d.WinnerHash != "h1" || d.Votes != 2 || !d.ClearMajority {
		t.Fatalf("unexpected: %+v", d)
	}
}
