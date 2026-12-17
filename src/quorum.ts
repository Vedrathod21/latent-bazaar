export interface QuorumResult {
  task_id: string;
  node_id: string;
  hash: string;
  is_primary: boolean;
}

export interface QuorumConfig {
  min_votes: number;
  quorum_ratio: number;
}

export interface Decision {
  winner_hash: string;
  votes: number;
  total: number;
  clear_majority: boolean;
  supporters: string[];
  dissenters: string[];
  score: number;
}

export interface TournamentRound {
  group_id: string;
  results: QuorumResult[];
  decision: Decision;
}

export function defaultQuorumConfig(): QuorumConfig {
  return { min_votes: 2, quorum_ratio: 0.5 };
}

export function evaluateMajority(results: QuorumResult[], cfg: QuorumConfig): Decision {
  const freq = new Map<string, number>();
  const byHash = new Map<string, string[]>();

  for (const r of results) {
    if (!r.hash) continue;
    freq.set(r.hash, (freq.get(r.hash) ?? 0) + 1);
    const list = byHash.get(r.hash) ?? [];
    list.push(r.node_id);
    byHash.set(r.hash, list);
  }

  const ranked = Array.from(freq.entries())
    .map(([h, c]) => ({ h, c }))
    .sort((a, b) => {
      if (a.c === b.c) {
        return a.h < b.h ? -1 : a.h > b.h ? 1 : 0;
      }
      return b.c - a.c;
    });

  const decision: Decision = {
    winner_hash: '',
    votes: 0,
    total: results.length,
    clear_majority: false,
    supporters: [],
    dissenters: [],
    score: 0,
  };

  if (ranked.length === 0) {
    return decision;
  }

  decision.winner_hash = ranked[0].h;
  decision.votes = ranked[0].c;
  decision.supporters = byHash.get(decision.winner_hash) ?? [];

  for (const [h, nodes] of byHash.entries()) {
    if (h !== decision.winner_hash) {
      decision.dissenters.push(...nodes);
    }
  }

  let need = cfg.min_votes;
  const ratioNeed = Math.floor(decision.total * cfg.quorum_ratio);
  if (ratioNeed > need) {
    need = ratioNeed;
  }

  decision.clear_majority = decision.votes >= need && decision.votes > Math.floor(decision.total / 2);
  if (decision.total > 0) {
    decision.score = decision.votes / decision.total;
  }

  return decision;
}

export function runTournament(
  groups: Map<string, QuorumResult[]>,
  cfg: QuorumConfig,
): { rounds: TournamentRound[]; avg_score: number; all_clear: boolean } {
  let allClear = true;
  let sum = 0;
  const rounds: TournamentRound[] = [];

  for (const [gid, res] of groups.entries()) {
    const decision = evaluateMajority(res, cfg);
    rounds.push({ group_id: gid, results: res, decision });
    sum += decision.score;
    if (!decision.clear_majority) {
      allClear = false;
    }
  }

  const avgScore = rounds.length > 0 ? sum / rounds.length : 0;
  rounds.sort((a, b) => (a.group_id < b.group_id ? -1 : a.group_id > b.group_id ? 1 : 0));

  return { rounds, avg_score: avgScore, all_clear: allClear };
}
