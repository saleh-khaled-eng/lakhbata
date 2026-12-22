// «لخبطة» — visual effects + synthesised sound. Every call is safe: it never throws,
// cleans up after itself, caps particle counts, and tones itself down for
// prefers-reduced-motion.
//
//   fx.lightning(target, { intensity })   fx.sparks(x, y, { count })   fx.shortCircuit(el)
//   fx.shake(el, ms)   fx.wireTimer(el, { startsAt, endsAt, now })  → { stop() }   fx.confettiBolts(ms)
//   sfx.unlock()   sfx.play(name)   sfx.setMuted(bool)   sfx.muted   sfx.state()   sfx.measure(name)

const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
const FALLBACK = { volt: '#ffd84a', amber: '#f2a93b', orange: '#e2622b', flash: '#fffbe6', paper: '#f3e9d2', ink: '#12293a', bad: '#c8402f' };

function reduced() {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
function token(name) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--' + name).trim();
    return v || FALLBACK[name];
  } catch { return FALLBACK[name]; }
}
const safe = (fn, fallback) => (...args) => {
  try { return fn(...args); } catch (e) { try { console.error('[fx]', e); } catch {} return fallback; }
};

// ---------------------------------------------------------------- styles
const FX_CSS = `
.lkfx-canvas{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9998}
.lkfx-flash{position:fixed;pointer-events:none;z-index:9997;background:var(--flash,#fffbe6);opacity:0}
.lkfx-glow{position:fixed;pointer-events:none;z-index:9996;opacity:0;mix-blend-mode:screen}
.lkw{position:relative;display:flex;align-items:center;gap:.5em;width:100%;height:100%;min-height:34px;direction:ltr;font-family:var(--font-display,sans-serif)}
.lkw-wire{position:relative;flex:1;height:100%;min-height:34px}
.lkw-track{position:absolute;left:12px;right:12px;top:50%;height:10px;margin-top:-5px;border-radius:6px;
  background:repeating-linear-gradient(90deg,var(--ink,#12293a) 0 9px,var(--ink-2,#1c3d52) 9px 12px);box-shadow:0 2px 0 rgba(0,0,0,.25)}
.lkw-live{position:absolute;inset:-1px 0;border-radius:6px;
  background:repeating-linear-gradient(90deg,var(--amber,#f2a93b) 0 14px,var(--volt,#ffd84a) 14px 28px);
  background-size:28px 100%;animation:lkw-flow .5s linear infinite;
  box-shadow:0 0 10px var(--volt,#ffd84a),0 0 2px var(--flash,#fffbe6) inset}
@keyframes lkw-flow{to{background-position:-28px 0}}
.lkw-cap{position:absolute;top:50%;width:16px;height:24px;margin-top:-12px;border-radius:5px;background:var(--paper-2,#e9dcbd);border:3px solid var(--ink,#12293a)}
.lkw-cap.l{left:0}.lkw-cap.r{right:0}
.lkw-head{position:absolute;left:12px;top:50%;width:0;height:0;will-change:transform}
.lkw-glow{position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;
  background:radial-gradient(circle,var(--flash,#fffbe6) 0 18%,var(--volt,#ffd84a) 30%,rgba(255,216,74,0) 70%);animation:lkw-flick .16s steps(2) infinite}
.lkw-rays{position:absolute;left:-18px;top:-18px;width:36px;height:36px;animation:lkw-spin .5s linear infinite}
.lkw-rays i{position:absolute;left:50%;top:50%;width:3px;height:15px;margin:-15px 0 0 -1.5px;border-radius:2px;background:var(--volt,#ffd84a);transform-origin:50% 100%}
.lkw-rays i:nth-child(2){transform:rotate(72deg)}.lkw-rays i:nth-child(3){transform:rotate(144deg)}.lkw-rays i:nth-child(4){transform:rotate(216deg)}.lkw-rays i:nth-child(5){transform:rotate(288deg)}
@keyframes lkw-spin{to{transform:rotate(360deg)}}
@keyframes lkw-flick{50%{transform:scale(.8);opacity:.85}}
.lkw-num{flex:none;min-width:2.1em;text-align:center;font-size:1.7em;line-height:1;color:var(--paper,#f3e9d2);
  background:var(--ink,#12293a);border:3px solid var(--ink,#12293a);border-radius:12px;padding:.12em .2em 0;font-variant-numeric:tabular-nums}
.lkw.urgent .lkw-live{background:repeating-linear-gradient(90deg,var(--orange,#e2622b) 0 10px,var(--volt,#ffd84a) 10px 20px);background-size:20px 100%;animation-duration:.22s;
  box-shadow:0 0 16px var(--orange,#e2622b),0 0 2px var(--flash,#fffbe6) inset}
.lkw.urgent .lkw-glow{width:64px;height:64px;left:-32px;top:-32px;animation-duration:.08s}
.lkw.urgent .lkw-rays{transform:scale(1.35);animation-duration:.25s}
.lkw.urgent .lkw-rays i{background:var(--orange,#e2622b)}
.lkw.urgent .lkw-num{background:var(--orange,#e2622b);border-color:var(--ink,#12293a);animation:lkw-pulse 1s ease-out infinite}
@keyframes lkw-pulse{0%{transform:scale(1.18)}40%{transform:scale(1)}}
.lkw.done .lkw-head{display:none}
.lkw.done .lkw-num{background:var(--ink-2,#1c3d52);animation:none}
@media (prefers-reduced-motion: reduce){.lkw-live,.lkw-glow,.lkw-rays,.lkw.urgent .lkw-num{animation:none!important}}
`;
function injectCSS() {
  if (!HAS_DOM || document.getElementById('lkfx-css')) return;
  const s = document.createElement('style');
  s.id = 'lkfx-css';
  s.textContent = FX_CSS;
  (document.head || document.documentElement).appendChild(s);
}

// ---------------------------------------------------------------- shared canvas loop
let cvs = null, ctx = null, raf = 0, dpr = 1, VW = 0, VH = 0;
const parts = [];     // sparks + confetti
const bolts = [];     // lightning bolts
const emitters = [];  // confetti spawners
const MAX_PARTS = 320;
let boltShape = null;

function ensureCanvas() {
  if (cvs && cvs.isConnected) return true;
  if (!HAS_DOM || !document.body) return false;
  injectCSS();
  cvs = document.createElement('canvas');
  cvs.className = 'lkfx-canvas';
  cvs.setAttribute('aria-hidden', 'true');
  ctx = cvs.getContext('2d');
  if (!ctx) { cvs = null; return false; }
  document.body.appendChild(cvs);
  resize();
  window.addEventListener('resize', resize);
  return true;
}
function resize() {
  if (!cvs) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  VW = window.innerWidth; VH = window.innerHeight;
  cvs.width = Math.round(VW * dpr); cvs.height = Math.round(VH * dpr);
}
function kick() {
  if (!raf && ensureCanvas()) { last = performance.now(); raf = requestAnimationFrame(loop); }
}
let last = 0;
function loop(t) {
  raf = 0;
  const dt = Math.min(0.05, Math.max(0, (t - last) / 1000));
  last = t;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, VW, VH);

  // emitters
  for (let i = emitters.length - 1; i >= 0; i--) {
    const e = emitters[i];
    if (t > e.until) { emitters.splice(i, 1); continue; }
    e.acc += e.rate * dt;
    while (e.acc >= 1) { e.acc--; spawnConfetti(e.rm); }
  }

  // bolts
  for (let i = bolts.length - 1; i >= 0; i--) {
    const b = bolts[i];
    const age = t - b.born;
    if (age > b.life) { bolts.splice(i, 1); continue; }
    const a = b.rm ? Math.max(0, 0.8 * (1 - age / b.life)) : boltAlpha(age, b.life);
    if (a > 0.01) drawBolt(b, a);
  }

  // particles
  ctx.lineCap = 'round';
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.age += dt;
    if (p.age > p.life || p.y > VH + 60) { parts.splice(i, 1); continue; }
    if (p.kind === 'spark') {
      p.vx *= 1 - 2.2 * dt; p.vy = p.vy * (1 - 2.2 * dt) + 900 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const k = 1 - p.age / p.life;
      ctx.globalAlpha = Math.max(0, k);
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.w * (0.5 + k * 0.5);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
      ctx.stroke();
    } else {
      p.x += (p.vx + Math.sin((p.age + p.phase) * 2.4) * 40) * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      const fade = Math.min(1, (p.life - p.age) / 0.6);
      ctx.globalAlpha = Math.max(0, fade);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(p.s, p.s * (0.7 + 0.3 * Math.abs(Math.cos(p.age * 3 + p.phase))));
      ctx.fillStyle = p.color;
      ctx.strokeStyle = p.ink;
      ctx.lineWidth = 1.4 / p.s;
      ctx.fill(boltShape);
      ctx.stroke(boltShape);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;

  if (parts.length || bolts.length || emitters.length) raf = requestAnimationFrame(loop);
  else ctx.clearRect(0, 0, VW, VH);
}

// ---------------------------------------------------------------- lightning
function boltAlpha(age, life) {
  // strike, flicker, re-strike, fade (max 2 bright pulses: photosensitivity)
  if (age < 70) return 1;
  if (age < 130) return 0.25;
  if (age < 230) return 1;
  return Math.max(0, 1 - (age - 230) / (life - 230));
}
function jagged(x0, y0, x1, y1, disp, depth, out) {
  if (depth === 0) { out.push([x1, y1]); return; }
  const mx = (x0 + x1) / 2 + (Math.random() - 0.5) * disp;
  const my = (y0 + y1) / 2 + (Math.random() - 0.5) * disp * 0.25;
  jagged(x0, y0, mx, my, disp / 2, depth - 1, out);
  jagged(mx, my, x1, y1, disp / 2, depth - 1, out);
}
function makeBolt(x0, y0, x1, y1, w) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const main = [[x0, y0]];
  jagged(x0, y0, x1, y1, len * 0.35, 6, main);
  const branches = [];
  const nb = 1 + (Math.random() < 0.6 ? 1 : 0);
  for (let i = 0; i < nb; i++) {
    const at = main[Math.floor(main.length * (0.25 + Math.random() * 0.4))];
    const dir = Math.random() < 0.5 ? -1 : 1;
    const bl = len * (0.22 + Math.random() * 0.18);
    const ex = at[0] + dir * bl * 0.7, ey = at[1] + bl * 0.75;
    const br = [[at[0], at[1]]];
    jagged(at[0], at[1], ex, ey, bl * 0.4, 4, br);
    branches.push(br);
  }
  return { main, branches, w };
}
function strokePath(pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}
function drawBolt(b, a) {
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const passes = [[b.w * 7, b.amber, 0.14], [b.w * 3, b.volt, 0.45], [b.w, b.flash, 1]];
  for (const [w, col, al] of passes) {
    ctx.strokeStyle = col;
    ctx.globalAlpha = a * al;
    ctx.lineWidth = w; strokePath(b.main);
    ctx.lineWidth = w * 0.55;
    for (const br of b.branches) strokePath(br);
  }
  ctx.globalAlpha = 1;
}

function rectOf(target) {
  if (!target || target === document.body || target === document.documentElement) {
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  }
  const r = target.getBoundingClientRect();
  if (!r.width || !r.height) return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  return r;
}

function overlay(cls, r, style = '') {
  const d = document.createElement('div');
  d.className = cls;
  d.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;${style}`;
  document.body.appendChild(d);
  return d;
}
function animateAndRemove(node, frames, opts) {
  try {
    const an = node.animate(frames, opts);
    an.onfinish = () => node.remove();
    an.oncancel = () => node.remove();
  } catch { node.remove(); }
  setTimeout(() => node.isConnected && node.remove(), (opts.duration || 500) + 400);
}

function lightning(target = document.body, { intensity = 1 } = {}) {
  if (!HAS_DOM || !document.body) return;
  injectCSS();
  const k = Math.max(0.2, Math.min(1.5, +intensity || 1));
  const rm = reduced();
  const r = rectOf(target);
  const x0 = r.left + r.width * (0.2 + Math.random() * 0.6);
  const y0 = r.top - 8;
  const y1 = r.top + r.height * (0.6 + Math.random() * 0.3);
  const x1 = x0 + (Math.random() - 0.5) * r.width * 0.35;
  if (ensureCanvas()) {
    const b = makeBolt(x0, y0, x1, y1, Math.max(2, Math.min(5, r.height / 180)) * (0.7 + 0.3 * k));
    b.born = performance.now(); b.life = rm ? 600 : 560; b.rm = rm;
    b.volt = token('volt'); b.amber = token('amber'); b.flash = token('flash');
    if (bolts.length > 3) bolts.shift();
    bolts.push(b);
    kick();
  }
  // white-yellow flash
  const fl = overlay('lkfx-flash', r);
  const peak = rm ? 0.22 * k : Math.min(0.9, 0.75 * k);
  animateAndRemove(fl, rm
    ? [{ opacity: 0 }, { opacity: peak, offset: 0.2 }, { opacity: 0 }]
    : [{ opacity: 0 }, { opacity: peak, offset: 0.06 }, { opacity: peak * 0.15, offset: 0.2 }, { opacity: peak * 0.7, offset: 0.34 }, { opacity: 0 }],
  { duration: rm ? 500 : 520, easing: 'ease-out' });
  // warm afterglow around the strike point
  const gx = ((x1 - r.left) / r.width) * 100, gy = ((y1 - r.top) / r.height) * 100;
  const gl = overlay('lkfx-glow', r, `background:radial-gradient(ellipse at ${gx.toFixed(1)}% ${gy.toFixed(1)}%,${token('volt')} 0%,${token('amber')} 18%,transparent 60%)`);
  animateAndRemove(gl, [{ opacity: 0 }, { opacity: 0.45 * Math.min(1, k), offset: 0.15 }, { opacity: 0 }], { duration: 1300, easing: 'ease-out' });
}

// ---------------------------------------------------------------- sparks
function sparks(x, y, { count = 14 } = {}) {
  if (!HAS_DOM || !ensureCanvas()) return;
  let n = Math.max(1, Math.min(60, Math.round(+count || 14)));
  if (reduced()) n = Math.ceil(n / 3);
  const cols = [token('volt'), token('amber'), token('flash'), token('orange')];
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = 220 + Math.random() * 520;
    parts.push({
      kind: 'spark', x: +x || 0, y: +y || 0,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 160,
      age: 0, life: 0.3 + Math.random() * 0.45,
      color: cols[i % cols.length], w: 1.6 + Math.random() * 1.8,
    });
  }
  while (parts.length > MAX_PARTS) parts.shift();
  kick();
}

// ---------------------------------------------------------------- short circuit / shake
function shortCircuit(el) {
  if (!HAS_DOM || !el || !el.animate) return;
  const rm = reduced();
  try {
    if (rm) {
      el.animate([{ filter: 'none' }, { filter: 'brightness(.45)' }, { filter: 'none' }], { duration: 450 });
    } else {
      const fr = [];
      for (let i = 0; i <= 10; i++) {
        const amp = i === 0 || i === 10 ? 0 : 6 * (1 - i / 11);
        const dark = i % 3 === 1 ? 'brightness(.18) saturate(.4)' : i % 3 === 2 ? 'brightness(1.7)' : 'none';
        fr.push({ transform: `translate(${((Math.random() - 0.5) * 2 * amp).toFixed(1)}px,${((Math.random() - 0.5) * amp).toFixed(1)}px)`, filter: i === 10 ? 'none' : dark });
      }
      try { el.animate(fr, { duration: 650, easing: 'linear', composite: 'add' }); }
      catch { el.animate(fr, { duration: 650, easing: 'linear' }); }
    }
  } catch {}
  const r = el.getBoundingClientRect();
  const bursts = rm ? 1 : 3;
  for (let i = 0; i < bursts; i++) {
    setTimeout(() => sparks(r.left + r.width * (0.15 + Math.random() * 0.7), r.top + r.height * (0.2 + Math.random() * 0.6), { count: 12 }), i * 140);
  }
}

function shake(el = document.body, ms = 350) {
  if (!HAS_DOM || !el || !el.animate || reduced()) return;
  const d = Math.max(80, Math.min(2000, +ms || 350));
  const fr = [];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const amp = i === 0 || i === steps ? 0 : 9 * (1 - i / steps);
    fr.push({ transform: `translate(${((i % 2 ? 1 : -1) * amp).toFixed(1)}px,${((Math.random() - 0.5) * amp * 0.6).toFixed(1)}px)` });
  }
  try { el.animate(fr, { duration: d, easing: 'ease-out', composite: 'add' }); }
  catch { try { el.animate(fr, { duration: d, easing: 'ease-out' }); } catch {} }
}

// ---------------------------------------------------------------- wire timer
function wireTimer(el, { startsAt, endsAt, now = () => Date.now(), onSecond = null, label = true } = {}) {
  const dead = { stop() {} };
  if (!HAS_DOM || !el) return dead;
  injectCSS();
  const getNow = typeof now === 'function' ? now : () => Date.now();
  const end = +endsAt || 0;
  const start = +startsAt || getNow();
  const span = Math.max(1, end - start);

  const root = document.createElement('div');
  root.className = 'lkw';
  root.setAttribute('role', 'timer');
  root.innerHTML = `${label ? '<div class="lkw-num" aria-live="off"></div>' : ''}<div class="lkw-wire"><div class="lkw-track"><div class="lkw-live"></div></div><span class="lkw-cap l"></span><span class="lkw-cap r"></span><div class="lkw-head"><div class="lkw-glow"></div><div class="lkw-rays"><i></i><i></i><i></i><i></i><i></i></div></div></div>`;
  el.appendChild(root);
  const live = root.querySelector('.lkw-live');
  const head = root.querySelector('.lkw-head');
  const num = root.querySelector('.lkw-num');
  const track = root.querySelector('.lkw-track');
  let tw = track.getBoundingClientRect().width || 1;
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { tw = track.getBoundingClientRect().width || tw; }) : null;
  if (ro) ro.observe(track);

  let frame = 0, lastSec = -1, stopped = false, sparkAt = 0;
  const tick = () => {
    frame = 0;
    if (stopped) return;
    try {
      const t = getNow();
      const left = Math.max(0, end - t);
      const p = t < start ? 1 : Math.max(0, Math.min(1, left / span));
      live.style.clipPath = `inset(0 ${((1 - p) * 100).toFixed(2)}% 0 0)`;
      head.style.transform = `translate3d(${(p * tw).toFixed(1)}px,0,0)`;
      const sec = Math.ceil(left / 1000);
      if (sec !== lastSec) {
        lastSec = sec;
        if (num) num.textContent = String(sec);
        root.classList.toggle('urgent', sec <= 5 && sec > 0);
        if (typeof onSecond === 'function') { try { onSecond(sec); } catch {} }
      }
      // a few real sparks fly off the head in the last seconds
      if (sec <= 5 && sec > 0 && !reduced() && t - sparkAt > 260) {
        sparkAt = t;
        const r = head.getBoundingClientRect();
        if (r.width || r.left) sparks(r.left, r.top, { count: 4 });
      }
      if (left <= 0) { root.classList.remove('urgent'); root.classList.add('done'); return; }
    } catch (e) { console.error(e); return; }
    frame = requestAnimationFrame(tick);
  };
  tick();
  return {
    stop() {
      stopped = true;
      if (frame) cancelAnimationFrame(frame);
      if (ro) ro.disconnect();
      root.remove();
    },
  };
}

// ---------------------------------------------------------------- confetti bolts
function getBoltShape() {
  if (!boltShape) boltShape = new Path2D('M2-10L-5 1H0L-3 10L5-2H0L3-10Z');
  return boltShape;
}
function spawnConfetti(rm) {
  if (parts.length >= MAX_PARTS) return;
  const cols = [token('volt'), token('amber'), token('paper'), token('orange'), token('volt')];
  parts.push({
    kind: 'bolt', x: Math.random() * VW, y: -20 - Math.random() * 40,
    vx: (Math.random() - 0.5) * 60, vy: rm ? 70 + Math.random() * 40 : 140 + Math.random() * 180,
    rot: Math.random() * 6.28, vr: rm ? 0 : (Math.random() - 0.5) * 7,
    s: 0.9 + Math.random() * 1.3, phase: Math.random() * 6,
    age: 0, life: 7, color: cols[Math.floor(Math.random() * cols.length)], ink: token('ink'),
  });
}
function confettiBolts(ms = 3000) {
  if (!HAS_DOM || !ensureCanvas()) return;
  getBoltShape();
  const rm = reduced();
  const d = Math.max(300, Math.min(15000, +ms || 3000));
  const total = rm ? 24 : Math.min(140, Math.round(d / 22));
  emitters.push({ until: performance.now() + d * 0.75, rate: total / ((d * 0.75) / 1000), acc: 0, rm });
  if (emitters.length > 3) emitters.shift();
  kick();
}

export const fx = {
  lightning: safe(lightning),
  sparks: safe(sparks),
  shortCircuit: safe(shortCircuit),
  shake: safe(shake),
  wireTimer: safe(wireTimer, { stop() {} }),
  confettiBolts: safe(confettiBolts),
};


// ---------------------------------------------------------------- sound (WebAudio, all synthesised)
//
// Why phones were silent (Update 2 §12.6), and what this section does about it:
//  1. Browsers only let an AudioContext start inside an *activation* gesture. On a touch
//     screen `pointerdown`/`touchstart` are NOT activation gestures (only `pointerup`,
//     `touchend`, `click`, `keydown` are), so an unlock from `pointerdown` leaves the context
//     suspended for good. This module now listens itself (capture, passive) to every gesture
//     kind and keeps calling unlock() until the context is really `running`, so it works
//     whatever the page does, and again after the phone was locked / a call interrupted it.
//  2. play() used to drop every sound while the context was still resuming. Now it asks for a
//     resume and plays the sound as soon as the context runs (if that is within ~0.6 s).
//  3. iOS mutes WebAudio with the hardware silent switch. A looping, silent <audio playsinline>
//     started inside the gesture (and `navigator.audioSession.type = 'playback'` where it
//     exists) moves the page to the media channel, which the switch does not mute.
//  4. Phone speakers barely reproduce < 300 Hz or clicks shorter than ~40 ms: every sound has
//     a mid-frequency body, sensible levels, a master gain, a compressor and a limiter.
//
//   sfx.unlock()  sfx.play(name)  sfx.setMuted(bool)  sfx.muted  sfx.state()  sfx.names
//   sfx.measure(name, ms) → Promise<{ name, peak, rms, state }>   (dev: analyser on the output)

const MUTE_KEY = 'lakhbata.muted';
const MASTER_LEVEL = 0.9;
const QUEUE_MAX_AGE = 600; // ms a sound may wait for a resuming context before it is dropped
let ac = null, master = null, outNode = null, noiseBuf = null, brownBuf = null;
let isMuted = false;
// '1' (this module) and 'true' (JSON written by the phone's own store) both mean muted
try { const v = localStorage.getItem(MUTE_KEY); isMuted = v === '1' || v === 'true'; } catch {}
let gestureSeen = false;
let resuming = false;
let silentEl = null;
const queue = [];

const NAV = HAS_DOM ? navigator : {};
const IS_IOS = HAS_DOM && (/iP(hone|ad|od)/.test(NAV.userAgent || '') || (NAV.platform === 'MacIntel' && NAV.maxTouchPoints > 1));

function hasActivation() {
  try { const ua = NAV.userActivation; if (ua) return !!ua.hasBeenActive || gestureSeen; } catch {}
  return gestureSeen;
}

function build() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  let c;
  try { c = new AC({ latencyHint: 'interactive' }); } catch { c = new AC(); }
  // per-sound gains → master → gentle compressor → brick-wall limiter → speakers
  master = c.createGain();
  master.gain.value = isMuted ? 0 : MASTER_LEVEL;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -20; comp.knee.value = 10; comp.ratio.value = 3.5; comp.attack.value = 0.003; comp.release.value = 0.2;
  const lim = c.createDynamicsCompressor();
  lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
  master.connect(comp); comp.connect(lim); lim.connect(c.destination);
  outNode = lim;
  const len = c.sampleRate * 2;
  noiseBuf = c.createBuffer(1, len, c.sampleRate);
  brownBuf = c.createBuffer(1, len * 2, c.sampleRate);
  const w = noiseBuf.getChannelData(0), b = brownBuf.getChannelData(0);
  for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;
  let lastB = 0;
  for (let i = 0; i < b.length; i++) { lastB = (lastB + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = lastB * 3.5; }
  c.onstatechange = () => { if (c.state === 'running') flush(); };
  return c;
}

/** The context, created only once the page has had a user gesture (no autoplay warnings). */
function context(create) {
  if (!HAS_DOM) return null;
  if (ac && ac.state === 'closed') ac = null;
  if (!ac && create) ac = build();
  return ac;
}

function resume() {
  if (!ac || ac.state === 'running' || ac.state === 'closed' || resuming) return;
  try {
    const p = ac.resume();
    if (p && p.then) {
      resuming = true;
      p.then(flush, () => {}).then(() => { resuming = false; });
    }
  } catch { resuming = false; }
}

function flush() {
  if (!ac || ac.state !== 'running') return;
  const now = Date.now();
  while (queue.length) {
    const [fn, t] = queue.shift();
    if (now - t <= QUEUE_MAX_AGE && !isMuted) { try { fn(ac); } catch {} }
  }
}

// a tiny silent 8-bit WAV (0.25 s), looped by an <audio> element on iOS (silent switch workaround)
function silentWavURI() {
  const n = 2000, rate = 8000;
  const bytes = new Uint8Array(44 + n);
  const dv = new DataView(bytes.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  str(36, 'data'); dv.setUint32(40, n, true);
  bytes.fill(128, 44);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return 'data:audio/wav;base64,' + btoa(bin);
}
function startSilentAudio() {
  if (!IS_IOS || isMuted) return;
  try {
    if (NAV.audioSession && NAV.audioSession.type !== 'playback') NAV.audioSession.type = 'playback';
  } catch {}
  try {
    if (!silentEl) {
      silentEl = document.createElement('audio');
      silentEl.setAttribute('playsinline', '');
      silentEl.setAttribute('webkit-playsinline', '');
      silentEl.setAttribute('x-webkit-airplay', 'deny');
      silentEl.disableRemotePlayback = true;
      silentEl.preload = 'auto';
      silentEl.loop = true;
      silentEl.src = silentWavURI();
    }
    if (silentEl.paused) { const p = silentEl.play(); if (p && p.catch) p.catch(() => {}); }
  } catch {}
}
function stopSilentAudio() {
  try { if (silentEl && !silentEl.paused) silentEl.pause(); } catch {}
}

function needsUnlock() {
  if (!ac || ac.state !== 'running') return true;
  return IS_IOS && !isMuted && (!silentEl || silentEl.paused);
}

/** Safe to call from every gesture: does the work only while the sound is not yet running. */
function unlock() {
  if (!HAS_DOM) return;
  gestureSeen = true;
  if (!needsUnlock()) return;
  const a = context(true);
  if (!a) return;
  startSilentAudio();
  resume();
  try { // one silent sample: the classic iOS warm-up, harmless elsewhere
    const s = a.createBufferSource();
    s.buffer = a.createBuffer(1, 1, a.sampleRate);
    s.connect(a.destination); s.start(0);
  } catch {}
}

function onGesture(e) {
  if (e && e.isTrusted === false) return;
  if (needsUnlock()) { try { unlock(); } catch {} }
}
if (HAS_DOM) {
  for (const t of ['pointerup', 'touchend', 'click', 'keydown', 'mousedown', 'pointerdown']) {
    try { window.addEventListener(t, onGesture, { capture: true, passive: true }); } catch {}
  }
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { stopSilentAudio(); return; }
      resume(); // Chrome resumes here; iOS needs the next gesture (onGesture keeps watching)
    });
    window.addEventListener('pageshow', () => resume());
  } catch {}
}

function env(g, t0, attack, peak, decay) {
  g.gain.cancelScheduledValues(t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
}
function tone(a, { type = 'sine', f = 440, to = 0, t = 0, dur = 0.2, peak = 0.2, attack = 0.005, dest = master, detune = 0 }) {
  const t0 = a.currentTime + t;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0); o.detune.value = detune;
  if (to) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  env(g, t0, attack, peak, dur);
  o.connect(g); g.connect(dest);
  o.start(t0); o.stop(t0 + attack + dur + 0.05);
  return o;
}
function noise(a, { t = 0, dur = 0.2, peak = 0.2, type = 'bandpass', f = 1000, to = 0, q = 1, attack = 0.004, brown = false, curve = null }) {
  const t0 = a.currentTime + t;
  const src = a.createBufferSource();
  src.buffer = brown ? brownBuf : noiseBuf;
  src.loop = true;
  const fl = a.createBiquadFilter();
  fl.type = type; fl.frequency.setValueAtTime(f, t0); fl.Q.value = q;
  if (to) fl.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  const g = a.createGain();
  if (curve) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.setValueCurveAtTime(Float32Array.from(curve, (v) => Math.max(0.0001, v * peak)), t0 + 0.001, dur);
  } else env(g, t0, attack, peak, dur);
  src.connect(fl); fl.connect(g); g.connect(master);
  src.start(t0, Math.random() * 1.5); src.stop(t0 + attack + dur + 0.05);
}

// Levels and pitches are chosen for small phone speakers (body between ~600 Hz and 4 kHz,
// nothing shorter than ~45 ms); the low parts stay for laptops and TVs.
const SOUNDS = {
  tick(a) {
    tone(a, { type: 'triangle', f: 1250, dur: 0.07, peak: 0.32 });
    tone(a, { type: 'sine', f: 2500, dur: 0.045, peak: 0.08 });
  },
  key(a) {
    tone(a, { type: 'triangle', f: 1300 + Math.random() * 300, dur: 0.05, peak: 0.24 });
    noise(a, { dur: 0.045, peak: 0.2, f: 3000 + Math.random() * 500, q: 1.6 });
  },
  correct(a) {
    [[880, 0], [1318.5, 0.085], [1760, 0.17]].forEach(([f, t]) => {
      tone(a, { type: 'sine', f, t, dur: 0.55, peak: 0.26 });
      tone(a, { type: 'triangle', f: f * 2, t, dur: 0.25, peak: 0.05 });
    });
    noise(a, { t: 0.17, dur: 0.35, peak: 0.06, type: 'highpass', f: 7000 });
  },
  wrong(a) {
    tone(a, { type: 'sawtooth', f: 330, to: 170, dur: 0.4, peak: 0.2 });
    tone(a, { type: 'square', f: 247, to: 150, dur: 0.36, peak: 0.1, detune: 12 });
    tone(a, { type: 'sawtooth', f: 150, to: 85, dur: 0.38, peak: 0.1 });
    SOUNDS.zap(a, 0.6);
  },
  zap(a, k = 1) {
    tone(a, { type: 'sawtooth', f: 1800, to: 220, dur: 0.18, peak: 0.16 * k });
    const crackle = Array.from({ length: 24 }, (_, i) => (Math.random() < 0.5 ? 1 : 0.15) * (1 - i / 24));
    noise(a, { dur: 0.18, peak: 0.32 * k, type: 'bandpass', f: 3200, q: 0.7, curve: crackle });
  },
  thunder(a) {
    // sharp crack, a mid-range rumble phones can play, and the deep roll for big speakers
    noise(a, { dur: 0.3, peak: 0.4, type: 'bandpass', f: 2200, to: 700, q: 0.6 });
    const n = 48;
    const roll = Array.from({ length: n }, (_, i) => {
      const x = i / n;
      const swell = 0.55 + 0.45 * Math.sin(x * 9 + Math.random() * 1.5);
      return Math.min(1, (x < 0.04 ? x / 0.04 : 1) * Math.pow(1 - x, 1.6) * swell * (0.7 + Math.random() * 0.3));
    });
    noise(a, { t: 0.05, dur: 2.6, peak: 0.55, type: 'bandpass', f: 900, to: 420, q: 0.8, curve: roll });
    noise(a, { t: 0.05, dur: 3.4, peak: 0.8, type: 'lowpass', f: 650, to: 110, q: 0.7, brown: true, curve: roll });
  },
  countdown(a) {
    tone(a, { type: 'sine', f: 880, dur: 0.18, peak: 0.34 });
    tone(a, { type: 'square', f: 880, dur: 0.07, peak: 0.05 });
  },
  go(a) {
    tone(a, { type: 'sine', f: 1175, dur: 0.42, peak: 0.34 });
    tone(a, { type: 'triangle', f: 2350, dur: 0.22, peak: 0.07 });
  },
  win(a) {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      tone(a, { type: 'square', f, t: i * 0.11, dur: 0.16, peak: 0.09 });
      tone(a, { type: 'triangle', f, t: i * 0.11, dur: 0.2, peak: 0.18 });
    });
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
      tone(a, { type: 'triangle', f, t: 0.5, dur: 1.5, peak: 0.1, attack: 0.03, detune: i % 2 ? 6 : -6 });
    });
    noise(a, { t: 0.5, dur: 1.2, peak: 0.05, type: 'highpass', f: 8000 });
  },
  card(a) {
    noise(a, { dur: 0.2, peak: 0.26, f: 900, to: 3500, q: 2 });
    tone(a, { type: 'sine', f: 1250, t: 0.16, dur: 0.08, peak: 0.2 });
    tone(a, { type: 'sine', f: 1700, t: 0.22, dur: 0.14, peak: 0.18 });
  },
  join(a) {
    tone(a, { type: 'sine', f: 784, dur: 0.14, peak: 0.24 });
    tone(a, { type: 'sine', f: 1175, t: 0.075, dur: 0.22, peak: 0.24 });
    noise(a, { t: 0.06, dur: 0.06, peak: 0.1, type: 'highpass', f: 4000 });
  },
};

function play(name) {
  if (isMuted) return;
  const fn = SOUNDS[name];
  if (!fn) return;
  const a = context(hasActivation());
  if (!a) return; // no gesture yet: never queue sounds before the first tap
  if (a.state === 'running') { fn(a); return; }
  queue.push([fn, Date.now()]);
  while (queue.length > 8) queue.shift();
  resume();
}

function setMuted(b) {
  isMuted = !!b;
  try { localStorage.setItem(MUTE_KEY, isMuted ? '1' : '0'); } catch {}
  if (master && ac) { try { master.gain.setTargetAtTime(isMuted ? 0 : MASTER_LEVEL, ac.currentTime, 0.02); } catch {} }
  if (isMuted) { queue.length = 0; stopSilentAudio(); }
  else if (hasActivation()) unlock(); // the speaker button itself is a gesture: start the sound right here
}

function state() {
  return {
    state: ac ? ac.state : 'none',
    muted: isMuted,
    unlocked: !!(ac && ac.state === 'running'),
    gesture: gestureSeen,
    ios: IS_IOS,
    silentAudio: IS_IOS ? !!(silentEl && !silentEl.paused) : null,
    sampleRate: ac ? ac.sampleRate : 0,
  };
}

/** Dev check: play `name` and report the loudest sample seen at the output (needs a running context). */
function measure(name, ms = 450) {
  return new Promise((resolve) => {
    const a = context(hasActivation());
    if (!a || !outNode || !SOUNDS[name]) { resolve({ name, peak: 0, rms: 0, state: a ? a.state : 'none' }); return; }
    const an = a.createAnalyser();
    an.fftSize = 2048;
    outNode.connect(an);
    const buf = new Float32Array(an.fftSize);
    let peak = 0, sum = 0, cnt = 0;
    const iv = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > peak) peak = v; sum += buf[i] * buf[i]; cnt++; }
    }, 15);
    const wasMuted = isMuted;
    if (wasMuted && master) master.gain.value = MASTER_LEVEL;
    setTimeout(() => { try { SOUNDS[name](a); } catch {} }, 40); // let the analyser attach first
    setTimeout(() => {
      clearInterval(iv);
      try { outNode.disconnect(an); } catch {}
      if (wasMuted && master) master.gain.value = 0;
      resolve({ name, peak: +peak.toFixed(4), rms: +Math.sqrt(sum / Math.max(1, cnt)).toFixed(4), state: a.state });
    }, Math.max(80, +ms || 450) + 40);
  });
}

export const sfx = {
  unlock: safe(unlock),
  play: safe(play),
  setMuted: safe(setMuted),
  get muted() { return isMuted; },
  state: safe(state, { state: 'none', muted: false, unlocked: false, gesture: false, ios: false, silentAudio: null, sampleRate: 0 }),
  measure: (name, ms) => { try { return measure(name, ms); } catch { return Promise.resolve({ name, peak: 0, rms: 0, state: 'error' }); } },
  names: Object.keys(SOUNDS),
};
