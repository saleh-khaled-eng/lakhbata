// «لخبطة» — phone screen. Renders every phase purely from the latest snapshot.
import { connect } from '../../shared/net.js';
import { PHASE, C2S, EVENT } from '../../shared/protocol.js';
import { loadLibs, fx, sfx, art, buzz } from './libs.js';
import { $, esc, toast, store, fallbackSceneSVG, avatarHTML } from './util.js';
import { cardIcon, CARD_INFO } from '../../shared/cards.js';
import { joinScreen, messageScreen, loadingScreen } from './join.js';
import { lobbyScreen } from './lobby.js';
import { countdownScreen, questionScreen, attackTargets, canAttack } from './round.js';
import { showAttackSplash, clearIntro } from './intro.js';
import { revealScreen, boardScreen, finalScreen } from './results.js';

const params = new URLSearchParams(location.search);
const MOCK = params.get('mock') === '1';
const code = (params.get('code') || (MOCK ? 'TEST' : '')).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

const app = $('#app');
const inner = $('.poster-inner');

const ERR_TEXT = {
  room_full: 'اللعبة مليانة، فيها 16 لاعب خلاص.',
  bad_name: 'الاسم ده مش نافع، جرّب اسم تاني.',
  game_running: 'اللعبة شغّالة بالفعل، هتدخل تكمّل معاهم.',
  not_host: 'الحركة دي لصاحب اللعبة بس.',
  bad_request: 'حصلت مشكلة صغيرة، جرّب تاني.',
};

const ctx = {
  code,
  mock: MOCK,
  net: null,
  state: null,
  me: null,
  local: { pending: {}, draft: {}, prevCards: null, receivedCards: null },
  now: () => Date.now(),
  send(type, payload) {
    if (!ctx.net) return false;
    const ok = ctx.net.send(type, payload);
    if (!ok) toast('النت فاصل، استنى ثانية وجرّب تاني', { kind: 'bad' });
    return ok;
  },
  playerName(pid) {
    const p = ctx.state && ctx.state.players.find((x) => x.pid === pid);
    return p ? p.name : 'حد';
  },
  player(pid) { return ctx.state && ctx.state.players.find((x) => x.pid === pid); },
  fxFlash(kind) { flash(kind); },
  openPicker() { openPicker(); },
};

/* ---------------- screen manager ---------------- */
let current = null; // { key, screen }

function show(key, factory) {
  if (current && current.key === key) return current.screen;
  if (current && current.screen.destroy) try { current.screen.destroy(); } catch (e) { console.error(e); }
  app.innerHTML = '';
  const el = document.createElement('section');
  el.className = 'screen';
  app.appendChild(el);
  const screen = factory(el, ctx) || {};
  current = { key, screen };
  app.dataset.screen = key.split(':')[0];
  return screen;
}

function screenFor(s) {
  const qi = s.q ? s.q.index : -1;
  switch (s.phase) {
    case PHASE.LOBBY: return ['lobby', lobbyScreen];
    case PHASE.COUNTDOWN: return [`countdown:${qi}`, countdownScreen];
    case PHASE.QUESTION: return [`question:${qi}`, questionScreen];
    case PHASE.REVEAL: return [`reveal:${qi}`, revealScreen];
    case PHASE.LEADERBOARD: return [`board:${qi}`, boardScreen];
    case PHASE.FINAL: return ['final', finalScreen];
    default: return ['unknown', (el) => { el.innerHTML = '<p class="center-msg">مستنيين السيرفر…</p>'; }];
  }
}

function render() {
  const s = ctx.state;
  if (!s) return;
  ctx.me = s.players.find((p) => p.pid === (s.you && s.you.pid)) || null;
  const [key, factory] = screenFor(s);
  const screen = show(key, factory);
  try { screen.update && screen.update(ctx); } catch (e) { console.error(e); }
  document.body.dataset.phase = s.phase;
  updateScene(s);
  updateWakeLock(s);
  checkShorted(s);
  paintPicker();
}

/* ---------------- state + events ---------------- */
function onState(s) {
  const prev = ctx.state;
  ctx.state = s;
  trackCards(prev, s);
  if (prev && prev.phase !== s.phase) onPhaseChange(prev, s);
  render();
}

// §12.9: cards are no longer handed out mid-game, so there is nothing to detect here any more
function trackCards(prev, s) {
  const c = s.you && s.you.cards;
  if (c) ctx.local.prevCards = { ...c };
}

function onPhaseChange(prev, s) {
  if (s.phase === PHASE.LOBBY || s.phase === PHASE.FINAL) clearIntro();
  if (s.phase === PHASE.QUESTION) sfx.play('zap');
  if (s.phase === PHASE.FINAL) sfx.play('win');
}

function onEvent(ev) {
  const s = ctx.state;
  if (!s) return;
  const myPid = s.you && s.you.pid;
  // `answered` events carry correctness: never shown before reveal (§12.3), so ignored here
  if (ev.kind === EVENT.CARD && ev.from != null) {
    // §12.10 D: `hit` = an attack resolved at the card lock in the countdown (sent to everyone); without it =
    // my own card being accepted (attacks and shields are private until then; boosts are public)
    const from = ctx.playerName(ev.from), to = ctx.playerName(ev.to);
    if (ev.hit) {
      if (ev.from === myPid) {
        sfx.play(ev.blocked ? 'wrong' : 'zap');
        toast(ev.blocked ? `${to} كان معاه دفاع وصدّ هجومك` : `هجومك على ${to} نجح!`, { kind: ev.blocked ? 'bad' : 'ok', ms: 2600 });
      } else if (ev.to !== myPid) {
        toast(ev.blocked ? `${to} صدّ هجوم ${from}` : `${from} هجم على ${to}!`, { ms: 2400 });
      }
      // the target is told by the splash (checkShorted), driven by the snapshot
    } else if (ev.from === myPid) {
      sfx.play('card');
      if (ev.card === 'short') {
        closePicker();
        toast(`هتهجم على ${to} في السؤال الجاي${ev.bonus ? ' (هجوم زيادة)' : ''}`, { kind: 'ok', ms: 2600 });
      } else if (ev.card === 'shield') toast('الدفاع شغّال: هتصدّ أي هجوم عليك', { kind: 'ok', ms: 2600 });
      else if (ev.card === 'boost') toast('تمام! نقاطك \u2066×2\u2069 في السؤال الجاي', { kind: 'ok' });
    }
  } else if (ev.kind === EVENT.JOINED && s.phase === PHASE.LOBBY && ev.pid !== myPid) {
    sfx.play('join');
  }
  if (current && current.screen.onEvent) try { current.screen.onEvent(ev, ctx); } catch (e) { console.error(e); }
}

// errors that end this connection for good: stop the socket (no reconnect loop) and explain
const FATAL = {
  kicked: { title: 'خرجت من اللعبة', body: 'صاحب اللعبة طلّعك منها.', action: 'home' },
  no_room: { title: 'اللعبة مش موجودة', body: 'مفيش لعبة بالرقم ده، اتأكد من رقم اللعبة.', action: 'homeAndRetry' },
  room_full: { title: 'اللعبة مليانة', body: 'اللعبة فيها 16 لاعب خلاص، استنى حد يخرج وجرّب تاني.', action: 'homeAndRetry' },
  locked: { title: 'الغرفة مقفولة', body: 'صاحب اللعبة قفل الغرفة على اللي جواها. اطلب منه يفتحها وجرّب تاني.', action: 'homeAndRetry' },
  replaced: { title: 'اللعبة اتفتحت في مكان تاني', body: 'نفس اللاعب اتفتح في صفحة أو موبايل تاني، فوقفناه هنا عشان ما يحصلش لخبطة.', action: 'here' },
};
const hasArabic = (t) => /[؀-ۿ]/.test(String(t || ''));

function onError(err) {
  const code = err && err.code;
  const msg = ERR_TEXT[code] || (hasArabic(err && err.message) ? err.message : 'حصلت مشكلة، جرّب تاني');
  if (code === 'bad_name') {
    stopNet();
    startJoin(msg);
    return;
  }
  if (FATAL[code]) {
    stopNet();
    show('fatal:' + code, messageScreen(FATAL[code]));
    return;
  }
  toast(msg, { kind: code === 'game_running' ? '' : 'bad', ms: 3200 });
  if (pickerOpen && pickerSent) { pickerSent = null; paintPicker(); }   // refused attack: pick again
}

/* ---------------- connection ---------------- */
const pill = $('#status');
function onStatus(st) {
  const map = {
    connecting: ['بيتصل…', 'wait'],
    open: ['متصل', 'ok'],
    reconnecting: ['بنرجّع الاتصال…', 'bad'],
    closed: ['الاتصال اتقفل', 'bad'],
  };
  const [t, k] = map[st] || map.connecting;
  pill.className = 'pill ' + k;
  pill.hidden = false;
  pill.querySelector('.txt').textContent = t;
}

function stopNet() {
  if (ctx.net) try { ctx.net.close(); } catch {}
  ctx.net = null;
  ctx.state = null;
  pill.hidden = true;
  updateWakeLock({ phase: PHASE.LOBBY });
}

async function startNet(profile) {
  store.setProfile(profile);
  store.setLastRoom(code);
  show('loading', loadingScreen('بندخّلك اللعبة…'));
  const opts = { code, name: profile.name, avatar: profile.avatar, onState, onEvent, onStatus, onError };
  if (MOCK) {
    const { connectMock } = await import('./mock.js');
    ctx.net = connectMock(opts, params);
  } else {
    ctx.net = connect(opts);
  }
  ctx.now = () => ctx.net.now();
}

function startJoin(errorMsg) {
  show('join' + (errorMsg ? ':e' : ''), joinScreen({
    code,
    profile: store.profile(),
    error: errorMsg,
    onJoin: (p) => startNet(p),
  }));
}

async function boot() {
  $('#code-chip').textContent = code || '----';
  if (!code || code.length !== 4) {
    show('nocode', messageScreen({ title: 'فين رقم اللعبة؟', body: 'اللينك ناقص رقم اللعبة. ارجع للرئيسية وادخل بالرقم (4 حروف وأرقام).', action: 'home' }));
    return;
  }
  if (!MOCK) {
    try {
      const r = await fetch(`/api/rooms/${encodeURIComponent(code)}`, { cache: 'no-store' });
      if (r.status === 404) {
        show('noroom', messageScreen({ title: 'اللعبة دي مش موجودة', body: `مفيش لعبة برقم «${esc(code)}». اتأكد من الرقم أو ابدأ لعبة جديدة.`, action: 'home' }));
        return;
      }
      if (r.status === 429) toast('طلبات كتير من نفس الشبكة، استنى دقيقة وجرّب تاني', { kind: 'bad', ms: 5000 });
    } catch { /* offline / server busy: try the socket anyway */ }
  }
  const profile = store.profile();
  if (profile && profile.name && store.lastRoom() === code) startNet(profile); // refresh mid-game → straight back to the seat
  else startJoin();
}

/* ---------------- background scene ---------------- */
let sceneApi = null;
let sceneVariant = '';
function mountScene() {
  const el = $('#scene');
  sceneApi = art.mountScene(el, { variant: 'day', dense: false });
  if (!sceneApi) el.innerHTML = fallbackSceneSVG();
}
function updateScene(s) {
  const v = s.phase === PHASE.FINAL ? 'night' : (s.phase === PHASE.LOBBY ? 'day' : 'storm');
  if (v === sceneVariant) return;
  sceneVariant = v;
  inner.dataset.scene = v;
  if (sceneApi) {
    try { sceneApi.setVariant && sceneApi.setVariant(v); } catch {}
    try { sceneApi.lightCity && sceneApi.lightCity(v === 'night'); } catch {}
  }
}

/* ---------------- effects fallbacks ---------------- */
function flash(kind) {
  if (kind === 'ok') {
    if (fx.available) fx.lightning(inner, { intensity: 0.8 });
    else cssFx('fx-flash');
  } else if (kind === 'bad') {
    if (fx.available) fx.shake(inner, 350);
    else cssFx('fx-shake');
  } else if (kind === 'short') {
    if (fx.available) fx.shortCircuit(inner);
    cssFx('fx-short');
  }
}
function cssFx(cls) {
  inner.classList.remove(cls);
  void inner.offsetWidth;
  inner.classList.add(cls);
  setTimeout(() => inner.classList.remove(cls), 900);
}

/* ---------------- attacked / defended splash (§12.10 D) ---------------- */
// Shown on the victim's phone as soon as the attack resolves (the card lock, inside the countdown),
// after the round banner. Centre screen, glitchy, ~1.5 s; pointer-events: none, so it never blocks
// or delays the keyboard. A phone that (re)joins during the question still gets it once.
let shortedShown = null;
function checkShorted(s) {
  const y = s.you;
  const live = s.phase === PHASE.COUNTDOWN || s.phase === PHASE.QUESTION;
  const key = y && live && (y.shorted || y.blocked_by) && s.q ? `${s.q.index}:${y.shorted ? 'a' : 'b'}` : null;
  if (!key) { if (!live) shortedShown = null; return; }
  if (shortedShown === key) return;
  shortedShown = key;
  const fromPid = y.shorted ? y.shorted_by : y.blocked_by;
  const from = ctx.player(fromPid) || { name: ctx.playerName(fromPid) };
  const me = ctx.me || {};
  const untilMs = s.phase === PHASE.COUNTDOWN ? s.q.startsAt - ctx.now() : 2500;
  showAttackSplash({ attacker: { name: from.name, avatar: from.avatar }, victim: { name: me.name, avatar: me.avatar }, blocked: !y.shorted, untilMs });
  if (y.shorted) flash('short');
}

/* ---------------- «هجوم» target picker (§12.9) ---------------- */
// Lives outside #app so it stays open when the leaderboard turns into the countdown.
let pickerOpen = false;
let pickerEl = null;
let pickerSent = null; // { pid, at }
function openPicker() {
  const s = ctx.state;
  if (!s || !canAttack(s, ctx.now())) return;
  pickerOpen = true;
  pickerSent = null;
  sfx.play('card');
  paintPicker();
}
function closePicker() {
  pickerOpen = false;
  pickerSent = null;
  if (pickerEl) { pickerEl.remove(); pickerEl = null; }
}
function paintPicker() {
  const s = ctx.state;
  if (!pickerOpen) return;
  if (!s || (s.phase !== PHASE.LEADERBOARD && s.phase !== PHASE.COUNTDOWN) || (s.you && s.you.attacking) || !canAttack(s, ctx.now())) { closePicker(); return; }
  if (!pickerEl) {
    pickerEl = document.createElement('div');
    pickerEl.className = 'picker';
    inner.appendChild(pickerEl);
    pickerEl.addEventListener('click', (e) => {
      if (e.target === pickerEl || e.target.closest('[data-act="pk-close"]')) { closePicker(); return; }
      const b = e.target.closest('[data-act="pk-pick"]');
      if (!b || b.disabled) return;
      if (ctx.send(C2S.USE_CARD, { card: 'short', target: b.dataset.pid })) {
        pickerSent = { pid: b.dataset.pid, at: Date.now() };
        paintPicker();
        setTimeout(() => { if (pickerSent && Date.now() - pickerSent.at >= 2400) { pickerSent = null; paintPicker(); } }, 2500);
      }
    });
  }
  const y = s.you || {};
  const bonus = y.bonusAttacks || 0;
  const list = attackTargets(s).map((p) => {
    const why = p.safe ? 'اتهجم عليه في السؤال اللي فات' : '';
    const wait = pickerSent && pickerSent.pid === p.pid;
    return `<li><button type="button" class="pk-p${p.safe ? ' off' : ''}${wait ? ' wait' : ''}" data-act="pk-pick" data-pid="${esc(p.pid)}" ${p.safe || pickerSent ? 'disabled' : ''}>
        ${avatarHTML(p.avatar, { size: 34 })}
        <span class="pk-n"><b>${esc(p.name)}</b><small>${why ? esc(why) : `المركز ${p.rank}`}</small></span>
        ${wait ? '<span class="pk-go">…</span>' : ''}
      </button></li>`;
  }).join('');
  const html = `<div class="pk" role="dialog" aria-modal="true" aria-label="هتهجم على مين؟">
      <div class="pk-head"><span class="pk-ico">${cardIcon('short', 30)}</span><b>هتهجم على مين؟</b>
        <button type="button" class="pk-x" data-act="pk-close" aria-label="اقفل">✕</button></div>
      <p class="pk-sub">${bonus ? `<span class="pk-bonus">إنت الأخير: معاك <bdi dir="ltr">+${bonus}</bdi></span> ` : ''}${esc(CARD_INFO.short.what)}</p>
      <ul class="pk-list">${list}</ul>
    </div>`;
  if (pickerEl.__h !== html) { pickerEl.__h = html; pickerEl.innerHTML = html; }
}

/* ---------------- wake lock ---------------- */
let wakeLock = null;
let wantWake = false;
async function updateWakeLock(s) {
  wantWake = s.phase !== PHASE.LOBBY && s.phase !== PHASE.FINAL;
  if (wantWake && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { wakeLock = null; }
  } else if (!wantWake && wakeLock) {
    try { await wakeLock.release(); } catch {}
    wakeLock = null;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ctx.state) updateWakeLock(ctx.state);
});

/* ---------------- mute + audio unlock ---------------- */
const muteBtn = $('#mute');
function paintMute() {
  const m = sfx.muted;
  muteBtn.setAttribute('aria-pressed', String(m));
  muteBtn.setAttribute('aria-label', m ? 'شغّل الصوت' : 'اكتم الصوت');
  muteBtn.textContent = m ? '🔇' : '🔊';
}
muteBtn.addEventListener('click', () => {
  sfx.setMuted(!sfx.muted);
  store.setMuted(sfx.muted);
  paintMute();
});
sfx.setMuted(store.muted());
paintMute();
window.addEventListener('pointerdown', () => sfx.unlock(), { once: true, capture: true });

/* ---------------- go ---------------- */
// fx/art are optional: give them a moment so avatars/logo render with the real art, then go anyway
Promise.race([loadLibs(), new Promise((r) => setTimeout(r, 1200))]).then(() => {
  sfx.setMuted(store.muted());
  mountScene();
  boot();
});

// tiny hook for debugging in the console / mock driver
window.__lakhbata = ctx;
