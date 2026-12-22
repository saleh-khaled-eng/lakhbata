// End-of-game titles (contract §8). A title is omitted when nobody qualifies.
// Ties go to the better final rank.
import { TITLES } from '../../public/shared/protocol.js';
import { rankMap } from './ranking.js';

export const TITLE_MIN = Object.freeze({ barqCorrect: 3, mowalledStreak: 2, fuseWrong: 1, ardyCorrect: 1 });

function best(players, ranks, value, qualifies, lowerIsBetter = false) {
  let winner = null;
  for (const p of players) {
    if (!qualifies(p)) continue;
    if (!winner) { winner = p; continue; }
    const a = value(p), b = value(winner);
    const better = lowerIsBetter ? a < b : a > b;
    if (better || (a === b && ranks.get(p.pid) < ranks.get(winner.pid))) winner = p;
  }
  return winner;
}

/** → [{ id, name, desc, pid }] in a fixed order: barq, mowalled, fuse, ardy. */
export function computeTitles(players) {
  const ranks = rankMap(players);
  const out = [];
  const add = (id, p) => { if (p) out.push({ id, name: TITLES[id].name, desc: TITLES[id].desc, pid: p.pid }); };
  add('barq', best(players, ranks, (p) => p.stats.correctTimeSum / p.stats.correct,
    (p) => p.stats.correct >= TITLE_MIN.barqCorrect, true));
  add('mowalled', best(players, ranks, (p) => p.stats.maxStreak, (p) => p.stats.maxStreak >= TITLE_MIN.mowalledStreak));
  add('fuse', best(players, ranks, (p) => p.stats.wrong, (p) => p.stats.wrong >= TITLE_MIN.fuseWrong));
  add('ardy', best(players, ranks, (p) => p.stats.correct, (p) => p.stats.correct >= TITLE_MIN.ardyCorrect));
  return out;
}
