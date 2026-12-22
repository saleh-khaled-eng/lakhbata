// The in-game Arabic keyboard. Never uses <input>: the system keyboard must not open.
// Only taps/clicks on the on-screen keys type: a physical keyboard does nothing here (§12.9).
//
//   const kb = createKeyboard(el, { mode, seed, pressCount, text, glitch, onChange, onSubmit });
//   kb.setEnabled(false); kb.setGlitch(true); kb.destroy();
//
// `glitch` (the player was attacked, §12.9): about every 3 s the letters distort for ~0.6 s
// (RGB split, tear lines, letters dropping out). Purely visual: keys stay pressable throughout.
//
// mode 'auto' («بيتبدل لوحده», §12.10 G): the whole keyboard reshuffles by itself every
// AUTO_SHUFFLE_MS, pressed or not. The step comes from server time since q.startsAt (opts.startsAt,
// opts.now), so every phone shows the same layout. A short warning tick ~600 ms before each change.

import { layoutFor, ALL_LETTERS, autoStep } from '../../shared/keyboard.js';
import { AUTO_SHUFFLE_MS } from '../../shared/protocol.js';
import { sfx, buzz } from './libs.js';

const MAX_LEN = 30;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const LETTERS = new Set(ALL_LETTERS);

export function createKeyboard(root, opts) {
  let { mode = 'normal', seed = 0, pressCount = 0, text = '' } = opts;
  const onChange = opts.onChange || (() => {});
  const onSubmit = opts.onSubmit || (() => {});
  let enabled = true;
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const startsAt = Number(opts.startsAt) || nowFn();
  let step = mode === 'auto' ? autoStep(nowFn(), startsAt, AUTO_SHUFFLE_MS) : 0;
  let layout = layoutFor(mode, seed, mode === 'auto' ? step : pressCount);
  let glitchT = 0, glitchOffT = 0, autoT = 0, warnOffT = 0;

  root.classList.add('kb');
  root.dataset.mode = mode;
  root.setAttribute('dir', 'rtl');
  root.innerHTML = `
    <div class="kb-tear" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="kb-grid" role="group" aria-label="الحروف"></div>
    <div class="kb-bottom">
      <button type="button" class="key fn del" data-fn="del" aria-label="امسح حرف">
        <span class="cap"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 5h11v14H9l-6-7z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="m12 9 5 6m0-6-5 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></span>
      </button>
      <button type="button" class="key fn space" data-fn="space" aria-label="مسافة"><span class="cap">مسافة</span></button>
      <button type="button" class="key fn send" data-fn="send" aria-label="إرسال الإجابة"><span class="cap">إرسال</span></button>
    </div>`;
  const grid = root.querySelector('.kb-grid');
  const keyEls = new Map();
  for (const ch of ALL_LETTERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'key';
    b.dataset.k = ch;
    b.setAttribute('aria-label', ch);
    b.innerHTML = `<span class="cap">${ch}</span>`;
    keyEls.set(ch, b);
    grid.appendChild(b);
  }
  place(false);
  if (mode === 'auto') {
    root.insertAdjacentHTML('afterbegin', '<div class="kb-auto" aria-hidden="true"><i></i></div>');
    scheduleAuto();
  }

  /** «بيتبدل لوحده»: warn, then reshuffle at the next step boundary (server time), and repeat. */
  function scheduleAuto() {
    clearTimeout(autoT);
    const now = nowFn();
    const nextAt = startsAt + (autoStep(now, startsAt, AUTO_SHUFFLE_MS) + 1) * AUTO_SHUFFLE_MS;
    const warnAt = nextAt - 600;
    const bar = root.querySelector('.kb-auto i');
    if (bar) {
      // a thin fuse that burns down to the next reshuffle
      const left = Math.max(0, nextAt - now);
      bar.getAnimations().forEach((a) => a.cancel());
      bar.animate([{ transform: `scaleX(${(left / AUTO_SHUFFLE_MS).toFixed(3)})` }, { transform: 'scaleX(0)' }], { duration: left, easing: 'linear', fill: 'forwards' });
    }
    if (now < warnAt) autoT = setTimeout(warnAuto, warnAt - now);
    else autoT = setTimeout(shuffleAuto, Math.max(0, nextAt - now));
  }
  function warnAuto() {
    root.classList.add('auto-warn');
    sfx.play('tick');
    clearTimeout(warnOffT);
    warnOffT = setTimeout(() => root.classList.remove('auto-warn'), 900);
    const nextAt = startsAt + (autoStep(nowFn(), startsAt, AUTO_SHUFFLE_MS) + 1) * AUTO_SHUFFLE_MS;
    autoT = setTimeout(shuffleAuto, Math.max(0, nextAt - nowFn()));
  }
  function shuffleAuto() {
    const s = autoStep(nowFn() + 30, startsAt, AUTO_SHUFFLE_MS);   // +30: timers may fire a hair early
    if (s !== step) {
      step = s;
      layout = layoutFor('auto', seed, step);
      place(true);
      root.classList.remove('auto-warn', 'auto-flip'); void root.offsetWidth; root.classList.add('auto-flip');
      setTimeout(() => root.classList.remove('auto-flip'), 420);
    }
    scheduleAuto();
  }

  function place(animate) {
    const first = animate && !reduceMotion()
      ? new Map([...keyEls].map(([ch, el]) => [ch, el.getBoundingClientRect()]))
      : null;
    layout.forEach((row, r) => row.forEach((ch, c) => {
      const el = keyEls.get(ch);
      if (!el) return;
      el.style.gridRow = String(r + 1);
      el.style.gridColumn = String(c + 1);
    }));
    if (!first) return;
    for (const [ch, el] of keyEls) {
      const a = first.get(ch);
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      el.getAnimations().forEach((an) => an.cancel());
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: mode === 'auto' ? 260 : 160, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
    }
  }

  function feedback(el) {
    const cap = el && el.querySelector('.cap');
    if (cap && !reduceMotion()) {
      cap.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.28) translateY(-3px)', offset: 0.35 }, { transform: 'scale(1)' }],
        { duration: 140, easing: 'ease-out' },
      );
    }
    if (el) {
      el.classList.add('down');
      setTimeout(() => el.classList.remove('down'), 90);
    }
    buzz(8);
    sfx.play('key');
  }

  function typeLetter(ch, el) {
    if (!enabled || !LETTERS.has(ch)) return;
    feedback(el || keyEls.get(ch));
    if (text.length >= MAX_LEN) { root.classList.remove('full'); void root.offsetWidth; root.classList.add('full'); return; }
    text += ch;
    if (mode === 'live') {
      pressCount++;
      layout = layoutFor(mode, seed, pressCount);
      place(true);
    }
    onChange(text, pressCount);
  }
  function space(el) {
    if (!enabled) return;
    feedback(el);
    if (!text || text.endsWith(' ') || text.length >= MAX_LEN) return;
    text += ' ';
    onChange(text, pressCount);
  }
  function del(el) {
    if (!enabled) return;
    feedback(el);
    if (!text) return;
    text = text.slice(0, -1);
    onChange(text, pressCount);
  }
  function send(el) {
    if (!enabled) return;
    feedback(el);
    onSubmit(text.trim());
  }

  // pointer handling: instant response on pointerdown, hold-to-repeat on delete
  let repeatT = 0, repeatI = 0;
  const stopRepeat = () => { clearTimeout(repeatT); clearInterval(repeatI); };
  function onDown(e) {
    const el = e.target.closest('.key');
    if (!el || !root.contains(el)) return;
    e.preventDefault();
    if (e.button > 0) return;
    if (el.dataset.k) typeLetter(el.dataset.k, el);
    else if (el.dataset.fn === 'del') {
      del(el);
      stopRepeat();
      repeatT = setTimeout(() => { repeatI = setInterval(() => del(null), 75); }, 420);
    } else if (el.dataset.fn === 'space') space(el);
    else if (el.dataset.fn === 'send') send(el);
  }
  const block = (e) => e.preventDefault();
  root.addEventListener('pointerdown', onDown);
  root.addEventListener('pointerup', stopRepeat);
  root.addEventListener('pointercancel', stopRepeat);
  root.addEventListener('pointerleave', stopRepeat);
  root.addEventListener('contextmenu', block);
  root.addEventListener('click', block);         // keyboard activation of a focused button would double-type
  root.addEventListener('dblclick', block);

  // No physical keyboard handler on purpose (§12.9): the answer is typed only by tapping or
  // clicking the keys above. Key buttons are never focused (pointerdown is prevented), so Enter /
  // Space cannot activate them either, and `click` is blocked anyway.

  // «هجوم» glitch: a short burst every ~3 s (jittered), CSS does the look (.kb.glitching)
  function glitchBurst() {
    root.classList.remove('glitching');
    void root.offsetWidth;
    root.style.setProperty('--gy', `${10 + Math.round(Math.random() * 70)}%`);
    root.classList.add('glitching');
    clearTimeout(glitchOffT);
    glitchOffT = setTimeout(() => root.classList.remove('glitching'), 520 + Math.round(Math.random() * 180));
    glitchT = setTimeout(glitchBurst, 2700 + Math.round(Math.random() * 600));
  }
  function setGlitch(on) {
    clearTimeout(glitchT); clearTimeout(glitchOffT);
    root.classList.toggle('hacked', !!on);
    if (!on) { root.classList.remove('glitching'); return; }
    glitchT = setTimeout(glitchBurst, 900);
  }
  if (opts.glitch) setGlitch(true);

  return {
    get text() { return text; },
    get pressCount() { return pressCount; },
    get step() { return step; },
    setGlitch,
    setEnabled(b) {
      enabled = !!b;
      root.classList.toggle('disabled', !enabled);
      if (!enabled) stopRepeat();
    },
    destroy() {
      stopRepeat();
      clearTimeout(glitchT); clearTimeout(glitchOffT); clearTimeout(autoT); clearTimeout(warnOffT);
      root.removeEventListener('pointerdown', onDown);
    },
  };
}
