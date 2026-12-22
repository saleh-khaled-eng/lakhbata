// Test helpers: a fake question bank and a driver around the pure engine with fake time.
import { prepareBank, catalogOf } from '../src/game/bank.js';
import {
  createState, join, disconnect, handle, advance, nextDeadline, mergeResults, buildSnapshot,
} from '../src/game/engine.js';
import { parseFrame } from '../src/game/validate.js';
import { ROLE, PHASE } from '../public/shared/protocol.js';

const WORDS = ['اسد', 'نمر', 'فيل', 'زرافه', 'حصان', 'جمل', 'قرد', 'ذئب', 'ثعلب', 'غزال', 'نسر', 'صقر',
  'بطه', 'ديك', 'قطه', 'كلب', 'ارنب', 'سمكه', 'حوت', 'دلفين', 'نحله', 'نمله', 'فراشه', 'عقرب'];

/** Fake categories c0..c{n-1}; every answer is unique across the bank: "<word><cat><i>"-ish. */
export function fakeRawBank({ cats = 8, perCat = 6, sizes = {} } = {}) {
  const out = [];
  for (let c = 0; c < cats; c++) {
    const n = sizes[c] ?? perCat;
    const questions = [];
    for (let i = 0; i < n; i++) {
      const a = WORDS[(c * 7 + i) % WORDS.length] + ' ' + 'ب'.repeat(c + 1) + 'ت'.repeat(i + 1);
      questions.push({ q: `سؤال رقم ${i} في الفئة ${c}؟`, a, alt: [], d: (i % 3) + 1 });
    }
    out.push({ id: `c${c}`, name: `فئة ${c}`, icon: '⚡', questions });
  }
  return out;
}

export function fakeBank(opts) {
  return prepareBank(fakeRawBank(opts));
}

/** Answer lookup by question text (like the simulation does). */
export function answerFor(bank, text) {
  for (const c of bank.list) for (const q of c.questions) if (q.q === text) return q.a;
  return null;
}

/**
 * Driver: owns `state`, a fake clock, and records every frame each viewer would receive.
 * All client messages go through parseFrame like the real room does.
 * Tests address players by their client SECRET (`'p_1'` = the `pid` sent in join); the driver maps
 * it to the server's public seat id like the room's socket attachment does. `d.id(secret)` gives
 * the public id that appears in snapshots and events.
 */
export function makeDriver({ bank = fakeBank(), seed = 7, speed = 1, start = 1_000_000 } = {}) {
  const catalog = catalogOf(bank);
  const d = {
    bank,
    t: start,
    state: createState({ code: 'ABCD', now: start, seed, speed }),
    viewers: new Map(),     // key → { role, pid }   (pid = public seat id)
    ids: new Map(),         // secret → public seat id
    id(secret) { return d.ids.get(secret) || secret; },
    frames: [],             // { key, frame } every frame delivered, in order
    errors: [],
    now() { return d.t; },
    deliver(res) {
      for (const ev of res.events) {
        for (const [key, v] of d.viewers) {
          if (ev.to === 'pid' && !(v.role === ROLE.PLAYER && v.pid === ev.pid)) continue;
          if (ev.to === 'others' && v.role === ROLE.PLAYER && v.pid === ev.pid) continue;
          d.frames.push({ key, frame: JSON.parse(JSON.stringify(ev.frame)) });
        }
      }
      if (res.changed) {
        for (const [key, v] of d.viewers) {
          d.frames.push({ key, frame: JSON.parse(JSON.stringify(buildSnapshot(d.state, v, d.t, catalog))) });
        }
      }
      return res;
    },
    join(pid, name = 'لاعب', avatar = 0, role = ROLE.PLAYER) {
      const raw = JSON.stringify({ type: 'join', role, pid, name, avatar });
      const msg = parseFrame(raw);
      if (msg.error) { d.errors.push(msg.error); return { error: { code: 'bad_request' } }; }
      const pre = advance(d.state, d.t);
      const j = join(d.state, msg, d.t);
      const res = mergeResults(pre, j);
      if (!res.error) {
        if (j.seat) d.ids.set(pid, j.seat);
        d.viewers.set(`${role}:${pid}`, { role, pid: j.seat || pid });
      }
      return d.deliver(mergeResults(res, advance(d.state, d.t)));
    },
    leave(pid) {
      d.viewers.delete(`${ROLE.PLAYER}:${pid}`);
      return d.deliver(mergeResults(advance(d.state, d.t), disconnect(d.state, d.id(pid), d.t)));
    },
    send(pid, obj, role = ROLE.PLAYER) {
      const msg = parseFrame(typeof obj === 'string' ? obj : JSON.stringify(obj));
      if (msg.error) { d.errors.push(msg.error); return { error: { code: 'bad_request', message: msg.error } }; }
      const res = mergeResults(advance(d.state, d.t), handle(d.state, msg, { pid: d.id(pid), role, now: d.t, bank: d.bank }));
      if (res.error) d.errors.push(res.error);
      return d.deliver(mergeResults(res, advance(d.state, d.t)));
    },
    /** Move the clock forward by ms, firing "alarms" exactly like the room would. */
    tick(ms) {
      const end = d.t + ms;
      for (let guard = 0; guard < 10_000; guard++) {
        const dl = nextDeadline(d.state);
        if (!dl || dl > end) break;
        d.t = Math.max(d.t, dl);
        d.deliver(advance(d.state, d.t));
      }
      d.t = end;
      return d.deliver(advance(d.state, d.t));
    },
    /** Jump straight to the next deadline. */
    next() {
      const dl = nextDeadline(d.state);
      if (!dl) return null;
      d.t = Math.max(d.t, dl);
      return d.deliver(advance(d.state, d.t));
    },
    snap(pid, role = ROLE.PLAYER) {
      return buildSnapshot(d.state, { role, pid: d.id(pid) }, d.t, catalog);
    },
    get phase() { return d.state.phase; },
    currentAnswer() {
      const g = d.state.game;
      return g.questions[g.qIndex].a;
    },
    /** Secret of the current host seat. */
    hostSecret() {
      const h = d.state.players.find((p) => p.pid === d.state.hostPid);
      return h ? h.secret : null;
    },
    /**
     * End the running question like a host would: wait until q.endsAt (the clock alone never
     * ends a question since update 2), then skip.
     */
    skipQuestion() {
      if (d.phase !== PHASE.QUESTION) return null;
      const endsAt = d.state.game.endsAt;
      if (d.t < endsAt) d.tick(endsAt - d.t);
      if (d.phase !== PHASE.QUESTION) return null;
      return d.send(d.hostSecret(), { type: 'skip' });
    },
    /** next(), but a question is ended by a host skip at q.endsAt. */
    step() {
      return d.phase === PHASE.QUESTION ? d.skipQuestion() : d.next();
    },
  };
  return d;
}

/** Driver with `n` players p1..pn joined, 6 categories chosen (or `cats`), optional `length`; not started. */
export function lobbyWith(n, opts = {}) {
  const d = makeDriver(opts);
  for (let i = 1; i <= n; i++) d.join(`p_${i}`, `لاعب${i}`, i % 12);
  d.send('p_1', { type: 'set_categories', ids: opts.cats || ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'] });
  if (opts.length) d.send('p_1', { type: 'set_options', length: opts.length });
  return d;
}

/** Advance until `phase` (or throw); a running question is ended by a host skip at q.endsAt. */
export function untilPhase(d, phase, limit = 500) {
  for (let i = 0; i < limit && d.phase !== phase; i++) {
    if (!d.step()) break;
  }
  if (d.phase !== phase) throw new Error(`never reached ${phase}, stuck in ${d.phase}`);
}

export { PHASE, ROLE };
