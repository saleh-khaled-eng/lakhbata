// public/shared/net.js in Node with stubbed browser globals and mocked timers:
// deliberate server closes stop reconnecting, other drops reconnect, keep-alive cadence.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

class FakeWS {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static all = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.l = {}; FakeWS.all.push(this); }
  addEventListener(t, f) { (this.l[t] ||= []).push(f); }
  fire(t, ev = {}) { for (const f of this.l[t] || []) f(ev); }
  send(d) { this.sent.push(d); }
  close() { this.readyState = 2; }
  // test helpers
  open() { this.readyState = 1; this.fire('open'); }
  msg(obj) { this.fire('message', { data: JSON.stringify(obj) }); }
  serverClose(code, reason = '') { this.readyState = 3; this.fire('close', { code, reason }); }
  frames() { return this.sent.map((d) => JSON.parse(d)); }
}
globalThis.WebSocket = FakeWS;
globalThis.location = { protocol: 'http:', host: 'localhost:8787' };
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.document = { visibilityState: 'visible', addEventListener() {} };

const { connect } = await import('../public/shared/net.js');

function start() {
  FakeWS.all = [];
  const seen = { errors: [], status: [] };
  const net = connect({
    code: 'ABCD', name: 'سارة', avatar: 1,
    onError: (e) => seen.errors.push(e.code), onStatus: (s) => seen.status.push(s),
  });
  return { net, seen, ws: () => FakeWS.all.at(-1) };
}

test.beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }));
test.afterEach(() => mock.timers.reset());

for (const [code, reason, expected] of [[4000, 'replaced', 'replaced'], [4003, 'kicked', 'kicked'], [4003, 'room_full', 'room_full'], [4004, 'no_room', 'no_room']]) {
  test(`close ${code} ${reason}: no reconnect, status closed, onError('${expected}') once`, () => {
    const { net, seen, ws } = start();
    ws().open();
    ws().serverClose(code, reason);
    mock.timers.tick(60_000);
    assert.equal(FakeWS.all.length, 1, 'never reconnected');
    assert.equal(net.status, 'closed');
    assert.deepEqual(seen.errors, [expected]);
  });
}

test('an error frame then the matching close reports once', () => {
  const { seen, ws } = start();
  ws().open();
  ws().msg({ type: 'error', code: 'kicked', message: 'x' });
  ws().serverClose(4003, 'kicked');
  mock.timers.tick(60_000);
  assert.deepEqual(seen.errors, ['kicked']);
  assert.equal(FakeWS.all.length, 1);
});

test('ordinary drops (1006, heartbeat timeout 4001, rate limit 1008) reconnect', () => {
  const { net, seen, ws } = start();
  for (const code of [1006, 4001, 1008]) {
    const before = FakeWS.all.length;
    ws().open();
    ws().serverClose(code);
    mock.timers.tick(5000);
    assert.equal(FakeWS.all.length, before + 1, `reconnected after ${code}`);
  }
  assert.deepEqual(seen.errors, []);
  assert.notEqual(net.status, 'closed');
});

test('keep-alive: clock-ping burst, then runtime heartbeats; clock pings only during a game', () => {
  const { ws } = start();
  ws().open();
  const kinds = () => ws().sent.map((d) => (d === '{"type":"hb"}' ? 'hb' : JSON.parse(d).type));
  mock.timers.tick(6000);
  assert.deepEqual(kinds(), ['join', 'ping', 'ping', 'ping', 'ping', 'ping', 'ping']);
  // lobby: 2 minutes → heartbeats every 10 s, no clock pings (they would wake the room)
  ws().sent = [];
  for (let i = 0; i < 120; i++) { mock.timers.tick(1000); ws().msg({ type: 'hb' }); }
  assert.equal(kinds().filter((k) => k === 'ping').length, 0);
  assert.ok(kinds().filter((k) => k === 'hb').length >= 11);
  // game running: one clock ping a minute
  ws().msg({ type: 'state', phase: 'question', serverNow: Date.now() });
  ws().sent = [];
  for (let i = 0; i < 120; i++) { mock.timers.tick(1000); ws().msg({ type: 'hb' }); }
  const pings = kinds().filter((k) => k === 'ping').length;
  assert.ok(pings >= 1 && pings <= 3, `${pings} clock pings in 2 min`);
});

test('a silent socket (no frames for 32 s) is abandoned and replaced at once', () => {
  const { ws } = start();
  ws().open();
  mock.timers.tick(33_000);   // nothing received, not even heartbeat replies
  mock.timers.tick(5000);
  assert.equal(FakeWS.all.length, 2, 'a new socket was opened');
});
