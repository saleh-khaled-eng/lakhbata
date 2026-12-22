#!/usr/bin/env node
// «لخبطة» — bot simulation over real WebSockets against a running dev server.
//
//   npm run dev:sim            (wrangler dev with ALLOW_TEST_SPEED=1, in another terminal)
//   npm run sim                 16 bots against http://localhost:8787
//   node scripts/sim.js 8 http://192.168.1.5:8787 --speed=10 --length=20 --time=40 --cats=6 --seed=123
//
// Asserts: identical final standings on every client, scores equal an independent
// recomputation from the reveal data (overtime = SCORING.LATE_POINTS flat §12.10 A, last-submitter rule),
// every question lasts the time option, the first 2 questions are easy and never ×2 and every
// keyboard mode is a known one (§12.10 F, random order), no frame before a
// question's reveal contained its answer, live answerMs, reconnect keeps the seat, no client's
// secret `pid` ever appears in any frame, and joining with someone's public id does not take
// their seat. Some bots deliberately answer in overtime; some never answer, so the host skips
// once q.endsAt has passed. Exits non-zero on failure.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalizeAnswer, looseAnswer } from '../public/shared/normalize.js';
import { SCORING, MODE_ORDER, EASY_START } from '../public/shared/protocol.js';

// ───────────── args ─────────────
const argv = process.argv.slice(2);
const flag = (name, def) => {
  const a = argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=')[1] : def;
};
const N = Number(argv.find((x) => /^\d+$/.test(x)) || process.env.SIM_BOTS || 16);
const BASE = (argv.find((x) => /^https?:\/\//.test(x)) || process.env.SIM_URL || 'http://localhost:8787').replace(/\/$/, '');
const SPEED = Number(flag('speed', 10));
const LENGTH = Number(flag('length', 20));
const CATS = Number(flag('cats', 6));
const TIME = Number(flag('time', 40));   // question time option (§12.9): 20 | 40 | 60
const OVERTIME_P = 0.15;   // chance a bot answers in overtime (after q.endsAt)
const SILENT_P = 0.05;     // chance a bot does not answer at all (the host then skips)
const SKIP_AFTER = 0.35;   // host skips this fraction of the duration after q.endsAt
const ALLOW_SLOW = argv.includes('--slow');
let seed = Number(flag('seed', Date.now() % 1e9)) >>> 0;
const VERBOSE = argv.includes('-v');

// seeded randomness so a failing run can be replayed with --seed
function rand() {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a, b) => a + (b - a) * rand();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[sim]', ...a);

// ───────────── question bank from disk (to know correct answers) ─────────────
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const QA = new Map();   // question text → { a, alt }
for (const f of readdirSync(path.join(root, 'questions')).filter((f) => f.endsWith('.json'))) {
  try {
    const cat = JSON.parse(readFileSync(path.join(root, 'questions', f), 'utf8'));
    for (const q of cat.questions || []) if (q && typeof q.q === 'string') QA.set(q.q.trim(), { a: q.a, alt: q.alt || [] });
  } catch (e) {
    log(`warning: could not read questions/${f}: ${e.message}`);
  }
}

// ───────────── independent scoring (contract §7 + §12.2) ─────────────
function expectedPoints({ t, duration, first, streakBefore, multiplier, boost }) {
  if (t > duration) return SCORING.LATE_POINTS;       // overtime: flat (300), nothing else applies
  const base = Math.round(1000 - (700 * t) / duration);
  const streak = 1 + 0.1 * Math.min(streakBefore, 5);
  return Math.round((base + (first ? 100 : 0)) * streak * multiplier * (boost ? 2 : 1));
}
/** Last-submitter rule (§12.11): a LATE last answer gets min(points, LAST_POINTS) if correct, else 0. */
function lastPoints(points, correct) {
  return !correct ? 0 : Math.min(points, SCORING.LAST_POINTS);
}
const MODES = MODE_ORDER;

// ───────────── checks ─────────────
const failures = [];
const fail = (msg) => { if (failures.length < 50) failures.push(msg); };
const stats = { autoReconnects: 0, frames: 0, bytes: 0, latencies: [], pingRtts: [], cardsUsed: [], errors: [], reconnect: null };

function stringsIn(obj, out = []) {
  if (typeof obj === 'string') out.push(obj);
  else if (Array.isArray(obj)) obj.forEach((x) => stringsIn(x, out));
  else if (obj && typeof obj === 'object') Object.values(obj).forEach((x) => stringsIn(x, out));
  return out;
}
function keysIn(obj, out = new Set()) {
  if (Array.isArray(obj)) obj.forEach((x) => keysIn(x, out));
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) { out.add(k); keysIn(v, out); }
  return out;
}

// ───────────── bot ─────────────
class Bot {
  constructor(i, { role = 'player' } = {}) {
    this.i = i;
    this.role = role;
    // secret seat key sent in join (like net.js's localStorage pid); never published by the server
    this.secret = role === 'display' ? `d_simtv${seed % 1000}` : `p_sim${i}x${(seed % 100000).toString(36)}`;
    this.pid = null;        // public seat id, learned from the first snapshot's you.pid
    this.name = `بوت ${i}`;
    this.avatar = i % 12;
    this.skill = between(0.45, 0.85);
    this.log = [];          // every received frame in order: { raw, msg }
    this.state = null;
    this.answeredQ = -1;
    this.sentFor = new Set();   // question indexes this bot submitted an answer for
    this.pending = null;    // { q, sentAt }
    this.cardPhaseKey = '';
    this.boostFor = new Set();
    this.intent = new Map();   // q → 'late' | 'ontime': when this bot meant to answer
    this.dropAt = -1;
    this.dropping = false;
    this.offset = 0;
    this.onFinal = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/${this.code}`);
      this.ws = ws;
      let first = true;
      const t0 = setTimeout(() => reject(new Error(`${this.name}: no state within 10 s`)), 10000);
      ws.addEventListener('open', () => {
        this.send({ type: 'join', role: this.role, pid: this.secret, name: this.role === 'display' ? '' : this.name, avatar: this.avatar });
        this.send({ type: 'ping', t: Date.now() });
        // keep-alive like net.js (answered by the runtime; the server drops sockets silent ~25 s)
        clearInterval(this.hb);
        this.hb = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"hb"}'); }, 10000);
      });
      ws.addEventListener('message', (ev) => {
        const raw = typeof ev.data === 'string' ? ev.data : '';
        stats.frames++;
        stats.bytes += raw.length;
        let msg;
        try { msg = JSON.parse(raw); } catch { fail(`${this.name}: non-JSON frame`); return; }
        this.log.push({ raw, msg });
        if (msg.type === 'state' && first) { first = false; clearTimeout(t0); resolve(msg); }
        this.onMessage(msg);
      });
      ws.addEventListener('error', () => {});
      ws.addEventListener('close', (ev) => {
        clearTimeout(t0);
        if (this.ws === ws) clearInterval(this.hb);
        this.closeCode = ev.code;
        if (first) { reject(new Error(`${this.name}: closed before state`)); return; }
        // unplanned drop (e.g. wrangler dev reloading after a file change): come back like net.js does
        if (this.ws === ws && !this.closed && !this.dropping) this.autoReconnect();
      });
    });
  }

  async autoReconnect() {
    stats.autoReconnects++;
    for (let attempt = 1; attempt <= 30 && !this.closed; attempt++) {
      await sleep(Math.min(3000, 150 * attempt) + rand() * 100);
      try { await this.connect(); return; } catch { /* retry */ }
    }
    if (!this.closed) fail(`${this.name}: could not reconnect`);
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  serverNow() { return Date.now() + this.offset; }

  onMessage(msg) {
    if (msg.type === 'pong') {
      const rtt = Date.now() - msg.t;
      stats.pingRtts.push(rtt);
      this.offset = msg.serverNow + rtt / 2 - Date.now();
      return;
    }
    if (msg.type === 'error') {
      if (this.i !== 99) stats.errors.push(`${this.name}: ${msg.code} ${msg.message}`);   // 99 = the hijack probe
      return;
    }
    if (msg.type !== 'state') return;
    this.state = msg;
    if (msg.you && msg.you.pid) {
      if (this.pid && this.pid !== msg.you.pid) fail(`${this.name}: public id changed ${this.pid} → ${msg.you.pid}`);
      this.pid = msg.you.pid;
    }
    if (this.role !== 'player' || !msg.you) {
      if (msg.phase === 'final' && this.onFinal) this.onFinal(msg);
      return;
    }
    const s = msg;
    if (this.pending && s.you.answered && s.q && s.q.index === this.pending.q) {
      stats.latencies.push(Date.now() - this.pending.sentAt);
      this.pending = null;
    }
    if (s.phase === 'question' && s.q.index !== this.answeredQ && !this.scheduled) {
      if (s.q.index === this.dropAt && !this.dropping) {
        this.dropAt = -1;
        this.drop(s);
        return;
      }
      if (s.you.answered) { this.answeredQ = s.q.index; return; }
      const forcedLate = this.i === 1 && s.q.index === 1;   // at least one overtime answer every game
      if (!forcedLate && rand() < SILENT_P) { this.answeredQ = s.q.index; return; }   // sometimes nobody's home
      const duration = s.q.endsAt - s.q.startsAt;
      const remaining = Math.max(0, s.q.endsAt - s.serverNow);
      const late = forcedLate || rand() < OVERTIME_P;
      // on time: well before q.endsAt · overtime: clearly after it (the clock no longer ends a question)
      const delay = late ? remaining + duration * between(0.06, 0.25) : remaining * between(0.15, 0.85);
      this.intent.set(s.q.index, late ? 'late' : 'ontime');
      const qi = s.q.index;
      const text = s.q.text;
      this.scheduled = setTimeout(() => {
        this.scheduled = null;
        if (!this.state || this.state.phase !== 'question' || this.state.q.index !== qi) return;
        const qa = QA.get(text);
        const right = qa && rand() < this.skill;
        let answer;
        if (right) answer = qa.alt.length && rand() < 0.3 ? qa.alt[Math.floor(rand() * qa.alt.length)] : qa.a;
        else answer = 'غلط' + 'بتثجحخ'[Math.floor(rand() * 6)];
        this.answeredQ = qi;
        this.sentFor.add(qi);
        this.pending = { q: qi, sentAt: Date.now() };
        this.send({ type: 'answer', text: answer, at: this.serverNow() });
      }, delay);
    }
    if ((s.phase === 'leaderboard' || s.phase === 'countdown') && s.q) {
      const key = `${s.phase}:${s.q.index}`;
      if (key !== this.cardPhaseKey) {
        this.cardPhaseKey = key;
        const forQ = s.phase === 'leaderboard' ? s.q.index + 1 : s.q.index;
        // §12.9: one of each card per game; played only from the leaderboard
        // (a card sent in a short countdown could arrive after the question started)
        const c = s.you.cards || {};
        if (['short', 'shield', 'boost'].some((k) => typeof c[k] !== 'number')) fail(`${this.name}: you.cards ${JSON.stringify(c)}`);
        if (s.phase === 'leaderboard' && c.boost > 0 && !s.you.boostActive && rand() < 0.4) {
          this.send({ type: 'use_card', card: 'boost' });
          this.boostFor.add(forQ);
          stats.cardsUsed.push({ pid: this.pid, card: 'boost', forQ });
        }
        if (s.phase === 'leaderboard' && c.shield > 0 && !s.you.shieldActive && rand() < 0.3) {
          this.send({ type: 'use_card', card: 'shield' });
          stats.cardsUsed.push({ pid: this.pid, card: 'shield', forQ });
        }
        if (s.phase === 'leaderboard' && (c.short > 0 || s.you.bonusAttacks > 0) && !s.you.attacking && rand() < 0.5) {
          // pick a connected player who was not attacked on the previous question (the server may still
          // refuse: somebody else got there first — that is a normal bad_request)
          const pool = s.players.filter((p) => p.pid !== this.pid && p.connected && !p.safe);
          const t = pool[Math.floor(rand() * pool.length)];
          if (t) {
            this.send({ type: 'use_card', card: 'short', target: t.pid });
            stats.cardsUsed.push({ pid: this.pid, card: 'short', forQ, target: t.pid, bonus: s.you.bonusAttacks > 0 });
          }
        }
      }
    }
    if (s.phase === 'final' && this.onFinal) this.onFinal(s);
  }

  /** Drop the connection mid-question, come back with the same pid, verify the seat. */
  async drop(s) {
    this.dropping = true;
    const me = s.players.find((p) => p.pid === this.pid);
    const before = { score: me.score, cards: { ...s.you.cards }, seats: s.players.length, q: s.q.index };
    await sleep(between(80, 200));
    try { this.ws.close(); } catch {}
    await sleep(between(250, 450));
    const t = Date.now();
    const snap = await this.connect();
    const mine = snap.players.find((p) => p.pid === this.pid);
    stats.reconnect = {
      bot: this.name, q: before.q, ms: Date.now() - t, phaseAfter: snap.phase,
      sameScore: !!mine && mine.score === before.score,
      sameCards: JSON.stringify(snap.you && snap.you.cards) === JSON.stringify(before.cards),
      seats: snap.players.length,
    };
    if (!mine) fail('reconnect: seat lost');
    else if (mine.score !== before.score) fail(`reconnect: score changed ${before.score} → ${mine.score}`);
    if (snap.players.length !== before.seats) fail(`reconnect: seat count ${before.seats} → ${snap.players.length}`);
    if (!mine || !mine.connected) fail('reconnect: not shown as connected');
    this.dropping = false;   // connect() already fed the fresh snapshot to onMessage → it answers if still open
    stats.reconnect.answeredAfter = () => this.sentFor.has(before.q);
  }

  close() { this.closed = true; clearInterval(this.hb); try { this.ws.close(); } catch {} }
}

// ───────────── main ─────────────
async function main() {
  const started = Date.now();
  log(`server ${BASE} · ${N} bots · speed ×${SPEED} · length ${LENGTH} · ${CATS} categories · seed ${seed}`);
  if (N < 1 || N > 16) throw new Error('bots must be 1..16');
  if (![5, 10, 20, 30].includes(LENGTH)) throw new Error('--length must be 5, 10, 20 or 30');
  if (!(CATS >= 1 && CATS <= 6)) throw new Error('--cats must be 1..6');

  const cats = await (await fetch(`${BASE}/api/categories`)).json();
  if (!Array.isArray(cats)) throw new Error('/api/categories did not return an array');
  const usable = cats.filter((c) => c.count > 0);
  if (usable.length < CATS) throw new Error(`need ${CATS} categories with questions, server has ${usable.length}`);
  const chosen = usable.map((c) => [rand(), c]).sort((a, b) => a[0] - b[0]).slice(0, CATS).map(([, c]) => c);
  for (const c of cats) if ('questions' in c || 'a' in c) fail('/api/categories exposes questions');

  const created = await fetch(`${BASE}/api/rooms?speed=${SPEED}`, { method: 'POST' });
  const room = await created.json();
  if (!room.code) throw new Error('POST /api/rooms returned no code');
  if (SPEED > 1 && room.speed !== SPEED) {
    if (!ALLOW_SLOW) {
      console.error(`[sim] the server ignored ?speed=${SPEED} (got ${JSON.stringify(room)}).\n` +
        '[sim] start it with `npm run dev:sim` (wrangler dev --var ALLOW_TEST_SPEED:1), or pass --slow to play at full length.');
      process.exit(2);
    }
    log('server is running at full speed (--slow)');
  }
  const info = await (await fetch(`${BASE}/api/rooms/${room.code}`)).json();
  if (!info.exists || info.phase !== 'lobby') fail(`GET /api/rooms/${room.code} → ${JSON.stringify(info)}`);
  const missing = await fetch(`${BASE}/api/rooms/ZZZZ`);
  if (missing.status !== 404) fail('GET of an unknown room should be 404');
  log(`room ${room.code}; categories: ${chosen.map((c) => `${c.id}(${c.count})`).join(', ')}`);

  // bots
  const display = new Bot(0, { role: 'display' });
  const bots = Array.from({ length: N }, (_, i) => new Bot(i + 1));
  for (const b of [display, ...bots]) b.code = room.code;
  await display.connect();
  for (const b of bots) { await b.connect(); await sleep(15); }
  const host = bots[0];
  const dropper = bots[Math.min(2, N - 1)];
  const totalQ = Math.min(LENGTH, chosen.reduce((n, c) => n + c.count, 0));
  if (N >= 2) dropper.dropAt = Math.min(3, totalQ - 2);   // mid-game question (solo: the host would drop itself)

  // wait until the host sees everyone
  for (let i = 0; i < 100; i++) {
    const s = host.state;
    if (s && s.players.length === N && s.players.every((p) => p.connected)) break;
    await sleep(50);
  }
  if (!host.state.you.isHost) fail('first bot is not host');
  if (host.state.players.length !== N) throw new Error(`host sees ${host.state.players.length} players, expected ${N}`);

  // malformed frames must not hurt the room
  host.send({ type: 'answer', text: 'x' });                // wrong phase
  const probe = bots[1] || host;
  if (bots[1]) bots[1].send({ type: 'start' });             // not host
  probe.ws.send('this is not json');
  probe.ws.send(JSON.stringify({ type: 'set_options', perCategory: 99 }));
  probe.ws.send(JSON.stringify({ type: 'set_options', length: 7 }));

  const finals = new Map();
  const done = new Promise((resolve) => {
    let left = N + 1;
    for (const b of [display, ...bots]) {
      b.onFinal = (s) => { if (!finals.has(b)) { finals.set(b, s); if (--left === 0) resolve(); } };
    }
  });

  host.send({ type: 'set_categories', ids: chosen.map((c) => c.id) });
  host.send({ type: 'set_options', length: LENGTH, time: TIME });
  await sleep(100);
  host.send({ type: 'start' });

  // The host ends a question nobody else will finish: once SKIP_AFTER × duration past q.endsAt
  // while a connected player still has not answered (re-sent every 2 s in case a socket dropped).
  const skips = new Map();   // q index → last time a skip was sent
  const skipTicker = setInterval(() => {
    const s = host.state;
    if (!s || s.phase !== 'question' || !s.q) return;
    const duration = s.q.endsAt - s.q.startsAt;
    if (host.serverNow() < s.q.endsAt + duration * SKIP_AFTER) return;
    if (!s.players.some((p) => p.connected && !p.answered)) return;
    if (Date.now() - (skips.get(s.q.index) || 0) < 2000) return;
    skips.set(s.q.index, Date.now());
    host.send({ type: 'skip' });
  }, 50);

  // worst case per question: countdown + a hard (60 s) question until the skip + reveal + long leaderboard
  const perQ = (6000 + TIME * 1000 * (1 + SKIP_AFTER) + 5000 + 8000) / Math.max(1, room.speed || 1);
  const budget = totalQ * perQ * 1.5 + 30000;
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error(`game did not finish within ${Math.round(budget / 1000)} s`)), budget));
  try {
    await Promise.race([done, timer]);
  } catch (e) {
    const s = display.state;
    console.error('[sim] last display state:', s && JSON.stringify({ phase: s.phase, q: s.q, phaseEndsAt: s.phaseEndsAt, serverNow: s.serverNow, players: s.players.map((p) => [p.name, p.connected, p.answered]) }));
    console.error('[sim] server errors:', stats.errors.slice(0, 10));
    throw e;
  } finally {
    clearInterval(skipTicker);
  }
  await sleep(200);

  // ───────────── verification ─────────────
  // 1) identical standings everywhere
  const standing = (s) => JSON.stringify(s.players.map((p) => [p.pid, p.score, p.rank]));
  const ref = standing(finals.get(display));
  for (const [b, s] of finals) if (standing(s) !== ref) fail(`${b.name}: final standings differ`);
  const finalSnap = finals.get(display);
  if (finalSnap.players.length !== N) fail(`final has ${finalSnap.players.length} players`);

  // 2) reveal data per question (from the display's log)
  const reveals = new Map();
  for (const { msg } of display.log) {
    if (msg.type === 'state' && msg.phase === 'reveal' && msg.reveal && !reveals.has(msg.q.index)) reveals.set(msg.q.index, msg);
  }
  const earliestReveal = new Map();   // q → the reveal frame with the smallest serverNow, any client
  for (const b of [display, ...bots]) {
    for (const { msg } of b.log) {
      if (msg.type !== 'state' || msg.phase !== 'reveal' || !msg.reveal) continue;
      const cur = earliestReveal.get(msg.q.index);
      if (!cur || msg.serverNow < cur.serverNow) earliestReveal.set(msg.q.index, msg);
    }
  }
  if (reveals.size !== totalQ) fail(`saw ${reveals.size} reveals, expected ${totalQ}`);
  const boostFor = new Map();   // q → Set(pid)
  for (const b of bots) for (const q of b.boostFor) { if (!boostFor.has(q)) boostFor.set(q, new Set()); boostFor.get(q).add(b.pid); }
  const score = new Map(), streak = new Map();
  for (const p of finalSnap.players) { score.set(p.pid, 0); streak.set(p.pid, 0); }
  let correctCount = 0, answerCount = 0, lateCount = 0, lastApplied = 0, skipped = 0, prevStage = 0;
  const speedOf = Math.max(1, room.speed || 1);
  const scaled = (ms) => Math.max(100, Math.round(ms / speedOf));
  const botByPid = new Map(bots.map((b) => [b.pid, b]));
  for (let k = 0; k < totalQ; k++) {
    const s = reveals.get(k);
    if (!s) continue;
    const duration = s.q.endsAt - s.q.startsAt;
    const qa = QA.get(s.q.text);
    if (qa && qa.a !== s.reveal.answer) fail(`q${k}: revealed answer differs from disk`);
    // §12.10 F: known mode, first 2 easy and ×1; every question lasts the chosen time (default 40 s, §12.9)
    const stage = MODES.indexOf(s.round.keyboardMode);
    if (stage < 0) fail(`q${k}: unknown keyboard mode ${s.round.keyboardMode}`);
    if (k < EASY_START && (s.round.keyboardMode !== 'normal' || s.round.multiplier !== 1)) fail(`q${k}: should be an easy ×1 question`);
    prevStage = Math.max(prevStage, stage);
    if (s.round.index !== stage) fail(`q${k}: round.index ${s.round.index} for stage ${s.round.keyboardMode}`);
    if (duration !== scaled(TIME * 1000)) fail(`q${k}: duration ${duration} ms (time option ${TIME} s)`);
    if ('inRound' in s.q || 'perRound' in s.q) fail(`q${k}: q.inRound/perRound still sent`);
    if (!chosen.some((c) => c.id === s.round.categoryId)) fail(`q${k}: category ${s.round.categoryId} was not chosen`);
    // How did the question end? Every connected player answered → last-submitter rule.
    // Without a host skip that is the only way it can end. After a skip was sent, look at the
    // earliest reveal frame any client got (the transition broadcast; a client reconnecting
    // after a dev-server reload may only see a later one with more seats connected).
    const answered = s.reveal.results.filter((r) => r.text !== null);
    let byAll = true;
    if (skips.has(k)) {
      const first = earliestReveal.get(k) || s;
      const connected = first.players.filter((p) => p.connected).map((p) => p.pid);
      byAll = connected.length > 0 && connected.every((pid) => answered.some((r) => r.pid === pid));
    }
    if (!byAll) skipped++;
    const lastR = byAll && answered.length >= 2 ? answered[answered.length - 1] : null;
    const lastPid = lastR && lastR.timeMs > duration ? lastR.pid : null;
    let firstTaken = false, fastest = null;
    for (const r of s.reveal.results) {
      if (r.text !== null) answerCount++;
      const before = streak.get(r.pid) ?? 0;
      const late = r.timeMs !== null && r.timeMs > duration;
      if (!!r.late !== late) fail(`q${k} ${r.pid}: late flag ${r.late}, timeMs ${r.timeMs} of ${duration}`);
      if (late) lateCount++;
      const intent = botByPid.get(r.pid) && botByPid.get(r.pid).intent.get(k);
      if (r.text !== null && intent && (intent === 'late') !== late) fail(`q${k} ${r.pid}: meant ${intent}, server late=${late}`);
      if (!!r.last !== (r.pid === lastPid)) fail(`q${k} ${r.pid}: last flag ${r.last}, expected ${r.pid === lastPid}`);
      if (r.last) lastApplied++;
      if (r.correct) {
        correctCount++;
        const boost = !!(boostFor.get(k) && boostFor.get(k).has(r.pid));
        if (boost !== !!r.boosted) fail(`q${k} ${r.pid}: boost mismatch (sim ${boost}, server ${r.boosted})`);
        let pts = expectedPoints({ t: r.timeMs, duration, first: !firstTaken, streakBefore: before, multiplier: s.round.multiplier, boost });
        firstTaken = true;
        if (r.pid === lastPid) pts = lastPoints(pts, true, answered.length);
        else if (!fastest) fastest = r.pid;
        if (pts !== r.points) fail(`q${k} ${r.pid}: points ${r.points}, expected ${pts}`);
        score.set(r.pid, (score.get(r.pid) ?? 0) + pts);
        streak.set(r.pid, before + 1);
        const same = (x) => normalizeAnswer(x) === normalizeAnswer(r.text) || looseAnswer(x) === looseAnswer(r.text);   // contract §7
        if (qa && !same(qa.a) && !qa.alt.some(same)) {
          fail(`q${k}: "${r.text}" judged correct but does not match`);
        }
      } else {
        if (r.points !== 0) fail(`q${k} ${r.pid}: wrong answer scored ${r.points}`);
        if (qa && r.text && normalizeAnswer(r.text) === normalizeAnswer(qa.a)) fail(`q${k}: "${r.text}" judged wrong`);
        streak.set(r.pid, 0);
      }
    }
    if (s.reveal.fastestPid !== fastest) fail(`q${k}: fastestPid ${s.reveal.fastestPid}, expected ${fastest}`);
  }
  if (lateCount === 0) fail('no overtime answer was accepted');
  for (const p of finalSnap.players) {
    if (score.get(p.pid) !== p.score) fail(`${p.pid}: final score ${p.score}, recomputed ${score.get(p.pid)}`);
  }
  const sorted = finalSnap.players.slice().sort((a, b) => b.score - a.score);
  if (sorted.some((p, i) => p.score !== finalSnap.players[i].score)) fail('final players not in score order');
  if (finalSnap.players.some((p, i) => p.rank !== i + 1)) fail('ranks are not 1..N');

  // 3) no answer before its reveal, in any frame of any client
  const answersByQ = new Map();
  for (const [k, s] of reveals) {
    const qa = QA.get(s.q.text) || { a: s.reveal.answer, alt: [] };
    answersByQ.set(k, [s.reveal.answer, qa.a, ...qa.alt].map(normalizeAnswer).filter((x) => x.length >= 2));
  }
  let leakChecks = 0;
  for (const b of [display, ...bots]) {
    let revealedUpTo = -1;
    for (const { msg } of b.log) {
      if (msg.type === 'state' && (msg.phase === 'reveal' || msg.phase === 'leaderboard') && msg.q) {
        revealedUpTo = Math.max(revealedUpTo, msg.q.index);
      }
      const inRevealPhase = msg.type === 'state' && (msg.phase === 'reveal' || msg.phase === 'leaderboard');
      if (!inRevealPhase) {
        const keys = keysIn(msg);
        for (const k of ['reveal', 'answer', 'a', 'alt', 'results']) if (keys.has(k)) fail(`${b.name}: key "${k}" in a ${msg.type}/${msg.phase || msg.kind} frame`);
      }
      if (msg.type === 'state' && msg.phase === 'question' && msg.players) {
        for (const p of msg.players) {
          if (p.answered !== (typeof p.answerMs === 'number')) fail(`${b.name}: answerMs ${p.answerMs} with answered=${p.answered}`);
          if ('correct' in p || 'text' in p || 'points' in p) fail(`${b.name}: player result fields during the question`);
        }
      }
      if (msg.type === 'state' && msg.phase === 'countdown' && msg.players && msg.players.some((p) => p.answerMs !== null)) {
        fail(`${b.name}: answerMs not reset in countdown`);
      }
      if (msg.type === 'event' && msg.kind === 'answered' && msg.pid !== b.pid && ('correct' in msg || 'rank' in msg)) {
        fail(`${b.name}: learned another player's correctness before reveal`);
      }
      const values = stringsIn(msg).map(normalizeAnswer);
      for (const [k, answers] of answersByQ) {
        if (k <= revealedUpTo) continue;
        for (const v of values) {
          leakChecks++;
          if (answers.includes(v)) fail(`${b.name}: answer of q${k} appeared before its reveal (${msg.type}/${msg.phase || msg.kind})`);
        }
      }
    }
  }

  // 3b) no client's secret ever appears in any frame of any client
  const secrets = [display, ...bots].map((b) => b.secret);
  for (const b of [display, ...bots]) {
    for (const { raw } of b.log) {
      for (const sec of secrets) if (raw.includes(sec)) { fail(`${b.name}: frame contains the secret of another client (${sec.slice(0, 6)}…)`); break; }
    }
  }
  for (const p of finalSnap.players) if (secrets.includes(p.pid)) fail(`public id equals a secret: ${p.pid}`);

  // 4) the reconnect happened and the drop was visible to others
  if (N >= 2) {
    if (!stats.reconnect) fail('the reconnect scenario did not run');
    const sawDisconnected = host.log.some(({ msg }) => msg.type === 'state' && msg.players && msg.players.some((p) => p.pid === dropper.pid && !p.connected));
    if (!sawDisconnected) fail('host never saw the dropped bot as disconnected');
  }

  // 5) cards
  const cardEvents = display.log.filter(({ msg }) => msg.type === 'event' && msg.kind === 'card');
  // §12.9: no hand-outs any more; every attack that landed or was blocked shows up as a `hit` at question start
  if (cardEvents.some(({ msg }) => msg.awarded)) fail('a card was handed out (no hand-outs since §12.9)');
  if (display.log.some(({ msg }) => msg.type === 'state' && msg.awards)) fail('state still carries `awards`');
  const hits = cardEvents.filter(({ msg }) => msg.card === 'short' && msg.hit);
  for (const { msg } of hits) if (msg.from === msg.to) fail('a player attacked himself');
  const attacksSent = stats.cardsUsed.filter((c) => c.card === 'short').length;
  if (attacksSent && !hits.length) fail(`${attacksSent} attack(s) sent but no attack ever reached a question`);
  if (VERBOSE || hits.length) log(`cards: ${attacksSent} attack(s) sent, ${hits.length} hit(s) (${hits.filter(({ msg }) => msg.blocked).length} blocked by «دفاع», ${hits.filter(({ msg }) => msg.bonus).length} last-place bonus)`);

  // 6) seat hijack: a fresh socket joins with the host's PUBLIC id as its pid
  const thief = new Bot(99);
  thief.code = room.code;
  thief.secret = host.pid;
  thief.name = 'هاكر';
  let hijack = 'not tried';
  try {
    const snap = await thief.connect().catch(() => null);
    await sleep(400);
    const hostSeat = host.state.players.find((p) => p.pid === host.pid);
    const tookSeat = !!(snap && snap.you && snap.you.pid === host.pid);
    if (tookSeat) fail('hijack: joining with the host\'s public id took the host seat');
    if (host.ws.readyState !== WebSocket.OPEN) fail(`hijack: the host socket was closed (${host.closeCode})`);
    if (!hostSeat || hostSeat.name !== host.name) fail('hijack: host seat renamed or gone');
    hijack = tookSeat ? 'SEAT TAKEN' : `refused (${snap && snap.you ? 'got its own seat ' + snap.you.pid : thief.closeCode ? 'closed ' + thief.closeCode : 'no seat'}), host socket open ${host.ws.readyState === WebSocket.OPEN}`;
  } finally {
    thief.close();
  }

  // ───────────── report ─────────────
  const pct = (arr, p) => {
    if (!arr.length) return NaN;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  };
  const unexpectedErrors = stats.errors.filter((e) => !/bad_request|not_host/.test(e));
  if (unexpectedErrors.length) fail(`unexpected server errors: ${unexpectedErrors.slice(0, 3).join(' | ')}`);
  const r = stats.reconnect;
  console.log('');
  console.log('──────── لخبطة simulation report ────────');
  console.log(`room ${room.code} · ${N} bots + 1 display · ${totalQ} questions · ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(`answers ${answerCount} (${correctCount} correct, ${lateCount} overtime) · last-submitter rule applied ${lastApplied}× · ${skipped} question(s) ended by host skip`);
  console.log(`frames received ${stats.frames} (${(stats.bytes / 1024).toFixed(0)} KiB)`);
  console.log(`answer→state round trip: p50 ${pct(stats.latencies, 50)} ms · p95 ${pct(stats.latencies, 95)} ms · max ${Math.max(...stats.latencies)} ms (n=${stats.latencies.length})`);
  console.log(`ping RTT: p50 ${pct(stats.pingRtts, 50)} ms · p95 ${pct(stats.pingRtts, 95)} ms`);
  if (stats.autoReconnects) console.log(`unplanned reconnects (server reloads/drops): ${stats.autoReconnects}`);
  console.log(`cards: ${stats.cardsUsed.length} played (${stats.cardsUsed.filter((c) => c.card === 'short').length} «هجوم», ${stats.cardsUsed.filter((c) => c.card === 'shield').length} «دفاع», ${stats.cardsUsed.filter((c) => c.card === 'boost').length} «مضاعفة») · ${hits.length} attack(s) reached a question, ${hits.filter(({ msg }) => msg.blocked).length} blocked`);
  if (r) console.log(`reconnect: ${r.bot} dropped in q${r.q}, back in ${r.ms} ms (phase ${r.phaseAfter}), same score ${r.sameScore}, same cards ${r.sameCards}, answered after ${r.answeredAfter()}`);
  console.log(`hijack with the host's public id: ${hijack}`);
  console.log(`leak checks: ${leakChecks} value comparisons, ${[display, ...bots].reduce((n, b) => n + b.log.length, 0)} frames scanned`);
  console.log('podium: ' + finalSnap.players.slice(0, 3).map((p) => `${p.rank}. ${p.name} ${p.score}`).join(' · '));
  console.log('titles: ' + (finalSnap.final.titles.map((t) => `${t.name}→${finalSnap.players.find((p) => p.pid === t.pid)?.name}`).join(' · ') || '—'));
  if (failures.length) {
    console.log('\nFAILURES:');
    for (const f of failures) console.log('  ✗ ' + f);
    console.log('\nFAIL');
  } else {
    console.log('\nPASS');
  }
  if (VERBOSE && stats.errors.length) console.log('server errors (expected ones included):', stats.errors);
  for (const b of [display, ...bots]) b.close();
  return failures.length ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('[sim] FAIL:', err && err.message || err);
  process.exit(1);
});
