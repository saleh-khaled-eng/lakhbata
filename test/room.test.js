// GameRoom (src/room.js) driven through a fake Durable Object context and a fake clock:
// alarms/idle cleanup, seat secrets, rate limiting, stale `connected`, heartbeats, close codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// `cloudflare:workers` only exists inside workerd: give Node a stand-in DurableObject base class.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true };
  return next(spec, ctx);
}`));
const {
  GameRoom, IDLE_TTL_MS, IDLE_MIN_MS, HEARTBEAT_TIMEOUT_MS, LOBBY_SWEEP_MS, RATE_BURST, HEARTBEAT_REQUEST, MAX_SOCKETS,
} = await import('../src/room.js');
const { TIMING } = await import('../public/shared/protocol.js');

const realNow = Date.now;
const clock = { now: 1_800_000_000_000 };
Date.now = () => clock.now;
test.after(() => { Date.now = realNow; });

class FakeSocket {
  constructor() { this.sent = []; this.closedWith = null; this.att = null; this.hb = 0; this.alive = true; this.gone = false; }
  send(d) { if (this.gone) throw new Error('gone'); this.sent.push(d); }
  close(code, reason) { if (!this.closedWith) this.closedWith = { code, reason }; this.alive = false; }
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return this.att; }
  frames() { return this.sent.map((d) => JSON.parse(d)); }
  lastState() { return this.frames().filter((f) => f.type === 'state').at(-1); }
  errors() { return this.frames().filter((f) => f.type === 'error'); }
}

/** A fresh room plus its fake context. */
async function setup() {
  const kv = new Map();
  const io = { writes: 0, setAlarms: 0, alarmAt: null };
  const sockets = [];
  let ready = null;
  const ctx = {
    storage: {
      get: async (k) => structuredClone(kv.get(k)),
      put: async (o, v) => {
        if (typeof o === 'string') { kv.set(o, structuredClone(v)); io.writes++; return; }
        for (const [k, val] of Object.entries(o)) { kv.set(k, structuredClone(val)); io.writes++; }
      },
      getAlarm: async () => io.alarmAt,
      setAlarm: async (t) => { io.alarmAt = t; io.setAlarms++; io.writes++; },
      deleteAlarm: async () => { io.alarmAt = null; },
      deleteAll: async () => { kv.clear(); },
    },
    getWebSockets: () => sockets.filter((s) => !s.gone),
    acceptWebSocket: (ws) => sockets.push(ws),
    blockConcurrencyWhile: (f) => { ready = f(); return ready; },
    getWebSocketAutoResponseTimestamp: (ws) => (ws.hb ? new Date(ws.hb) : null),
  };
  const env = { ctx, kv, io, sockets };
  env.boot = async () => { const room = new GameRoom(ctx, {}); await ready; env.room = room; return room; };
  await env.boot();
  await env.room.init({ code: 'TEST' });
  /** Runtime heartbeats: every socket still "alive" was heard from at time t. */
  env.beat = (t = clock.now) => { for (const s of sockets) if (s.alive && !s.gone) s.hb = t; };
  /** Advance the clock to `t`, firing alarms on the way (alive sockets keep heart-beating). */
  env.runUntil = async (t) => {
    let runs = 0;
    while (env.room.state && io.alarmAt !== null && io.alarmAt <= t && runs < 100_000) {
      clock.now = Math.max(clock.now, io.alarmAt);
      env.beat();
      await env.room.alarm();
      runs++;
    }
    clock.now = Math.max(clock.now, t);
    env.beat();
    return runs;
  };
  env.connect = async (secret, name = 'لاعب', role = 'player') => {
    const ws = new FakeSocket();
    ws.hb = clock.now;
    env.room.accept(ws, clock.now);
    await env.room.webSocketMessage(ws, JSON.stringify({ type: 'join', role, pid: secret, name, avatar: 1 }));
    return ws;
  };
  env.send = (ws, obj) => env.room.webSocketMessage(ws, typeof obj === 'string' ? obj : JSON.stringify(obj));
  /** Fire alarms until the room is in `phase` (a countdown now has two: the card lock, then the question). */
  env.toPhase = async (phase) => {
    for (let i = 0; i < 20 && env.room.state.phase !== phase; i++) await env.runUntil(env.io.alarmAt);
    return env.room.state.phase;
  };
  return env;
}

const SIX = ['capitals', 'animals', 'opposites', 'kids', 'jobs', 'body'];

// ───────────────────────── 1. alarms / idle ─────────────────────────

test('idle: 24 h with an open display never produces a tight alarm loop', async () => {
  const env = await setup();
  const ws = await env.connect('d_display1', '', 'display');
  let minGap = Infinity, runs = 0;
  const end = clock.now + 24 * 3600_000;
  while (clock.now < end) {
    const at = env.io.alarmAt;
    assert.ok(at !== null, 'an alarm is always armed while the room exists');
    const before = clock.now;
    clock.now = Math.min(at, end);
    env.beat();
    if (clock.now >= at) {
      await env.room.alarm();
      runs++;
      minGap = Math.min(minGap, env.io.alarmAt - clock.now);
    }
    if (clock.now - before === 0 && clock.now < end) break;
    if (clock.now % 4 === 0) await env.send(ws, { type: 'ping', t: 1 });
  }
  assert.ok(runs <= 6, `only ${runs} alarm runs in 24 h`);
  assert.ok(minGap >= IDLE_MIN_MS, `next alarm never sooner than 60 s (was ${minGap} ms)`);
  assert.equal(ws.closedWith, null, 'a heart-beating display is kept');
  assert.ok(env.room.state, 'room kept while a socket is open');
});

test('idle: the reviewer scenario (display open 6 h, pings only) cannot loop', async () => {
  const env = await setup();
  const ws = await env.connect('d_abcdef', '', 'display');
  ws.alive = false;   // no runtime heartbeats at all, only rare real pings
  let runs = 0;
  for (let i = 0; i < 5 && env.room.state; i++) {
    runs += await env.runUntil(clock.now + 3600_000 * 1.25);
    if (!ws.closedWith) await env.send(ws, { type: 'ping', t: 1 });
  }
  // was: 101 alarm runs and 101 storage writes per simulated second from here on
  const writesBefore = env.io.writes;
  const burst = await env.runUntil(clock.now + 1000);
  assert.ok(burst <= 1, `${burst} alarm runs in one second`);
  assert.ok(env.io.writes - writesBefore <= 3);
  // run on: the silent socket is swept, then the room is forgotten 6 h later
  runs += await env.runUntil(clock.now + 2 * IDLE_TTL_MS);
  assert.ok(runs <= 6, `${runs} alarm runs in total`);
  assert.equal(ws.closedWith && ws.closedWith.code, 4001, 'silent socket closed by the heartbeat sweep');
  assert.equal(env.room.state, null, 'room deleted');
  assert.equal(env.kv.size, 0);
});

test('idle: room with nobody connected is deleted after 6 h, not before', async () => {
  const env = await setup();
  const ws = await env.connect('p_aaaa1', 'سارة');
  await env.room.webSocketClose(ws, 1000, '');
  ws.gone = true;
  const left = clock.now;
  await env.runUntil(left + IDLE_TTL_MS - 1000);
  assert.ok(env.room.state, 'still there just before 6 h');
  await env.runUntil(left + IDLE_TTL_MS + IDLE_MIN_MS + 1000);
  assert.equal(env.room.state, null);
});

test('lobby with a phone open: one sweep alarm per 30 s, pings and rejected frames write nothing', async () => {
  const env = await setup();
  const a = await env.connect('p_aaaa1', 'سارة');
  const start = clock.now;
  const runs = await env.runUntil(start + 10 * 60_000);
  assert.ok(runs >= 10 && runs <= 10 * 60_000 / LOBBY_SWEEP_MS + 2, `${runs} sweeps in 10 min`);
  const w = env.io.writes, s = env.io.setAlarms;
  for (let i = 0; i < 20; i++) await env.send(a, { type: 'ping', t: i });
  await env.send(a, 'not json');
  await env.send(a, { type: 'answer', text: 'x' });     // wrong phase
  await env.send(a, { type: 'set_options', perCategory: 99 });
  assert.equal(env.io.writes - w, 0, 'no storage writes');
  assert.equal(env.io.setAlarms - s, 0, 'alarm not rewritten');
});

test('alarm handler failure backs off instead of looping', async () => {
  const env = await setup();
  await env.connect('p_aaaa1', 'سارة');
  const saved = env.room.state.players;
  env.room.state.players = null;   // make the engine throw
  const orig = console.error; console.error = () => {};
  try {
    clock.now = env.io.alarmAt;
    await env.room.alarm();
  } finally { console.error = orig; env.room.state.players = saved; }
  assert.equal(env.io.alarmAt - clock.now, 5000);
});

// ───────────────────────── 2. seat secrets ─────────────────────────

test('the join secret is never sent to anyone and cannot be derived from public ids', async () => {
  const env = await setup();
  const A = await env.connect('p_secretAAA1', 'سارة');
  const B = await env.connect('p_secretBBB2', 'كريم');
  const D = await env.connect('d_secretDDD3', '', 'display');
  const host = A.lastState();
  const aPub = host.you.pid;
  const bPub = B.lastState().you.pid;
  assert.notEqual(aPub, 'p_secretAAA1');
  assert.deepEqual(host.players.map((p) => p.pid), [aPub, bPub]);
  // the thief joins with A's PUBLIC id (all it can see): it gets its own seat, A is untouched
  const X = await env.connect(aPub, 'هاكر');
  const xs = X.lastState();
  assert.ok(xs.you && xs.you.pid !== aPub, 'no takeover');
  assert.equal(A.closedWith, null, 'victim socket stays open');
  assert.equal(A.lastState().players.find((p) => p.pid === aPub).name, 'سارة');
  assert.equal(A.lastState().you.isHost, true, 'host stays host');
  // kick by public id; the kicked secret cannot come back
  await env.send(A, { type: 'kick', pid: xs.you.pid });
  assert.equal(X.closedWith.code, 4003);
  const X2 = await env.connect(aPub, 'تاني');
  assert.equal(X2.errors().at(-1).code, 'kicked');
  assert.equal(X2.closedWith.code, 4003);
  // play a few questions so results, events, awards and titles are produced
  await env.send(A, { type: 'set_categories', ids: SIX });
  await env.send(A, { type: 'set_options', length: 10 });
  await env.send(A, { type: 'start' });
  for (let i = 0; i < 400 && env.room.state.phase !== 'final'; i++) {
    if (env.room.state.phase === 'question') {
      await env.send(A, { type: 'answer', text: 'غلط', at: clock.now });
      await env.send(B, { type: 'answer', text: 'غلط', at: clock.now });
    }
    if (env.room.state.phase === 'leaderboard') {
      // §12.9: attacks name a target by public id (B is last-ranked: bonus attacks, §12.10); boosts too
      const st = A.lastState();
      const other = (me) => st.players.find((p) => p.pid !== me).pid;
      await env.send(A, { type: 'use_card', card: 'short', target: other(st.you.pid) });
      await env.send(B, { type: 'use_card', card: 'short', target: other(B.lastState().you.pid) });
      await env.send(A, { type: 'use_card', card: 'boost' });
    }
    await env.runUntil(env.io.alarmAt);
  }
  assert.equal(env.room.state.phase, 'final');
  const secrets = ['p_secretAAA1', 'p_secretBBB2', 'd_secretDDD3'];
  for (const ws of [A, B, D, X, X2]) {
    for (const raw of ws.sent) for (const sec of secrets) assert.equal(raw.includes(sec), false, `secret ${sec} leaked: ${raw.slice(0, 120)}`);
  }
  assert.ok(D.frames().some((f) => f.type === 'event' && f.kind === 'card'), 'card events were checked');
  assert.ok(D.lastState().final.titles.length > 0, 'titles were checked');
});

test('same seat opened on a second socket: the older one is closed with 4000', async () => {
  const env = await setup();
  const A1 = await env.connect('p_aaaa1', 'سارة');
  await env.connect('p_bbbb2', 'كريم');
  const A2 = await env.connect('p_aaaa1', 'سارة');
  assert.equal(A1.closedWith.code, 4000);
  assert.equal(A2.closedWith, null);
  assert.equal(A2.lastState().players.length, 2, 'same seat, no new player');
  assert.equal(A2.lastState().you.isHost, true);
  const before = A1.sent.length;
  await env.send(A2, { type: 'set_options', length: 5 });
  assert.equal(A1.sent.length, before, 'the replaced socket gets nothing more');
  const D1 = await env.connect('d_tv1', '', 'display');
  await env.connect('d_tv1', '', 'display');
  assert.equal(D1.closedWith.code, 4000);
});

// ───────────────────────── 3. rate and size limits ─────────────────────────

test('flooding a socket gets it closed; the room keeps working and storage is not hammered', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  const w = env.io.writes;
  for (let i = 0; i < 2000; i++) await env.send(B, { type: 'use_card', card: 'short' });
  assert.equal(B.closedWith.code, 1008);
  assert.ok(B.errors().length <= RATE_BURST + 1, `${B.errors().length} replies`);
  assert.ok(env.io.writes - w <= 3, `${env.io.writes - w} writes`);
  assert.equal(A.lastState().players.find((p) => p.name === 'كريم').connected, false, 'flooder released its seat');
  await env.send(A, { type: 'set_options', length: 20 });
  assert.equal(A.lastState().options.length, 20);
  // a normal client never hits the limit: 5 messages a second for a minute
  for (let i = 0; i < 300; i++) { clock.now += 200; await env.send(A, { type: 'ping', t: i }); }
  assert.equal(A.closedWith, null);
});

test('oversized and binary frames close the socket', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  await env.send(A, JSON.stringify({ type: 'answer', text: 'x'.repeat(5000) }));
  assert.equal(A.closedWith.code, 1009);
  await env.room.webSocketMessage(B, new Uint8Array([1, 2, 3]).buffer);
  assert.equal(B.closedWith.code, 1003);
});

test('the heartbeat frame is answered even if the runtime auto-response is missing', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const w = env.io.writes;
  await env.send(A, HEARTBEAT_REQUEST);
  assert.equal(A.sent.at(-1), HEARTBEAT_REQUEST);
  assert.equal(env.io.writes, w);
});

// ───────────────────────── 5. stale `connected` ─────────────────────────

test('after a restart without sockets, seats are disconnected and the host moves on', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  for (const s of env.sockets) s.gone = true;   // deploy: sockets dropped, webSocketClose never ran
  await env.boot();
  assert.deepEqual(env.room.state.players.map((p) => p.connected), [false, false]);
  const B2 = await env.connect('p_bbbb2', 'كريم');
  assert.equal(B2.lastState().players.find((p) => p.name === 'سارة').connected, false);
  await env.runUntil(clock.now + TIMING.HOST_HANDOVER_MS + 100);
  assert.equal(B2.lastState().you.isHost, true, 'host handed over to the player who is really there');
  void A; void B;
});

test('heartbeat: a phone that vanished without a close frame is dropped; the host moves on', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  A.alive = false;   // phone lost its network: no frames, no heartbeats, no close
  const lost = clock.now;
  await env.runUntil(lost + HEARTBEAT_TIMEOUT_MS + LOBBY_SWEEP_MS + 1000);
  assert.equal(A.closedWith.code, 4001);
  assert.equal(B.lastState().players.find((p) => p.name === 'سارة').connected, false);
  await env.runUntil(clock.now + TIMING.HOST_HANDOVER_MS + 1000);
  assert.equal(B.lastState().you.isHost, true);
  // the phone comes back with the same secret: same seat
  const A2 = await env.connect('p_aaaa1', 'سارة');
  assert.equal(A2.lastState().players.length, 2);
  assert.equal(A2.lastState().players.find((p) => p.name === 'سارة').connected, true);
});

test('heartbeat: a silent phone stops blocking «everyone answered» during a question', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  const C = await env.connect('p_cccc3', 'هدى');
  await env.send(A, { type: 'set_categories', ids: SIX });
  C.alive = false;                      // C goes silent while still in the lobby
  const silentFrom = clock.now;
  await env.runUntil(silentFrom + 10_000);
  await env.send(A, { type: 'start' });
  await env.toPhase('question');       // countdown → question (C still counted connected)
  assert.equal(env.room.state.phase, 'question');
  const endsAt = env.room.state.phaseEndsAt;
  await env.send(A, { type: 'answer', text: 'غلط', at: clock.now });
  await env.send(B, { type: 'answer', text: 'غلط', at: clock.now });
  assert.equal(env.room.state.phase, 'question', 'C has not answered and is not yet known to be gone');
  await env.runUntil(silentFrom + HEARTBEAT_TIMEOUT_MS + 2000);
  assert.equal(C.closedWith.code, 4001);
  assert.equal(env.room.state.phase, 'reveal', 'question ended early once C was dropped');
  assert.ok(clock.now < endsAt, 'before the question timer ran out');
});

test('question: no alarm loop and no end at q.endsAt; host skip only afterwards', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  await env.send(A, { type: 'set_categories', ids: SIX.slice(0, 1) });
  await env.send(A, { type: 'set_options', length: 5 });
  await env.send(A, { type: 'start' });
  await env.toPhase('question');
  assert.equal(env.room.state.phase, 'question');
  const { endsAt } = env.room.state.game;
  assert.equal(A.lastState().phaseEndsAt, endsAt);
  await env.send(A, { type: 'skip' });
  assert.equal(A.errors().at(-1).code, 'bad_request', 'skip refused before q.endsAt');
  assert.equal(env.room.state.phase, 'question');
  await env.send(A, { type: 'answer', text: 'غلط', at: clock.now });
  const runs = await env.runUntil(endsAt + 120_000);
  assert.equal(env.room.state.phase, 'question', 'still waiting for B two minutes after q.endsAt');
  assert.ok(runs <= 140_000 / 5000 + 3, `only heartbeat sweeps (${runs} alarm runs)`);
  assert.ok(env.io.alarmAt - clock.now >= 1000, 'next alarm is not immediate');
  // B answers in overtime → the question ends (everyone answered) and B is late and last
  await env.send(B, { type: 'answer', text: 'غلط', at: clock.now });
  assert.equal(env.room.state.phase, 'reveal');
  const r = B.lastState().reveal.results.find((x) => x.pid === B.lastState().you.pid);
  assert.deepEqual([r.late, r.last, r.points], [true, true, 0]);
  // next question: the host skips once its time is up
  await env.toPhase('question');       // reveal → leaderboard → countdown (+ card lock) → question
  assert.equal(env.room.state.phase, 'question');
  await env.runUntil(env.room.state.game.endsAt);
  await env.send(A, { type: 'skip' });
  assert.equal(env.room.state.phase, 'reveal');
});

test('the «answered» event carries correctness only to the player who answered', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  const D = await env.connect('d_tv1', '', 'display');
  await env.send(A, { type: 'set_categories', ids: SIX.slice(0, 1) });
  await env.send(A, { type: 'set_options', length: 5 });
  await env.send(A, { type: 'start' });
  await env.toPhase('question');
  assert.equal(env.room.state.phase, 'question');
  const g = env.room.state.game;
  const answer = g.questions[g.qIndex].a;
  await env.send(A, { type: 'answer', text: answer, at: clock.now });
  const aPub = A.lastState().you.pid;
  const evs = (ws) => ws.frames().filter((f) => f.type === 'event' && f.kind === 'answered' && f.pid === aPub);
  assert.deepEqual(evs(A).map((e) => [e.correct, e.rank]), [[true, 1]], 'own result immediately');
  for (const ws of [B, D]) {
    assert.equal(evs(ws).length, 1);
    assert.deepEqual(Object.keys(evs(ws)[0]).sort(), ['kind', 'pid', 'type'], 'no correct / rank for others');
    assert.equal(ws.sent.some((raw) => raw.includes(answer)), false);
  }
  const row = D.lastState().players.find((p) => p.pid === aPub);
  assert.equal(row.answered, true);
  assert.equal(typeof row.answerMs, 'number');
});

test('a solo game runs to the end over the room', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  await env.send(A, { type: 'set_categories', ids: SIX.slice(0, 1) });
  await env.send(A, { type: 'set_options', length: 5 });
  await env.send(A, { type: 'start' });
  assert.equal(A.errors().length, 0);
  for (let i = 0; i < 50 && env.room.state.phase !== 'final'; i++) {
    if (env.room.state.phase === 'question') await env.send(A, { type: 'answer', text: 'غلط', at: clock.now });
    else await env.runUntil(env.io.alarmAt);
  }
  assert.equal(env.room.state.phase, 'final');
  assert.equal(A.lastState().players.length, 1);
});

test('a game everybody left reaches final and the room is deleted after the idle TTL', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  await env.send(A, { type: 'set_categories', ids: SIX.slice(0, 2) });
  await env.send(A, { type: 'set_options', length: 5 });
  await env.send(A, { type: 'start' });
  await env.toPhase('question');
  assert.equal(env.room.state.phase, 'question');
  for (const ws of [A, B]) { await env.room.webSocketClose(ws, 1001, ''); ws.gone = true; }
  const left = clock.now;
  await env.runUntil(left + 9 * 60_000);
  assert.equal(env.room.state.phase, 'question', 'waits while people might come back');
  const runs = await env.runUntil(left + 30 * 60_000);
  assert.equal(env.room.state.phase, 'final');
  assert.ok(runs < 100, `${runs} alarm runs`);
  await env.runUntil(clock.now + IDLE_TTL_MS + IDLE_MIN_MS + 1000);
  assert.equal(env.room.state, null, 'room deleted');
});

test('play again (§12.10 I): people still on the final screen keep the room; the host restarts it with the same code', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'كريم');
  const D = await env.connect('d_tv1', '', 'display');
  await env.send(A, { type: 'set_categories', ids: SIX.slice(0, 2) });
  await env.send(A, { type: 'set_options', length: 5 });
  await env.send(A, { type: 'start' });
  for (let i = 0; i < 200 && env.room.state.phase !== 'final'; i++) {
    if (env.room.state.phase === 'question') {
      await env.send(A, { type: 'answer', text: 'غلط', at: clock.now });
      await env.send(B, { type: 'answer', text: 'غلط', at: clock.now });
    } else await env.runUntil(env.io.alarmAt);
  }
  assert.equal(env.room.state.phase, 'final');
  // everybody stays on the final screen for longer than the idle TTL (heart-beating sockets)
  await env.runUntil(clock.now + 2 * IDLE_TTL_MS);
  assert.ok(env.room.state, 'room not deleted while people are connected');
  assert.equal(env.room.state.phase, 'final');
  assert.equal(A.closedWith, null);
  await env.send(B, { type: 'play_again' });
  assert.equal(B.errors().at(-1).code, 'not_host');
  await env.send(A, { type: 'play_again' });
  for (const ws of [A, B, D]) assert.equal(ws.lastState().phase, 'lobby', 'phones and the TV follow back to the lobby');
  assert.deepEqual(A.lastState().players.map((p) => p.score), [0, 0]);
  const C = await env.connect('p_cccc3', 'هدى');
  assert.equal(C.lastState().players.length, 3, 'a new player joins with the same code');
  await env.send(A, { type: 'start' });
  assert.equal(env.room.state.phase, 'countdown');
});

// ───────────────────────── 7. names ─────────────────────────

test('duplicate names get a digit; renames are ignored once the game has started', async () => {
  const env = await setup();
  const A = await env.connect('p_aaaa1', 'سارة');
  const B = await env.connect('p_bbbb2', 'سارة');
  const C = await env.connect('p_cccc3', 'ساره');   // same after normalization
  assert.deepEqual(C.lastState().players.map((p) => p.name), ['سارة', 'سارة 2', 'ساره 3']);
  // re-join on the same socket in the lobby: rename allowed, still de-duplicated
  await env.send(B, { type: 'join', role: 'player', pid: 'p_bbbb2', name: 'سارة', avatar: 4 });
  assert.equal(B.lastState().players.find((p) => p.pid === B.lastState().you.pid).name, 'سارة 2');
  await env.send(B, { type: 'join', role: 'player', pid: 'p_bbbb2', name: 'كريم', avatar: 4 });
  assert.equal(B.lastState().players.find((p) => p.pid === B.lastState().you.pid).name, 'كريم');
  await env.send(A, { type: 'set_categories', ids: SIX });
  await env.send(A, { type: 'start' });
  await env.send(B, { type: 'join', role: 'player', pid: 'p_bbbb2', name: 'هاكر', avatar: 9 });
  const me = B.lastState().players.find((p) => p.pid === B.lastState().you.pid);
  assert.deepEqual([me.name, me.avatar], ['كريم', 4], 'no rename mid-game');
});

// ───────────────────────── §12.12: room lock, socket cap ─────────────────────────

test('locked room: new players refused for good, seated players and displays still get in', async () => {
  const env = await setup();
  const host = await env.connect('p_host', 'صالح');
  const guest = await env.connect('p_guest', 'ضيف');
  assert.equal(host.lastState().options.locked, false);
  await env.send(guest, { type: 'set_options', locked: true });
  assert.equal(env.room.state.options.locked, false, 'host only');
  await env.send(host, { type: 'set_options', locked: true });
  assert.equal(host.lastState().options.locked, true);

  const stranger = await env.connect('p_stranger', 'غريب');
  assert.equal(stranger.errors().at(-1).code, 'locked');
  assert.deepEqual(stranger.closedWith, { code: 4003, reason: 'locked' });
  assert.equal(env.room.state.players.length, 2);

  guest.gone = true;
  await env.room.webSocketClose(guest, 1006, '');
  const back = await env.connect('p_guest', 'ضيف');
  assert.equal(back.closedWith, null);
  assert.ok(back.lastState().you, 'seat kept');
  const tv = await env.connect('d_tv', '', 'display');
  assert.equal(tv.closedWith, null);

  await env.send(host, { type: 'set_options', locked: false });
  const later = await env.connect('p_stranger', 'غريب');
  assert.equal(later.closedWith, null);
  assert.equal(env.room.state.players.length, 3);
});

test('socket cap: idle sockets go first, then displays, never a seated player', async () => {
  const env = await setup();
  const players = [];
  for (let i = 0; i < 16; i++) players.push(await env.connect(`p_cap${i}`, `لاعب ${i}`));
  const tv = await env.connect('d_tv', '', 'display');
  const idle = [];
  while (env.room.liveSockets().length < MAX_SOCKETS) {
    const ws = new FakeSocket();
    clock.now += 1;
    env.room.accept(ws, clock.now);
    idle.push(ws);
  }
  env.room.makeRoom();
  assert.equal(env.room.liveSockets().length, MAX_SOCKETS - 1);
  assert.equal(idle[0].closedWith.code, 1013, 'the oldest idle socket');
  assert.ok(idle.slice(1).every((w) => !w.closedWith));
  assert.equal(tv.closedWith, null);
  for (const w of idle.slice(1)) env.room.setAtt(w, { role: 'display', id: null, sec: 'd_x', seen: clock.now + 5 });
  env.room.accept(new FakeSocket(), clock.now + 9);
  env.room.setAtt(env.sockets.at(-1), { role: 'display', id: null, sec: 'd_y', seen: clock.now + 9 });
  env.room.makeRoom();
  assert.equal(tv.closedWith.code, 1013, 'no idle socket left: the quietest display');
  assert.ok(players.every((w) => !w.closedWith));
});
