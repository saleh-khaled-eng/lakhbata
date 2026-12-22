import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDriver, lobbyWith, untilPhase, fakeBank, answerFor, PHASE, ROLE } from './_helpers.js';
import { pointsFor } from '../src/game/scoring.js';
import { computeTitles } from '../src/game/titles.js';
import { pickFromCategory, prepareBank } from '../src/game/bank.js';
import { nextDeadline, startingCards, stageCount } from '../src/game/engine.js';
import {
  TIMING, LIMITS, SCORING, AWARD_EVERY, QUESTION_TIME_DEFAULT, TIME_UP_GRACE_MS,
  MODE_ORDER, EASY_START, LAST_PLACE_BONUS, stagePlan, doubleCount,
} from '../public/shared/protocol.js';

const SIX = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
// §12.9: one question time for the whole game (the host's `time` option, default 40 s)
const DEFAULT_MS = QUESTION_TIME_DEFAULT * 1000;
const durationFor = () => DEFAULT_MS;

/**
 * Recompute every score from reveal snapshots only (like the simulation does), applying the
 * update-2 rules: overtime = 100 flat, last-submitter rule when every connected player answered.
 */
function recompute(entries) {
  const score = {}, streak = {};
  for (const { s, boosts = new Set() } of entries) {
    const duration = s.q.endsAt - s.q.startsAt;
    const res = s.reveal.results;
    const answered = res.filter((r) => r.text !== null);
    const connected = s.players.filter((p) => p.connected).map((p) => p.pid);
    const byAll = connected.length > 0 && connected.every((pid) => answered.some((r) => r.pid === pid));
    const lastPid = byAll && answered.length >= 2 && answered.at(-1).timeMs > duration ? answered.at(-1).pid : null;
    let firstTaken = false, fastest = null;
    for (const r of res) {
      score[r.pid] ??= 0; streak[r.pid] ??= 0;
      let pts = 0;
      if (r.correct) {
        const first = !firstTaken;
        firstTaken = true;
        const late = r.timeMs > duration;
        assert.equal(r.late, late, `late flag for ${r.pid}`);
        pts = late ? SCORING.LATE_POINTS : pointsFor({
          t: r.timeMs, duration, first, streakBefore: streak[r.pid], multiplier: s.round.multiplier, boost: boosts.has(r.pid),
        });
      }
      if (r.pid === lastPid) pts = !r.correct ? 0 : Math.min(pts, SCORING.LAST_POINTS);
      assert.equal(r.last, r.pid === lastPid, `last flag for ${r.pid}`);
      if (r.correct && r.pid !== lastPid && !fastest) fastest = r.pid;
      assert.equal(r.points, pts, `points for ${r.pid}`);
      score[r.pid] += pts;
      streak[r.pid] = r.correct ? streak[r.pid] + 1 : 0;
    }
    assert.equal(s.reveal.fastestPid, fastest, 'fastestPid');
  }
  return score;
}

test('full game (default length 10) through the pure state machine with fake time', () => {
  const d = lobbyWith(3);
  const phases = [];
  const durations = [];
  let last = d.phase, since = d.t, lastQi = null;
  const track = () => {
    if (d.phase !== last) {
      phases.push(d.phase);
      durations.push([last, d.t - since, lastQi]);   // [phase, how long, question index while in it]
      last = d.phase; since = d.t; lastQi = d.state.game ? d.state.game.qIndex : null;
    }
  };
  assert.equal(d.send('p_1', { type: 'start' }).error, null);
  track();
  const s0 = d.snap('p_1');
  assert.equal(s0.phase, PHASE.COUNTDOWN);
  assert.equal(s0.q.total, 10);
  assert.deepEqual(s0.options, { length: 10, time: 40, overtime: true, locked: false });
  assert.equal(s0.q.startsAt, d.t + TIMING.COUNTDOWN_MS);
  assert.equal(s0.q.endsAt, s0.q.startsAt + DEFAULT_MS);
  assert.equal(s0.phaseEndsAt, s0.q.startsAt);
  assert.equal(s0.q.text, undefined, 'no text during countdown');
  assert.equal('inRound' in s0.q, false);
  assert.equal('perRound' in s0.q, false);
  assert.equal(s0.allCategories, undefined, 'allCategories only in lobby');
  assert.deepEqual(s0.you.cards, { short: 1, shield: 1, boost: 1 });

  const reveals = [];
  const seeds = new Set();
  const modes = [];
  let guard = 0;
  while (d.phase !== PHASE.FINAL && guard++ < 500) {
    if (d.phase === PHASE.QUESTION) {
      const s = d.snap('p_1');
      seeds.add(s.keyboard.seed);
      const qq = d.state.game.questions[s.q.index];
      const slot = d.state.game.schedule[s.q.index];
      modes.push(s.round.keyboardMode);
      assert.equal(s.round.keyboardMode, slot.mode, 'mode from the schedule drawn at start');
      assert.equal(s.round.index, MODE_ORDER.indexOf(slot.mode));
      assert.equal(s.round.total, 5);
      assert.equal(s.round.multiplier, slot.multiplier);
      assert.equal(s.round.categoryId, qq.categoryId);
      assert.equal(s.round.categoryName, qq.categoryName);
      assert.equal(s.you.keyboardMode, s.round.keyboardMode);
      assert.equal(s.phaseEndsAt, s.q.endsAt, 'phaseEndsAt = q.endsAt (informational)');
      assert.equal(s.q.endsAt - s.q.startsAt, durationFor(s.q.index, 10));
      // p1 correct after 1 s, p2 wrong after 2 s, p3 silent → the host skips at q.endsAt
      d.tick(1000);
      d.send('p_1', { type: 'answer', text: answerFor(d.bank, s.q.text), at: d.t });
      assert.equal(d.snap('p_1').you.correct, true, 'own result known immediately');
      assert.equal(d.snap('p_2').players.find((p) => p.pid === d.id('p_1')).answered, true);
      d.tick(1000);
      d.send('p_2', { type: 'answer', text: 'غلط', at: d.t });
      assert.equal(d.phase, PHASE.QUESTION, 'p3 has not answered yet');
      d.skipQuestion();
      track();
      assert.equal(d.phase, PHASE.REVEAL);
      const r = d.snap('p_3');
      reveals.push({ s: r });
      assert.equal(r.reveal.fastestPid, d.id('p_1'));
      assert.deepEqual(r.reveal.results.map((x) => [x.pid, x.correct, x.last]), [[d.id('p_1'), true, false], [d.id('p_2'), false, false], [d.id('p_3'), false, false]]);
      continue;
    }
    d.next();
    track();
  }
  assert.equal(d.phase, PHASE.FINAL);
  assert.equal(reveals.length, 10);
  assert.equal(seeds.size, 10, 'new keyboard seed every question');
  assert.deepEqual(modes.slice(0, 2), ['normal', 'normal']);
  assert.deepEqual(modes.slice().sort(), ['auto', 'auto', 'full', 'full', 'live', 'live', 'normal', 'normal', 'rows', 'rows']);

  // phase sequence: countdown → question → reveal → leaderboard … → final (no leaderboard after the last reveal)
  assert.equal(phases[0], PHASE.COUNTDOWN);
  assert.equal(phases.at(-1), PHASE.FINAL);
  assert.equal(phases.at(-2), PHASE.REVEAL);
  assert.equal(phases.filter((p) => p === PHASE.LEADERBOARD).length, 9);
  const of = (ph) => durations.filter(([p]) => p === ph);
  assert.ok(of(PHASE.COUNTDOWN).every(([, ms]) => ms === TIMING.COUNTDOWN_MS));
  assert.ok(of(PHASE.QUESTION).every(([, ms, qi]) => ms === durationFor(qi, 10)), 'question lasted until the skip at q.endsAt');
  assert.ok(of(PHASE.REVEAL).every(([, ms]) => ms === TIMING.REVEAL_MS));
  const lbs = of(PHASE.LEADERBOARD);
  assert.deepEqual(lbs.filter(([, ms]) => ms === TIMING.ROUND_END_LEADERBOARD_MS).map(([, , qi]) => qi), [AWARD_EVERY - 1], 'one long leaderboard, after the 5th question');
  assert.equal(lbs.filter(([, ms]) => ms === TIMING.LEADERBOARD_MS).length, 8);

  // scores match an independent recomputation from reveal data
  const expected = recompute(reveals);
  const fin = d.snap('p_2');
  for (const p of fin.players) assert.equal(p.score, expected[p.pid] ?? 0, `score ${p.pid}`);
  assert.deepEqual(fin.players.map((p) => p.rank), [1, 2, 3]);
  assert.equal(fin.players[0].pid, d.id('p_1'));
  assert.equal(fin.reveal, undefined, 'no reveal block in final');
  const titles = Object.fromEntries(fin.final.titles.map((t) => [t.id, t.pid]));
  assert.deepEqual(titles, { barq: d.id('p_1'), mowalled: d.id('p_1'), fuse: d.id('p_2'), ardy: d.id('p_1') });

  // play again → lobby, scores reset, players kept, categories kept
  assert.equal(d.send('p_1', { type: 'play_again' }).error, null);
  const lobby = d.snap('p_1');
  assert.equal(lobby.phase, PHASE.LOBBY);
  assert.ok(lobby.players.every((p) => p.score === 0 && p.lastCorrect === null && p.answerMs === null));
  assert.equal(lobby.players.length, 3);
  assert.equal(lobby.categories.length, 6);
  assert.ok(Array.isArray(lobby.allCategories));
  assert.equal(lobby.round, undefined);
  assert.equal(lobby.q, undefined);
});

test('play again (§12.10 I): same room back to the lobby, scores/cards/bonus reset, options kept, new players can join', () => {
  const d = lobbyWith(3, { length: 5 });
  d.send('p_1', { type: 'set_options', time: 20, overtime: false, locked: false });
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.LEADERBOARD);
  d.send('p_2', { type: 'use_card', card: 'boost' });
  d.send('p_3', { type: 'use_card', card: 'shield' });
  untilPhase(d, PHASE.FINAL);
  assert.equal(d.send('p_2', { type: 'play_again' }).error.code, 'not_host', 'host only');
  assert.equal(d.send('p_1', { type: 'play_again' }).error, null);
  const s = d.snap('p_2');
  assert.equal(s.phase, PHASE.LOBBY);
  assert.deepEqual(s.options, { length: 5, time: 20, overtime: false, locked: false }, 'options kept');
  assert.deepEqual(s.you.cards, { short: 1, shield: 1, boost: 1 }, 'cards reset');
  assert.equal(s.you.bonusAttacks, 0);
  assert.ok(s.players.every((p) => p.score === 0 && p.streak === 0 && p.lastPoints === null));
  assert.ok(d.state.players.every((p) => p.bonus === 0 && p.lastAttackedQ < 0));
  assert.equal(d.state.game, null, 'the old schedule is gone');
  // options stay editable and a new player joins with the same code
  assert.equal(d.send('p_1', { type: 'set_options', length: 10 }).error, null);
  assert.equal(d.join('p_new', 'جديد').error, null);
  assert.equal(d.snap('p_new').players.length, 4);
  assert.equal(d.send('p_1', { type: 'start' }).error, null, 'a new game starts');
  assert.equal(d.snap('p_new').q.total, 10);
  assert.equal(d.state.game.schedule.length, 10, 'a fresh schedule');
});

test('the clock does not end a question; overtime answers are accepted and score LATE_POINTS (300) flat', () => {
  const d = lobbyWith(3);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  // p1 builds a streak first so that "flat" is meaningful
  d.send('p_1', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.send('p_2', { type: 'answer', text: 'غلط' });
  d.send('p_3', { type: 'answer', text: 'غلط' });
  assert.equal(d.phase, PHASE.REVEAL);
  untilPhase(d, PHASE.QUESTION);
  const endsAt = d.state.game.endsAt;
  d.tick(endsAt - d.t + 5 * 60_000);
  assert.equal(d.phase, PHASE.QUESTION, 'still running 5 minutes after q.endsAt');
  assert.equal(nextDeadline(d.state), 0, 'no alarm needed while players are connected');
  // overtime: p1 correct (late, 300 flat: no first bonus, no streak), p2 wrong, p3 correct last
  assert.equal(d.send('p_1', { type: 'answer', text: d.currentAnswer(), at: d.t }).error, null);
  assert.equal(d.snap('p_1').you.points, SCORING.LATE_POINTS);
  d.tick(100);
  d.send('p_2', { type: 'answer', text: 'غلط' });
  d.tick(100);
  d.send('p_3', { type: 'answer', text: d.currentAnswer() });
  assert.equal(d.phase, PHASE.REVEAL);
  const r = Object.fromEntries(d.snap('p_1').reveal.results.map((x) => [x.pid, x]));
  assert.deepEqual([r[d.id('p_1')].late, r[d.id('p_1')].points, r[d.id('p_1')].last], [true, 300, false]);
  assert.ok(r[d.id('p_1')].timeMs > endsAt - d.state.game.startsAt, 'timeMs is not clamped to the duration');
  assert.deepEqual([r[d.id('p_3')].late, r[d.id('p_3')].points, r[d.id('p_3')].last], [true, 100, true], 'late and last: min(300, 100)');
  const me = d.snap('p_1').players.find((p) => p.pid === d.id('p_1'));
  assert.equal(me.streak, 2, 'a late correct answer still counts for the streak');
  assert.equal(me.lastPoints, 300);
});

test('host skip: only after q.endsAt, only the host; unanswered get 0; no last-submitter rule', () => {
  const d = lobbyWith(3);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  d.tick(1000);
  d.send('p_1', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.tick(1000);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  const r1 = d.send('p_1', { type: 'skip' });
  assert.equal(r1.error.code, 'bad_request', 'too early');
  assert.equal(d.phase, PHASE.QUESTION);
  d.tick(d.state.game.endsAt - d.t);
  assert.equal(d.send('p_2', { type: 'skip' }).error.code, 'not_host');
  assert.equal(d.send('d_tv', { type: 'skip' }, ROLE.DISPLAY).error.code, 'bad_request');
  assert.equal(d.phase, PHASE.QUESTION);
  assert.equal(d.send('p_1', { type: 'skip' }).error, null);
  assert.equal(d.phase, PHASE.REVEAL);
  const res = Object.fromEntries(d.snap('p_1').reveal.results.map((x) => [x.pid, x]));
  assert.ok(Object.values(res).every((x) => x.last === false), 'rule not applied on skip');
  assert.equal(res[d.id('p_2')].points, pointsFor({ t: 2000, duration: DEFAULT_MS }));
  assert.deepEqual([res[d.id('p_3')].text, res[d.id('p_3')].points], [null, 0]);
  assert.equal(d.snap('p_3').players.find((p) => p.pid === d.id('p_3')).streak, 0);
});

/** Start a game with n players and reach the first question; returns the driver. */
function firstQuestion(n, opts) {
  const d = lobbyWith(n, opts);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  return d;
}
const resultsOf = (d) => Object.fromEntries(d.snap('p_1').reveal.results.map((x) => [x.pid, x]));

test('last-submitter rule (§12.11): on-time answers are never capped, even the last one', () => {
  const d = firstQuestion(2);
  d.tick(1000);
  d.send('p_1', { type: 'answer', text: 'غلط', at: d.t });
  d.tick(1000);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  assert.equal(d.phase, PHASE.REVEAL);
  const r = resultsOf(d);
  assert.deepEqual([r[d.id('p_2')].points, r[d.id('p_2')].last], [pointsFor({ t: 2000, duration: DEFAULT_MS, first: true }), false]);
  assert.equal(d.snap('p_1').reveal.fastestPid, d.id('p_2'));
});

test('last-submitter rule (§12.11): a late last answer gets 100 when correct, 0 when wrong, any player count', () => {
  for (const n of [2, 3, 5]) {
    const d = firstQuestion(n);
    d.tick(1000);
    for (let i = 1; i < n; i++) d.send(`p_${i}`, { type: 'answer', text: d.currentAnswer(), at: d.t });
    d.tick(DEFAULT_MS + 500);
    d.send(`p_${n}`, { type: 'answer', text: d.currentAnswer(), at: d.t });
    assert.equal(d.phase, PHASE.REVEAL);
    const r = resultsOf(d)[d.id(`p_${n}`)];
    assert.deepEqual([r.correct, r.late, r.last, r.points], [true, true, true, SCORING.LAST_POINTS]);
    assert.equal(r.points, 100);
    const row = d.snap('p_1').players.find((p) => p.pid === d.id(`p_${n}`));
    assert.deepEqual([row.score, row.streak, row.lastPoints], [100, 1, 100]);
  }
  const d = firstQuestion(3);
  d.send('p_1', { type: 'answer', text: d.currentAnswer() });
  d.tick(DEFAULT_MS + 500);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.send('p_3', { type: 'answer', text: 'غلط', at: d.t });
  const r = resultsOf(d);
  assert.deepEqual([r[d.id('p_2')].points, r[d.id('p_2')].last], [SCORING.LATE_POINTS, false], 'late but not last: 300');
  assert.deepEqual([r[d.id('p_3')].points, r[d.id('p_3')].last], [0, true]);
});

test('last unanswered player disconnecting ends the question; on-time answers keep their points', () => {
  let d = firstQuestion(3);
  d.tick(1000);
  d.send('p_1', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.tick(1000);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.leave('p_3');
  assert.equal(d.phase, PHASE.REVEAL, 'the last unanswered player leaving ends the question');
  assert.deepEqual([resultsOf(d)[d.id('p_2')].points, resultsOf(d)[d.id('p_2')].last], [pointsFor({ t: 2000, duration: DEFAULT_MS }), false]);

  d = firstQuestion(2);
  d.send('p_1', { type: 'answer', text: d.currentAnswer() });
  d.leave('p_2');
  assert.equal(d.phase, PHASE.REVEAL);
  const r = resultsOf(d)[d.id('p_1')];
  assert.equal(r.last, false);
  assert.ok(r.points > 1000);
});

test('players[].answerMs: live during the question for everyone, null otherwise, no leak', () => {
  const d = lobbyWith(3);
  d.join('d_tv', '', 0, ROLE.DISPLAY);
  d.send('p_1', { type: 'start' });
  const tv = () => d.snap('d_tv', ROLE.DISPLAY);
  assert.ok(tv().players.every((p) => p.answerMs === null), 'null in countdown');
  untilPhase(d, PHASE.QUESTION);
  assert.ok(tv().players.every((p) => p.answerMs === null && p.answered === false));
  d.tick(7200);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  for (const s of [tv(), d.snap('p_1'), d.snap('p_3')]) {
    const row = s.players.find((p) => p.pid === d.id('p_2'));
    assert.equal(row.answerMs, 7200);
    assert.equal(row.answered, true);
    assert.equal('correct' in row || 'text' in row || 'points' in row, false);
    assert.equal(JSON.stringify(s).includes(d.currentAnswer()), false);
    assert.equal(s.players.find((p) => p.pid === d.id('p_1')).answerMs, null);
    assert.equal(s.reveal, undefined);
  }
  assert.equal(tv().you, undefined);
  d.send('p_1', { type: 'answer', text: 'غلط' });
  d.send('p_3', { type: 'answer', text: 'غلط' });
  assert.equal(d.phase, PHASE.REVEAL);
  assert.equal(tv().players.find((p) => p.pid === d.id('p_2')).answerMs, 7200, 'kept through reveal');
  untilPhase(d, PHASE.COUNTDOWN);
  assert.ok(tv().players.every((p) => p.answerMs === null), 'reset for the next question');
  untilPhase(d, PHASE.QUESTION);
  assert.ok(tv().players.every((p) => p.answerMs === null));
});

test('nobody connected: the question ends only after q.endsAt and 10 min of everyone gone', () => {
  const d = lobbyWith(2);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  d.tick(5000);
  d.leave('p_1');
  d.leave('p_2');
  const gone = d.t;
  assert.equal(d.phase, PHASE.QUESTION);
  const dl = nextDeadline(d.state);
  assert.equal(dl, gone + 10 * 60_000);
  d.tick(dl - d.t - 1);
  assert.equal(d.phase, PHASE.QUESTION);
  d.tick(1);
  assert.equal(d.phase, PHASE.REVEAL);
  assert.ok(d.state.game.reveal.results.every((x) => !x.last));
  // the rest of the abandoned game runs at the normal pace and reaches final
  untilPhase(d, PHASE.QUESTION);
  assert.equal(nextDeadline(d.state), d.state.game.endsAt);
  for (let i = 0; i < 200 && d.phase !== PHASE.FINAL; i++) d.next();
  assert.equal(d.phase, PHASE.FINAL);
  assert.equal(nextDeadline(d.state), 0);
  // someone coming back mid-question stops the abandonment clock
  const e = lobbyWith(2);
  e.send('p_1', { type: 'start' });
  untilPhase(e, PHASE.QUESTION);
  e.leave('p_1'); e.leave('p_2');
  e.tick(5 * 60_000);
  e.join('p_2', 'لاعب2');
  e.tick(60 * 60_000);
  assert.equal(e.phase, PHASE.QUESTION);
});

test('game length: 5/10/20/30 questions, schedule drawn at start (§12.10 F/G), same time for every question', () => {
  // the stage plan per length, with the new self-reshuffling keyboard (`auto`)
  assert.deepEqual(stagePlan(5), { normal: 2, rows: 1, full: 0, auto: 1, live: 1 });
  assert.deepEqual(stagePlan(10), { normal: 2, rows: 2, full: 2, auto: 2, live: 2 });
  assert.deepEqual(stagePlan(20), { normal: 3, rows: 3, full: 5, auto: 4, live: 5 });
  assert.deepEqual(stagePlan(30), { normal: 3, rows: 4, full: 8, auto: 6, live: 9 });
  for (const length of [5, 10, 20, 30]) {
    const d = lobbyWith(2, { length });
    d.send('p_1', { type: 'start' });
    assert.equal(d.snap('p_1').q.total, length);
    const sched = d.state.game.schedule;
    let seen = 0;
    const keys = new Set();
    const counts = {};
    const doubles = [];
    while (d.phase !== PHASE.FINAL) {
      if (d.phase === PHASE.QUESTION) {
        const s = d.snap('p_2');
        const slot = sched[s.q.index];
        assert.deepEqual([s.round.keyboardMode, s.round.multiplier], [slot.mode, slot.multiplier], 'snapshot = stored schedule');
        assert.equal(s.round.index, MODE_ORDER.indexOf(slot.mode));
        assert.equal(s.round.total, stageCount(length));
        if (s.q.index < EASY_START) assert.deepEqual([slot.mode, slot.multiplier], ['normal', 1], 'the first 2 are easy and never ×2');
        counts[slot.mode] = (counts[slot.mode] || 0) + 1;
        if (slot.multiplier === 2) doubles.push(s.q.index);
        assert.equal(s.q.endsAt - s.q.startsAt, 40000, 'the time option, whatever the keyboard (§12.9)');
        keys.add(d.state.game.questions[s.q.index].key);
        seen++;
      }
      d.step();
    }
    assert.equal(seen, length);
    assert.equal(keys.size, length, 'no repeats');
    const plan = stagePlan(length);
    for (const m of MODE_ORDER) assert.equal(counts[m] || 0, plan[m], `${m} count for length ${length}`);
    assert.equal(doubles.length, doubleCount(length), `×2 count for length ${length}`);
    assert.ok(doubles.every((i) => i >= EASY_START));
  }
  assert.deepEqual([5, 10, 20, 30].map(doubleCount), [1, 2, 3, 3], 'same ×2 counts as before');
  // the order really is random: different seeds give different schedules, the same seed the same one
  const sig = (seed) => { const e = lobbyWith(2, { length: 30, seed }); e.send('p_1', { type: 'start' }); return JSON.stringify(e.state.game.schedule); };
  assert.equal(sig(11), sig(11));
  const sigs = new Set([11, 12, 13, 14, 15].map(sig));
  assert.ok(sigs.size >= 4, 'schedules differ between games');
  // ×2 not always at the end, hard keyboards not always rising
  const many = [21, 22, 23, 24, 25, 26].map((seed) => { const e = lobbyWith(2, { length: 10, seed }); e.send('p_1', { type: 'start' }); return e.state.game.schedule; });
  assert.ok(many.some((sc) => sc.slice(0, 8).some((x) => x.multiplier === 2)), 'a ×2 question before the last two');
  assert.ok(many.some((sc) => MODE_ORDER.indexOf(sc[2].mode) > MODE_ORDER.indexOf(sc[9].mode)), 'not monotonic');
  // length validation
  const d = lobbyWith(2);
  for (const bad of [0, 4, 15, 31, '10', null]) assert.equal(d.send('p_1', { type: 'set_options', length: bad }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'set_options', perCategory: 4 }).error.code, 'bad_request', 'perCategory is gone');
  assert.equal(d.send('p_2', { type: 'set_options', length: 20 }).error.code, 'not_host');
  assert.equal(d.send('p_1', { type: 'set_options', length: 30 }).error, null);
  assert.deepEqual(d.snap('p_2').options, { length: 30, time: 40, overtime: true, locked: false });
});

test('categories: 1 to 6, drawn evenly and interleaved, fewer questions → what exists', () => {
  // 6 categories, 10 questions: quotas 2,2,2,2,1,1 and a rotation
  let d = lobbyWith(2, { length: 10 });
  d.send('p_1', { type: 'start' });
  let cats = d.state.game.questions.map((q) => q.categoryId);
  const counts = {};
  for (const c of cats) counts[c] = (counts[c] || 0) + 1;
  assert.deepEqual(Object.values(counts).sort(), [1, 1, 2, 2, 2, 2]);
  assert.equal(new Set(cats.slice(0, 6)).size, 6, 'first pass visits every category');
  assert.ok(cats.every((c, i) => i === 0 || c !== cats[i - 1]), 'consecutive questions rotate');
  assert.deepEqual(cats.slice(6), cats.slice(0, 4), 'same rotation order');
  // within a category: easy → hard
  for (const c of Object.keys(counts)) {
    const ds = d.state.game.questions.filter((q) => q.categoryId === c).map((q) => q.d);
    assert.deepEqual(ds, ds.slice().sort());
  }
  // a single category
  d = lobbyWith(2, { cats: ['c3'], length: 5 });
  assert.equal(d.send('p_1', { type: 'start' }).error, null);
  assert.ok(d.state.game.questions.every((q) => q.categoryId === 'c3'));
  assert.deepEqual(d.snap('p_1').categories.map((c) => c.id), ['c3']);
  assert.equal(d.snap('p_1').round.categoryId, 'c3');
  // two categories, 5 questions → 3 + 2 alternating
  d = lobbyWith(2, { cats: ['c1', 'c2'], length: 5 });
  d.send('p_1', { type: 'start' });
  cats = d.state.game.questions.map((q) => q.categoryId);
  assert.equal(cats.length, 5);
  assert.deepEqual([cats[0], cats[2], cats[4]], [cats[0], cats[0], cats[0]]);
  assert.deepEqual([cats[1], cats[3]], [cats[1], cats[1]]);
  // fewer questions than the length: use what exists
  const bank = fakeBank({ sizes: { 0: 2, 1: 5, 2: 1 } });
  d = lobbyWith(2, { bank, cats: ['c0', 'c1', 'c2'], length: 20 });
  d.send('p_1', { type: 'start' });
  assert.equal(d.snap('p_1').q.total, 8);
  let finals = 0;
  for (let i = 0; i < 500 && d.phase !== PHASE.FINAL; i++) d.step();
  if (d.phase === PHASE.FINAL) finals++;
  assert.equal(finals, 1);
  assert.equal(d.state.game.qIndex, 7);
  // no category → cannot start; more than 6 rejected by validation
  d = lobbyWith(2, { cats: [] });
  assert.equal(d.send('p_1', { type: 'start' }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'set_categories', ids: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'] }).error.code, 'bad_request');
});

test('question picking mixes difficulty, never repeats, prefers unused questions', () => {
  const raw = [{ id: 'x', name: 'x', icon: '', questions: Array.from({ length: 30 }, (_, i) => ({ q: `س${i}؟`, a: `ج${'ب'.repeat(i + 1)}`, d: i < 12 ? 1 : i < 24 ? 2 : 3 })) }];
  const bank = prepareBank(raw);
  const holder = { rng: 123 };
  const a = pickFromCategory(holder, bank.byId.get('x'), 5);
  assert.equal(a.length, 5);
  assert.equal(new Set(a.map((q) => q.key)).size, 5);
  assert.deepEqual([...new Set(a.map((q) => q.d))].sort(), [1, 2, 3], 'all difficulties present');
  assert.deepEqual(a.map((q) => q.d), a.map((q) => q.d).slice().sort(), 'easy → hard');
  const used = new Set(a.map((q) => q.key));
  const b = pickFromCategory(holder, bank.byId.get('x'), 5, used);
  assert.ok(b.every((q) => !used.has(q.key)), 'unused first');
  // malformed questions are dropped instead of crashing
  const messy = prepareBank([{ id: 'm', questions: [null, { q: 'x؟' }, { q: 'ok؟', a: 'نعم' }, { q: 'ok؟', a: 'تكرار' }, { q: 'p؟', a: '!!!' }] }, 'junk', { id: 'm' }]);
  assert.equal(messy.list.length, 1);
  assert.equal(messy.byId.get('m').questions.length, 1);
});

// ───────────── §12.9/§12.10: three cards, chosen attack target, last-place bonus, refills, time options ─────────────

const cardFrames = (d, from = 0) => d.frames.slice(from).filter(({ frame }) => frame.kind === 'card');
const row = (s, d, secret) => s.players.find((p) => p.pid === d.id(secret));
const atk = (d, from, to) => d.send(from, { type: 'use_card', card: 'short', target: d.id(to) });

/** Play one question: answers per plan ('right' | 'wrong'), everyone else silent (host skips) → reveal. */
function playQ(d, plan = { p_1: 'right', p_2: 'wrong' }) {
  untilPhase(d, PHASE.QUESTION);
  for (const [s, how] of Object.entries(plan)) d.send(s, { type: 'answer', text: how === 'right' ? d.currentAnswer() : 'غلط' });
  if (d.phase === PHASE.QUESTION) d.skipQuestion();
  assert.equal(d.phase, PHASE.REVEAL);
}
/** From reveal to the next leaderboard. */
function toBoard(d) {
  untilPhase(d, PHASE.LEADERBOARD);
}

test('cards §12.9: one of each card at the start whatever the length; no hand-outs; long leaderboard kept', () => {
  assert.deepEqual(startingCards(), { short: 1, shield: 1, boost: 1 });
  for (const length of [5, 10, 20, 30]) {
    const d = lobbyWith(2, { length });
    assert.deepEqual(d.snap('p_2').you.cards, { short: 1, shield: 1, boost: 1 }, `lobby (${length})`);
    d.send('p_1', { type: 'start' });
    assert.deepEqual(d.snap('p_2').you.cards, { short: 1, shield: 1, boost: 1 }, `start (${length})`);
  }
  for (const [length, expected] of [[5, []], [10, [4]], [20, [4, 9, 14]]]) {
    const d = lobbyWith(3, { length });
    d.send('p_1', { type: 'start' });
    const longAt = [];
    let lastIdx = -1;
    while (d.phase !== PHASE.FINAL) {
      if (d.phase === PHASE.LEADERBOARD && d.state.game.qIndex !== lastIdx) {
        lastIdx = d.state.game.qIndex;
        const s = d.snap('p_3');
        assert.equal(s.awards, undefined, 'no card hand-outs any more');
        assert.deepEqual(s.you.cards, { short: 1, shield: 1, boost: 1 });
        if (s.phaseEndsAt - d.t === TIMING.ROUND_END_LEADERBOARD_MS) longAt.push(lastIdx);
        else assert.equal(s.phaseEndsAt - d.t, TIMING.LEADERBOARD_MS);
      }
      d.step();
    }
    assert.deepEqual(longAt, expected, `long leaderboards (length ${length})`);
    assert.equal(cardFrames(d).some(({ frame }) => frame.awarded), false);
  }
});

test('«هجوم»: the attacker picks the target; secret until the question starts; easy keyboard → one full scramble', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  playQ(d);              // q0: p1 right, p2 wrong, p3 silent → ranks p1, p2, p3
  toBoard(d);
  // refusals that keep the card
  assert.match(d.send('p_1', { type: 'use_card', card: 'short' }).error.message, /مين/, 'needs a target');
  assert.equal(atk(d, 'p_1', 'p_1').error.code, 'bad_request', 'not yourself');
  assert.equal(d.send('p_1', { type: 'use_card', card: 'short', target: 's_zz' }).error.code, 'bad_request', 'unknown seat');
  assert.equal(d.snap('p_1').you.cards.short, 1);

  const mark = d.frames.length;
  assert.equal(atk(d, 'p_1', 'p_2').error, null);
  const used = cardFrames(d, mark);
  assert.ok(used.length > 0 && used.every(({ key }) => key === 'player:p_1'), 'only the attacker hears about it now');
  assert.deepEqual((({ card, from, to, blocked, bonus }) => ({ card, from, to, blocked, bonus }))(used[0].frame),
    { card: 'short', from: d.id('p_1'), to: d.id('p_2'), blocked: false, bonus: false });
  assert.equal(d.snap('p_1').you.cards.short, 0);
  assert.equal(d.snap('p_1').you.attacking, d.id('p_2'));
  const victim = d.snap('p_2');
  assert.deepEqual([victim.you.shorted, victim.you.shorted_by, victim.you.attacking], [false, null, null], 'the target cannot see it yet');
  assert.equal(JSON.stringify(d.snap('p_3')).includes('"attacking":"' + d.id('p_2')), false);

  // a second attacker on the same target is refused and keeps its card (p3 is last: its bonus stays too)
  const r = atk(d, 'p_3', 'p_2');
  assert.match(r.error.message, /سبقك/);
  assert.deepEqual([d.snap('p_3').you.cards.short, d.snap('p_3').you.bonusAttacks], [1, LAST_PLACE_BONUS]);
  // one attack per attacker per question
  d.state.players.find((p) => p.secret === 'p_1').cards.short = 1;
  assert.match(atk(d, 'p_1', 'p_3').error.message, /خلاص/);

  d.next();
  assert.equal(d.phase, PHASE.COUNTDOWN);
  assert.equal(d.snap('p_2').you.shorted, false, 'still secret in the countdown until the card lock');
  const lockAt = d.snap('p_2').q.lockAt;
  assert.equal(d.state.game.startsAt - lockAt, TIMING.CARD_LOCK_MS, 'cards lock inside the countdown (§12.10 D)');
  const mark2 = d.frames.length;
  d.next();
  assert.equal(d.phase, PHASE.COUNTDOWN, 'the lock happens before the question starts');
  assert.equal(d.t, lockAt);
  const hits = cardFrames(d, mark2);
  assert.ok(hits.some(({ key }) => key === 'player:p_3'), 'everyone hears about it at the lock');
  const hit = hits[0].frame;
  assert.deepEqual([hit.card, hit.from, hit.to, hit.blocked, hit.hit], ['short', d.id('p_1'), d.id('p_2'), false, true]);
  assert.deepEqual([d.snap('p_2').you.shorted, d.snap('p_2').you.shorted_by], [true, d.id('p_1')], 'the victim knows during the countdown (splash)');
  assert.match(d.send('p_3', { type: 'use_card', card: 'boost' }).error.message, /اتقفلت/, 'no cards after the lock');
  assert.equal(d.snap('p_3').you.cards.boost, 1);
  d.next();
  assert.equal(d.phase, PHASE.QUESTION);
  const q = d.snap('p_2');
  assert.equal(q.round.keyboardMode, 'normal');
  assert.deepEqual([q.you.shorted, q.you.shorted_by, q.you.keyboardMode, q.you.blocked_by], [true, d.id('p_1'), 'full', null]);
  assert.equal(d.snap('p_1').you.keyboardMode, 'normal', 'only the target is affected');
  assert.equal(d.send('p_3', { type: 'use_card', card: 'boost' }).error.code, 'bad_request', 'no cards during a question');

  d.send('p_1', { type: 'answer', text: d.currentAnswer() });
  d.send('p_2', { type: 'answer', text: 'غلط' });
  d.skipQuestion();
  assert.equal(resultsOf(d)[d.id('p_2')].shorted, true);
  assert.equal(d.snap('p_2').you.shorted, false, 'effects last one question');

  // no attack on the same player two questions in a row
  toBoard(d);
  let s = d.snap('p_3');
  assert.deepEqual([row(s, d, 'p_2').safe, row(s, d, 'p_1').safe, row(s, d, 'p_3').safe], [true, false, false]);
  assert.match(atk(d, 'p_3', 'p_2').error.message, /اللي فات/);
  assert.equal(atk(d, 'p_3', 'p_1').error, null, 'someone else is fine');
  playQ(d);
  toBoard(d);
  s = d.snap('p_3');
  assert.deepEqual([row(s, d, 'p_2').safe, row(s, d, 'p_1').safe], [false, true], 'available again one question later');
  assert.ok(d.snap('p_2', ROLE.PLAYER).players.every((p) => typeof p.safe === 'boolean'));
});

test('«دفاع»: blocks an attack on that question, consumed whether attacked or not, private until the question', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  playQ(d);
  toBoard(d);
  const mark = d.frames.length;
  assert.equal(d.send('p_2', { type: 'use_card', card: 'shield' }).error, null);
  assert.ok(cardFrames(d, mark).every(({ key }) => key === 'player:p_2'), 'the shield is secret');
  assert.deepEqual([d.snap('p_2').you.shieldActive, d.snap('p_2').you.cards.shield], [true, 0]);
  assert.equal(d.send('p_2', { type: 'use_card', card: 'shield' }).error.code, 'bad_request', 'no card left');
  d.state.players.find((p) => p.secret === 'p_2').cards.shield = 1;
  assert.match(d.send('p_2', { type: 'use_card', card: 'shield' }).error.message, /خلاص/, 'one per question');
  assert.equal(d.send('p_1', { type: 'use_card', card: 'shield' }).error, null, 'p1 shields too (nobody attacks it)');
  assert.equal(atk(d, 'p_3', 'p_2').error, null);
  d.next(); // countdown
  const mark2 = d.frames.length;
  d.next(); // card lock inside the countdown (§12.10 D): attacks resolve
  const hit = cardFrames(d, mark2)[0].frame;
  assert.deepEqual([hit.to, hit.from, hit.blocked], [d.id('p_2'), d.id('p_3'), true]);
  const s2 = d.snap('p_2').you;
  assert.deepEqual([s2.shorted, s2.blocked_by, s2.keyboardMode], [false, d.id('p_3'), 'normal']);
  playQ(d);
  assert.deepEqual([d.snap('p_1').you.shieldActive, d.snap('p_1').you.cards.shield], [false, 0], 'unused shield is still spent');
  toBoard(d);
  assert.equal(row(d.snap('p_1'), d, 'p_2').safe, true, 'a blocked attack still counts as attacked');
});

test('«هجوم» on a full, auto or live keyboard changes nothing but the glitch (no live per-letter scramble)', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  // fix the drawn schedule so the test knows each question's keyboard
  Object.assign(d.state.game.schedule[2], { mode: 'full' });
  Object.assign(d.state.game.schedule[3], { mode: 'live' });
  Object.assign(d.state.game.schedule[4], { mode: 'auto' });
  playQ(d); toBoard(d);
  playQ(d); toBoard(d);                    // coming question 2 = full
  assert.equal(atk(d, 'p_1', 'p_2').error, null);
  untilPhase(d, PHASE.QUESTION);
  assert.deepEqual([d.snap('p_2').you.shorted, d.snap('p_2').you.keyboardMode], [true, 'full']);
  playQ(d); toBoard(d);                    // coming question 3 = live
  assert.equal(atk(d, 'p_3', 'p_1').error, null, 'p3 is last: bonus attack');
  untilPhase(d, PHASE.QUESTION);
  assert.deepEqual([d.snap('p_1').you.shorted, d.snap('p_1').you.keyboardMode], [true, 'live']);
  playQ(d); toBoard(d);                    // coming question 4 = auto
  assert.equal(atk(d, 'p_1', 'p_2').error, null);
  untilPhase(d, PHASE.QUESTION);
  assert.deepEqual([d.snap('p_2').you.shorted, d.snap('p_2').you.keyboardMode], [true, 'auto']);
  // rows → full
  const e = lobbyWith(2, { length: 5 });
  e.send('p_1', { type: 'start' });
  e.state.game.schedule[1].mode = 'rows';
  playQ(e); toBoard(e);
  assert.equal(atk(e, 'p_1', 'p_2').error, null);
  untilPhase(e, PHASE.QUESTION);
  assert.deepEqual([e.snap('p_2').round.keyboardMode, e.snap('p_2').you.keyboardMode], ['rows', 'full']);
});

test('last place (§12.10 C): 2 bonus attacks while last, spent before the card, reset when someone becomes last', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  const bonus = (x) => d.snap(x).you.bonusAttacks;
  assert.equal(bonus('p_3'), 0, 'no bonus before question 1');
  // q0: p1 right, p2 wrong, p3 silent → ranks p1, p2, p3
  playQ(d); toBoard(d);                    // coming 1
  assert.deepEqual(['p_1', 'p_2', 'p_3'].map(bonus), [0, 0, LAST_PLACE_BONUS], 'only the last connected player');
  const mark = d.frames.length;
  assert.equal(atk(d, 'p_3', 'p_1').error, null);
  assert.equal(cardFrames(d, mark)[0].frame.bonus, true);
  assert.deepEqual([d.snap('p_3').you.cards.short, bonus('p_3')], [1, 1], 'bonus spent first, personal card kept');
  assert.match(atk(d, 'p_3', 'p_2').error.message, /خلاص/, 'still one attack per question');
  playQ(d); toBoard(d);                    // coming 2: p3 still last → 1 left (no reset: was last before)
  assert.equal(bonus('p_3'), 1);
  assert.equal(atk(d, 'p_3', 'p_2').error, null);
  assert.deepEqual([d.snap('p_3').you.cards.short, bonus('p_3')], [1, 0]);
  playQ(d); toBoard(d);                    // coming 3: bonus used up, the card is left
  assert.equal(bonus('p_3'), 0);
  assert.equal(atk(d, 'p_3', 'p_1').error, null, 'the personal card still works');
  assert.equal(d.snap('p_3').you.cards.short, 0);
  // q3 (refill question): p3 right and fast, p2 silent → p2 becomes last
  playQ(d, { p_3: 'right', p_1: 'wrong' });
  toBoard(d);                              // coming 4
  assert.equal(row(d.snap('p_1'), d, 'p_2').rank, 3);
  assert.deepEqual(['p_1', 'p_2', 'p_3'].map(bonus), [0, LAST_PLACE_BONUS, 0], 'the new last gets 2; the old one cannot use leftovers');
  // p3 falls back to last later: was not last on the previous question → reset to 2 again
  playQ(d, { p_2: 'right', p_1: 'right' });
  toBoard(d);
  if (row(d.snap('p_1'), d, 'p_3').rank === 3) assert.equal(bonus('p_3'), LAST_PLACE_BONUS);
  // the last *connected* player gets it
  const lastNow = d.state.players.find((p) => row(d.snap('p_1'), d, p.secret).rank === 3);
  d.leave(lastNow.secret);
  const newLast = d.state.players.filter((p) => p.connected).sort((a, b) => b.score - a.score || a.joinSeq - b.joinSeq).at(-1);
  assert.equal(bonus(newLast.secret), LAST_PLACE_BONUS);
  assert.equal(atk(d, newLast.secret, lastNow.secret).error.code, 'bad_request', 'a disconnected player cannot be picked');
  // after the card lock in the countdown the bonus is not usable
  d.next();
  assert.equal(d.phase, PHASE.COUNTDOWN);
  d.next();
  assert.equal(d.state.game.locked, true);
  assert.equal(bonus(newLast.secret), 0);

  // a single player: no attack at all
  const solo = lobbyWith(1, { length: 5 });
  solo.send('p_1', { type: 'start' });
  playQ(solo, { p_1: 'wrong' }); toBoard(solo);
  assert.equal(solo.snap('p_1').you.bonusAttacks, 0);
  assert.equal(solo.send('p_1', { type: 'use_card', card: 'short' }).error.code, 'bad_request');
  assert.equal(solo.snap('p_1').you.cards.short, 1);
});

test('cards refill (§12.10 B): every card back to exactly 1 for everyone before questions 4, 7, 10', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  const cards = (x) => d.snap(x).you.cards;
  playQ(d); toBoard(d);                    // coming 1
  assert.equal(d.snap('p_1').cardsRefill, undefined);
  d.send('p_1', { type: 'use_card', card: 'boost' });
  d.send('p_1', { type: 'use_card', card: 'shield' });
  d.send('p_1', { type: 'use_card', card: 'short', target: d.id('p_2') });
  assert.deepEqual(cards('p_1'), { short: 0, shield: 0, boost: 0 });
  playQ(d); toBoard(d);                    // coming 2: nothing comes back yet
  assert.deepEqual(cards('p_1'), { short: 0, shield: 0, boost: 0 });
  d.state.players.find((p) => p.secret === 'p_2').cards = { short: 0, shield: 1, boost: 0 };
  playQ(d); toBoard(d);                    // coming 3 = question 4 → refill
  for (const x of ['p_1', 'p_2', 'p_3']) assert.deepEqual(cards(x), { short: 1, shield: 1, boost: 1 }, `refilled to one, not accumulated (${x})`);
  assert.equal(d.snap('p_3').cardsRefill, true, 'flag for the «الكروت اتجددت» note');
  assert.equal(d.snap('p_3', ROLE.DISPLAY).cardsRefill, true);
  d.next();
  assert.equal(d.phase, PHASE.COUNTDOWN);
  assert.equal(d.snap('p_3').cardsRefill, true, 'still shown in that countdown');
  untilPhase(d, PHASE.QUESTION);
  assert.equal(d.snap('p_3').cardsRefill, undefined);
  const refilledBefore = [];
  for (let i = 0; i < 400 && d.phase !== PHASE.FINAL; i++) {
    if (d.phase === PHASE.LEADERBOARD && d.snap('p_1').cardsRefill && !refilledBefore.includes(d.state.game.qIndex + 1)) refilledBefore.push(d.state.game.qIndex + 1);
    d.step();
  }
  assert.deepEqual(refilledBefore, [6, 9], 'then before question 7 and 10 (0-based 6, 9)');
});

test('«مضاعفة» unchanged: ×2 on the next question only, one per question', () => {
  const d = lobbyWith(3, { length: 10 });
  d.send('p_1', { type: 'start' });
  playQ(d); toBoard(d);
  d.next();
  assert.equal(d.phase, PHASE.COUNTDOWN);
  assert.equal(d.send('p_2', { type: 'use_card', card: 'boost' }).error, null);
  assert.deepEqual([d.snap('p_2').you.boostActive, d.snap('p_2').you.cards.boost], [true, 0]);
  assert.equal(d.send('p_2', { type: 'use_card', card: 'boost' }).error.code, 'bad_request');
  untilPhase(d, PHASE.QUESTION);
  d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
  assert.equal(d.snap('p_2').you.points, pointsFor({ t: 0, duration: DEFAULT_MS, first: true, streakBefore: 0, multiplier: d.snap('p_2').round.multiplier, boost: true }));
  d.send('p_1', { type: 'answer', text: 'غلط' });
  d.send('p_3', { type: 'answer', text: 'غلط' });
  assert.equal(resultsOf(d)[d.id('p_2')].boosted, true);
  assert.equal(d.snap('p_2').you.boostActive, false);
});

test('question time option: 20/40/60 s for every question, scaled by the test speed; validated', () => {
  const d = lobbyWith(2, { length: 5 });
  assert.deepEqual(d.snap('p_2').options, { length: 5, time: 40, overtime: true, locked: false }, 'defaults');
  for (const bad of [0, 30, '20', null, 61, 20.5]) assert.equal(d.send('p_1', { type: 'set_options', time: bad }).error.code, 'bad_request', String(bad));
  assert.equal(d.send('p_2', { type: 'set_options', time: 60 }).error.code, 'not_host');
  assert.equal(d.send('p_1', { type: 'set_options', time: 20 }).error, null);
  assert.equal(d.send('p_1', { type: 'set_options', overtime: false }).error, null);
  assert.deepEqual(d.snap('p_2').options, { length: 5, time: 20, overtime: false, locked: false }, 'shown to everyone');
  assert.equal(d.send('p_1', { type: 'set_options', overtime: true, time: 60, length: 10 }).error, null, 'several at once');
  assert.deepEqual(d.snap('p_2').options, { length: 10, time: 60, overtime: true, locked: false });
  d.send('p_1', { type: 'set_options', time: 20, length: 5 });
  d.send('p_1', { type: 'start' });
  assert.equal(d.send('p_1', { type: 'set_options', time: 40 }).error.code, 'bad_request', 'lobby only');
  let n = 0;
  while (d.phase !== PHASE.FINAL) {
    if (d.phase === PHASE.QUESTION) { assert.equal(d.state.game.endsAt - d.state.game.startsAt, 20000); n++; }
    d.step();
  }
  assert.equal(n, 5);
  const fast = lobbyWith(2, { length: 5, speed: 10 });
  fast.send('p_1', { type: 'set_options', time: 60 });
  fast.send('p_1', { type: 'start' });
  untilPhase(fast, PHASE.QUESTION);
  assert.equal(fast.state.game.endsAt - fast.state.game.startsAt, 6000, 'test speed scales the time');
});

test('overtime off: the question closes at the clock, late answers refused, no last-submitter rule', () => {
  const d = lobbyWith(3, { length: 5 });
  d.send('p_1', { type: 'set_options', overtime: false });
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  const g = d.state.game;
  const endsAt = g.endsAt;
  assert.equal(nextDeadline(d.state), endsAt + TIME_UP_GRACE_MS, 'an alarm closes the question');
  d.tick(1000);
  d.send('p_1', { type: 'answer', text: d.currentAnswer(), at: d.t });
  d.tick(endsAt - d.t - 1);
  assert.equal(d.phase, PHASE.QUESTION);
  d.tick(300);   // just after the clock, inside the grace
  // sent in time (client `at` before q.endsAt) but arriving a little later: accepted
  assert.equal(d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: endsAt - 50 }).error, null);
  // typed after the clock: refused
  assert.equal(d.send('p_3', { type: 'answer', text: d.currentAnswer(), at: d.t }).error.message, 'الوقت خلص');
  assert.equal(d.snap('p_3').you.answered, false);
  d.tick(TIME_UP_GRACE_MS);
  assert.equal(d.phase, PHASE.REVEAL, 'closed by the clock for everyone');
  const r = resultsOf(d);
  assert.deepEqual([r[d.id('p_3')].text, r[d.id('p_3')].points], [null, 0]);
  assert.equal(r[d.id('p_2')].late, false);
  assert.equal(r[d.id('p_2')].points, pointsFor({ t: endsAt - 50 - g.startsAt, duration: g.endsAt - g.startsAt }));
  assert.ok(Object.values(r).every((x) => !x.last));
  assert.equal(row(d.snap('p_3'), d, 'p_3').streak, 0);
  // everybody answering before the clock still ends it at once, without the last-submitter rule
  untilPhase(d, PHASE.QUESTION);
  for (const s of ['p_1', 'p_2', 'p_3']) d.send(s, { type: 'answer', text: d.currentAnswer() });
  assert.equal(d.phase, PHASE.REVEAL);
  const r2 = resultsOf(d);
  assert.ok(Object.values(r2).every((x) => !x.last && x.points > SCORING.LAST_POINTS), 'nobody penalised for answering last');
  // overtime on (default) keeps the old behaviour: the clock alone never ends it
  const e = firstQuestion(2);
  e.tick(e.state.game.endsAt - e.t + 60_000);
  assert.equal(e.phase, PHASE.QUESTION);
});

test('titles', () => {
  const P = (pid, joinSeq, score, s) => ({ pid, joinSeq, score, stats: { correct: 0, wrong: 0, correctTimeSum: 0, maxStreak: 0, ...s } });
  const players = [
    P('a', 1, 5000, { correct: 5, correctTimeSum: 10000, maxStreak: 4, wrong: 1 }),   // avg 2000
    P('b', 2, 4000, { correct: 3, correctTimeSum: 4500, maxStreak: 4, wrong: 3 }),    // avg 1500
    P('c', 3, 1000, { correct: 2, correctTimeSum: 1000, maxStreak: 1, wrong: 3 }),    // avg 500 but < 3 correct
  ];
  const t = Object.fromEntries(computeTitles(players).map((x) => [x.id, x]));
  assert.equal(t.barq.pid, 'b');
  assert.equal(t.barq.name, 'الأسرع');
  assert.ok(t.barq.desc);
  assert.equal(t.mowalled.pid, 'a', 'tie → better rank');
  assert.equal(t.fuse.pid, 'b', 'tie → better rank');
  assert.equal(t.ardy.pid, 'a');
  // nobody qualifies → omitted
  assert.deepEqual(computeTitles([P('z', 1, 0, {})]), []);
});

test('titles and ranks use the points after the last-submitter rule', () => {
  // p2 is always right but always answers last and after the clock (100 points), p1 right and fast once
  const d = lobbyWith(4, { length: 5 });
  d.send('p_1', { type: 'start' });
  while (d.phase !== PHASE.FINAL) {
    if (d.phase === PHASE.QUESTION) {
      d.send('p_1', { type: 'answer', text: d.state.game.qIndex === 0 ? d.currentAnswer() : 'غلط' });
      d.send('p_3', { type: 'answer', text: 'غلط' });
      d.send('p_4', { type: 'answer', text: 'غلط' });
      d.tick(d.state.game.endsAt - d.t + 1000);
      d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t });
    }
    d.step();
  }
  const fin = d.snap('p_1');
  const p2 = fin.players.find((p) => p.pid === d.id('p_2'));
  assert.equal(p2.score, 500, 'five correct answers, each capped at 100 as late and last');
  assert.equal(fin.players[0].pid, d.id('p_1'));
  const titles = Object.fromEntries(fin.final.titles.map((t) => [t.id, t.pid]));
  assert.equal(titles.ardy, d.id('p_2'), 'still the most correct answers');
});

test('reconnect: same pid takes over the same seat with score and cards', () => {
  const d = lobbyWith(3);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  d.send('p_2', { type: 'answer', text: d.currentAnswer() });
  d.skipQuestion(); // reveal
  const score = d.snap('p_2').players.find((p) => p.pid === d.id('p_2')).score;
  assert.ok(score > 0);
  untilPhase(d, PHASE.QUESTION);
  d.leave('p_2');
  let s = d.snap('p_1');
  assert.equal(s.players.find((p) => p.pid === d.id('p_2')).connected, false);
  assert.equal(s.players.length, 3);
  d.tick(3000);
  d.join('p_2', 'اسم جديد', 5);
  s = d.snap('p_2');
  assert.equal(s.players.length, 3, 'no new seat');
  const me = s.players.find((p) => p.pid === d.id('p_2'));
  assert.equal(me.connected, true);
  assert.equal(me.score, score);
  assert.deepEqual(s.you.cards, { short: 1, shield: 1, boost: 1 });
  assert.equal(s.phase, PHASE.QUESTION);
  assert.equal(s.you.answered, false);
  // still able to answer the running question once
  assert.equal(d.send('p_2', { type: 'answer', text: 'غلط' }).error, null);
  assert.equal(d.send('p_2', { type: 'answer', text: 'غلط' }).error.code, 'bad_request');
});

test('host handover after 20 s disconnected; host keeps the seat if back in time', () => {
  const d = lobbyWith(3);
  assert.equal(d.snap('p_2').players.find((p) => p.isHost).pid, d.id('p_1'));
  d.leave('p_1');
  d.tick(TIMING.HOST_HANDOVER_MS - 1);
  assert.equal(d.state.hostPid, d.id('p_1'));
  d.join('p_1', 'لاعب1');
  d.tick(TIMING.HOST_HANDOVER_MS * 2);
  assert.equal(d.state.hostPid, d.id('p_1'), 'came back in time');
  d.tick(5000);
  d.leave('p_2');
  d.join('p_2', 'لاعب2');   // p2 reconnected → its connection is now younger than p3's
  d.leave('p_1');
  d.tick(TIMING.HOST_HANDOVER_MS);
  assert.equal(d.state.hostPid, d.id('p_3'), 'longest-connected player');
  assert.equal(d.snap('p_3').you.isHost, true);
  d.join('p_1', 'لاعب1');
  assert.equal(d.send('p_1', { type: 'start' }).error.code, 'not_host');
  assert.equal(d.send('p_3', { type: 'start' }).error, null);
});

test('host handover happens during a question too (the new host can skip)', () => {
  const d = lobbyWith(3);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  d.leave('p_1');
  d.tick(TIMING.HOST_HANDOVER_MS);
  assert.notEqual(d.state.hostPid, d.id('p_1'));
  assert.equal(d.phase, PHASE.QUESTION);
  d.skipQuestion();
  assert.equal(d.phase, PHASE.REVEAL);
});

test('no answer leaks in any frame before reveal (snapshots and events, all viewers)', () => {
  const d = lobbyWith(4, { length: 20 });
  d.join('d_tv', '', 0, ROLE.DISPLAY);
  d.send('p_1', { type: 'start' });
  const game = d.state.game;
  const allQ = game.questions;
  let i = 0;
  while (d.phase !== PHASE.FINAL) {
    if (d.phase === PHASE.QUESTION) {
      d.send('p_1', { type: 'answer', text: d.currentAnswer() });
      if (i % 2) d.send('p_2', { type: 'answer', text: d.currentAnswer() });
      d.send('p_3', { type: 'answer', text: 'غلط' });
      if (i % 3 === 0) { d.tick(d.state.game.endsAt - d.t + 500); d.send('p_4', { type: 'answer', text: d.currentAnswer() }); }
      i++;
    }
    d.step();
  }
  let revealed = -1;
  let checked = 0;
  for (const { key, frame } of d.frames) {
    const raw = JSON.stringify(frame);
    if (frame.type === 'state') {
      if (frame.phase === PHASE.REVEAL || frame.phase === PHASE.LEADERBOARD) {
        assert.ok(frame.reveal, 'reveal block present in reveal/leaderboard');
        revealed = Math.max(revealed, frame.q.index);
      } else {
        assert.equal(frame.reveal, undefined, `no reveal block in ${frame.phase}`);
      }
      if (frame.phase === PHASE.COUNTDOWN || frame.phase === PHASE.LOBBY) assert.equal(frame.q?.text, undefined);
      if (key.startsWith('display')) assert.equal(frame.you, undefined);
      for (const p of frame.players) {
        assert.deepEqual(Object.keys(p).filter((k) => ['correct', 'text', 'points'].includes(k)), [], 'no per-player result fields');
      }
    }
    if (frame.type === 'event' && frame.kind === 'answered' && d.viewers.get(key)?.pid !== frame.pid) {
      assert.equal('correct' in frame, false, 'others never learn correctness before reveal');
      assert.equal('rank' in frame, false);
    }
    for (let k = revealed + 1; k < allQ.length; k++) {
      assert.equal(raw.includes(allQ[k].a), false, `answer of q${k} leaked to ${key} in ${frame.type}/${frame.phase || frame.kind}`);
    }
    assert.equal(/"(a|alt|answer)":/.test(raw) && frame.phase !== PHASE.REVEAL && frame.phase !== PHASE.LEADERBOARD, false);
    checked++;
  }
  assert.ok(checked > 500);
});

test('input validation: malformed frames never crash and are rejected', () => {
  const d = lobbyWith(2);
  for (const raw of ['', 'not json', '[]', 'null', '42', '{}', '{"type":5}', '{"type":"nope"}',
    '{"type":"set_categories","ids":"c0"}', '{"type":"set_categories","ids":[1,2]}',
    '{"type":"set_categories","ids":["a","b","c","d","e","f","g"]}',
    '{"type":"set_options","length":9}', '{"type":"set_options","perCategory":4}', '{"type":"use_card","card":"magic"}',
    '{"type":"set_options","time":30}', '{"type":"set_options","overtime":"no"}', '{"type":"set_options","length":10,"time":"40"}',
    '{"type":"kick","pid":""}', '{"type":"join","role":"admin","pid":"p_xx"}',
    '{"type":"join","role":"player","pid":"../../etc"}', JSON.stringify({ type: 'answer', text: 'x'.repeat(5000) })]) {
    const r = d.send('p_1', raw);
    assert.equal(r.error.code, 'bad_request', raw.slice(0, 40));
  }
  assert.equal(d.phase, PHASE.LOBBY);
  // phase / role / host checks
  assert.equal(d.send('p_1', { type: 'answer', text: 'باريس' }).error.code, 'bad_request', 'no answers in lobby');
  assert.equal(d.send('p_2', { type: 'set_categories', ids: SIX }).error.code, 'not_host');
  assert.equal(d.send('p_2', { type: 'start' }).error.code, 'not_host');
  assert.equal(d.send('p_2', { type: 'kick', pid: d.id('p_1') }).error.code, 'not_host');
  assert.equal(d.send('p_1', { type: 'skip' }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'set_categories', ids: ['c0', 'c0'] }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'set_categories', ids: ['c0', 'zzz'] }).error.code, 'bad_request');
  assert.equal(d.send('d_tv', { type: 'start' }, ROLE.DISPLAY).error.code, 'bad_request');
  d.send('p_1', { type: 'set_categories', ids: [] });
  assert.equal(d.send('p_1', { type: 'start' }).error.code, 'bad_request', 'needs at least one category');
  d.send('p_1', { type: 'set_categories', ids: SIX.slice(0, 2) });
  d.leave('p_2');
  d.join('p_2', 'لاعب2');
  assert.equal(d.send('p_1', { type: 'start' }).error, null, '2 categories are enough');
  assert.equal(d.send('p_1', { type: 'set_options', length: 5 }).error.code, 'bad_request', 'lobby only');
  untilPhase(d, PHASE.QUESTION);
  assert.equal(d.send('p_1', { type: 'skip' }).error.code, 'bad_request', 'cannot skip a question before its time is up');
  assert.equal(d.send('p_1', { type: 'answer', text: '' }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'answer', text: '   ' }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'answer', text: 12 }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'answer', text: 'ب'.repeat(LIMITS.ANSWER_MAX + 1) }).error.code, 'bad_request');
  assert.equal(d.snap('p_1').you.answered, false, 'rejected answers do not consume the attempt');
  assert.equal(d.send('d_tv', { type: 'answer', text: 'x' }, ROLE.DISPLAY).error.code, 'bad_request');
  assert.equal(d.send('p_ghost', { type: 'answer', text: 'x' }).error.code, 'bad_request');
  assert.equal(d.send('p_1', { type: 'answer', text: 'ب'.repeat(LIMITS.ANSWER_MAX), at: 'soon' }).error, null);
  assert.equal(d.send('p_1', { type: 'kick', pid: d.id('p_2') }).error.code, 'bad_request', 'kick is lobby only');
});

test('join validation: names, avatars, room_full, kicked, late joiners', () => {
  const d = makeDriver();
  assert.equal(d.join('p_a', '').error.code, 'bad_name');
  assert.equal(d.join('p_a', '    ').error.code, 'bad_name');
  assert.equal(d.join('p_a', 'ا'.repeat(LIMITS.NAME_MAX + 1)).error.code, 'bad_name');
  assert.equal(d.join('p_a', 42).error.code, 'bad_name');
  assert.equal(d.join('x', 'سارة').error.code, 'bad_request', 'pid too short');
  assert.equal(d.join('p_a', '  سارة\u0000  ', 99).error, null);
  const me = d.snap('p_a').players[0];
  assert.equal(me.name, 'سارة');
  assert.equal(me.avatar, 0, 'out-of-range avatar clamps to 0');
  assert.equal(me.isHost, true, 'first player is host');
  for (let i = 2; i <= 16; i++) assert.equal(d.join(`p_${i}`, `ل${i}`, 3).error, null);
  assert.equal(d.join('p_17', 'زيادة').error.code, 'room_full');
  assert.equal(d.join('p_16', 'رجوع').error, null, 'existing seat can always come back');
  // a full lobby may evict a seat that has been gone ≥ 30 s
  d.leave('p_9');
  d.tick(31_000);
  assert.equal(d.join('p_17', 'جديد').error, null);
  assert.equal(d.snap('p_17').players.length, 16);
  assert.equal(d.state.players.some((p) => p.secret === 'p_9'), false);
  // kick
  assert.equal(d.send('p_a', { type: 'kick', pid: d.id('p_a') }).error.code, 'bad_request', 'cannot kick yourself');
  assert.equal(d.send('p_a', { type: 'kick', pid: 'p_17' }).error.code, 'bad_request', 'the secret is not a kick target');
  const r = d.send('p_a', { type: 'kick', pid: d.id('p_17') });
  assert.equal(r.error, null);
  assert.deepEqual(r.closes, [{ pid: d.id('p_17'), code: 4003, reason: 'kicked' }]);
  assert.equal(d.join('p_17', 'تاني').error.code, 'kicked');
  // late joiner during a game: allowed, 0 points, the game's starting cards
  d.send('p_a', { type: 'set_categories', ids: SIX });
  d.send('p_a', { type: 'set_options', length: 20 });
  d.send('p_a', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  assert.equal(d.join('p_late', 'متأخر').error, null);
  const late = d.snap('p_late');
  assert.deepEqual(late.you.cards, { short: 1, shield: 1, boost: 1 });
  assert.equal(late.players.find((p) => p.pid === d.id('p_late')).score, 0);
  assert.equal(late.players.find((p) => p.pid === d.id('p_late')).answerMs, null);
});

test('solo game: one player can start and play to the end; the last-submitter rule never applies', () => {
  assert.equal(LIMITS.MIN_PLAYERS, 1);
  const d = lobbyWith(1, { length: 5 });
  assert.equal(d.send('p_1', { type: 'start' }).error, null);
  let n = 0;
  while (d.phase !== PHASE.FINAL) {
    if (d.phase === PHASE.QUESTION) {
      d.tick(1000);
      d.send('p_1', { type: 'answer', text: n++ % 2 ? 'غلط' : d.currentAnswer(), at: d.t });
      assert.equal(d.phase, PHASE.REVEAL, 'ends as soon as the only player answered');
      const r = d.snap('p_1').reveal.results;
      assert.equal(r.length, 1);
      assert.equal(r[0].last, false);
      if (r[0].correct) assert.ok(r[0].points > 50);
      continue;
    }
    d.next();
  }
  assert.equal(n, 5);
  const fin = d.snap('p_1');
  assert.equal(fin.players.length, 1);
  assert.ok(fin.players[0].score > 0);
  // a solo player who goes quiet: the host (same player) skips after q.endsAt
  const e = lobbyWith(1, { length: 5 });
  e.send('p_1', { type: 'start' });
  for (let i = 0; i < 100 && e.phase !== PHASE.FINAL; i++) e.step();
  assert.equal(e.phase, PHASE.FINAL);
  // the host alone (the other seat disconnected) may start
  const g = lobbyWith(2);
  g.leave('p_2');
  assert.equal(g.send('p_1', { type: 'start' }).error, null, 'host alone may start');
});

test('skip ends countdown/reveal/leaderboard now (host only)', () => {
  const d = lobbyWith(2);
  d.send('p_1', { type: 'start' });
  assert.equal(d.send('p_2', { type: 'skip' }).error.code, 'not_host');
  assert.equal(d.send('p_1', { type: 'skip' }).error, null);
  assert.equal(d.phase, PHASE.QUESTION);
  d.skipQuestion();
  assert.equal(d.phase, PHASE.REVEAL);
  d.send('p_1', { type: 'skip' });
  assert.equal(d.phase, PHASE.LEADERBOARD);
  d.send('p_1', { type: 'skip' });
  assert.equal(d.phase, PHASE.COUNTDOWN);
  assert.equal(d.state.game.qIndex, 1);
});

test('deterministic when seeded', () => {
  const run = () => {
    const d = lobbyWith(3, { seed: 99 });
    d.send('p_1', { type: 'start' });
    for (let k = 0; k < 40; k++) {
      if (d.phase === PHASE.QUESTION) {
        d.tick(700);
        d.send('p_2', { type: 'answer', text: d.currentAnswer(), at: d.t - 100 });
      }
      d.step();
    }
    return JSON.stringify(d.state);
  };
  assert.equal(run(), run());
});

test('state survives a JSON round trip (persist/restore mid-question)', () => {
  const d = lobbyWith(3);
  d.send('p_1', { type: 'start' });
  untilPhase(d, PHASE.QUESTION);
  d.send('p_1', { type: 'answer', text: d.currentAnswer() });
  d.state = JSON.parse(JSON.stringify(d.state));   // what DO storage does (structured clone)
  d.send('p_2', { type: 'answer', text: 'غلط' });
  d.send('p_3', { type: 'answer', text: 'غلط' });
  assert.equal(d.phase, PHASE.REVEAL);
  assert.equal(d.snap('p_1').reveal.fastestPid, d.id('p_1'));
});

test('seat secrets never appear in any frame; public ids carry everything', () => {
  const secrets = ['p_secret_one', 'p_secret_two', 'p_secret_three', 'd_secret_tv'];
  const d = makeDriver();
  d.join(secrets[0], 'سارة');
  d.join(secrets[1], 'كريم');
  d.join(secrets[2], 'هدى');
  d.join(secrets[3], '', 0, ROLE.DISPLAY);
  d.send(secrets[0], { type: 'set_categories', ids: SIX });
  d.send(secrets[0], { type: 'set_options', length: 10 });
  d.send(secrets[0], { type: 'start' });
  let i = 0;
  while (d.phase !== PHASE.FINAL) {
    if (d.phase === PHASE.QUESTION) {
      d.send(secrets[0], { type: 'answer', text: d.currentAnswer() });
      d.send(secrets[1], { type: 'answer', text: i++ % 2 ? d.currentAnswer() : 'غلط' });
    }
    if (d.phase === PHASE.LEADERBOARD) {
      for (const s of secrets) d.send(s, { type: 'use_card', card: 'boost' });
      d.send(secrets[2], { type: 'use_card', card: 'short', target: d.id(secrets[0]) });
    }
    d.step();
  }
  const kinds = new Set(d.frames.map(({ frame }) => frame.kind || frame.phase));
  for (const k of ['answered', 'card', 'reveal', 'leaderboard', 'final']) assert.ok(kinds.has(k), `saw ${k}`);
  for (const { frame } of d.frames) {
    const raw = JSON.stringify(frame);
    for (const s of secrets) assert.equal(raw.includes(s), false, `${s} leaked in ${frame.type}/${frame.kind || frame.phase}`);
  }
  const fin = d.snap(secrets[0]);
  assert.deepEqual(fin.players.map((p) => p.pid).sort(), [d.id(secrets[0]), d.id(secrets[1]), d.id(secrets[2])].sort());
  assert.ok(fin.final.titles.every((t) => fin.players.some((p) => p.pid === t.pid)));
  assert.equal(d.state.players[0].secret, secrets[0], 'the secret stays in server state only');
});

test('joining with someone\'s public id never takes their seat', () => {
  const d = lobbyWith(2);
  const hostPub = d.id('p_1');
  assert.equal(d.join(hostPub, 'هاكر').error, null);
  assert.notEqual(d.id(hostPub), hostPub, 'got a new seat of its own');
  assert.equal(d.state.players.length, 3);
  assert.equal(d.state.hostPid, hostPub);
  assert.equal(d.snap('p_1').players.find((p) => p.pid === hostPub).name, 'لاعب1');
});

test('names: duplicates get a digit within NAME_MAX; rename only in the lobby', () => {
  const d = makeDriver();
  d.join('p_a1', 'سارة');
  d.join('p_b1', 'سارة');
  d.join('p_c1', 'أحمد');
  d.join('p_d1', 'احمد');
  const long = 'ا'.repeat(LIMITS.NAME_MAX);
  d.join('p_e1', long);
  d.join('p_f1', long);
  const names = d.snap('p_a1').players.map((p) => p.name);
  assert.deepEqual(names.slice(0, 4), ['سارة', 'سارة 2', 'أحمد', 'احمد 2']);
  assert.equal(names[5], 'ا'.repeat(LIMITS.NAME_MAX - 2) + ' 2');
  assert.ok(names.every((n) => Array.from(n).length <= LIMITS.NAME_MAX));
  // lobby re-join may rename (still unique)
  d.join('p_b1', 'أحمد', 7);
  assert.equal(d.snap('p_b1').players.find((p) => p.pid === d.id('p_b1')).name, 'أحمد 3');
  d.join('p_b1', 'سارة', 7);
  assert.equal(d.snap('p_b1').players.find((p) => p.pid === d.id('p_b1')).name, 'سارة 2', 'own old name is not a clash');
  // after start: name and avatar changes are ignored, the seat still reconnects
  d.send('p_a1', { type: 'set_categories', ids: SIX });
  d.send('p_a1', { type: 'start' });
  d.leave('p_b1');
  d.join('p_b1', 'هاكر', 2);
  const me = d.snap('p_b1').players.find((p) => p.pid === d.id('p_b1'));
  assert.deepEqual([me.name, me.avatar, me.connected], ['سارة 2', 7, true]);
});
