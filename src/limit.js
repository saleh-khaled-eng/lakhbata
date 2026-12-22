// Per-network rate limits for the HTTP entry points (contract §12.12), on top of Cloudflare's
// rate limiting bindings (wrangler.jsonc `ratelimits`). The counters are approximate and per
// Cloudflare location. A missing or failing binding never blocks anyone: the game stays up.

/** Key for a client's network: the IPv4 address, or the /64 prefix of an IPv6 address. */
export function networkKey(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (!s.includes(':')) return s;
  const [head, tail] = s.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = s.includes('::')
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** true when this request is within the limit (or the limiter is unavailable). */
export async function allowed(limiter, request) {
  if (!limiter || typeof limiter.limit !== 'function') return true;
  try {
    const { success } = await limiter.limit({ key: networkKey(request.headers.get('cf-connecting-ip')) });
    return success !== false;
  } catch (err) {
    console.error('rate limiter', err && err.stack || err);
    return true;
  }
}
