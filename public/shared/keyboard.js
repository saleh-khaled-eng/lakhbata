// «لخبطة» — keyboard layouts + seeded shuffle (contract §6).
// Pure module: no DOM, works in the browser and in Node.
//
//   layoutFor(mode, seed, pressCount = 0) → string[][] (3 rows × 11 letters)
//
// Same (mode, seed, pressCount) → same layout on every phone.

export const BASE_ROWS = Object.freeze([
  Object.freeze(['ض', 'ص', 'ث', 'ق', 'ف', 'غ', 'ع', 'ه', 'خ', 'ح', 'ج']),
  Object.freeze(['ش', 'س', 'ي', 'ب', 'ل', 'ا', 'ت', 'ن', 'م', 'ك', 'ط']),
  Object.freeze(['ئ', 'ء', 'ؤ', 'ر', 'ى', 'ة', 'و', 'ز', 'ظ', 'د', 'ذ']),
]);

export const ALL_LETTERS = Object.freeze(BASE_ROWS.flat());
export const ROW_LEN = 11;

/** Mix a 32-bit seed with extra integers (stable, cheap). */
export function mixSeed(seed, ...parts) {
  let h = (Number(seed) >>> 0) ^ 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ (Number(p) >>> 0), 0x01000193) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    h ^= h >>> 12;
  }
  return h >>> 0;
}

/** mulberry32: small seeded PRNG → function returning floats in [0, 1). */
export function rng(seed) {
  let a = Number(seed) >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle (copy) with a PRNG. */
export function shuffle(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

const chunk = (flat) => [flat.slice(0, 11), flat.slice(11, 22), flat.slice(22, 33)];

// the five non-identity orders of the three rows
const ROW_ORDERS = [[1, 2, 0], [2, 0, 1], [0, 2, 1], [2, 1, 0], [1, 0, 2]];

function rowsLayout(seed) {
  const rand = rng(mixSeed(seed, 0x726f7773)); // 'rows'
  const order = ROW_ORDERS[Math.floor(rand() * ROW_ORDERS.length)];
  return order.map((src) => {
    const row = BASE_ROWS[src].slice();
    if (rand() < 0.5) return row.reverse();
    const k = 2 + Math.floor(rand() * 7); // rotate by 2…8 so the row really moves
    return row.slice(k).concat(row.slice(0, k));
  });
}

function fullLayout(seed) {
  const rand = rng(mixSeed(seed, 0x66756c6c)); // 'full'
  // retry a few times if a shuffle leaves too many letters at home (rare)
  let best = null;
  for (let tries = 0; tries < 4; tries++) {
    const flat = shuffle(ALL_LETTERS, rand);
    let home = 0;
    for (let i = 0; i < flat.length; i++) if (flat[i] === ALL_LETTERS[i]) home++;
    best = flat;
    if (home <= 3) break;
  }
  return chunk(best);
}

function liveLayout(seed, pressCount) {
  const n = Math.max(0, Math.floor(Number(pressCount) || 0));
  const rand = rng(mixSeed(seed, 0x6c697665, n)); // 'live'
  const flat = shuffle(ALL_LETTERS, rand);
  if (n > 0) {
    // guarantee a visible change from the previous layout
    const prev = liveLayout(seed, n - 1).flat();
    if (flat.every((c, i) => c === prev[i])) flat.push(flat.shift());
  }
  return chunk(flat);
}

/** §12.10 G: a fresh full shuffle for every AUTO_SHUFFLE_MS step, always different from the step before. */
function autoLayout(seed, step) {
  const n = Math.max(0, Math.floor(Number(step) || 0));
  const flat = shuffle(ALL_LETTERS, rng(mixSeed(seed, 0x6175746f, n))); // 'auto'
  if (n > 0) {
    const prev = autoLayout(seed, n - 1).flat();
    if (flat.every((c, i) => c === prev[i])) flat.push(flat.shift());
  }
  return chunk(flat);
}

/** Same as protocol.js AUTO_SHUFFLE_MS (kept here so this module stays dependency-free). */
const AUTO_MS = 7000;
/** Which reshuffle step the «بيتبدل لوحده» keyboard is on at server time `now` (0 from q.startsAt). */
export function autoStep(now, startsAt, every = AUTO_MS) {
  return Math.max(0, Math.floor((Number(now) - Number(startsAt)) / every));
}

/**
 * @param {'normal'|'rows'|'full'|'auto'|'live'} mode
 * @param {number} seed     keyboard.seed from the snapshot (same for everyone)
 * @param {number} counter  live: letters typed so far this question · auto: the reshuffle step (autoStep)
 * @returns {string[][]} 3 rows × 11 letters, a permutation of BASE_ROWS
 */
export function layoutFor(mode, seed, counter = 0) {
  switch (mode) {
    case 'rows': return rowsLayout(seed);
    case 'full': return fullLayout(seed);
    case 'auto': return autoLayout(seed, counter);
    case 'live': return liveLayout(seed, counter);
    default: return BASE_ROWS.map((r) => r.slice());
  }
}

/* ---------------- physical keyboards (laptops, Bluetooth keyboards) ----------------
 * A physical key must NOT type its own letter: that would let laptop players skip the
 * scramble. Instead each physical key owns a SLOT (row, column) — the slot its letter has
 * in the normal layout (standard Arabic 101 positions, which BASE_ROWS follows) — and types
 * whatever letter the current layout shows in that slot. In 'normal' mode this is just an
 * Arabic keyboard; in every scrambled mode it scrambles exactly like the on-screen keys. */

/** KeyboardEvent.code → [row, col] in BASE_ROWS (layout-independent physical position). */
export const PHYSICAL_SLOTS = Object.freeze({
  KeyQ: [0, 0], KeyW: [0, 1], KeyE: [0, 2], KeyR: [0, 3], KeyT: [0, 4], KeyY: [0, 5],
  KeyU: [0, 6], KeyI: [0, 7], KeyO: [0, 8], KeyP: [0, 9], BracketLeft: [0, 10],
  KeyA: [1, 0], KeyS: [1, 1], KeyD: [1, 2], KeyF: [1, 3], KeyG: [1, 4], KeyH: [1, 5],
  KeyJ: [1, 6], KeyK: [1, 7], KeyL: [1, 8], Semicolon: [1, 9], Quote: [1, 10],
  KeyZ: [2, 0], KeyX: [2, 1], KeyC: [2, 2], KeyV: [2, 3], /* KeyB = «لا», not a key here */
  KeyN: [2, 4], KeyM: [2, 5], Comma: [2, 6], Period: [2, 7], Slash: [2, 8],
  BracketRight: [2, 9], Backquote: [2, 10],
});

const BASE_SLOT = new Map();
BASE_ROWS.forEach((row, r) => row.forEach((ch, c) => BASE_SLOT.set(ch, [r, c])));

/**
 * Slot for a physical key press. Uses the physical `code` first (works whatever the OS
 * layout is); falls back to the produced character when a device reports no usable code
 * (the character's normal slot — so it is scrambled too).
 * @returns {[number, number] | null}
 */
export function physicalSlot(code, key) {
  if (code && Object.prototype.hasOwnProperty.call(PHYSICAL_SLOTS, code)) return PHYSICAL_SLOTS[code];
  if (typeof key === 'string' && BASE_SLOT.has(key)) return BASE_SLOT.get(key);
  return null;
}

/**
 * The letter a physical key types right now: the letter at that key's slot in `layout`.
 * @param {string[][]} layout  current layout (from layoutFor)
 * @returns {string | null}
 */
export function letterForPhysicalKey(layout, code, key) {
  const slot = physicalSlot(code, key);
  if (!slot || !layout || !layout[slot[0]]) return null;
  return layout[slot[0]][slot[1]] ?? null;
}

/** Plain name of each keyboard mode (contract §12.4), for banners. */
export const MODE_NAME = Object.freeze({
  normal: 'كيبورد عادي',
  rows: 'ترتيب الصفوف اتغيّر',
  full: 'الحروف ملخبطة',
  auto: 'الكيبورد بيتبدل لوحده',
  live: 'الحروف بتتلخبط مع كل حرف',
});

/** Short label of each mode (small chips, the round banner). */
export const MODE_LABEL = Object.freeze({
  normal: 'كيبورد عادي',
  rows: 'الصفوف اتغيّرت',
  full: 'حروف ملخبطة',
  auto: 'بيتبدل لوحده',
  live: 'بتتلخبط مع كل حرف',
});

/** One-line explanation of each mode, shared by the phone and the display (same wording). */
export const MODE_DESC = Object.freeze({
  normal: 'الحروف في أماكنها المعتادة',
  rows: 'الصفوف بدّلت أماكنها، والحروف جوّه كل صف اتحركت',
  full: 'كل حرف راح مكان جديد… دوّر عليه',
  auto: 'كل 7 ثواني الحروف كلها بتتلخبط لوحدها',
  live: 'بعد كل حرف تكتبه، الحروف بتتلخبط تاني',
});
