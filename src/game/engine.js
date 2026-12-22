// «لخبطة» — the game state machine. Pure and deterministic given (state, input, now):
// no Cloudflare APIs, no Date.now(), no Math.random(). The Durable Object (src/room.js)
// only feeds it inputs, persists `state` after every change, delivers the frames it returns
// and sets an alarm for `nextDeadline(state)`.
//
// Identity: a seat has a PUBLIC id (`p.pid`, server-generated, published in snapshots/events
// and used everywhere inside the engine) and a SECRET (`p.secret` = the `pid` the client sends in
// `join`, kept in its localStorage). The secret is the only credential for a seat: it is never put
// in any outgoing frame. Only `join` ever looks a player up by secret.
//
// Every mutating entry point returns a Result:
//   { changed: bool, error: {code, message} | null, events: [Out], closes: [{pid, code, reason}] }
//   Out = { to: 'all' | 'pid' | 'others', pid?, frame }   ('others' = everyone except pid)

import {
  PHASE, TIMING, LIMITS, CARD, EVENT, ROLE, S2C, C2S, KEYBOARD_MODE,
  GAME_LENGTH_DEFAULT, AWARD_EVERY, QUESTION_TIME_DEFAULT, OVERTIME_DEFAULT, TIME_UP_GRACE_MS,
  CARD_REFILL_EVERY, LAST_PLACE_BONUS, MODE_ORDER, stagePlan, buildSchedule,
} from '../../public/shared/protocol.js';
import { isCorrect, normalizeAnswer } from '../../public/shared/normalize.js';
import { answerTimeMs, answerPoints, isLate, lastSubmitterPoints } from './scoring.js';
import { sortedByRank, rankMap } from './ranking.js';
import { pickForGame } from './bank.js';
import { computeTitles } from './titles.js';
import { randomInt, nextRandom } from './rng.js';
import { cleanName, cleanAvatar, cleanAnswer, validPid } from './validate.js';

// 2: public seat ids separate from the client secret
// 3: update 2 — game length + one question list (no rounds), overtime, last-submitter rule
// 4: §12.9 — three cards (attack with a chosen target, shield, boost), question time + overtime options
// 5: §12.10 — per-game schedule (mode + ×2 per question), card refills, last-place bonus attacks, card lock
export const STATE_VERSION = 5;
export const LOBBY_EVICT_MS = 30_000;   // a full lobby may evict a seat disconnected this long
// A question normally ends only when every connected player answered or the host skips. If
// nobody is connected at all, it ends once q.endsAt has passed AND everyone has been gone this
// long, so an abandoned room reaches `final` (at the normal pace) and idle cleanup can follow.
export const ABANDON_MS = 10 * 60_000;
export const MAX_SPEED = 50;
const USED_MEMORY = 3000;               // question keys remembered per room (no repeats on play again)

// ───────────────────────────── helpers ─────────────────────────────

export function newResult() {
  return { changed: false, error: null, events: [], closes: [] };
}

/** Merge results in order (later errors win). */
export function mergeResults(...rs) {
  const out = newResult();
  for (const r of rs) {
    if (!r) continue;
    out.changed = out.changed || r.changed;
    if (r.error) out.error = r.error;
    out.events.push(...r.events);
    out.closes.push(...r.closes);
  }
  return out;
}

function fail(res, code, message) {
  res.error = { code, message };
  return res;
}

function emit(res, kind, data, to = 'all', pid) {
  res.events.push({ to, pid, frame: { type: S2C.EVENT, kind, ...data } });
}

/** Phase durations, optionally divided by a simulation speed factor (1 = real game). */
export function makeTiming(speed = 1) {
  const s = Math.min(Math.max(Number(speed) || 1, 1), MAX_SPEED);
  const f = (ms) => Math.max(100, Math.round(ms / s));
  return {
    countdown: f(TIMING.COUNTDOWN_MS),
    cardLock: f(TIMING.CARD_LOCK_MS),
    grace: f(TIME_UP_GRACE_MS),
    abandon: f(ABANDON_MS),
    reveal: f(TIMING.REVEAL_MS),
    leaderboard: f(TIMING.LEADERBOARD_MS),
    roundEnd: f(TIMING.ROUND_END_LEADERBOARD_MS),
    hostHandover: f(TIMING.HOST_HANDOVER_MS),
  };
}

export function createState({ code, now, seed = 1, speed = 1 }) {
  return {
    v: STATE_VERSION,
    code,
    createdAt: now,
    rng: seed >>> 0,
    speed: Math.min(Math.max(Number(speed) || 1, 1), MAX_SPEED),
    timing: makeTiming(speed),
    phase: PHASE.LOBBY,
    phaseEndsAt: 0,
    options: { length: GAME_LENGTH_DEFAULT, time: QUESTION_TIME_DEFAULT, overtime: OVERTIME_DEFAULT, locked: false },
    categories: [],          // chosen [{ id, name, icon }] (1–6 to start)
    players: [],
    hostPid: null,            // public id
    joinSeq: 0,
    kicked: [],               // secrets of kicked seats (never published)
    usedQuestions: [],
    game: null,
  };
}

/** Seat by PUBLIC id. */
export const findPlayer = (state, pid) => state.players.find((p) => p.pid === pid) || null;
/** Seat by the client's SECRET (join only). */
export const findBySecret = (state, secret) => state.players.find((p) => p.secret === secret) || null;
/** Public seat id: short, unique within the room, carries no secret. */
const publicId = (seq) => 's_' + seq.toString(36);
const connectedPlayers = (state) => state.players.filter((p) => p.connected);

function freshStats() {
  return { correct: 0, wrong: 0, correctTimeSum: 0, maxStreak: 0 };
}

/**
 * Cards a seat starts a game with (contract §12.9): exactly one of each, whatever the length.
 * Also what a late joiner gets mid-game.
 */
export function startingCards() {
  return { short: 1, shield: 1, boost: 1 };
}

/** Per-seat card bookkeeping that lasts a whole game (§12.9 / §12.10). */
function resetCardState(p) {
  p.cards = startingCards();
  p.lastAttackedQ = -10;   // question index this seat was last attacked on (no attack two questions in a row)
  p.bonus = 0;             // last-place bonus attacks left (usable only while last, §12.10 C)
}

function resetForGame(state, p) {
  p.score = 0;
  p.streak = 0;
  p.lastCorrect = null;
  p.lastPoints = null;
  resetCardState(p);
  p.stats = freshStats();
}

function resetPrevRanks(state) {
  const ranks = rankMap(state.players);
  for (const p of state.players) p.prevRank = ranks.get(p.pid);
}

function currentQuestion(state) {
  const g = state.game;
  return g ? g.questions[g.qIndex] : null;
}

/** This question's entry of the game schedule (§12.10 F): { mode, multiplier }. */
const slotOf = (g, i = g.qIndex) => (g.schedule && g.schedule[i]) || { mode: KEYBOARD_MODE.NORMAL, multiplier: 1 };
/** Keyboard mode of the current question for everyone (before any «هجوم» effect). */
const questionMode = (g) => slotOf(g).mode;
/** Points multiplier of the current question. */
const questionMult = (g) => slotOf(g).multiplier;

/** Question duration: the host's `time` option for every question (§12.9), divided by the test speed. */
export function questionDuration(state) {
  return Math.max(100, Math.round((state.options.time * 1000) / state.speed));
}

/**
 * The question the cards played now apply to: during the leaderboard the next one, during the
 * countdown the one about to start. null outside those two phases.
 */
function comingQuestion(state) {
  const g = state.game;
  if (!g) return null;
  if (state.phase === PHASE.LEADERBOARD) return g.qIndex + 1;
  if (state.phase === PHASE.COUNTDOWN) return g.qIndex;
  return null;
}

/** Cards can no longer be played for the coming question (countdown past the lock, §12.10 D). */
const cardsLocked = (state) => state.phase === PHASE.COUNTDOWN && !!state.game && !!state.game.locked;

/** Keyboard of an attacked player (§12.9): an easy stage becomes one full scramble; full/auto/live stay. */
export function attackedMode(mode) {
  return mode === KEYBOARD_MODE.NORMAL || mode === KEYBOARD_MODE.ROWS ? KEYBOARD_MODE.FULL : mode;
}

/** Public id this seat has aimed its attack at for the coming question, or null. */
function attackOf(g, pid) {
  for (const [to, a] of Object.entries(g.attacks || {})) if (a.from === pid) return to;
  return null;
}

/** Was `p` attacked on the question right before the coming one (so it cannot be picked now)? */
function recentlyAttacked(p, coming) {
  return coming != null && p.lastAttackedQ === coming - 1;
}

/** The connected player last in the ranking, or null (fewer than 2 connected players). */
export function lastPlace(state) {
  const live = sortedByRank(state.players).filter((x) => x.connected);
  return live.length >= 2 ? live[live.length - 1] : null;
}

/**
 * Keep the last-place bonus up to date (§12.10 C). Whenever the last connected player changes to
 * somebody who was not last on the previous question, that player's bonus ammo becomes
 * LAST_PLACE_BONUS. Nothing before the first reveal (no ranking yet).
 */
function syncLast(state) {
  const g = state.game;
  if (!g || !g.ranked) return;
  const L = lastPlace(state);
  const pid = L ? L.pid : null;
  if (pid === g.lastPid) return;
  if (L && pid !== g.lastPrevQ) L.bonus = LAST_PLACE_BONUS;
  g.lastPid = pid;
}

/**
 * Bonus attacks `p` can use right now (§12.10 C): its ammo while it is the connected player last in
 * the ranking, 0 otherwise. Not before question 1 (index ≥ 1), never in a solo game, not after the
 * card lock.
 */
export function bonusAttacks(state, p) {
  const coming = comingQuestion(state);
  if (!p || coming == null || coming < 1 || !p.connected || cardsLocked(state)) return 0;
  const L = lastPlace(state);
  return L && L.pid === p.pid ? Math.max(0, p.bonus || 0) : 0;
}

/** Number of keyboard modes a game of `total` questions uses (1–5). */
export function stageCount(total) {
  return Object.values(stagePlan(total)).filter((n) => n > 0).length;
}

function allConnectedAnswered(state) {
  const live = connectedPlayers(state);
  return live.length > 0 && live.every((p) => state.game.answers[p.pid]);
}

/**
 * When nobody at all is connected during a question: the time it ends anyway
 * (q.endsAt passed and everyone gone for timing.abandon). 0 while someone is connected.
 */
function abandonDeadline(state) {
  if (state.phase !== PHASE.QUESTION || !state.game || state.players.some((p) => p.connected)) return 0;
  const goneSince = state.players.reduce((m, p) => Math.max(m, p.disconnectedAt || 0), 0);
  return Math.max(state.game.endsAt, goneSince + state.timing.abandon);
}

/** Player who has been connected the longest (continuous connection). */
function longestConnected(state, exceptPid) {
  let best = null;
  for (const p of state.players) {
    if (!p.connected || p.pid === exceptPid) continue;
    if (!best || p.connectedSince < best.connectedSince
        || (p.connectedSince === best.connectedSince && p.joinSeq < best.joinSeq)) best = p;
  }
  return best;
}

// ───────────────────────────── phase transitions ─────────────────────────────

function enterCountdown(state, now) {
  const g = state.game;
  const t = state.timing;
  state.phase = PHASE.COUNTDOWN;
  state.phaseEndsAt = now + t.countdown;
  g.startsAt = state.phaseEndsAt;
  g.endsAt = g.startsAt + g.duration;
  // §12.10 D: cards lock (and attacks resolve) a little before the question, inside the countdown
  g.lockAt = Math.max(now, g.startsAt - t.cardLock);
  g.locked = false;
  g.keyboardSeed = 1 + randomInt(state, 2_147_483_646);
  g.answers = {};
  g.answerOrder = 0;
  g.correctCount = 0;
  g.firstCorrectPid = null;
  g.endedBy = null;
  g.reveal = null;
}

/**
 * Cards lock for the coming question and the attacks aimed at it resolve (§12.10 D, at g.lockAt
 * inside the countdown, or when the question starts if the countdown was skipped). A target
 * holding an active shield blocks it; otherwise it lands. Either way the target cannot be picked
 * for the next question. The attack becomes public only here (an event to everyone), so the
 * phones and the TV can show it before the question opens.
 */
function lockCards(state, res) {
  const g = state.game;
  if (!g || g.locked) return;
  g.locked = true;
  for (const [to, a] of Object.entries(g.attacks || {})) {
    const target = findPlayer(state, to);
    if (!target) continue;
    const e = (g.effects[to] ||= {});
    const blocked = !!e.shield;
    if (blocked) e.blockedBy = a.from;
    else e.attackedBy = a.from;
    target.lastAttackedQ = g.qIndex;
    emit(res, EVENT.CARD, { card: CARD.SHORT, from: a.from, to, blocked, bonus: !!a.bonus, hit: true });
  }
  res.changed = true;
}

function enterQuestion(state, res) {
  const g = state.game;
  lockCards(state, res);
  state.phase = PHASE.QUESTION;
  // with overtime on the clock does not end a question (informational); with it off it does (+grace)
  state.phaseEndsAt = g.endsAt;
}

/**
 * End the current question. `reason`: 'all' (every connected player answered — the only case
 * the last-submitter rule applies), 'skip' (host, after q.endsAt) or 'abandon' (nobody connected).
 * Final points (after the last-submitter rule) go into score, lastPoints, results and stats here.
 */
function enterReveal(state, now, reason) {
  const g = state.game;
  const q = currentQuestion(state);
  const before = rankMap(state.players);
  const answered = Object.entries(g.answers)
    .filter(([pid]) => findPlayer(state, pid))
    .sort((a, b) => a[1].order - b[1].order);
  // last-submitter rule (contract §12.2) — only when answers are allowed after the clock (§12.9)
  // §12.11: only a LATE last answer is capped; an on-time answer always keeps its normal points
  const lastEntry = reason === 'all' && g.overtime && answered.length >= 2 ? answered[answered.length - 1] : null;
  const lastPid = lastEntry && lastEntry[1].late ? lastEntry[0] : null;
  if (lastPid) {
    const a = g.answers[lastPid];
    a.points = lastSubmitterPoints(a.points, a.correct);
    a.last = true;
  }
  const results = [];
  let fastestPid = null;
  for (const [pid, a] of answered) {
    if (!fastestPid && a.correct && !a.last) fastestPid = pid;
    results.push({
      pid, correct: a.correct, text: a.text, timeMs: a.timeMs, points: a.points,
      late: !!a.late, last: !!a.last, boosted: a.boosted, shorted: a.shorted,
    });
  }
  for (const p of sortedByRank(state.players)) {
    if (!g.answers[p.pid]) {
      results.push({ pid: p.pid, correct: false, text: null, timeMs: null, points: 0, late: false, last: false, boosted: false, shorted: false });
    }
  }
  for (const p of state.players) {
    const a = g.answers[p.pid];
    p.prevRank = before.get(p.pid);
    if (a && a.correct) {
      p.score += a.points;
      p.streak += 1;
      p.stats.correct += 1;
      p.stats.correctTimeSum += a.timeMs;
      p.stats.maxStreak = Math.max(p.stats.maxStreak, p.streak);
    } else {
      p.streak = 0;
      if (a) p.stats.wrong += 1;
    }
    p.lastCorrect = !!(a && a.correct);
    p.lastPoints = a ? a.points : 0;
  }
  g.endedBy = reason;
  g.reveal = { answer: q.a, fastestPid, results };
  g.effects = {};   // card effects last exactly one question
  g.attacks = {};
  // §12.10 C: who was last going into this question, then who is last now (bonus reset if new)
  g.lastPrevQ = g.lastPid;
  g.ranked = true;
  syncLast(state);
  state.phase = PHASE.REVEAL;
  state.phaseEndsAt = now + state.timing.reveal;
}

/** §12.10 B: question `i` (0-based) starts a new block of CARD_REFILL_EVERY: everyone's cards refill to 1. */
export const isRefillQuestion = (i) => i > 0 && i % CARD_REFILL_EVERY === 0;

/** The leaderboard after question `qIndex` is the long one (every 5th, never after the last; no cards since §12.9). */
export const isAwardBreak = (qIndex, total) => (qIndex + 1) % AWARD_EVERY === 0 && qIndex < total - 1;

function afterReveal(state, now) {
  const g = state.game;
  if (g.qIndex >= g.total - 1) {
    state.phase = PHASE.FINAL;
    state.phaseEndsAt = 0;
    g.titles = computeTitles(state.players);
    return;
  }
  state.phase = PHASE.LEADERBOARD;
  state.phaseEndsAt = now + (isAwardBreak(g.qIndex, g.total) ? state.timing.roundEnd : state.timing.leaderboard);
  // §12.10 B: the coming question starts a new block → every card back to exactly 1 for everyone,
  // now, so they can be played during this leaderboard for that question
  if (isRefillQuestion(g.qIndex + 1)) {
    for (const p of state.players) p.cards = startingCards();
    g.refillQ = g.qIndex + 1;
  }
}

function afterLeaderboard(state, now) {
  state.game.qIndex += 1;
  enterCountdown(state, now);
}

/** Run one due timer transition (countdown / reveal / leaderboard; a question has no timer). */
function transition(state, now, res) {
  switch (state.phase) {
    case PHASE.COUNTDOWN: enterQuestion(state, res); break;
    case PHASE.REVEAL: afterReveal(state, now); break;
    case PHASE.LEADERBOARD: afterLeaderboard(state, now); break;
    default: state.phaseEndsAt = 0;
  }
  res.changed = true;
}

/**
 * Apply everything that is due at `now`: phase timers, question end (everyone connected answered,
 * or abandoned), host handover. Each overdue phase still starts fresh from `now`, so a late alarm
 * never skips a phase the players should see.
 */
export function advance(state, now) {
  const res = newResult();
  for (let guard = 0; guard < 16; guard++) {
    if (state.phase === PHASE.QUESTION) {
      // with overtime on the question does NOT end at q.endsAt (contract §12.1); with it off it
      // closes for everyone at q.endsAt (+ a short grace for answers already on the way, §12.9)
      if (allConnectedAnswered(state)) { enterReveal(state, now, 'all'); res.changed = true; continue; }
      if (!state.game.overtime && now >= timeUpAt(state)) { enterReveal(state, now, 'time'); res.changed = true; continue; }
      const ab = abandonDeadline(state);
      if (ab && now >= ab) { enterReveal(state, now, 'abandon'); res.changed = true; continue; }
      break;
    }
    if (state.phase === PHASE.COUNTDOWN && state.game && !state.game.locked && now >= state.game.lockAt) {
      lockCards(state, res);
    }
    if (state.phaseEndsAt > 0 && now >= state.phaseEndsAt) {
      transition(state, now, res);
      continue;
    }
    break;
  }
  const host = findPlayer(state, state.hostPid);
  if (!host) {
    const next = longestConnected(state);
    if (next) { state.hostPid = next.pid; res.changed = true; }
    else if (state.hostPid !== null && state.players.length === 0) { state.hostPid = null; res.changed = true; }
  } else if (!host.connected && now - host.disconnectedAt >= state.timing.hostHandover) {
    const next = longestConnected(state, host.pid);
    if (next) { state.hostPid = next.pid; res.changed = true; }
  }
  return res;
}

/** Overtime off: when the running question closes (q.endsAt + grace). */
const timeUpAt = (state) => state.game.endsAt + state.timing.grace;

/** Earliest future time at which `advance` has something to do (0 = nothing scheduled). */
export function nextDeadline(state) {
  let t;
  if (state.phase === PHASE.QUESTION) {
    t = abandonDeadline(state);
    if (!state.game.overtime) t = t ? Math.min(t, timeUpAt(state)) : timeUpAt(state);
  } else {
    t = state.phaseEndsAt > 0 ? state.phaseEndsAt : 0;
    if (state.phase === PHASE.COUNTDOWN && state.game && !state.game.locked) t = Math.min(t || Infinity, state.game.lockAt);
  }
  const host = findPlayer(state, state.hostPid);
  if (host && !host.connected && longestConnected(state, host.pid)) {
    const h = host.disconnectedAt + state.timing.hostHandover;
    t = t ? Math.min(t, h) : h;
  }
  return t;
}

// ───────────────────────────── connections ─────────────────────────────

const nameKey = (n) => normalizeAnswer(n) || n;

/**
 * `name` made unique among the other seats: «سارة», «سارة 2», «سارة 3»… (normalized comparison,
 * so «أحمد» and «احمد» count as the same). Stays within LIMITS.NAME_MAX characters.
 */
export function uniqueName(state, name, exceptPid = null) {
  const taken = new Set(state.players.filter((p) => p.pid !== exceptPid).map((p) => nameKey(p.name)));
  if (!taken.has(nameKey(name))) return name;
  const chars = Array.from(name);
  for (let n = 2; n < 100; n++) {
    const suffix = ' ' + n;
    const base = chars.slice(0, LIMITS.NAME_MAX - suffix.length).join('').trim();
    const candidate = base + suffix;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
  return name;
}

/**
 * A player joins or re-joins. `pid` here is the client's SECRET: the same secret takes over the
 * same seat (score and cards kept). Displays are not seated; they only need a valid secret.
 * On success `res.seat` = the seat's public id (null for a display).
 * Name/avatar changes on re-join are applied in the lobby only (de-duplicated); once the game
 * has left the lobby they are ignored.
 */
export function join(state, { role, pid: secret, name, avatar }, now) {
  const res = newResult();
  res.seat = null;
  if (!validPid(secret)) return fail(res, 'bad_request', 'bad pid');
  if (role === ROLE.DISPLAY) return res;
  if (role !== ROLE.PLAYER) return fail(res, 'bad_request', 'bad role');
  if (state.kicked.includes(secret)) return fail(res, 'kicked', 'صاحب اللعبة شالك منها');

  const existing = findBySecret(state, secret);
  if (existing) {
    if (!existing.connected) {
      existing.connected = true;
      existing.connectedSince = now;
      existing.disconnectedAt = 0;
    }
    if (state.phase === PHASE.LOBBY) {
      const n = cleanName(name);
      if (n) existing.name = uniqueName(state, n, existing.pid);
      if (avatar !== undefined) existing.avatar = cleanAvatar(avatar);
    }
    if (!findPlayer(state, state.hostPid)) state.hostPid = existing.pid;
    syncLast(state);
    res.changed = true;
    res.seat = existing.pid;
    emit(res, EVENT.JOINED, { pid: existing.pid });
    return res;
  }

  // §12.12: a locked room takes nobody new; seats that already exist came back above
  if (state.options.locked) return fail(res, 'locked', 'صاحب اللعبة قفل الغرفة');

  const clean = cleanName(name);
  if (!clean) return fail(res, 'bad_name', 'الاسم لازم يكون من 1 إلى ' + LIMITS.NAME_MAX + ' حرف');
  if (state.players.length >= LIMITS.MAX_PLAYERS) {
    let evict = null;
    if (state.phase === PHASE.LOBBY) {
      for (const p of state.players) {
        if (p.connected || p.pid === state.hostPid || now - p.disconnectedAt < LOBBY_EVICT_MS) continue;
        if (!evict || p.disconnectedAt < evict.disconnectedAt) evict = p;
      }
    }
    if (!evict) return fail(res, 'room_full', 'اللعبة مليانة');
    state.players = state.players.filter((p) => p !== evict);
    emit(res, EVENT.LEFT, { pid: evict.pid });
  }
  const joinSeq = ++state.joinSeq;
  const p = {
    pid: publicId(joinSeq),
    secret,
    name: uniqueName(state, clean),
    avatar: cleanAvatar(avatar),
    joinSeq,
    connected: true,
    connectedSince: now,
    disconnectedAt: 0,
    prevRank: state.players.length + 1,
    score: 0, streak: 0, lastCorrect: null, lastPoints: null,
    stats: freshStats(),
  };
  resetCardState(p);
  state.players.push(p);
  if (!findPlayer(state, state.hostPid)) state.hostPid = p.pid;
  syncLast(state);
  res.changed = true;
  res.seat = p.pid;
  emit(res, EVENT.JOINED, { pid: p.pid });
  return res;
}

/** The last socket of a seated player closed. */
export function disconnect(state, pid, now) {
  const res = newResult();
  const p = findPlayer(state, pid);
  if (!p || !p.connected) return res;
  p.connected = false;
  p.disconnectedAt = now;
  syncLast(state);
  res.changed = true;
  emit(res, EVENT.LEFT, { pid });
  return mergeResults(res, advance(state, now));   // may end the question early
}

// ───────────────────────────── client actions ─────────────────────────────

/**
 * Handle one validated client message (see validate.parseFrame) from `pid`/`role`.
 * `bank` = prepareBank(...) result (needed for set_categories and start).
 */
export function handle(state, msg, { pid, role, now, bank }) {
  const res = newResult();
  const p = role === ROLE.PLAYER ? findPlayer(state, pid) : null;
  const isHost = !!p && state.hostPid === pid;
  const hostOnly = () => {
    if (!p) return fail(res, 'bad_request', 'players only');
    if (!isHost) return fail(res, 'not_host', 'للمضيف بس');
    return null;
  };
  const phaseIs = (...phases) => phases.includes(state.phase);

  switch (msg.type) {
    case C2S.SET_CATEGORIES: {
      if (hostOnly()) return res;
      if (!phaseIs(PHASE.LOBBY)) return fail(res, 'bad_request', 'lobby only');
      const ids = msg.ids;
      if (new Set(ids).size !== ids.length) return fail(res, 'bad_request', 'duplicate category');
      const cats = [];
      for (const id of ids) {
        const c = bank.byId.get(id);
        if (!c || c.questions.length === 0) return fail(res, 'bad_request', 'unknown category');
        cats.push({ id: c.id, name: c.name, icon: c.icon });
      }
      state.categories = cats;
      res.changed = true;
      return res;
    }

    case C2S.SET_OPTIONS: {
      if (hostOnly()) return res;
      if (!phaseIs(PHASE.LOBBY)) return fail(res, 'bad_request', 'lobby only');
      for (const k of ['length', 'time', 'overtime', 'locked']) if (k in msg) state.options[k] = msg[k];
      res.changed = true;
      return res;
    }

    case C2S.START: {
      if (hostOnly()) return res;
      if (!phaseIs(PHASE.LOBBY)) return fail(res, 'bad_request', 'lobby only');
      if (connectedPlayers(state).length < LIMITS.MIN_PLAYERS) return fail(res, 'bad_request', LIMITS.MIN_PLAYERS > 1 ? `محتاجين ${LIMITS.MIN_PLAYERS} لاعبين على الأقل` : 'محتاج لاعب واحد على الأقل');
      if (state.categories.length < 1 || state.categories.length > LIMITS.CATEGORIES_PER_GAME) {
        return fail(res, 'bad_request', 'اختار فئة واحدة على الأقل');
      }
      const cats = [];
      for (const c of state.categories) {
        const cat = bank.byId.get(c.id);
        if (!cat || cat.questions.length === 0) return fail(res, 'bad_request', 'unknown category');
        cats.push(cat);
      }
      const used = new Set(state.usedQuestions);
      const questions = pickForGame(state, cats, state.options.length, used);
      if (!questions.length) return fail(res, 'bad_request', 'unknown category');
      questions.forEach((q) => used.add(q.key));
      state.usedQuestions = [...used].slice(-USED_MEMORY);
      for (const pl of state.players) resetForGame(state, pl);
      resetPrevRanks(state);
      state.game = {
        categories: state.categories.map((c) => ({ ...c })),
        questions,
        total: questions.length,
        qIndex: 0,
        // §12.10 F: keyboard mode + ×2 of every question, drawn once now (seeded) and kept in state
        schedule: buildSchedule(questions.length, () => nextRandom(state)),
        duration: questionDuration(state),   // §12.9: one time for every question
        overtime: state.options.overtime !== false,
        startsAt: 0, endsAt: 0, lockAt: 0, locked: false, keyboardSeed: 0,
        answers: {}, answerOrder: 0, correctCount: 0, firstCorrectPid: null, endedBy: null,
        effects: {}, attacks: {}, reveal: null, titles: null,
        // §12.10 C: last-place tracking (public ids); §12.10 B: last question that refilled the cards
        ranked: false, lastPid: null, lastPrevQ: null, refillQ: -1,
      };
      enterCountdown(state, now);
      res.changed = true;
      return res;
    }

    case C2S.ANSWER: {
      if (!p) return fail(res, 'bad_request', 'players only');
      if (!phaseIs(PHASE.QUESTION)) return fail(res, 'bad_request', 'not accepting answers now');
      const g = state.game;
      if (g.answers[pid]) return fail(res, 'bad_request', 'already answered');
      const text = cleanAnswer(msg.text);
      if (!text) return fail(res, 'bad_request', 'bad answer');
      const q = currentQuestion(state);
      const correct = isCorrect(text, q);
      // overtime (after q.endsAt) answers are accepted: correct → LATE_POINTS flat (contract §12.2)
      const duration = g.endsAt - g.startsAt;
      const timeMs = answerTimeMs({ at: msg.at, arrival: now, startsAt: g.startsAt });
      const late = isLate(timeMs, duration);
      // overtime off (§12.9): nothing is accepted after the clock (the grace only lets in answers sent in time)
      if (late && !g.overtime) return fail(res, 'bad_request', 'الوقت خلص');
      const first = correct && !g.firstCorrectPid;
      const eff = g.effects[pid] || {};
      const boosted = !!eff.boost;
      // provisional: the last-submitter rule may still lower it when the question ends
      const points = answerPoints({
        correct, t: timeMs, duration, first, streakBefore: p.streak,
        multiplier: questionMult(g), boost: boosted,
      });
      if (first) g.firstCorrectPid = pid;
      const rank = correct ? ++g.correctCount : null;
      g.answers[pid] = { text, correct, timeMs, points, late, last: false, order: ++g.answerOrder, first, boosted, shorted: !!eff.attackedBy };
      res.changed = true;
      // full result to the answering player only; everyone else just sees "answered"
      emit(res, EVENT.ANSWERED, correct ? { pid, correct, rank } : { pid, correct }, 'pid', pid);
      emit(res, EVENT.ANSWERED, { pid }, 'others', pid);
      return mergeResults(res, advance(state, now));   // early end when everyone answered
    }

    case C2S.USE_CARD: {
      if (!p) return fail(res, 'bad_request', 'players only');
      if (!phaseIs(PHASE.LEADERBOARD, PHASE.COUNTDOWN)) return fail(res, 'bad_request', 'الكروت بتتلعب قبل السؤال بس');
      if (cardsLocked(state)) return fail(res, 'bad_request', 'الكروت اتقفلت، السؤال هيبدأ');
      const g = state.game;
      const mine = g.effects[pid] || {};
      if (msg.card === CARD.SHORT) {
        // «هجوم» (§12.9): the attacker picks the target; resolved at the card lock (§12.10 D)
        const coming = comingQuestion(state);
        if (attackOf(g, pid)) return fail(res, 'bad_request', 'إنت هجمت خلاص على حد في السؤال ده');
        const bonus = bonusAttacks(state, p) > 0;
        if (!bonus && p.cards.short < 1) return fail(res, 'bad_request', 'مش معاك كارت هجوم');
        if (!msg.target) return fail(res, 'bad_request', 'اختار هتهجم على مين');
        const target = findPlayer(state, msg.target);
        if (!target || target.pid === pid || !target.connected) return fail(res, 'bad_request', 'اللاعب ده مش متاح، اختار حد تاني');
        if (recentlyAttacked(target, coming)) return fail(res, 'bad_request', `${target.name} اتهجم عليه في السؤال اللي فات، اختار حد تاني`);
        if (g.attacks[target.pid]) return fail(res, 'bad_request', `فيه حد سبقك وهجم على ${target.name}، اختار حد تاني`);
        // the last-place bonus is spent first: it is lost anyway once this player stops being last
        if (bonus) p.bonus -= 1;
        else p.cards.short -= 1;
        g.attacks[target.pid] = { from: pid, bonus };
        res.changed = true;
        // secret until the card lock (then everyone gets the `hit` event): attacker only
        emit(res, EVENT.CARD, { card: CARD.SHORT, from: pid, to: target.pid, blocked: false, bonus }, 'pid', pid);
        return res;
      }
      if (msg.card === CARD.SHIELD) {
        if (p.cards.shield < 1) return fail(res, 'bad_request', 'مش معاك كارت دفاع');
        if (mine.shield) return fail(res, 'bad_request', 'الدفاع شغّال خلاص في السؤال ده');
        p.cards.shield -= 1;
        g.effects[pid] = { ...mine, shield: true };
        res.changed = true;
        // secret too: attackers must not know who is protected
        emit(res, EVENT.CARD, { card: CARD.SHIELD, from: pid, to: pid, blocked: false }, 'pid', pid);
        return res;
      }
      // boost
      if (p.cards.boost < 1) return fail(res, 'bad_request', 'مش معاك كارت مضاعفة');
      if (mine.boost) return fail(res, 'bad_request', 'المضاعفة شغّالة خلاص في السؤال ده');
      p.cards.boost -= 1;
      g.effects[pid] = { ...mine, boost: true };
      res.changed = true;
      emit(res, EVENT.CARD, { card: CARD.BOOST, from: pid, to: pid, blocked: false });
      return res;
    }

    case C2S.SKIP: {
      if (hostOnly()) return res;
      if (phaseIs(PHASE.QUESTION)) {
        // a question can be skipped only once its time is up; unanswered players get 0 (§12.1)
        if (now < state.game.endsAt) return fail(res, 'bad_request', 'استنى لحد ما الوقت يخلص');
        enterReveal(state, now, 'skip');
        res.changed = true;
        return mergeResults(res, advance(state, now));
      }
      if (!phaseIs(PHASE.COUNTDOWN, PHASE.REVEAL, PHASE.LEADERBOARD)) return fail(res, 'bad_request', 'nothing to skip');
      state.phaseEndsAt = now;
      return mergeResults(res, advance(state, now));
    }

    case C2S.PLAY_AGAIN: {
      if (hostOnly()) return res;
      if (!phaseIs(PHASE.FINAL)) return fail(res, 'bad_request', 'final only');
      state.phase = PHASE.LOBBY;
      state.phaseEndsAt = 0;
      state.game = null;
      for (const pl of state.players) resetForGame(state, pl);
      resetPrevRanks(state);
      res.changed = true;
      return res;
    }

    case C2S.KICK: {
      if (hostOnly()) return res;
      if (!phaseIs(PHASE.LOBBY)) return fail(res, 'bad_request', 'lobby only');
      const target = findPlayer(state, msg.target);
      if (!target || target.pid === pid) return fail(res, 'bad_request', 'bad target');
      state.players = state.players.filter((x) => x !== target);
      if (!state.kicked.includes(target.secret)) state.kicked.push(target.secret);
      if (state.kicked.length > 200) state.kicked.shift();
      res.changed = true;
      res.events.push({ to: 'pid', pid: target.pid, frame: { type: S2C.ERROR, code: 'kicked', message: 'صاحب اللعبة شالك منها' } });
      emit(res, EVENT.LEFT, { pid: target.pid });
      res.closes.push({ pid: target.pid, code: 4003, reason: 'kicked' });
      return res;
    }

    default:
      return fail(res, 'bad_request', 'unknown message');
  }
}

// ───────────────────────────── snapshots ─────────────────────────────

const SHOW_TEXT = new Set([PHASE.QUESTION, PHASE.REVEAL, PHASE.LEADERBOARD, PHASE.FINAL]);
const SHOW_ANSWERS = new Set([PHASE.QUESTION, PHASE.REVEAL, PHASE.LEADERBOARD]);

/**
 * The part of the snapshot shared by every viewer. `catalog` = catalogOf(bank), used in the lobby.
 * NEVER puts an answer in the output before phase reveal.
 */
export function snapshotBase(state, now, catalog = []) {
  const g = state.game;
  const ranks = rankMap(state.players);
  const showAnswered = g && SHOW_ANSWERS.has(state.phase);
  const coming = comingQuestion(state);
  const snap = {
    type: S2C.STATE,
    serverNow: now,
    code: state.code,
    phase: state.phase,
    phaseEndsAt: state.phaseEndsAt || 0,
    options: { length: state.options.length, time: state.options.time, overtime: state.options.overtime, locked: !!state.options.locked },
  };
  if (state.phase === PHASE.LOBBY) snap.allCategories = catalog.map((c) => ({ ...c }));
  snap.categories = g
    ? g.categories.map((c) => ({ ...c }))
    : state.categories.map((c) => ({ ...c }));
  snap.players = sortedByRank(state.players).map((p) => ({
    pid: p.pid,
    name: p.name,
    avatar: p.avatar,
    isHost: p.pid === state.hostPid,
    connected: p.connected,
    score: p.score,
    rank: ranks.get(p.pid),
    prevRank: p.prevRank,
    streak: p.streak,
    answered: !!(showAnswered && g.answers[p.pid]),
    // ms from q.startsAt to this player's answer, live during the question (no text, no correctness)
    answerMs: showAnswered && g.answers[p.pid] ? g.answers[p.pid].timeMs : null,
    lastCorrect: p.lastCorrect,
    lastPoints: p.lastPoints,
    // §12.9: attacked on the previous question, so nobody can pick this seat for the coming one
    safe: !!(g && recentlyAttacked(p, coming)),
  }));
  if (g) {
    const q = g.questions[g.qIndex];
    // «round» = the current question's keyboard mode, ×2 and category, from the game schedule
    // drawn at start (§12.10 F); `index` = the mode's place in MODE_ORDER (0 normal … 4 live)
    snap.round = {
      index: MODE_ORDER.indexOf(questionMode(g)),
      total: stageCount(g.total),
      keyboardMode: questionMode(g),
      multiplier: questionMult(g),
      categoryId: q.categoryId,
      categoryName: q.categoryName,
    };
    snap.q = {
      index: g.qIndex,
      total: g.total,
      startsAt: g.startsAt,
      endsAt: g.endsAt,
      lockAt: g.lockAt || 0,   // §12.10 D: cards for this question can be played until then
    };
    // §12.10 B: the cards were just refilled for the coming question (leaderboard before it + its countdown)
    if (coming != null && coming === g.refillQ) snap.cardsRefill = true;
    if (SHOW_TEXT.has(state.phase)) snap.q.text = q.q;
    snap.keyboard = { seed: g.keyboardSeed };
    if ((state.phase === PHASE.REVEAL || state.phase === PHASE.LEADERBOARD) && g.reveal) {
      snap.reveal = {
        answer: g.reveal.answer,
        fastestPid: g.reveal.fastestPid,
        results: g.reveal.results.map((x) => ({ ...x })),
      };
    }
    if (state.phase === PHASE.FINAL) snap.final = { titles: (g.titles || []).map((t) => ({ ...t })) };
  }
  return snap;
}

/** Add the personal `you` block for a viewer (players only). */
export function personalize(base, state, viewer) {
  const snap = { ...base };
  if (!viewer || viewer.role !== ROLE.PLAYER) return snap;
  const p = findPlayer(state, viewer.pid);
  if (!p) return snap;
  const g = state.game;
  const a = g && SHOW_ANSWERS.has(state.phase) ? g.answers[p.pid] : null;
  const eff = (g && g.effects[p.pid]) || {};
  const roundMode = g ? questionMode(g) : KEYBOARD_MODE.NORMAL;
  // attackedBy/blockedBy are only set when the question starts (enterQuestion), so an attack stays
  // secret from its target until then (§12.9)
  snap.you = {
    pid: p.pid,
    isHost: p.pid === state.hostPid,
    answered: !!a,
    correct: a ? a.correct : null,
    points: a ? a.points : 0,   // provisional during the question (last-submitter rule), final from reveal
    keyboardMode: eff.attackedBy ? attackedMode(roundMode) : roundMode,
    shorted: !!eff.attackedBy,
    shorted_by: eff.attackedBy || null,
    blocked_by: eff.blockedBy || null,
    boostActive: !!eff.boost,
    shieldActive: !!eff.shield,
    attacking: g ? attackOf(g, p.pid) : null,
    // §12.10 C: last-place bonus attacks usable right now (0 unless last; replaces `freeAttack`)
    bonusAttacks: g ? bonusAttacks(state, p) : 0,
    cards: { short: p.cards.short, shield: p.cards.shield, boost: p.cards.boost },
  };
  return snap;
}

export function buildSnapshot(state, viewer, now, catalog = []) {
  return personalize(snapshotBase(state, now, catalog), state, viewer);
}

/** Summary for GET /api/rooms/:code. */
export function roomInfo(state) {
  return { exists: true, phase: state.phase, players: state.players.length };
}
