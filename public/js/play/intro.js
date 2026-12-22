// §12.10 D/E — what plays over the countdown, in this order:
//   1. the round banner (a ×2 question and/or a hard keyboard), swept in from the right;
//   2. the attack splash on the victim's phone (attacker · swords · you), or «صدّيت هجوم فلان».
// Both live in their own layer with pointer-events: none, so they never block the cards or the
// keyboard, and they never delay the question: if time is short they are shortened or dropped.
import { MODE_LABEL } from '../../shared/keyboard.js';
import { cardIcon } from '../../shared/cards.js';
import { esc, avatarHTML } from './util.js';
import { sfx, buzz } from './libs.js';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Banner lines for a coming question, or [] when it is an ordinary one. */
export function bannerLines(mode, multiplier) {
  const lines = [];
  if (multiplier > 1) lines.push({ cls: 'dbl', html: 'الدور ده دبل <bdi dir="ltr">×2</bdi>' });
  if (mode && mode !== 'normal') lines.push({ cls: `hard m-${mode}`, html: `الدور ده صعب <small>${esc(MODE_LABEL[mode] || '')}</small>` });
  return lines;
}

let layer = null;
let busyUntil = 0;          // performance.now() when the current item ends
let queued = null;          // timer of the item waiting for the banner to finish

function getLayer() {
  if (layer && layer.isConnected) return layer;
  layer = document.createElement('div');
  layer.className = 'intro-layer';
  layer.setAttribute('aria-live', 'assertive');
  (document.querySelector('.poster-inner') || document.body).appendChild(layer);
  return layer;
}

function mount(html, ms) {
  const L = getLayer();
  const el = document.createElement('div');
  el.innerHTML = html;
  const node = el.firstElementChild;
  node.style.setProperty('--ms', `${Math.round(ms)}ms`);
  L.appendChild(node);
  setTimeout(() => node.remove(), ms + 40);
  busyUntil = performance.now() + ms;
  return node;
}

/** Clear whatever is showing (new screen that has nothing to do with it, e.g. the lobby). */
export function clearIntro() {
  clearTimeout(queued);
  queued = null;
  busyUntil = 0;
  if (layer) layer.innerHTML = '';
}

/**
 * Sweep banner. `budgetMs` = time we may use (until the card lock, so the splash still fits).
 * Nominal 2500 ms; compressed down to 450 ms; skipped below that.
 */
export function showRoundBanner({ mode, multiplier, budgetMs = 2500 }) {
  const lines = bannerLines(mode, multiplier);
  if (!lines.length) return 0;
  const ms = Math.min(2500, Math.max(0, budgetMs));
  if (ms < 450) return 0;
  const html = `<div class="rbanner${lines.length > 1 ? ' two' : ''}${reduceMotion() ? ' still' : ''}" role="status">
      <i class="rb-bolt" aria-hidden="true"></i>
      ${lines.map((l) => `<b class="rb-line ${l.cls}">${l.html}</b>`).join('')}
    </div>`;
  mount(html, ms);
  sfx.play('thunder');
  return ms;
}

/**
 * Attack splash on the victim's phone. Waits for the banner to finish, then about 2.5 s
 * (less if the question is about to start; a short floor so it is still readable).
 */
export function showAttackSplash({ attacker, victim, blocked, untilMs = 2500 }) {
  clearTimeout(queued);
  const wait = Math.max(0, busyUntil - performance.now());
  const go = () => {
    queued = null;
    const ms = Math.max(900, Math.min(2500, untilMs - wait));
    const a = attacker || {};
    const v = victim || {};
    const msg = blocked
      ? `صدّيت هجوم <b>${esc(a.name || 'حد')}</b>`
      : `<b>${esc(a.name || 'حد')}</b> هجم عليك!`;
    const html = `<div class="asplash${blocked ? ' def' : ''}${reduceMotion() ? ' still' : ''}" role="alert">
        <div class="as-row">
          <span class="as-p as-from">${avatarHTML(a.avatar, { size: 64 })}<small>${esc(a.name || '')}</small></span>
          <span class="as-ico">${cardIcon(blocked ? 'shield' : 'short', 56)}</span>
          <span class="as-p as-to">${avatarHTML(v.avatar, { size: 64 })}<small>إنت</small></span>
        </div>
        <div class="as-msg glitch-txt" data-t="${esc(blocked ? `صدّيت هجوم ${a.name || 'حد'}` : `${a.name || 'حد'} هجم عليك!`)}">${msg}</div>
      </div>`;
    mount(html, ms);
    if (blocked) { sfx.play('correct'); buzz(30); } else { sfx.play('zap'); buzz([60, 40, 120]); }
  };
  if (wait > 40) queued = setTimeout(go, wait);
  else go();
}
