import test from 'node:test';
import assert from 'node:assert/strict';
import { pointsFor, answerTimeMs, streakTenths, answerPoints, lastSubmitterPoints, isLate } from '../src/game/scoring.js';
import {
  SCORING, MODE_ORDER, EASY_START, AUTO_SHUFFLE_MS, stagePlan, buildSchedule, doubleCount,
} from '../public/shared/protocol.js';
import { layoutFor, autoStep } from '../public/shared/keyboard.js';
import { stageCount } from '../src/game/engine.js';
import { sortedByRank } from '../src/game/ranking.js';

const D = 20000;

test('base points fall linearly from 1000 to 300', () => {
  assert.equal(pointsFor({ t: 0, duration: D }), 1000);
  assert.equal(pointsFor({ t: D, duration: D }), 300);
  assert.equal(pointsFor({ t: D / 2, duration: D }), 650);
  assert.equal(pointsFor({ t: 3120, duration: D }), Math.round(1000 - 700 * 3120 / D)); // 891
  assert.equal(pointsFor({ t: -50, duration: D }), 1000, 'clamped at 0');
  assert.equal(pointsFor({ t: D + 999, duration: D }), 300, 'clamped at duration');
});

test('first correct answer gets +100 before multipliers', () => {
  assert.equal(pointsFor({ t: 0, duration: D, first: true }), 1100);
  assert.equal(pointsFor({ t: D, duration: D, first: true, multiplier: 2 }), 800);
});

test('streak multiplier ×(1 + 0.1·min(streakBefore, 5))', () => {
  assert.equal(streakTenths(0), 10);
  assert.equal(streakTenths(3), 13);
  assert.equal(streakTenths(5), 15);
  assert.equal(streakTenths(12), 15, 'capped at 5');
  assert.equal(pointsFor({ t: 0, duration: D, streakBefore: 1 }), 1100);
  assert.equal(pointsFor({ t: 0, duration: D, streakBefore: 3 }), 1300);
  assert.equal(pointsFor({ t: 0, duration: D, streakBefore: 9 }), 1500);
  // (base 650 + first 100) × 1.3 = 975
  assert.equal(pointsFor({ t: D / 2, duration: D, first: true, streakBefore: 3 }), 975);
});

test('round multiplier and boost stack', () => {
  assert.equal(pointsFor({ t: 0, duration: D, multiplier: 2 }), 2000);
  assert.equal(pointsFor({ t: 0, duration: D, boost: true }), 2000);
  assert.equal(pointsFor({ t: 0, duration: D, multiplier: 2, boost: true, first: true, streakBefore: 5 }),
    Math.round(1100 * 1.5 * 2 * 2));
});

test('rounding follows round((base + first) × streak × mult × boost)', () => {
  // t = 7777: base = round(1000 − 272.195) = 728; ×1.2 = 873.6 → 874
  assert.equal(pointsFor({ t: 7777, duration: D, streakBefore: 2 }), 874);
});

test('answer time: client `at` trusted only within 500 ms before arrival', () => {
  const startsAt = 10_000;
  assert.equal(answerTimeMs({ at: 13_700, arrival: 14_000, startsAt, duration: D }), 3700);
  assert.equal(answerTimeMs({ at: 13_500, arrival: 14_000, startsAt, duration: D }), 3500);
  assert.equal(answerTimeMs({ at: 13_499, arrival: 14_000, startsAt, duration: D }), 4000, 'too early → arrival');
  assert.equal(answerTimeMs({ at: 14_100, arrival: 14_000, startsAt, duration: D }), 4000, 'future → arrival');
  assert.equal(answerTimeMs({ at: null, arrival: 14_000, startsAt, duration: D }), 4000);
  assert.equal(answerTimeMs({ at: 'x', arrival: 14_000, startsAt, duration: D }), 4000);
  assert.equal(answerTimeMs({ at: NaN, arrival: 14_000, startsAt, duration: D }), 4000);
  assert.equal(answerTimeMs({ at: 9_900, arrival: 10_100, startsAt, duration: D }), 0, 'clamped to 0');
  assert.equal(answerTimeMs({ at: null, arrival: 99_000, startsAt, duration: D }), 89_000, 'not clamped to the duration (overtime)');
});

test('overtime (§12.10 A): correct after the duration = the floor of the on-time formula (300) flat', () => {
  assert.equal(SCORING.LATE_POINTS, 300);
  assert.equal(SCORING.LATE_POINTS, pointsFor({ t: D, duration: D }), 'lowest on-time score before streak/multiplier/boost');
  assert.equal(SCORING.LATE_POINTS, SCORING.BASE_MAX - SCORING.BASE_DROP);
  assert.equal(isLate(D, D), false, 't = duration is still on time');
  assert.equal(isLate(D + 1, D), true);
  assert.equal(answerPoints({ correct: true, t: D, duration: D, first: true }), 400);
  assert.equal(answerPoints({ correct: true, t: D + 1, duration: D, first: true, streakBefore: 5, multiplier: 2, boost: true }), 300, 'no first/streak/multiplier/boost');
  assert.equal(answerPoints({ correct: true, t: D * 5, duration: D }), 300);
  assert.equal(answerPoints({ correct: false, t: D + 1, duration: D }), 0);
  assert.equal(answerPoints({ correct: false, t: 100, duration: D }), 0);
  assert.equal(answerPoints({ correct: true, t: 0, duration: D, first: true }), 1100);
  // the last-submitter rule is unchanged on top of it
  assert.equal(lastSubmitterPoints(SCORING.LATE_POINTS, true), 100);
});

test('last-submitter points (§12.11): min(points, 100) when correct; 0 when wrong', () => {
  assert.equal(SCORING.LAST_POINTS, 100);
  assert.equal(lastSubmitterPoints(300, true), 100);
  assert.equal(lastSubmitterPoints(30, true), 30, 'never raises');
  assert.equal(lastSubmitterPoints(0, false), 0);
});

test('schedule helpers (§12.10 F/G): plan counts kept, easy start, ×2 at random places after it', () => {
  let seed = 1;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const n of [3, 4, 5, 8, 10, 20, 30]) {
    const plan = stagePlan(n);
    assert.equal(Object.values(plan).reduce((a, b) => a + b, 0), n, `plan adds up (${n})`);
    for (let k = 0; k < 20; k++) {
      const sc = buildSchedule(n, rand);
      assert.equal(sc.length, n);
      assert.deepEqual(sc.slice(0, EASY_START).map((x) => [x.mode, x.multiplier]), [['normal', 1], ['normal', 1]]);
      const count = sc.reduce((o, x) => ({ ...o, [x.mode]: (o[x.mode] || 0) + 1 }), {});
      for (const m of MODE_ORDER) assert.equal(count[m] || 0, plan[m], `${m} (${n})`);
      assert.equal(sc.filter((x) => x.multiplier === 2).length, doubleCount(n));
    }
  }
  for (const n of [5, 10, 20, 30]) assert.equal(stageCount(n), n === 5 ? 4 : 5);
  assert.equal(stageCount(2), 1);
  assert.deepEqual(stagePlan(2), { normal: 2, rows: 0, full: 0, auto: 0, live: 0 });
  assert.deepEqual(buildSchedule(2, rand).map((x) => x.multiplier), [1, 1]);
});

test('self-reshuffling keyboard (§12.10 G): a new full layout every step, same for everyone', () => {
  const sorted = (l) => l.flat().slice().sort().join('');
  const base = sorted(layoutFor('normal', 1));
  const seen = new Set();
  for (let step = 0; step < 6; step++) {
    const l = layoutFor('auto', 4242, step);
    assert.equal(sorted(l), base, 'a permutation of the letters');
    assert.deepEqual(l, layoutFor('auto', 4242, step), 'deterministic');
    if (step > 0) assert.notDeepEqual(l, layoutFor('auto', 4242, step - 1), 'changes every step');
    seen.add(JSON.stringify(l));
  }
  assert.equal(seen.size, 6);
  assert.equal(AUTO_SHUFFLE_MS, 7000);
  assert.equal(autoStep(1000, 1000), 0);
  assert.equal(autoStep(1000 + 6999, 1000), 0);
  assert.equal(autoStep(1000 + 7000, 1000), 1);
  assert.equal(autoStep(500, 1000), 0, 'before the start');
});

test('ranking: score desc, ties by join order', () => {
  const ps = [
    { pid: 'a', score: 100, joinSeq: 3 },
    { pid: 'b', score: 300, joinSeq: 2 },
    { pid: 'c', score: 100, joinSeq: 1 },
  ];
  assert.deepEqual(sortedByRank(ps).map((p) => p.pid), ['b', 'c', 'a']);
});
