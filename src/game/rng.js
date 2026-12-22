// Seeded PRNG (mulberry32). The generator state is a plain uint32 stored inside the
// game state, so a persisted/restored room continues the exact same sequence.

/** Advance `holder.rng` and return a float in [0, 1). */
export function nextRandom(holder) {
  let t = (holder.rng = (holder.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Integer in [0, n). */
export function randomInt(holder, n) {
  return Math.floor(nextRandom(holder) * n);
}

/** Fisher–Yates shuffle into a new array. */
export function shuffled(holder, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(holder, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Stand-alone generator for code that has no state object (e.g. tests, room codes). */
export function makeRng(seed) {
  const holder = { rng: seed >>> 0 };
  return {
    holder,
    next: () => nextRandom(holder),
    int: (n) => randomInt(holder, n),
  };
}
