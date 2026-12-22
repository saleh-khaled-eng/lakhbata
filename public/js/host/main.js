// «لخبطة» — big-screen display. Joins the room as `display` and renders purely from the
// latest snapshot. Dev: host.html?mock=1 scripts a whole game without a server
// (&phase=question|reveal|leaderboard|final jumps ahead, &fast=1 speeds up, key "n" skips a step).

import { connect } from '../../shared/net.js';
import { ROLE, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../../shared/protocol.js';
import { mountScene, logoSVG } from '../../shared/art.js';
import { fx, sfx } from '../../shared/fx.js';
import { SCREENS } from './screens.js';
import { cardIcon } from '../../shared/cards.js';
import { esc, sceneFor, screenKey } from './util.js';
import { queueHit, clearIntro } from './intro.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const stage = $('stage');
const qs = new URLSearchParams(location.search);
const MOCK = qs.get('mock') === '1';
const codeRe = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
let code = (qs.get('code') || '').toUpperCase().trim();
if (MOCK && !code) code = 'K7QX';

// ---------------------------------------------------------------- scene + chrome
const scene = mountScene($('scene'), { variant: 'day', dense: true, intensity: 0.3 });
$('hud-logo').innerHTML = logoSVG({ width: 150 });

const ICON_SOUND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
const ICON_MUTED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M17 9l5 6M22 9l-5 6"/></svg>';
const ICON_FULL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const ICON_EXIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

const btnMute = $('btn-mute');
const btnFull = $('btn-full');
function paintMute() {
  btnMute.innerHTML = sfx.muted ? ICON_MUTED : ICON_SOUND;
  btnMute.classList.toggle('off', sfx.muted);
  btnMute.title = sfx.muted ? 'شغّل الصوت' : 'اكتم الصوت';
}
function paintFull() {
  const on = !!document.fullscreenElement;
  btnFull.innerHTML = on ? ICON_EXIT : ICON_FULL;
  btnFull.title = on ? 'اخرج من ملء الشاشة' : 'ملء الشاشة';
}
function toggleFull() {
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  } catch {}
}
btnMute.addEventListener('click', () => { sfx.setMuted(!sfx.muted); paintMute(); setTimeout(() => paintHint(), 120); });
btnFull.addEventListener('click', toggleFull);
document.addEventListener('fullscreenchange', paintFull);
paintMute(); paintFull();

// sound needs a user gesture (autoplay policy). fx.js listens to every gesture itself and keeps
// trying until the audio really runs (also after the tab was hidden); the hint stays until then.
const hint = $('sound-hint');
function paintHint() {
  const st = sfx.state();
  hint.hidden = sfx.muted || st.unlocked;
}
function unlock() { sfx.unlock(); setTimeout(paintHint, 120); }
paintHint();
setInterval(paintHint, 1000);
hint.addEventListener('click', () => { if (sfx.muted) { sfx.setMuted(false); paintMute(); } unlock(); });
addEventListener('pointerup', unlock, { capture: true });
addEventListener('keydown', (e) => {
  unlock();
  if (e.target && e.target.tagName === 'INPUT') return;
  if (e.key === 'm' || e.key === 'M') { sfx.setMuted(!sfx.muted); paintMute(); }
  if (e.key === 'f' || e.key === 'F') toggleFull();
});

// keep the TV awake
let wakeLock = null;
async function keepAwake() {
  try {
    if (document.visibilityState !== 'visible' || !navigator.wakeLock || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', keepAwake);
addEventListener('pointerdown', keepAwake);

// ---------------------------------------------------------------- toasts (card events)
function toast(html, cls = '', ms = 3600) {
  const t = document.createElement('div');
  t.className = `toast ${cls}`;
  t.innerHTML = html;
  const box = $('toasts');
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 450); }, ms);
}

// ---------------------------------------------------------------- render
const ctx = {
  app, stage, scene, fx, sfx, code,
  now: () => Date.now(),
  state: null,
  hits: {},   // q index → { targetPid: { from, blocked } } from `hit` events (the question screen marks them)
};
let screen = null;
let key = null;
let sceneSig = '';
let litTimer = null;

function nameOf(pid) {
  const p = ctx.state && (ctx.state.players || []).find((x) => x.pid === pid);
  return p ? p.name : 'حد';
}

function updateScene(s) {
  const sc = sceneFor(s);
  const sig = `${sc.variant}|${sc.intensity.toFixed(2)}|${sc.lit}`;
  if (sig === sceneSig) return;
  sceneSig = sig;
  scene.setIntensity(sc.intensity);
  scene.setVariant(sc.variant);
  clearTimeout(litTimer);
  if (sc.lit) litTimer = setTimeout(() => scene.lightCity(true), 1300);
  else scene.lightCity(false);
}

function updateHud(s) {
  const mid = $('hud-mid');
  document.querySelector('.hud').classList.toggle('in-lobby', !s || s.phase === 'lobby');
  const cc = $('hud-code');
  if (!s || s.phase === 'lobby') {
    mid.innerHTML = '';
    cc.hidden = true;
    return;
  }
  cc.hidden = false;
  cc.innerHTML = `رقم اللعبة <span class="ltr">${esc(s.code || code)}</span>`;
  const r = s.round;
  if (s.phase === 'final' || !r) { mid.innerHTML = '<span class="chip volt">النهاية</span>'; return; }
  if (s.phase === 'countdown' || s.phase === 'question') { mid.innerHTML = ''; return; } // the screen itself shows it big
  const cat = (s.categories || []).find((c) => c.id === r.categoryId);
  const q = s.q || {};
  mid.innerHTML = `<span class="chip">سؤال ${(q.index || 0) + 1} من ${q.total || 1}</span>`
    + `<span class="chip light">${cat && cat.icon ? esc(cat.icon) + ' ' : ''}${esc(r.categoryName || (cat && cat.name) || '')}</span>`
    + (r.multiplier > 1 ? `<span class="chip hot">النقاط ×${r.multiplier}</span>` : '');
}

function render(s) {
  if (!s || typeof s !== 'object') return;
  ctx.state = s;
  const k = screenKey(s);
  if (k !== key) {
    try { screen && screen.destroy && screen.destroy(); } catch (e) { console.error(e); }
    screen = null;
    stage.innerHTML = '';
    key = k;
    if (s.phase === 'lobby' || s.phase === 'final') clearIntro();
    if (s.phase === 'lobby') ctx.hits = {};   // play again (§12.10 I)
    const fn = SCREENS[s.phase] || SCREENS.lobby;
    try { screen = fn(stage, s, ctx); } catch (e) { console.error(e); }
  } else {
    try { screen && screen.update && screen.update(s); } catch (e) { console.error(e); }
  }
  try { updateHud(s); updateScene(s); } catch (e) { console.error(e); }
}

function onEvent(ev) {
  if (!ev || !ev.kind) return;
  try { screen && screen.onEvent && screen.onEvent(ev); } catch (e) { console.error(e); }
  if (ev.kind === 'card' && ev.from != null) {
    const from = esc(nameOf(ev.from));
    const to = esc(nameOf(ev.to));
    // §12.10 D: the display hears about an attack at the card lock in the countdown (`hit`, blocked
    // or not) and shows the pair attacker · icon · victim; shields stay secret until they block
    // something; boosts are announced when used
    if (ev.card === 'short' && ev.hit) {
      const qi = ctx.state && ctx.state.q ? ctx.state.q.index : -1;
      (ctx.hits[qi] ||= {})[ev.to] = { from: ev.from, blocked: !!ev.blocked };
      const playerOf = (pid) => (ctx.state && (ctx.state.players || []).find((x) => x.pid === pid)) || { name: nameOf(pid), avatar: 0 };
      queueHit(ctx, ev, playerOf);
    } else if (ev.card === 'boost') {
      toast(`<span class="big ico boost">${cardIcon('boost', 44)}</span><span class="txt"><b>${from}</b> ضاعف نقاطه في السؤال الجاي</span>`, 'boost');
      sfx.play('card');
    }
  }
}

const statusText = { connecting: 'بنوصّل الشاشة…', reconnecting: 'الاتصال فصل… بنوصّل تاني', closed: 'الاتصال اتقفل' };
function onStatus(st) {
  const el = $('net-status');
  const t = statusText[st] || '';
  el.innerHTML = t ? `<span class="chip hot">${t}</span>` : '';
}

// ---------------------------------------------------------------- code entry
function entryScreen(prefill = '', err = '') {
  key = 'entry';
  document.querySelector('.hud').classList.add('in-lobby');
  stage.innerHTML = `<section class="screen entry">
  <div class="entry-logo">${logoSVG({ width: 440 })}</div>
  <form class="card" id="entry-form" autocomplete="off">
    <h2>اكتب رقم اللعبة</h2>
    <input id="code-in" maxlength="${ROOM_CODE_LENGTH}" inputmode="text" spellcheck="false" aria-label="رقم اللعبة" value="${esc(prefill)}" placeholder="ABCD">
    <button class="btn" type="submit">وصّل الشاشة</button>
    <div class="or">أو</div>
    <button class="btn secondary" type="button" id="new-room">ابدأ لعبة جديدة</button>
    <div class="err" id="entry-err">${esc(err)}</div>
  </form>
</section>`;
  const inp = $('code-in');
  const errEl = $('entry-err');
  inp.focus();
  inp.addEventListener('input', () => {
    inp.value = inp.value.toUpperCase().replace(new RegExp(`[^${ROOM_CODE_ALPHABET}]`, 'g'), '').slice(0, ROOM_CODE_LENGTH);
    errEl.textContent = '';
  });
  $('entry-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = inp.value.trim().toUpperCase();
    if (!codeRe.test(c)) { errEl.textContent = 'رقم اللعبة 4 حروف/أرقام زي اللي ظاهر على موبايل صاحب اللعبة'; return; }
    const ok = await roomExists(c);
    if (ok === false) { errEl.textContent = 'مفيش لعبة بالرقم ده… اتأكد منه'; return; }
    location.search = `?code=${c}`;
  });
  $('new-room').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      if (res.status === 429) { errEl.textContent = 'طلبات كتير من نفس الشبكة، استنى دقيقة وجرّب تاني'; return; }
      const j = await res.json();
      if (j && j.code) { location.search = `?code=${j.code}`; return; }
      throw new Error('no code');
    } catch { errEl.textContent = 'مش قادرين نبدأ لعبة دلوقتي… جرّب تاني'; }
  });
}

async function roomExists(c) {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(c)}`, { cache: 'no-store' });
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.exists !== false;
  } catch { return null; } // unknown: try to connect anyway
}

// ---------------------------------------------------------------- boot
async function boot() {
  if (MOCK) {
    const { createMockNet } = await import('./mock.js');
    net = createMockNet({
      code, params: qs, onError,
      onState: (s) => { if (!stopped) render(s); },
      onEvent: (ev) => { if (!stopped) onEvent(ev); },
      onStatus: (st) => { if (!stopped) onStatus(st); },
    });
    ctx.now = net.now;
    app.insertAdjacentHTML('beforeend', '<span class="chip dev-badge">تجربة (mock) — n للخطوة الجاية</span>');
    return;
  }
  if (!codeRe.test(code)) { entryScreen(code); return; }
  const exists = await roomExists(code);
  if (exists === false) { entryScreen(code, 'مفيش لعبة بالرقم ده… اتأكد منه أو ابدأ لعبة جديدة'); return; }
  net = connect({
    code,
    role: ROLE.DISPLAY,
    onState: (s) => { if (!stopped) render(s); },
    onEvent: (ev) => { if (!stopped) onEvent(ev); },
    onStatus: (st) => { if (!stopped) onStatus(st); },
    onError,
  });
  ctx.now = net.now;
  keepAwake();
}

let net = null;
let stopped = false;
function onError(e) {
  const c = e && e.code;
  if (FATAL.has(c)) {
    // this connection is over: stop for good (no reconnect loop) and explain
    stopped = true;
    try { net && net.close(); } catch {}
    $('net-status').innerHTML = '';
    try { screen && screen.destroy && screen.destroy(); } catch {}
    screen = null;
    if (c === 'no_room') entryScreen(code, 'مفيش لعبة بالرقم ده… اتأكد منه أو ابدأ لعبة جديدة');
    else stopScreen(c);
    return;
  }
  const msg = e && /[؀-ۿ]/.test(String(e.message || '')) ? e.message : 'حصلت مشكلة صغيرة… كمّلين';
  toast(`<span class="txt">${esc(msg)}</span>`, 'blocked', 3000);
}

const FATAL = new Set(['no_room', 'kicked', 'room_full', 'replaced']);
const STOP_TEXT = {
  replaced: ['الشاشة اتفتحت في مكان تاني', 'شاشة العرض دي اتفتحت في تبويب أو جهاز تاني، فوقفناها هنا عشان الاتنين ما يتخانقوش.'],
  kicked: ['الشاشة اتفصلت', 'صاحب اللعبة فصل شاشة العرض دي.'],
  room_full: ['اللعبة مليانة', 'اللعبة فيها 16 لاعب خلاص.'],
};
function stopScreen(c) {
  key = 'stop';
  document.querySelector('.hud').classList.add('in-lobby');
  $('hud-mid').innerHTML = '';
  $('hud-code').hidden = true;
  const [title, body] = STOP_TEXT[c] || ['الاتصال اتقفل', 'حصلت مشكلة في الاتصال باللعبة.'];
  stage.innerHTML = `<section class="screen entry stop">
  <div class="entry-logo">${logoSVG({ width: 440 })}</div>
  <div class="card">
    <h2>${esc(title)}</h2>
    <p class="stop-body">${esc(body)}</p>
    ${c === 'replaced' ? '<button class="btn" type="button" id="stop-here">كمّل هنا</button>' : ''}
    <button class="btn secondary" type="button" id="stop-other">وصّل لعبة تانية</button>
  </div>
</section>`;
  const here = $('stop-here');
  if (here) here.addEventListener('click', () => location.reload());
  $('stop-other').addEventListener('click', () => { location.search = ''; });
}
boot().catch((e) => console.error(e));
