// «لخبطة» — Worker entry: /api/* and /ws/* are handled here (wrangler `run_worker_first`),
// everything else falls through to the static assets in ./public.
import { CATEGORIES } from '../questions/index.js';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../public/shared/protocol.js';
import { prepareBank, catalogOf } from './game/bank.js';
import { MAX_SPEED } from './game/engine.js';
import { allowed } from './limit.js';

export { GameRoom } from './room.js';

const CATALOG = catalogOf(prepareBank(CATEGORIES));
const CODE_RE = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

const tooMany = () => json({ error: 'rate_limited' }, 429);

function randomCode() {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length];
  return s;
}

function roomStub(env, code) {
  return env.ROOMS.get(env.ROOMS.idFromName(code));
}

/**
 * Simulation speed-up: `POST /api/rooms?speed=N` divides every phase timer by N, but ONLY when
 * the Worker runs with the dev-only variable ALLOW_TEST_SPEED=1
 * (`wrangler dev --var ALLOW_TEST_SPEED:1`, i.e. `npm run dev:sim`). It is not set in
 * wrangler.jsonc, so a deployed Worker always ignores the parameter.
 */
function requestedSpeed(url, env) {
  if (String(env.ALLOW_TEST_SPEED || '') !== '1') return 1;
  const n = Number(url.searchParams.get('speed'));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_SPEED) : 1;
}

async function createRoom(url, env) {
  const speed = requestedSpeed(url, env);
  for (let attempt = 0; attempt < 12; attempt++) {
    const code = randomCode();
    if (await roomStub(env, code).init({ code, speed })) {
      return json(speed > 1 ? { code, speed } : { code }, 201);
    }
  }
  return json({ error: 'no free room code, try again' }, 503);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/api/rooms') {
        if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
        if (!(await allowed(env.CREATE_LIMIT, request))) return tooMany();
        return await createRoom(url, env);
      }

      if (path === '/api/categories') {
        if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
        return json(CATALOG);
      }

      let m = path.match(/^\/api\/rooms\/([^/]+)$/);
      if (m) {
        if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
        const code = decodeURIComponent(m[1]).toUpperCase();
        if (!CODE_RE.test(code)) return json({ exists: false }, 404);
        if (!(await allowed(env.LOOKUP_LIMIT, request))) return tooMany();
        const info = await roomStub(env, code).info();
        return json(info, info.exists ? 200 : 404);
      }

      m = path.match(/^\/ws\/([^/]+)$/);
      if (m) {
        if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket upgrade' }, 426);
        const code = decodeURIComponent(m[1]).toUpperCase();
        if (!CODE_RE.test(code)) return json({ exists: false }, 404);
        if (!(await allowed(env.LOOKUP_LIMIT, request))) return tooMany();
        return roomStub(env, code).fetch(request);
      }

      if (path.startsWith('/api/') || path.startsWith('/ws/')) return json({ error: 'not found' }, 404);
    } catch (err) {
      console.error('worker', err && err.stack || err);
      return json({ error: 'internal error' }, 500);
    }

    return env.ASSETS.fetch(request);
  },
};
