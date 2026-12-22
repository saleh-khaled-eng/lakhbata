// Scoring (contract §7). Pure functions.
import { SCORING } from '../../public/shared/protocol.js';

/**
 * Time (ms from q.startsAt) the server credits an answer with.
 * The client's `at` (its estimate of server time at submit) is trusted only when it lies
 * within CLIENT_TIME_TRUST_MS before the server arrival time; otherwise arrival time is used.
 * The result is clamped at 0 only: since update 2 answers after q.endsAt are accepted
 * ("overtime", t > duration).
 */
export function answerTimeMs({ at, arrival, startsAt }) {
  let when = arrival;
  if (typeof at === 'number' && Number.isFinite(at) && at <= arrival && at >= arrival - SCORING.CLIENT_TIME_TRUST_MS) {
    when = at;
  }
  return Math.max(Math.round(when - startsAt), 0);
}

/** An answer credited with time `t` is late (overtime) when t > duration (contract §12.2). */
export const isLate = (t, duration) => t > duration;

/**
 * Provisional points for one answer at submit time (before the last-submitter rule):
 * wrong → 0 · correct in overtime → LATE_POINTS flat · correct on time → pointsFor(...).
 */
export function answerPoints({ correct, t, duration, first = false, streakBefore = 0, multiplier = 1, boost = false }) {
  if (!correct) return 0;
  if (isLate(t, duration)) return SCORING.LATE_POINTS;
  return pointsFor({ t, duration, first, streakBefore, multiplier, boost });
}

/**
 * Last-submitter rule (contract §12.11): applied by the engine only when the last answer of the
 * question came AFTER the clock. That player gets min(points, LAST_POINTS) when correct, else 0.
 * An on-time answer is never touched, even when it is the last one.
 */
export function lastSubmitterPoints(points, correct) {
  if (!correct) return 0;
  return Math.min(points, SCORING.LAST_POINTS);
}

/** Streak factor ×(1 + 0.1 × min(streakBefore, 5)), as an exact tenth. */
export function streakTenths(streakBefore) {
  const s = Math.max(0, Math.min(Math.floor(streakBefore) || 0, SCORING.STREAK_CAP));
  return 10 + Math.round(SCORING.STREAK_STEP * 10) * s;
}

/**
 * Points for a CORRECT answer.
 *   base   = round(1000 − 700 × t / duration)
 *   first  = +100 for the first correct answer of the question
 *   points = round((base + first) × streak × multiplier × (boost ? 2 : 1))
 */
export function pointsFor({ t, duration, first = false, streakBefore = 0, multiplier = 1, boost = false }) {
  const d = duration > 0 ? duration : 1;
  const tt = Math.min(Math.max(t, 0), d);
  const base = Math.round(SCORING.BASE_MAX - (SCORING.BASE_DROP * tt) / d);
  const raw = base + (first ? SCORING.FIRST_BONUS : 0);
  // integer arithmetic for the streak factor avoids 1.3000000000000003-style drift
  return Math.round((raw * streakTenths(streakBefore) * multiplier * (boost ? 2 : 1)) / 10);
}
