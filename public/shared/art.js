// «لخبطة» — all the illustration, as code.
//   mountScene(el, { variant, dense, intensity }) → { setVariant(v), lightCity(on), setIntensity(0..1), flashDistant(), destroy() }
//   avatarSVG(index, { size, lit })     → SVG string (12 electrical characters in cut-corner neon frames)
//   logoSVG({ width })                  → SVG string of the «لخبطة» wordmark
// Cyberpunk night city: the background is /img/city.webp under a dark gradient and faint scan
// lines; electric cyan for outlines, volt yellow for energy. Avatars carry their own palette
// (set inline on each <svg>) so page tokens never wash the drawings out.

export const AVATAR_COUNT = 12;

// avatar palette: written inline on every avatar <svg> (see avatarSVG), mirrors nothing on the page
const TOK = {
  paper: '#eef6ff', 'paper-2': '#c3d0e8', ink: '#05060f', 'ink-2': '#1b2452',
  'sky-top': '#2f8fb3', sky: '#5fc3e0', 'sky-low': '#9fdcf0', mist: '#d9ecff',
  teal: '#2bb3d6', 'teal-deep': '#1a6c94', rock: '#56679b', forest: '#2e7d5b', moss: '#9be35e', leaf: '#5cc46a',
  volt: '#ffe14a', amber: '#ffb300', orange: '#ff7a3d', 'orange-deep': '#d9541f', flash: '#fffbe6',
  ok: '#44f5a5', bad: '#ff4f6e',
};
const c = (t) => `var(--${t},${TOK[t]})`;
const n1 = (x) => Math.round(x * 10) / 10;

const reduceMotion = () => {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

// ---------------------------------------------------------------- scene CSS
const CITY_URL = '/img/city.webp';
const SCENE_CSS = `
.lk-scene{position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict;background:#05060f}
.lk-scene>.lk-l{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
.lk-scene .lk-city{background:#0b0f2a url(${CITY_URL}) center/cover no-repeat;transition:opacity .9s ease,filter 1.6s ease}
.lk-scene .lk-glow{background:radial-gradient(120% 55% at 50% 100%,rgba(39,224,255,.24),transparent 62%),radial-gradient(90% 40% at 50% 0%,rgba(255,225,74,.10),transparent 70%);opacity:.45;transition:opacity 1.6s ease}
.lk-scene .lk-shade{background:linear-gradient(180deg,rgba(5,6,15,.82) 0%,rgba(5,6,15,.46) 30%,rgba(5,6,15,.52) 55%,rgba(5,6,15,.9) 82%,#05060f 100%)}
.lk-scene .lk-scan{background:repeating-linear-gradient(180deg,rgba(255,255,255,.035) 0 1px,transparent 1px 4px);mix-blend-mode:overlay}
.lk-scene.v-storm .lk-city{filter:brightness(.7) saturate(.9)}
.lk-scene.v-night .lk-city{filter:brightness(.92) saturate(1.15)}
.lk-scene.lk-lit .lk-city{filter:brightness(1.06) saturate(1.3)}
.lk-scene.lk-lit .lk-glow{opacity:1}
.lk-scene .lk-rain{top:-140px;height:calc(100% + 140px);opacity:0;transition:opacity 1.5s ease;background:#9fe9ff;
  -webkit-mask-image:var(--lk-rain-mask);mask-image:var(--lk-rain-mask);
  -webkit-mask-size:140px 140px;mask-size:140px 140px;will-change:transform;
  animation:lk-rain .45s linear infinite}
.lk-scene.v-storm .lk-rain{opacity:var(--rain,0)}
@keyframes lk-rain{to{transform:translate3d(-26px,140px,0)}}
.lk-scene .lk-flash,.lk-scene .lk-skyflash{opacity:0;will-change:opacity}
.lk-scene .lk-skyflash{background:radial-gradient(ellipse at var(--fx,50%) 12%,rgba(190,245,255,.9),rgba(39,224,255,.25) 35%,transparent 70%)}
.lk-scene .lk-flash{background:#eafcff}
.lk-scene .lk-skyflash.go{animation:lk-skyflash .9s ease-out}
.lk-scene .lk-flash.go{animation:lk-flash .7s ease-out}
@keyframes lk-skyflash{0%{opacity:0}8%{opacity:.7}16%{opacity:.18}26%{opacity:.55}100%{opacity:0}}
@keyframes lk-flash{0%{opacity:0}10%{opacity:.1}20%{opacity:.03}30%{opacity:.08}100%{opacity:0}}
.lk-scene .lk-dbolt{animation:lk-dbolt .8s ease-out forwards}
@keyframes lk-dbolt{0%{opacity:0}6%{opacity:1}14%{opacity:.15}24%{opacity:1}60%{opacity:.5}100%{opacity:0}}
@media (prefers-reduced-motion: reduce){
  .lk-scene .lk-rain{animation:none!important}
}
`;

const RAIN_MASK = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'><g stroke='black' stroke-width='1.2' stroke-linecap='square'><path d='M20 6l-5 22'/><path d='M76 30l-5 22'/><path d='M120 2l-5 22'/><path d='M44 70l-5 22'/><path d='M100 84l-5 22'/><path d='M12 104l-5 22'/><path d='M64 118l-5 22'/><path d='M132 60l-5 22'/></g></svg>\")";

function injectCSS() {
  if (typeof document === 'undefined' || document.getElementById('lk-art-css')) return;
  const s = document.createElement('style');
  s.id = 'lk-art-css';
  s.textContent = SCENE_CSS + `.lk-scene{--lk-rain-mask:${RAIN_MASK}}`;
  (document.head || document.documentElement).appendChild(s);
}

/**
 * Fill `el` with the night-city background. `el` should be positioned (absolute/fixed/relative).
 * Variants: day (lobby, calm), storm (in game: darker + distant cyan lightning), night (final).
 * Returns a controller; every method is safe to call at any time.
 */
export function mountScene(el, { variant = 'day', dense = false, intensity = 0.5 } = {}) {
  const noop = { setVariant() {}, lightCity() {}, setIntensity() {}, destroy() {}, flashDistant() {} };
  try {
    if (!el || typeof document === 'undefined') return noop;
    injectCSS();
    const root = document.createElement('div');
    root.className = 'lk-scene';
    root.innerHTML = '<div class="lk-l lk-city"></div><div class="lk-l lk-glow"></div><div class="lk-l lk-shade"></div>'
      + '<div class="lk-l lk-skyflash"></div><svg class="lk-l lk-bolts" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMin slice" aria-hidden="true"></svg>'
      + (dense ? '<div class="lk-l lk-rain"></div>' : '')
      + '<div class="lk-l lk-scan"></div><div class="lk-l lk-flash"></div>';
    el.appendChild(root);

    let cur = ['day', 'storm', 'night'].includes(variant) ? variant : 'day';
    let lit = false;
    let level = intensity;
    let destroyed = false;
    let boltTimer = null;
    const rm = reduceMotion();

    function applyClass() {
      root.className = `lk-scene v-${cur}${lit ? ' lk-lit' : ''}${dense ? ' lk-dense' : ''}`;
      root.style.setProperty('--rain', cur === 'storm' ? String(Math.max(0, Math.min(1, (level - 0.45) * 1.6)) * 0.22) : '0');
    }

    function boltPath(x0, y0, y1, rand) {
      const pts = [[x0, y0]];
      let x = x0;
      const steps = 9;
      for (let i = 1; i <= steps; i++) {
        x += (rand() - 0.5) * 60;
        pts.push([x, y0 + ((y1 - y0) * i) / steps]);
      }
      let d = 'M' + pts.map((p) => `${n1(p[0])} ${n1(p[1])}`).join('L');
      const b = pts[3 + Math.floor(rand() * 3)];
      let bx = b[0], by = b[1];
      d += `M${n1(bx)} ${n1(by)}`;
      for (let i = 0; i < 3; i++) { bx += (rand() < 0.5 ? -1 : 1) * (18 + rand() * 25); by += 30 + rand() * 20; d += `L${n1(bx)} ${n1(by)}`; }
      return d;
    }

    function flashDistant() {
      if (destroyed || document.hidden) return;
      const svg = root.querySelector('.lk-bolts');
      const sf = root.querySelector('.lk-skyflash');
      const ff = root.querySelector('.lk-flash');
      if (!svg) return;
      const r = root.getBoundingClientRect();
      const W = Math.round(1000 * Math.min(2.8, Math.max(0.38, (r.width || 16) / (r.height || 9))));
      svg.setAttribute('viewBox', `0 0 ${W} 1000`);
      const rand = Math.random;
      const x0 = W * (0.12 + rand() * 0.76);
      if (!rm) {
        const d = boltPath(x0, 0, 380 + rand() * 160, rand);
        svg.innerHTML = `<g class="lk-dbolt"><path d="${d}" fill="none" stroke="#27e0ff" stroke-width="10" opacity=".35" stroke-linejoin="miter"/><path d="${d}" fill="none" stroke="#eafcff" stroke-width="2.4" stroke-linejoin="miter"/></g>`;
      }
      if (sf) {
        sf.style.setProperty('--fx', `${Math.round((x0 / W) * 100)}%`);
        sf.classList.remove('go'); void sf.offsetWidth; sf.classList.add('go');
      }
      if (ff && !rm && level > 0.6) { ff.classList.remove('go'); void ff.offsetWidth; ff.classList.add('go'); }
      setTimeout(() => { if (!destroyed && svg) svg.innerHTML = ''; }, 900);
    }

    function schedule() {
      clearTimeout(boltTimer);
      if (destroyed || cur !== 'storm') return;
      const base = dense ? 1 : 1.6;
      const wait = (level > 0.7 ? 3500 + Math.random() * 4500 : 7000 + Math.random() * 9000) * base;
      boltTimer = setTimeout(() => { flashDistant(); schedule(); }, wait);
    }

    applyClass();
    schedule();

    return {
      setVariant(v) {
        try {
          if (!['day', 'storm', 'night'].includes(v) || v === cur) return;
          cur = v; applyClass(); schedule();
        } catch (e) { console.error(e); }
      },
      lightCity(on) {
        try { lit = !!on; applyClass(); } catch (e) { console.error(e); }
      },
      setIntensity(x) {
        try { level = Math.max(0, Math.min(1, +x || 0)); applyClass(); schedule(); } catch (e) { console.error(e); }
      },
      flashDistant() { try { flashDistant(); } catch (e) { console.error(e); } },
      get variant() { return cur; },
      destroy() {
        try {
          destroyed = true;
          clearTimeout(boltTimer);
          root.remove();
        } catch (e) { console.error(e); }
      },
    };
  } catch (e) {
    console.error(e);
    return noop;
  }
}

// ---------------------------------------------------------------- avatars
const ST = `stroke:${c('ink')};stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round`;
const F = (t, extra = '') => `style="fill:${c(t)};${ST}${extra ? ';' + extra : ''}"`;
const FN = (t) => `style="fill:${c(t)}"`;
const S = (t, w = 2.5) => `style="fill:none;stroke:${c(t)};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"`;

function face(x, y, lit, { mouth = true, s = 1 } = {}) {
  const e = 4.6 * s;
  if (lit) {
    let f = `<path d="M${x - e - 2.2 * s} ${y + 1}q2.2 -3.2 4.4 0M${x + e - 2.2 * s} ${y + 1}q2.2 -3.2 4.4 0" ${S('ink', 2)}/>`;
    if (mouth) f += `<path d="M${x - 3.6 * s} ${y + 3.6 * s}q${3.6 * s} ${5.6 * s} ${7.2 * s} 0z" ${FN('ink')}/>`;
    f += `<circle cx="${x - e - 2.6 * s}" cy="${y + 4.2 * s}" r="${1.8 * s}" ${FN('orange')} opacity=".55"/><circle cx="${x + e + 2.6 * s}" cy="${y + 4.2 * s}" r="${1.8 * s}" ${FN('orange')} opacity=".55"/>`;
    return f;
  }
  let f = `<circle cx="${x - e}" cy="${y}" r="${2.1 * s}" ${FN('ink')}/><circle cx="${x + e}" cy="${y}" r="${2.1 * s}" ${FN('ink')}/>`;
  f += `<circle cx="${x - e + 0.7}" cy="${y - 0.8}" r="${0.7 * s}" ${FN('paper')}/><circle cx="${x + e + 0.7}" cy="${y - 0.8}" r="${0.7 * s}" ${FN('paper')}/>`;
  if (mouth) f += `<path d="M${x - 2.6 * s} ${y + 4 * s}q${2.6 * s} ${2.6 * s} ${5.2 * s} 0" ${S('ink', 1.8)}/>`;
  return f;
}

function halo(lit, cx = 32, cy = 32, r = 27) {
  if (!lit) return '';
  let rays = '';
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    rays += `M${n1(cx + Math.cos(a) * (r - 3))} ${n1(cy + Math.sin(a) * (r - 3))}L${n1(cx + Math.cos(a) * (r + 2))} ${n1(cy + Math.sin(a) * (r + 2))}`;
  }
  return `<circle cx="${cx}" cy="${cy}" r="${r}" ${FN('volt')} opacity=".28"/><circle cx="${cx}" cy="${cy}" r="${r - 7}" ${FN('volt')} opacity=".35"/><path d="${rays}" ${S('volt', 2.4)}/>`;
}

const AVATARS = [
  // 0 bulb — لمبة
  {
    name: 'لمبة', tile: 'teal',
    draw: (lit) => `${halo(lit, 32, 25, 24)}
<path d="M24 37q-8-5-8-13a16 16 0 0 1 32 0q0 8-8 13v3H24z" ${F(lit ? 'volt' : 'paper-2')}/>
<path d="M28 38v-6q2-4 4 0q2-4 4 0v6" ${S(lit ? 'orange' : 'rock', 1.8)}/>
<rect x="23.5" y="40" width="17" height="10" rx="2.5" ${F('rock')}/>
<path d="M24 43.5h16M24 46.8h16" ${S('ink', 1.6)}/>
<path d="M28.5 50h7l-1.5 4h-4z" ${F('ink')}/>
${face(32, 21, lit, { s: 0.95 })}`,
  },
  // 1 plug — فيشة
  {
    name: 'فيشة', tile: 'moss',
    draw: (lit) => `${halo(lit)}
<rect x="23.5" y="9" width="5" height="15" rx="1.5" ${F(lit ? 'volt' : 'paper-2')}/>
<rect x="35.5" y="9" width="5" height="15" rx="1.5" ${F(lit ? 'volt' : 'paper-2')}/>
${lit ? `<path d="M26 6l3-3 2 3 3-3 2 3 3-3" ${S('orange', 2)}/>` : ''}
<path d="M32 49c0 7-9 5-12 10" ${S('ink', 5)}/><path d="M32 49c0 7-9 5-12 10" ${S('ink-2', 2.4)}/>
<rect x="17" y="22" width="30" height="27" rx="9" ${F('paper')}/>
<path d="M21 43h22" ${S('paper-2', 3)}/>
${face(32, 33, lit)}`,
  },
  // 2 battery — بطارية
  {
    name: 'بطارية', tile: 'rock',
    draw: (lit) => `${halo(lit)}
<rect x="27" y="9" width="10" height="7" rx="1.5" ${F('paper-2')}/>
<rect x="20" y="14" width="24" height="41" rx="6" ${F('paper')}/>
<path d="M20 40h24v9a6 6 0 0 1-6 6H26a6 6 0 0 1-6-6z" ${F(lit ? 'volt' : 'teal')}/>
<path d="M25 45h14M25 50h14" ${S(lit ? 'orange' : 'teal-deep', 2.2)}/>
<path d="M38 18v6M35 21h6" ${S('ink', 1.8)}/>
${face(32, 29, lit, { s: 0.95 })}`,
  },
  // 3 fuse — فيوز (the filament is its mouth)
  {
    name: 'فيوز', tile: 'sky',
    draw: (lit) => `${halo(lit)}
<rect x="15" y="21" width="34" height="22" rx="5" ${F(lit ? 'flash' : 'mist')}/>
<path d="M18 37l4-4 4 4 4-4 4 4 4-4 4 4 4-4" ${S(lit ? 'amber' : 'rock', lit ? 5 : 2)} ${lit ? 'opacity=".5"' : ''}/>
<path d="M18 37l4-4 4 4 4-4 4 4 4-4 4 4 4-4" ${S(lit ? 'orange' : 'rock', 2)}/>
<rect x="8" y="19" width="10" height="26" rx="2.5" ${F('paper-2')}/>
<rect x="46" y="19" width="10" height="26" rx="2.5" ${F('paper-2')}/>
<path d="M11 23v18M14.5 23v18M49.5 23v18M53 23v18" ${S('rock', 1.4)}/>
${face(32, 27, lit, { mouth: false, s: 0.9 })}`,
  },
  // 4 pylon — برج
  {
    name: 'برج', tile: 'sky-low',
    draw: (lit) => `${halo(lit)}
${lit ? `<path d="M13 20q-6 6-8 14M51 20q6 6 8 14" ${S('volt', 2.6)}/>` : `<path d="M13 20q-6 6-8 14M51 20q6 6 8 14" ${S('ink-2', 1.6)}/>`}
<path d="M19 57L28 18 32 8 36 18 45 57M23 41h18M25.5 30h13M19 57l22-16M45 57L23 41M23 41l15.5-11M41 41L25.5 30" ${S('teal-deep', 2.6)}/>
<path d="M12 18h40M16 27h32" ${S('teal-deep', 3)}/>
<path d="M13 18v4M51 18v4M17 27v4M47 27v4" ${S('ink', 2)}/>
<circle cx="32" cy="46" r="9" ${F('paper')}/>
${face(32, 45.5, lit, { s: 0.62 })}`,
  },
  // 5 switch — مفتاح
  {
    name: 'مفتاح', tile: 'forest',
    draw: (lit) => `${halo(lit)}
<rect x="14" y="10" width="36" height="44" rx="8" ${F('paper')}/>
<rect x="23" y="16" width="18" height="20" rx="3.5" ${F('paper-2')}/>
${lit ? `<path d="M23 26h18v-6.5a3.5 3.5 0 0 0-3.5-3.5h-11a3.5 3.5 0 0 0-3.5 3.5z" ${F('teal')}/><circle cx="32" cy="31" r="2.2" ${FN('volt')}/>` : `<path d="M23 26h18v6.5a3.5 3.5 0 0 1-3.5 3.5h-11a3.5 3.5 0 0 1-3.5-3.5z" ${F('rock')}/>`}
<circle cx="32" cy="13" r="1.2" ${FN('rock')}/><circle cx="32" cy="51" r="1.2" ${FN('rock')}/>
${face(32, 42, lit, { s: 0.8 })}`,
  },
  // 6 coil — ملف (spring with a round head)
  {
    name: 'ملف', tile: 'teal-deep',
    draw: (lit) => `${halo(lit, 32, 34, 27)}
<path d="M22 31q10 4 20 0M22 31q-4 3 0 5q10 4 20 0M22 36q-4 3 0 5q10 4 20 0M22 41q-4 3 0 5q10 4 20 0M22 46q-4 3 0 5q10 4 20 0q4 -2 0 -5" ${S('ink', 5.5)}/>
<path d="M22 31q10 4 20 0M22 31q-4 3 0 5q10 4 20 0M22 36q-4 3 0 5q10 4 20 0M22 41q-4 3 0 5q10 4 20 0M22 46q-4 3 0 5q10 4 20 0q4 -2 0 -5" ${S(lit ? 'volt' : 'amber', 2.6)}/>
${lit ? `<path d="M48 36l5-2-2 5 5-1M16 40l-5 1 3 3-4 2" ${S('volt', 1.8)}/>` : ''}
<circle cx="32" cy="20" r="12" ${F('paper')}/>
${face(32, 19.5, lit, { s: 0.85 })}`,
  },
  // 7 socket — بريزة (holes are the eyes)
  {
    name: 'بريزة', tile: 'leaf',
    draw: (lit) => `${halo(lit)}
<rect x="11" y="11" width="42" height="42" rx="11" ${F('paper')}/>
<circle cx="32" cy="32" r="15" ${F('paper-2')}/>
<rect x="30" y="16.5" width="4" height="4" rx="1" ${FN('rock')}/><rect x="30" y="43.5" width="4" height="4" rx="1" ${FN('rock')}/>
${lit
    ? `<circle cx="26" cy="30" r="5" ${FN('volt')} opacity=".6"/><circle cx="38" cy="30" r="5" ${FN('volt')} opacity=".6"/><circle cx="26" cy="30" r="3.2" ${F('volt')}/><circle cx="38" cy="30" r="3.2" ${F('volt')}/><path d="M27 36q5 6 10 0z" ${FN('ink')}/>`
    : `<circle cx="26" cy="30" r="3.4" ${FN('ink')}/><circle cx="38" cy="30" r="3.4" ${FN('ink')}/><path d="M28.5 37q3.5 3 7 0" ${S('ink', 1.8)}/>`}`,
  },
  // 8 meter — عداد (counter strip is the mouth)
  {
    name: 'عداد', tile: 'ink-2',
    draw: (lit) => `${halo(lit)}
<rect x="13" y="9" width="38" height="47" rx="7" ${F('paper')}/>
<circle cx="32" cy="24" r="10.5" ${F(lit ? 'flash' : 'mist')}/>
<path d="M24.5 26a8 8 0 0 1 15 0" ${S('rock', 1.4)}/>
<path d="M32 27L${lit ? '39 18.5' : '25.5 19'}" ${S(lit ? 'orange' : 'ink', 2.2)}/>
<circle cx="32" cy="27" r="1.8" ${FN('ink')}/>
${face(32, 39.5, lit, { mouth: false, s: 0.8 })}
<rect x="21" y="45" width="22" height="7" rx="1.5" ${F('ink')} />
<path d="M25 47v3M29.5 47v3M34 47v3M38.5 47v3" ${S(lit ? 'volt' : 'paper-2', 1.6)}/>`,
  },
  // 9 magnet — مغناطيس
  {
    name: 'مغناطيس', tile: 'mist',
    draw: (lit) => `${halo(lit)}
${lit ? `<path d="M19 10q13-9 26 0M22 6q10-6 20 0" ${S('amber', 2.2)}/>` : ''}
<path d="M19 14v18a13 13 0 0 0 26 0V14" ${S('ink', 15)}/>
<path d="M19 14v18a13 13 0 0 0 26 0V14" ${S('bad', 10)}/>
<path d="M14 11h10v9H14zM40 11h10v9H40z" ${F('paper-2')}/>
${face(32, 41, lit, { s: 0.75 })}`,
  },
  // 10 spark — شرارة
  {
    name: 'شرارة', tile: 'ink',
    draw: (lit) => {
      let pts = '';
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 8 - Math.PI / 2, r = i % 2 ? 10.5 : (i % 4 ? 19 : 24);
        pts += `${i ? 'L' : 'M'}${n1(32 + Math.cos(a) * r)} ${n1(33 + Math.sin(a) * r)}`;
      }
      return `${halo(lit, 32, 33, 28)}<path d="${pts}Z" ${F(lit ? 'volt' : 'paper-2')}/>
${lit ? `<circle cx="12" cy="14" r="1.8" ${FN('volt')}/><circle cx="53" cy="50" r="1.6" ${FN('amber')}/><circle cx="52" cy="13" r="1.3" ${FN('volt')}/>` : ''}
${face(32, 32, lit, { s: 0.8 })}`;
    },
  },
  // 11 lantern — فانوس
  {
    name: 'فانوس', tile: 'sky-top',
    draw: (lit) => `${halo(lit, 32, 32, 26)}
<circle cx="32" cy="8" r="3.2" ${S('ink', 2.2)}/>
<path d="M22 19L32 11 42 19z" ${F('rock')}/>
<path d="M23 19h18l5 8v11l-5 7H23l-5-7V27z" ${F(lit ? 'volt' : 'paper-2')}/>
<path d="M27 19v26M37 19v26M18 27h9M37 27h9M18 38h9M37 38h9" ${S('ink', 1.6)}/>
<path d="M23 45h18l-4 6H27z" ${F('rock')}/>
<circle cx="32" cy="54" r="2" ${FN('ink')}/>
${face(32, 30, lit, { s: 0.6 })}`,
  },
];

// neon frame colour per avatar (lit ones switch to volt yellow); a few drawings need lighter
// line colours to read on the dark frame
const ACCENT = ['#27e0ff', '#a57bff', '#ff4f8b', '#3ff0b0'];
const PAL_FIX = { 1: { 'ink-2': '#8fb0e0' }, 4: { 'teal-deep': '#7fdcff', 'ink-2': '#8fb0e0' } };
const palette = (i) => Object.entries({ ...TOK, ...(PAL_FIX[i] || {}) }).map(([k, v]) => `--${k}:${v}`).join(';');
const FRAME = 'M12 1.5H62.5V52L52 62.5H1.5V12Z';

/** SVG string for avatar `index` (0–11) in a cut-corner neon frame. `lit` makes it glow. */
export function avatarSVG(index, { size = 64, lit = false } = {}) {
  try {
    const i = ((Math.floor(+index) || 0) % AVATAR_COUNT + AVATAR_COUNT) % AVATAR_COUNT;
    const a = AVATARS[i];
    const s = Math.max(8, +size || 64);
    const acc = lit ? '#ffe14a' : ACCENT[i % ACCENT.length];
    const frame = `<path d="${FRAME}" style="fill:#0b1030"/>`
      + `<path d="M1.5 40H62.5V52L52 62.5H1.5Z" style="fill:${acc}" opacity="${lit ? 0.2 : 0.1}"/>`
      + `<path d="${FRAME}" style="fill:none;stroke:${acc};stroke-width:2.2;stroke-linejoin:miter"/>`
      + `<path d="M5 22V13.5L13.5 5H22M42 59H50.5L59 50.5V42" style="fill:none;stroke:${acc};stroke-width:1.6" opacity=".7"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${s}" height="${s}" class="lk-avatar${lit ? ' is-lit' : ''}" role="img" aria-label="${a.name}" style="${palette(i)}">${frame}${a.draw(!!lit)}</svg>`;
  } catch (e) {
    console.error(e);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}"><path d="${FRAME}" fill="#0b1030" stroke="#27e0ff" stroke-width="2"/></svg>`;
  }
}

export const AVATAR_NAMES = AVATARS.map((a) => a.name);

// ---------------------------------------------------------------- logo
// The home-page title as an SVG: Changa 800, volt yellow with a warm glow, slightly slanted,
// over a cyan slanted rule. Ids are unique per call so several logos can share a page.
let logoSeq = 0;
export function logoSVG({ width = 280 } = {}) {
  try {
    const VBW = 340, VBH = 170;
    const id = 'lkl' + (++logoSeq) + Math.random().toString(36).slice(2, 5);
    const h = Math.round((width * VBH) / VBW);
    const word = 'لخبطة';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VBW} ${VBH}" width="${width}" height="${h}" class="lk-logo" role="img" aria-label="لخبطة"><title>لخبطة</title>
<defs>
<filter id="${id}f" x="-25%" y="-45%" width="150%" height="190%"><feGaussianBlur in="SourceAlpha" stdDeviation="8" result="b"/><feFlood flood-color="#ffaa00" flood-opacity=".7"/><feComposite in2="b" operator="in" result="g"/><feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="${id}r" x="-10%" y="-300%" width="120%" height="700%"><feGaussianBlur stdDeviation="3"/></filter>
<linearGradient id="${id}l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#27e0ff" stop-opacity="0"/><stop offset=".18" stop-color="#27e0ff"/><stop offset=".82" stop-color="#27e0ff"/><stop offset="1" stop-color="#27e0ff" stop-opacity="0"/></linearGradient>
</defs>
<g font-family="Changa, 'Segoe UI', Tahoma, sans-serif" font-weight="800" font-size="118" text-anchor="middle" direction="rtl" transform="skewX(-6) translate(13 0)" aria-hidden="true">
<text x="170" y="118" fill="#05060f" opacity=".9" transform="translate(4 5)">${word}</text>
<text x="170" y="118" fill="#ffe14a" filter="url(#${id}f)">${word}</text>
</g>
<g aria-hidden="true"><path d="M74 146H290L280 152H64Z" fill="url(#${id}l)" filter="url(#${id}r)"/><path d="M74 146H290L280 152H64Z" fill="url(#${id}l)"/></g>
</svg>`;
  } catch (e) {
    console.error(e);
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';
  }
}
