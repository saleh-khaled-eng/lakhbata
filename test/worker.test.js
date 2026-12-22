// Worker entry: per-network limits (contract §12.12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(c,e){this.ctx=c;this.env=e}}', shortCircuit: true };
  return next(spec, ctx);
}`));
const { default: worker } = await import('../src/worker.js');
const { networkKey } = await import('../src/limit.js');

const limiter = (max) => { const n = new Map(); return { limit: async ({ key }) => { n.set(key, (n.get(key) || 0) + 1); return { success: n.get(key) <= max }; } }; };
const stub = { init: async () => true, info: async () => ({ exists: true }), fetch: async () => new Response('ws') };
const makeEnv = (extra) => ({ ROOMS: { idFromName: (x) => x, get: () => stub }, ...extra });
const call = (env, path, { method = 'GET', ip = '1.2.3.4', headers = {} } = {}) =>
  worker.fetch(new Request(`https://x.test${path}`, { method, headers: { 'cf-connecting-ip': ip, ...headers } }), env);

test('room creation is limited per network; another network is not affected', async () => {
  const env = makeEnv({ CREATE_LIMIT: limiter(10) });
  for (let i = 0; i < 10; i++) assert.equal((await call(env, '/api/rooms', { method: 'POST' })).status, 201);
  const r = await call(env, '/api/rooms', { method: 'POST' });
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { error: 'rate_limited' });
  assert.equal((await call(env, '/api/rooms', { method: 'POST', ip: '5.6.7.8' })).status, 201);
});

test('code lookups and socket connections share one limit', async () => {
  const env = makeEnv({ LOOKUP_LIMIT: limiter(2) });
  assert.equal((await call(env, '/api/rooms/ABCD')).status, 200);
  assert.equal((await call(env, '/ws/ABCD', { headers: { Upgrade: 'websocket' } })).status, 200);
  assert.equal((await call(env, '/api/rooms/ABCD')).status, 429);
  assert.equal((await call(env, '/ws/ABCD', { headers: { Upgrade: 'websocket' } })).status, 429);
});

test('a missing or broken limiter never blocks the game', async () => {
  assert.equal((await call(makeEnv(), '/api/rooms', { method: 'POST' })).status, 201);
  const err = console.error; console.error = () => {};
  try {
    const env = makeEnv({ CREATE_LIMIT: { limit: async () => { throw new Error('down'); } } });
    assert.equal((await call(env, '/api/rooms', { method: 'POST' })).status, 201);
  } finally { console.error = err; }
});

test('networkKey: IPv4 as is, IPv6 by /64', () => {
  assert.equal(networkKey('1.2.3.4'), '1.2.3.4');
  assert.equal(networkKey('2001:db8:1:2:aaaa::1'), networkKey('2001:0db8:1:2:bbbb:1:2:3'));
  assert.notEqual(networkKey('2001:db8:1:2::1'), networkKey('2001:db8:1:3::1'));
  assert.equal(networkKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(networkKey(null), 'unknown');
});
