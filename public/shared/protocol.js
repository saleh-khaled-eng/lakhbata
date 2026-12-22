// «لخبطة» — protocol constants shared by the Worker and the browser.
// See docs/CONTRACT.md. Do not edit without updating the contract.

export const PHASE = Object.freeze({
  LOBBY: 'lobby',
  COUNTDOWN: 'countdown',
  QUESTION: 'question',
  REVEAL: 'reveal',
  LEADERBOARD: 'leaderboard',
  FINAL: 'final',
});

// client → server
export const C2S = Object.freeze({
  JOIN: 'join',
  PING: 'ping',
  SET_CATEGORIES: 'set_categories',
  SET_OPTIONS: 'set_options',
  START: 'start',
  ANSWER: 'answer',
  USE_CARD: 'use_card',
  SKIP: 'skip',
  PLAY_AGAIN: 'play_again',
  KICK: 'kick',
});

// server → client
export const S2C = Object.freeze({
  STATE: 'state',
  EVENT: 'event',
  PONG: 'pong',
  ERROR: 'error',
});

export const EVENT = Object.freeze({
  ANSWERED: 'answered',
  CARD: 'card',
  JOINED: 'joined',
  LEFT: 'left',
});

export const ROLE = Object.freeze({ PLAYER: 'player', DISPLAY: 'display' });

export const KEYBOARD_MODE = Object.freeze({
  NORMAL: 'normal',
  ROWS: 'rows',
  FULL: 'full',
  AUTO: 'auto',   // §12.10: the whole keyboard reshuffles by itself every AUTO_SHUFFLE_MS
  LIVE: 'live',
});

/** §12.10 G: the «بيتبدل لوحده» keyboard reshuffles this often (ms from q.startsAt), pressed or not. */
export const AUTO_SHUFFLE_MS = 7000;

export const CARD = Object.freeze({ SHORT: 'short', SHIELD: 'shield', BOOST: 'boost' });

/** §12.10 B: every card refills to 1 at the start of questions 4, 7, 10, … (0-based index % 3 === 0). */
export const CARD_REFILL_EVERY = 3;
/** §12.10 C: the last-placed connected player's bonus attacks when they become last. */
export const LAST_PLACE_BONUS = 2;

export const TIMING = Object.freeze({
  // §12.11: 5.6 s so the round banner (2.5 s) and then the attack splash (2.5 s) can both be read
  COUNTDOWN_MS: 5600,
  // §12.10 D: cards lock and attacks resolve this long before q.startsAt (inside the countdown)
  CARD_LOCK_MS: 2800,
  QUESTION_MS: 40000,
  QUESTION_HARD_MS: 60000,
  REVEAL_MS: 5000,
  LEADERBOARD_MS: 5000,
  ROUND_END_LEADERBOARD_MS: 8000,
  HOST_HANDOVER_MS: 20000,
});

export const LIMITS = Object.freeze({
  MAX_PLAYERS: 16,
  MIN_PLAYERS: 1,
  CATEGORIES_PER_GAME: 6,
  NAME_MAX: 14,
  ANSWER_MAX: 30,
  AVATARS: 12,
  PER_CATEGORY_CHOICES: [3, 4, 5],
  PER_CATEGORY_DEFAULT: 4,
});

const BASE_MAX = 1000;
const BASE_DROP = 700;
export const SCORING = Object.freeze({
  BASE_MAX,
  BASE_DROP,
  FIRST_BONUS: 100,
  STREAK_STEP: 0.1,
  STREAK_CAP: 5,
  CLIENT_TIME_TRUST_MS: 500,
  // §12.10 A: a correct answer after the clock gets the floor of the on-time speed formula
  // (base at t = duration, before streak / multiplier / boost): 1000 − 700 = 300
  LATE_POINTS: BASE_MAX - BASE_DROP,
  LAST_POINTS: 100,
});

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 4;

export const TITLES = Object.freeze({
  barq: { name: 'الأسرع', desc: 'أسرع واحد في الإجابات الصح' },
  mowalled: { name: 'أطول سلسلة', desc: 'أكتر إجابات صح ورا بعض' },
  fuse: { name: 'أكثر أخطاء', desc: 'أكتر واحد جاوب غلط' },
  ardy: { name: 'الأدق', desc: 'أكتر واحد جاوب صح' },
});

/** Keyboard mode for a round (0-based index) out of `total` rounds. */
export function keyboardModeForRound(index, total) {
  if (total > 1 && index === total - 1) return KEYBOARD_MODE.LIVE;
  if (index === 0) return KEYBOARD_MODE.NORMAL;
  if (index === 1) return KEYBOARD_MODE.ROWS;
  return KEYBOARD_MODE.FULL;
}

/** Points multiplier for a round: the last round is «ضغط عالي ×2». */
export function multiplierForRound(index, total) {
  return total > 1 && index === total - 1 ? 2 : 1;
}

// ── Update 2 (§12.7): difficulty grows with the question number across the whole game ──

export const GAME_LENGTHS = Object.freeze([
  { id: 5, label: 'قصير', desc: '5 أسئلة' },
  { id: 10, label: 'متوسط', desc: '10 أسئلة' },
  { id: 20, label: 'طويل', desc: '20 سؤال' },
  { id: 30, label: 'طويل جدًا', desc: '30 سؤال' },
]);
export const GAME_LENGTH_DEFAULT = 10;
// §12.9: cards are no longer handed out; this only drives the long leaderboard after every 5th question (not the last)
export const AWARD_EVERY = 5;

// §12.9: question time picked by the host (seconds, same for every question) and whether answers
// are still accepted after the clock runs out ("overtime", the §12.1 behaviour).
export const QUESTION_TIMES = Object.freeze([
  { id: 20, label: '20 ثانية' },
  { id: 40, label: '40 ثانية' },
  { id: 60, label: 'دقيقة' },
]);
export const QUESTION_TIME_DEFAULT = 40;
export const OVERTIME_CHOICES = Object.freeze([
  { id: true, label: 'ينفع تجاوب بعد الوقت' },
  { id: false, label: 'الوقت يخلص، السؤال يقفل' },
]);
export const OVERTIME_DEFAULT = true;
// overtime off: the question closes this long after q.endsAt so an answer sent in time but still on the way is not lost
export const TIME_UP_GRACE_MS = 600;

// ── §12.10 F/G: the keyboard mode and the ×2 of every question are drawn once by the server when
// the game starts (`buildSchedule`) and sent per question in `round`. Clients never derive them
// from the question number.

/** Keyboard modes from easiest to hardest (also `round.index`). */
export const MODE_ORDER = Object.freeze([KEYBOARD_MODE.NORMAL, KEYBOARD_MODE.ROWS, KEYBOARD_MODE.FULL, KEYBOARD_MODE.AUTO, KEYBOARD_MODE.LIVE]);
/** The first questions of every game: always the normal keyboard, never ×2. */
export const EASY_START = 2;

/**
 * How many questions each keyboard mode gets for a game of `total` questions (§12.10 G).
 * 5 → 2/1/0/1/1 · 10 → 2/2/2/2/2 · 20 → 3/3/5/4/5 · 30 → 3/4/8/6/9 (normal/rows/full/auto/live).
 */
export function stagePlan(total) {
  const t = Math.max(1, total | 0);
  if (t < 3) return { normal: t, rows: 0, full: 0, auto: 0, live: 0 };
  const normal = t >= 20 ? 3 : EASY_START;
  const rows = Math.max(1, Math.min(4, Math.round(t * 0.15)));
  const rest = Math.max(0, t - normal - rows);
  const auto = Math.round(rest * 0.28);
  const full = Math.floor((rest - auto) / 2);
  return { normal, rows, full, auto, live: rest - auto - full };
}

/** How many questions count ×2 (§12.10 F: same count as before, at random places after the easy start). */
export function doubleCount(total) {
  return total >= 4 ? Math.min(3, Math.max(1, Math.round(total * 0.15))) : 0;
}

/**
 * The whole game's schedule: [{ mode, multiplier }] per question. The first EASY_START questions
 * are normal and ×1; the remaining entries of `stagePlan(total)` are shuffled (counts unchanged)
 * and the ×2 questions land at random positions after the easy start.
 * `rand` → float in [0, 1) (the server passes its seeded generator, mocks Math.random).
 */
export function buildSchedule(total, rand = Math.random) {
  const t = Math.max(0, total | 0);
  const p = stagePlan(t);
  const modes = [];
  for (const m of MODE_ORDER) for (let i = 0; i < (p[m] || 0); i++) modes.push(m);
  const head = modes.slice(0, Math.min(EASY_START, t));
  const tail = modes.slice(head.length);
  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  shuffle(tail);
  const out = [...head, ...tail].map((mode) => ({ mode, multiplier: 1 }));
  const slots = shuffle(Array.from({ length: Math.max(0, t - EASY_START) }, (_, i) => i + EASY_START));
  for (const i of slots.slice(0, doubleCount(t))) out[i].multiplier = 2;
  return out;
}

/** Hard keyboard = any scrambled mode (§12.10 E banner). */
export const isHardMode = (m) => !!m && m !== KEYBOARD_MODE.NORMAL;
