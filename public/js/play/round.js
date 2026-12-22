// Countdown + question screens, the timer / overtime strip, the live "who answered" list and the card buttons.
import { C2S } from '../../shared/protocol.js';
import { MODE_NAME, MODE_LABEL, MODE_DESC } from '../../shared/keyboard.js';
import { CARD_INFO, cardIcon } from '../../shared/cards.js';
import { esc, pts, toast, fmtNum } from './util.js';
import { fx, sfx, buzz } from './libs.js';
import { createKeyboard } from './kbd.js';
import { showRoundBanner } from './intro.js';

// plain names (§12.4); MODE_DESC is shared with the display
export const MODE_INFO = {
  normal: { name: MODE_NAME.normal, sub: MODE_DESC.normal },
  rows: { name: MODE_NAME.rows, sub: MODE_DESC.rows },
  full: { name: MODE_NAME.full, sub: MODE_DESC.full },
  auto: { name: MODE_NAME.auto, sub: MODE_DESC.auto },
  live: { name: MODE_NAME.live, sub: MODE_DESC.live },
};

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const secs = (ms) => (Math.max(0, Number(ms) || 0) / 1000).toFixed(1);
const paint = (el, h) => { if (!el || el.__h === h) return false; el.__h = h; el.innerHTML = h; return true; };
export const progressText = (q) => `سؤال ${(q.index ?? 0) + 1} من ${q.total ?? '?'}`;

/* ---------------- card tiles (countdown + leaderboard), §12.9 ---------------- */
// Three square tiles in a row: هجوم (red, swords) · دفاع (cyan, shield) · مضاعفة (green, ×2).
// Tapping هجوم opens the target picker (main.js keeps it open across leaderboard → countdown).

/** Players I may pick for «هجوم»: every other connected player, `safe` ones listed but disabled. */
export function attackTargets(s) {
  const y = s.you || {};
  return s.players.filter((p) => p.pid !== y.pid && p.connected !== false)
    .slice().sort((a, b) => a.rank - b.rank);
}

/** §12.10 D: cards for the coming question close a moment before it starts (q.lockAt). */
export function cardsLocked(s, now = Date.now()) {
  return !!(s && s.phase === 'countdown' && s.q && s.q.lockAt && now >= s.q.lockAt);
}

/** Can I attack right now (card or last-place bonus, not already attacking, someone to pick, not locked)? */
export function canAttack(s, now) {
  const y = s.you || {};
  const c = y.cards || {};
  return !y.attacking && !cardsLocked(s, now) && ((c.short || 0) > 0 || (y.bonusAttacks || 0) > 0) && attackTargets(s).some((p) => !p.safe);
}

function tileHTML(id, { count, active, spent, bonus, disabled, label, sub }) {
  const info = CARD_INFO[id];
  const cls = ['ctile', `t-${id}`, active && 'active', spent && 'spent', bonus && 'bonus'].filter(Boolean).join(' ');
  const badge = active ? '<span class="ct-badge on" aria-hidden="true">✔</span>'
    : `<span class="ct-badge${count ? '' : ' zero'}">${count}</span>`;
  // §12.10 C: the last-place bonus attacks, on top of the card
  const extra = !active && bonus ? `<span class="ct-badge bonus" title="هجوم زيادة لأنك الأخير"><bdi dir="ltr">+${bonus}</bdi></span>` : '';
  return `<button type="button" class="${cls}" data-act="card" data-card="${id}" ${disabled ? 'disabled' : ''}
      aria-label="${esc(info.name)}${bonus ? ` (معاك ${bonus} زيادة)` : ''}${sub ? ': ' + esc(sub) : ''}">
      <span class="ct-ico">${cardIcon(id, 34)}</span>
      <span class="ct-name">${esc(label || info.name)}</span>
      ${badge}${extra}
    </button>`;
}

export function cardsBarHTML(ctx) {
  const s = ctx.state;
  const y = s.you;
  if (!y || !y.cards) return '';
  const c = y.cards;
  const used = ctx.local.pending.card || {};
  const locked = cardsLocked(s, ctx.now());
  const targets = attackTargets(s);
  const anyTarget = targets.some((p) => !p.safe);
  const shortN = c.short || 0;
  const bonus = y.bonusAttacks || 0;
  const attackingName = y.attacking ? ctx.playerName(y.attacking) : '';
  const tiles = [
    tileHTML('short', {
      count: shortN,
      active: !!y.attacking,
      bonus: !y.attacking ? bonus : 0,
      spent: !y.attacking && !bonus && shortN < 1,
      disabled: !canAttack(s, ctx.now()) || used.short,
      label: y.attacking ? 'هجمت' : 'هجوم',
      sub: y.attacking ? `على ${attackingName}` : !anyTarget ? 'مفيش حد تهجم عليه' : '',
    }),
    tileHTML('shield', {
      count: c.shield || 0, active: !!y.shieldActive, spent: !y.shieldActive && !(c.shield > 0),
      disabled: locked || !!y.shieldActive || !(c.shield > 0) || used.shield,
    }),
    tileHTML('boost', {
      count: c.boost || 0, active: !!y.boostActive, spent: !y.boostActive && !(c.boost > 0),
      disabled: locked || !!y.boostActive || !(c.boost > 0) || used.boost,
    }),
  ];
  // one status line under the tiles (what is armed for the coming question, or a hint)
  const notes = [];
  if (y.attacking) notes.push(`<span class="cn short">هتهجم على <b>${esc(attackingName)}</b></span>`);
  if (y.shieldActive) notes.push('<span class="cn shield">الدفاع شغّال</span>');
  if (y.boostActive) notes.push('<span class="cn boost">نقاطك <bdi dir="ltr">×2</bdi></span>');
  let note = notes.join('');
  if (!note) {
    note = locked ? '<span class="cn">الكروت اتقفلت، السؤال جاي</span>'
      : bonus ? `<span class="cn bonus">إنت الأخير: معاك ${bonus === 1 ? 'هجوم واحد' : 'هجومين'} زيادة</span>`
      : '<span class="cn">الكروت للسؤال الجاي</span>';
  }
  // §12.10 B: refilled for this question
  const refill = s.cardsRefill ? '<div class="ct-refill" role="status">الكروت اتجددت</div>' : '';
  return `<div class="cards-bar${locked ? ' locked' : ''}">${refill}<div class="ctiles" role="group" aria-label="الكروت">${tiles.join('')}</div><div class="ct-note">${note}</div></div>`;
}

export function bindCards(el, ctx) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act="card"]');
    if (!b || b.disabled) return;
    const card = b.dataset.card;
    if (card === 'short') { ctx.openPicker(); return; }
    if (ctx.send(C2S.USE_CARD, { card })) {
      const p = (ctx.local.pending.card ||= {});
      p[card] = true;
      b.disabled = true;
      sfx.play('card');
      setTimeout(() => { if (ctx.local.pending.card) ctx.local.pending.card[card] = false; }, 2500);
    }
  });
}

/* ---------------- countdown = the "entering the next question" transition (§12.9) ---------------- */
// A cyber loading bar fills from the moment the countdown starts until q.startsAt, with
// «السؤال 4 من 10», the category and the keyboard stage. It lives entirely inside the existing
// countdown phase, so the question (and its keyboard) appears exactly when it did before.
export function countdownScreen(el, ctx) {
  el.classList.add('countdown');
  el.innerHTML = `
    <div class="cd-top" data-r="top"></div>
    <div class="cd-num-wrap"><div class="cd-num" data-r="num" aria-live="assertive"></div></div>
    <div data-r="cards"></div>`;
  const R = (n) => el.querySelector(`[data-r="${n}"]`);
  bindCards(el, ctx);
  let last = null;
  let raf = 0;
  const t0 = ctx.now();
  let total = 0;
  let bannerDone = false;
  let lockedPainted = false;
  function tick() {
    const s = ctx.state;
    if (!s || !s.q) return;
    const left = Math.max(0, s.q.startsAt - ctx.now());
    if (!total) total = Math.max(300, s.q.startsAt - t0);
    const bar = el.querySelector('.xf-bar i');
    if (bar) bar.style.transform = `scaleX(${Math.min(1, 1 - left / total).toFixed(3)})`;
    const n = Math.ceil(left / 1000);
    if (n !== last) {
      last = n;
      const num = R('num');
      num.textContent = n > 0 ? String(n) : '⚡';
      num.classList.remove('pop'); void num.offsetWidth; num.classList.add('pop');
      if (n > 0) sfx.play('countdown');
    }
    // repaint the tiles once when the cards lock (§12.10 D)
    if (!lockedPainted && s.q.lockAt && ctx.now() >= s.q.lockAt) { lockedPainted = true; paint(R('cards'), cardsBarHTML(ctx)); }
    raf = requestAnimationFrame(tick);
  }
  function update(c) {
    const s = c.state;
    const r = s.round || {};
    const q = s.q || {};
    const stage = r.keyboardMode || 'normal';
    const first = !(q.index > 0);
    paint(R('top'), `
      <div class="xfer${first ? ' first' : ''}" role="status">
        <div class="xf-top"><span class="xf-lbl">داخلين على</span><b class="xf-q">السؤال ${(q.index ?? 0) + 1} <small>من ${q.total ?? '?'}</small></b></div>
        <div class="xf-bar" aria-hidden="true"><i></i><span class="xf-scan"></span></div>
        <div class="xf-meta"><span class="xf-cat">${esc(catIcon(s))} ${esc(r.categoryName || '')}</span><span class="xf-stage m-${stage}">${esc(MODE_LABEL[stage] || '')}</span>${r.multiplier > 1 ? '<span class="xf-stage dbl">النقاط <bdi dir="ltr">×2</bdi></span>' : ''}</div>
      </div>
      ${stage !== 'normal' ? `<div class="mode-hint m-${stage}">${esc((MODE_INFO[stage] || MODE_INFO.normal).sub)}</div>` : ''}`);
    paint(R('cards'), cardsBarHTML(c));
    // §12.10 E: the sweep banner, once, as the countdown opens; it must end before the card lock
    // so the attack splash (if any) still fits before the question
    if (!bannerDone && q.startsAt) {
      bannerDone = true;
      const until = (q.lockAt || q.startsAt) - c.now();
      showRoundBanner({ mode: stage, multiplier: r.multiplier, budgetMs: until - 80 });
    }
    if (!raf) tick();
  }
  return { update, destroy() { cancelAnimationFrame(raf); } };
}

export function catIcon(s) {
  const r = s.round || {};
  const c = (s.categories || []).find((x) => x.id === r.categoryId);
  return (c && c.icon) || '❓';
}

/* ---------------- timer ---------------- */
function mountWire(el, ctx, q) {
  const fxTimer = fx.wireTimer(el, {
    startsAt: q.startsAt, endsAt: q.endsAt, now: () => ctx.now(),
    onSecond: (n) => { if (n <= 5 && n > 0) sfx.play('tick'); },
  });
  if (fxTimer) return { stop: () => fxTimer.stop() };
  el.innerHTML = `<div class="wire-fb"><div class="wire-track"><div class="wire-live"><span class="wire-spark" aria-hidden="true"></span></div></div><span class="wire-sec" aria-label="الثواني الباقية"></span></div>`;
  const live = el.querySelector('.wire-live');
  const sec = el.querySelector('.wire-sec');
  const box = el.querySelector('.wire-fb');
  let raf = 0, lastSec = -1;
  const dur = Math.max(1, q.endsAt - q.startsAt);
  const frame = () => {
    const left = Math.max(0, q.endsAt - ctx.now());
    live.style.width = (Math.min(1, left / dur) * 100).toFixed(2) + '%';
    const n = Math.ceil(left / 1000);
    if (n !== lastSec) {
      lastSec = n;
      sec.textContent = String(n);
      box.classList.toggle('hurry', n <= 5 && n > 0);
      if (n <= 5 && n > 0) sfx.play('tick');
    }
    if (left > 0) raf = requestAnimationFrame(frame);
    else box.classList.add('out');
  };
  frame();
  return { stop: () => { cancelAnimationFrame(raf); el.innerHTML = ''; } };
}

/* ---------------- live "who answered" list (§12.3) ---------------- */
export function liveListHTML(s) {
  const myPid = s.you && s.you.pid;
  const players = s.players.filter((p) => p.connected || p.answered);
  const done = players.filter((p) => p.answered);
  const ms = (p) => (typeof p.answerMs === 'number' ? p.answerMs : Infinity);
  const order = [...done.slice().sort((a, b) => ms(a) - ms(b)), ...players.filter((p) => !p.answered)];
  const items = order.map((p) => {
    const me = p.pid === myPid ? ' me' : '';
    const name = `<b>${esc(p.name)}${me ? ' (إنت)' : ''}</b>`;
    if (p.answered) {
      const t = typeof p.answerMs === 'number' ? `جاوب في ${secs(p.answerMs)} ث` : 'جاوب';
      return `<li class="lp done${me}"><i aria-hidden="true">✔</i>${name}<small>${t}</small></li>`;
    }
    return `<li class="lp${me}"><i aria-hidden="true">✎</i>${name}<small>لسه بيكتب…</small></li>`;
  }).join('');
  return `<div class="live-head">${done.length >= players.length ? 'كله جاوب!' : `جاوب <b>${done.length}</b> من <b>${players.length}</b>`}</div><ul class="live-list">${items}</ul>`;
}

/* ---------------- question ---------------- */
export function questionScreen(el, ctx) {
  const s0 = ctx.state;
  const qi = s0.q.index;
  const draftKey = `lakhbata.draft.${ctx.code}.${qi}`;
  let draft = { text: '', pressCount: 0 };
  try { draft = { ...draft, ...JSON.parse(sessionStorage.getItem(draftKey) || '{}') }; } catch {}

  el.classList.add('question');
  el.innerHTML = `
    <div class="q-head" data-r="head"></div>
    <div class="wire" data-r="wire"></div>
    <div class="q-text panel" data-r="text"></div>
    <div class="live" data-r="live" aria-live="polite"></div>
    <div class="q-body" data-r="body"></div>`;
  const R = (n) => el.querySelector(`[data-r="${n}"]`);

  let wire = mountWire(R('wire'), ctx, s0.q);
  let overtime = false;
  let kb = null;
  let sub = '';          // typing | sending | answered
  let timeT = 0;
  let sendT = 0;
  let skipT = 0;
  let skipSent = false;
  let resultShown = false;

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act="skip"]');
    if (!b || b.disabled) return;
    if (ctx.send(C2S.SKIP)) {
      skipSent = true;
      b.disabled = true;
      clearTimeout(skipT);
      skipT = setTimeout(() => { skipSent = false; update(ctx); }, 4000);
    }
  });

  function setDraft(text, pressCount) {
    draft = { text, pressCount };
    try { sessionStorage.setItem(draftKey, JSON.stringify(draft)); } catch {}
  }

  function paintAnswer() {
    const a = el.querySelector('.answer .txt');
    if (!a) return;
    a.textContent = draft.text;
    const box = el.querySelector('.answer');
    const n = draft.text.length;
    box.classList.toggle('empty', !n);
    box.style.fontSize = n <= 12 ? '' : n <= 18 ? '1.2rem' : n <= 24 ? '1rem' : '.88rem';
  }

  function submit(text) {
    if (!text) {
      toast('اكتب الإجابة الأول', { kind: 'bad', ms: 1400 });
      const box = el.querySelector('.answer');
      if (box) { box.classList.remove('nope'); void box.offsetWidth; box.classList.add('nope'); }
      return;
    }
    const s = ctx.state;
    if (!s || s.phase !== 'question') return;
    const at = Math.round(ctx.now());
    if (ctx.send(C2S.ANSWER, { text, at })) {
      ctx.local.pending.answer = { q: qi, text, late: at > s.q.endsAt };
      setSub('sending');
      clearTimeout(sendT);
      sendT = setTimeout(() => {
        const st = ctx.state;
        if (sub !== 'sending' || !st || (st.you && st.you.answered) || st.phase !== 'question') return;
        sub = 'typing';
        ctx.local.pending.answer = null;
        if (kb) kb.setEnabled(true);
        toast('الإجابة ما وصلتش، ابعتها تاني', { kind: 'bad' });
      }, 5000);
    }
  }

  function setSub(next) {
    if (next === sub) return;
    sub = next;
    const body = R('body');
    el.classList.toggle('done', next === 'answered');
    if (next === 'typing') {
      body.innerHTML = `
        <div class="answer${draft.text ? '' : ' empty'}" aria-live="polite" aria-label="إجابتك">
          <span class="txt"></span><span class="caret" aria-hidden="true"></span><span class="ph">اكتب إجابتك…</span>
        </div>
        <div class="kb-host"></div>`;
      paintAnswer();
      const s = ctx.state;
      const mode = (s.you && s.you.keyboardMode) || (s.round && s.round.keyboardMode) || 'normal';
      kb = createKeyboard(body.querySelector('.kb-host'), {
        mode,
        seed: (s.keyboard && s.keyboard.seed) || 0,
        pressCount: mode === 'live' ? draft.pressCount : 0,
        startsAt: s.q.startsAt,          // «بيتبدل لوحده»: layout step from server time (§12.10 G)
        now: () => ctx.now(),
        text: draft.text,
        glitch: !!(s.you && s.you.shorted),   // «هجوم» (§12.9): the keys glitch every ~3 s
        onChange: (t, pc) => { setDraft(t, pc); paintAnswer(); },
        onSubmit: submit,
      });
    } else if (next === 'sending') {
      if (kb) kb.setEnabled(false);
    } else if (next === 'answered' || next === 'timeup') {
      if (kb) { kb.destroy(); kb = null; }
      body.innerHTML = next === 'timeup'
        ? '<div class="result-card timeup"><div class="r-big">الوقت خلص!</div><div class="r-note">ما لحقتش تجاوب، السؤال اتقفل · صفر نقاط</div></div>'
        : '<div data-r="result"></div>';
    }
  }

  /** after submitting: «إجابتك اتسجلت» + right/wrong; points stay hidden until reveal (§12.2) */
  function paintResult(c) {
    const s = c.state;
    const y = s.you;
    const box = el.querySelector('[data-r="result"]');
    if (!box) return;
    const pend = c.local.pending.answer && c.local.pending.answer.q === qi ? c.local.pending.answer : null;
    const mine = pend ? pend.text : draft.text;
    const meP = c.me || {};
    const late = typeof meP.answerMs === 'number' ? meP.answerMs > (s.q.endsAt - s.q.startsAt) : !!(pend && pend.late);
    const said = mine ? `<div class="r-sub">إجابتك اتسجلت: «${esc(mine)}»</div>` : '<div class="r-sub">إجابتك اتسجلت</div>';
    let h;
    if (y.correct === true) {
      h = `<div class="result-card ok"><div class="r-big">صح! ✔</div>${said}
        <div class="r-note">${late ? 'جاوبت بعد الوقت، فالنقاط هتبقى أقل. ' : ''}النقاط بتظهر لما السؤال يخلص</div></div>`;
    } else if (y.correct === false) {
      h = `<div class="result-card bad"><div class="r-big">غلط!</div>${said}
        <div class="r-note">الإجابة الصح هتظهر لما السؤال يخلص</div></div>`;
    } else {
      h = `<div class="result-card sent"><div class="r-big">إجابتك اتسجلت ✔</div><div class="r-note">بنشوف النتيجة…</div></div>`;
    }
    paint(box, h);
    if (y.correct == null || resultShown) return;
    resultShown = true;
    const card = box.firstElementChild;
    const rect = card.getBoundingClientRect();
    if (y.correct) {
      sfx.play('correct');
      c.fxFlash('ok');
      fx.sparks(rect.left + rect.width / 2, rect.top + 20, { count: 18 });
      buzz(30);
    } else {
      sfx.play('wrong');
      c.fxFlash('bad');
      fx.sparks(rect.left + rect.width / 2, rect.top + 20, { count: 8 });
      buzz([40, 30, 40]);
    }
  }

  /** after q.endsAt: calm overtime strip instead of the timer; the host can move on (§12.1) */
  function paintOvertime(c) {
    const s = c.state;
    const y = s.you || {};
    const waiting = s.players.some((p) => p.connected && !p.answered);
    const msg = sub === 'answered'
      ? (waiting ? 'الوقت خلص… مستنيين اللي لسه بيكتب' : 'الوقت خلص')
      : 'الوقت خلص… كمّل واكتب، بس النقاط أقل';
    const btn = y.isHost && waiting
      ? `<button type="button" class="btn small skip-btn" data-act="skip" ${skipSent ? 'disabled' : ''}>كمّل من غير اللي ما جاوبش</button>`
      : '';
    paint(R('wire'), `<div class="ot" role="status"><span class="ot-ico" aria-hidden="true">⏳</span><span class="ot-txt">${msg}</span>${btn}</div>`);
  }

  function update(c) {
    const s = c.state;
    const r = s.round || {};
    const q = s.q || {};
    const y = s.you || {};
    const mode = y.keyboardMode || r.keyboardMode || 'normal';
    paint(R('head'), `
      <span class="chip cat">${esc(catIcon(s))} ${esc(r.categoryName || '')}</span>
      <span class="chip">${progressText(q)}</span>
      ${mode !== 'normal' ? `<span class="chip mode m-${mode}">${esc(MODE_LABEL[mode] || '')}</span>` : ''}
      ${r.multiplier > 1 ? '<span class="chip hot">النقاط <bdi dir="ltr">×2</bdi></span>' : ''}
      ${y.boostActive ? '<span class="chip hot">نقاطك <bdi dir="ltr">×2</bdi></span>' : ''}
      ${y.shorted ? `<span class="chip shorted">اتهجم عليك من ${esc(c.playerName(y.shorted_by))}</span>` : ''}
      ${y.blocked_by ? `<span class="chip blocked">صدّيت هجوم ${esc(c.playerName(y.blocked_by))}</span>` : ''}`);
    const tEl = R('text');
    if (tEl.dataset.t !== q.text) {
      tEl.dataset.t = q.text || '';
      tEl.textContent = q.text || '';
      tEl.classList.toggle('long', (q.text || '').length > 60);
    }

    // §12.9 overtime option off: at the clock the question closes, typing stops
    const otAllowed = !(s.options && s.options.overtime === false);
    const timeUp = !!q.endsAt && c.now() >= q.endsAt;
    let next;
    if (y.answered) next = 'answered';
    else if (c.local.pending.answer && c.local.pending.answer.q === qi && sub === 'sending') next = 'sending';
    else if (!otAllowed && timeUp) next = 'timeup';
    else next = 'typing';
    setSub(next);
    if (next === 'answered') paintResult(c);
    el.classList.toggle('hacked', !!y.shorted);

    paint(R('live'), liveListHTML(s));

    // overtime: never locks typing; swaps the timer for a calm strip (only when overtime is allowed)
    if (!overtime && timeUp && otAllowed) {
      overtime = true;
      if (wire) { wire.stop(); wire = null; }
      R('wire').classList.add('ot-on');
    }
    if (overtime) paintOvertime(c);

    clearTimeout(timeT);
    if (!overtime && !(timeUp && !otAllowed) && q.endsAt) {
      const left = q.endsAt - c.now();
      timeT = setTimeout(() => update(ctx), Math.max(0, left) + 30);
    }
  }

  return {
    update,
    destroy() {
      clearTimeout(timeT);
      clearTimeout(sendT);
      clearTimeout(skipT);
      if (wire) wire.stop();
      if (kb) kb.destroy();
    },
  };
}

export { reduceMotion, pts, fmtNum };
