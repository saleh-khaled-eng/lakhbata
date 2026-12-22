// Guarded access to the optional display-agent modules (contract §10).
// fx.js / art.js may be missing or broken: every call here is a safe no-op then.

const noop = () => {};
const stub = { stop: noop };

const state = { fx: null, sfx: null, art: null, muted: false };

function safe(obj, name, fallback) {
  return (...args) => {
    const fn = obj && obj[name];
    if (typeof fn !== 'function') return fallback(...args);
    try { return fn.apply(obj, args); } catch (e) { console.warn('[fx]', name, e); return fallback(...args); }
  };
}

export const fx = {
  lightning: (...a) => safe(state.fx, 'lightning', noop)(...a),
  sparks: (...a) => safe(state.fx, 'sparks', noop)(...a),
  shortCircuit: (...a) => safe(state.fx, 'shortCircuit', noop)(...a),
  shake: (...a) => safe(state.fx, 'shake', noop)(...a),
  confettiBolts: (...a) => safe(state.fx, 'confettiBolts', noop)(...a),
  /** returns null when fx.js has no wireTimer, so the caller can draw its own */
  wireTimer: (...a) => {
    const r = safe(state.fx, 'wireTimer', () => null)(...a);
    return r && typeof r.stop === 'function' ? r : null;
  },
  get available() { return !!state.fx; },
  get hasWireTimer() { return !!(state.fx && typeof state.fx.wireTimer === 'function'); },
};

export const sfx = {
  unlock: () => safe(state.sfx, 'unlock', noop)(),
  play: (name) => { if (!state.muted) safe(state.sfx, 'play', noop)(name); },
  setMuted(b) {
    state.muted = !!b;
    safe(state.sfx, 'setMuted', noop)(!!b);
  },
  get muted() { return state.muted; },
};

export const art = {
  get available() { return !!state.art; },
  mountScene(el, opts) {
    const r = safe(state.art, 'mountScene', () => null)(el, opts);
    return r && typeof r === 'object' ? r : null;
  },
  avatarSVG(i, opts) {
    const r = safe(state.art, 'avatarSVG', () => null)(i, opts);
    return typeof r === 'string' && r.includes('<svg') ? r : null;
  },
  logoSVG(opts) {
    const r = safe(state.art, 'logoSVG', () => null)(opts);
    return typeof r === 'string' && r.includes('<svg') ? r : null;
  },
};

export { stub as noopTimer };

/** Load fx.js and art.js; resolves even if both fail. */
export async function loadLibs(base = '../../shared/') {
  const tryImport = async (file) => {
    try { return await import(new URL(base + file, import.meta.url).href); }
    catch (e) { console.info(`[لخبطة] ${file} غير متاح، شغالين من غيره`); return null; }
  };
  const [fxMod, artMod] = await Promise.all([tryImport('fx.js'), tryImport('art.js')]);
  if (fxMod) {
    state.fx = fxMod.fx || null;
    state.sfx = fxMod.sfx || null;
    if (state.sfx) try { state.sfx.setMuted(state.muted); } catch {}
  }
  if (artMod) state.art = artMod;
  return { fx: !!state.fx, sfx: !!state.sfx, art: !!state.art };
}

/** haptic tap, only after a real user gesture (avoids browser intervention warnings) */
export function buzz(pattern) {
  try {
    if (!navigator.vibrate) return;
    const ua = navigator.userActivation;
    if (ua && !ua.hasBeenActive) return;
    navigator.vibrate(pattern);
  } catch {}
}
