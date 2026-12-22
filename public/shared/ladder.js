// §12.10 H — leaderboard movement, shared by the phone and the TV.
// Rows start in the previous order and reach the new one a place at a time: each step swaps
// neighbours that are in the wrong order (odd–even transposition), so no row ever jumps more than
// one place per step and several rows can move in the same step. Climbed 3+ = "on fire",
// dropped 3+ = "power cut".

export const BIG_MOVE = 3;

/** Previous order of pids (by prevRank; players without one keep their current place at the end). */
export function previousOrder(players) {
  return players.slice().sort((a, b) => {
    const pa = a.prevRank || 999, pb = b.prevRank || 999;
    return (pa - pb) || (a.rank - b.rank);
  }).map((p) => p.pid);
}

/**
 * Orders from `from` to `to` (both pid arrays, same members), one place at a time.
 * Returns [from, …, to]; just [to] when nothing moved.
 */
export function ladderFrames(from, to) {
  const target = new Map(to.map((pid, i) => [pid, i]));
  let cur = from.filter((pid) => target.has(pid));
  for (const pid of to) if (!cur.includes(pid)) cur.push(pid);
  const frames = [cur.slice()];
  for (let k = 0, quiet = 0; k < to.length * 2 + 2 && quiet < 2; k++) {
    let swapped = false;
    const next = cur.slice();
    for (let i = k % 2; i + 1 < next.length; i += 2) {
      if (target.get(next[i]) > target.get(next[i + 1])) {
        [next[i], next[i + 1]] = [next[i + 1], next[i]];
        swapped = true;
      }
    }
    if (swapped) { frames.push(next.slice()); cur = next; quiet = 0; } else quiet++;
  }
  return frames.length > 1 ? frames : [to.slice()];
}

/** Step interval so the whole climb stays well under ~3 s. */
export const stepMs = (steps) => Math.max(120, Math.min(300, Math.round(2200 / Math.max(1, steps))));

/** 'fire' | 'cut' | '' for one player row. */
export function moveClass(p) {
  const moved = p.prevRank && p.rank ? p.prevRank - p.rank : 0;
  return moved >= BIG_MOVE ? 'fire' : moved <= -BIG_MOVE ? 'cut' : '';
}
