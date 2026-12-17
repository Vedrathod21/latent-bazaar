package quorum

import (
	"fmt"
	"sort"
)

// Result is one worker's submitted hash for a logical task group.
type Result struct {
	TaskID   string
	NodeID   string
	Hash     string
	IsPrimary bool
}

// QuorumConfig controls majority rules.
type QuorumConfig struct {
	// MinVotes is the minimum number of matching results required.
	MinVotes int
	// QuorumRatio is fraction of submissions that must agree (e.g. 0.67).
	QuorumRatio float64
}

func DefaultConfig() QuorumConfig {
	return QuorumConfig{MinVotes: 2, QuorumRatio: 0.5}
}

// Decision is the outcome of a quorum evaluation.
type Decision struct {
	WinnerHash   string
	Votes        int
	Total        int
	ClearMajority bool
	Supporters   []string // node IDs
	Dissenters   []string
	Score        float64 // tournament score 0..1
}

// EvaluateMajority picks the winning hash under quorum rules.
func EvaluateMajority(results []Result, cfg QuorumConfig) Decision {
	freq := map[string]int{}
	byHash := map[string][]string{}
	for _, r := range results {
		if r.Hash == "" {
			continue
		}
		freq[r.Hash]++
		byHash[r.Hash] = append(byHash[r.Hash], r.NodeID)
	}
	type pair struct {
		h string
		c int
	}
	var ranked []pair
	for h, c := range freq {
		ranked = append(ranked, pair{h, c})
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].c == ranked[j].c {
			return ranked[i].h < ranked[j].h
		}
		return ranked[i].c > ranked[j].c
	})

	d := Decision{Total: len(results)}
	if len(ranked) == 0 {
		return d
	}
	d.WinnerHash = ranked[0].h
	d.Votes = ranked[0].c
	d.Supporters = byHash[d.WinnerHash]
	for h, nodes := range byHash {
		if h != d.WinnerHash {
			d.Dissenters = append(d.Dissenters, nodes...)
		}
	}
	need := cfg.MinVotes
	if r := int(float64(d.Total) * cfg.QuorumRatio); r > need {
		need = r
	}
	d.ClearMajority = d.Votes >= need && d.Votes > d.Total/2
	if d.Total > 0 {
		d.Score = float64(d.Votes) / float64(d.Total)
	}
	return d
}

// TournamentRound aggregates multiple challenge groups (e.g. per frame).
type TournamentRound struct {
	GroupID  string
	Results  []Result
	Decision Decision
}

// RunTournament evaluates each group and returns a summary score.
func RunTournament(groups map[string][]Result, cfg QuorumConfig) (rounds []TournamentRound, avgScore float64, allClear bool) {
	allClear = true
	var sum float64
	for gid, res := range groups {
		d := EvaluateMajority(res, cfg)
		rounds = append(rounds, TournamentRound{GroupID: gid, Results: res, Decision: d})
		sum += d.Score
		if !d.ClearMajority {
			allClear = false
		}
	}
	if len(rounds) > 0 {
		avgScore = sum / float64(len(rounds))
	}
	sort.Slice(rounds, func(i, j int) bool { return rounds[i].GroupID < rounds[j].GroupID })
	return
}

func FormatDecision(d Decision) string {
	return fmt.Sprintf("winner_votes=%d/%d clear=%v score=%.2f", d.Votes, d.Total, d.ClearMajority, d.Score)
}
