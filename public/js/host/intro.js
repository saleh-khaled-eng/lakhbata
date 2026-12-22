// «لخبطة» host — §12.10 D/E on the TV, in the same order as on the phones:
//   1. the round banner (×2 and/or a hard keyboard) sweeps in as the countdown opens;
//   2. then, at the card lock, every attack as a pair: attacker · swords (or shield) · victim.
// Own layer, pointer-events: none; shortened or dropped when the countdown is short.
import { avatarSVG } from '../../shared/art.js';
import { MODE_LABEL } from '../../shared/keyboard.js';
import { cardIcon } from '../../shared/cards.js';
import { esc } from './util.js';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let layer = null;
let busyUntil = 0;
let pending = [];
let flushT = 0;

function getLayer(app) {
  if (layer && layer.isConnected) return layer;
  layer = document.createElement('div');
  layer.className = 'intro-layer';
  (app || document.body).appendChild(layer);
  return layer;
}
function mount(app, html, ms) {
  const box = document.createElement('div');
  box.innerHTML = html;
  const node = box.firstElementChild;
  node.style.setProperty('--ms', `${Math.round(ms)}ms`);
  getLayer(app).appendChild(node);
  setTimeout(() => node.remove(), ms + 40);
  busyUntil = performance.now() + ms;
}

export function clearIntro() {
  clearTimeout(flushT);
  pending = [];
  busyUntil = 0;
  if (layer) layer.innerHTML = '';
}

/** Sweep banner for a special question; `budgetMs` = time until the card lock. */
export function showBanner(ctx, { mode, multiplier, budgetMs = 2500 }) {
  const lines = [];
  if (multiplier > 1) lines.push(['dbl', 'الدور ده دبل <bdi dir="ltr">×2</bdi>']);
  if (mode && mode !== 'normal') lines.push([`hard m-${mode}`, `الدور ده صعب <small>${esc(MODE_LABEL[mode] || '')}</small>`]);
  if (!lines.length) return 0;
  const ms = Math.min(2500, Math.max(0, budgetMs));
  if (ms < 450) return 0;
  mount(ctx.app, `<div class="rbanner${lines.length > 1 ? ' two' : ''}${reduceMotion() ? ' still' : ''}" role="status"><i class="rb-bolt" aria-hidden="true"></i>${lines.map(([c, h]) => `<b class="rb-line ${c}">${h}</b>`).join('')}</div>`, ms);
  ctx.sfx.play('thunder');
  if (!reduceMotion()) ctx.fx.lightning(ctx.app, { intensity: multiplier > 1 ? 1.1 : 0.75 });
  return ms;
}

/**
 * One attack (`hit` event). Attacks of the same lock arrive together: they are gathered for a
 * moment and shown as one panel of pairs, after the banner.
 */
export function queueHit(ctx, ev, playerOf) {
  pending.push({ from: playerOf(ev.from), to: playerOf(ev.to), blocked: !!ev.blocked });
  clearTimeout(flushT);
  flushT = setTimeout(() => flush(ctx), 120);
}

function flush(ctx) {
  const items = pending.splice(0);
  if (!items.length) return;
  const wait = Math.max(0, busyUntil - performance.now());
  setTimeout(() => {
    const s = ctx.state;
    const left = s && s.phase === 'countdown' && s.q ? s.q.startsAt - ctx.now() : 2600;
    const ms = Math.max(1000, Math.min(2600, left));
    const pair = (it, i) => `<div class="as-pair${it.blocked ? ' def' : ''}" style="--i:${i}">
        <span class="as-p">${avatarSVG(it.from ? it.from.avatar : 0, { size: 84 })}<small>${esc(it.from ? it.from.name : '')}</small></span>
        <span class="as-ico">${cardIcon(it.blocked ? 'shield' : 'short', 64)}</span>
        <span class="as-p">${avatarSVG(it.to ? it.to.avatar : 0, { size: 84 })}<small>${esc(it.to ? it.to.name : '')}</small></span>
        <span class="as-what">${it.blocked ? 'صدّ الهجوم' : 'هجم عليه'}</span>
      </div>`;
    mount(ctx.app, `<div class="asplash tv${items.length > 3 ? ' many' : ''}${reduceMotion() ? ' still' : ''}" role="status">${items.map(pair).join('')}</div>`, ms);
    ctx.sfx.play('card');
    if (items.some((x) => !x.blocked)) {
      setTimeout(() => ctx.sfx.play('zap'), 200);
      if (!reduceMotion()) ctx.fx.shake(ctx.app, 380);
    }
  }, wait);
}
