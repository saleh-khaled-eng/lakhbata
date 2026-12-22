// Ranking: score descending, ties broken by join order (earlier joiner ranks higher).
// Every player gets a distinct 1-based rank.

/** Players sorted best-first (new array). */
export function sortedByRank(players) {
  return players.slice().sort((a, b) => (b.score - a.score) || (a.joinSeq - b.joinSeq));
}

/** Map pid → rank (1-based). */
export function rankMap(players) {
  const m = new Map();
  sortedByRank(players).forEach((p, i) => m.set(p.pid, i + 1));
  return m;
}
