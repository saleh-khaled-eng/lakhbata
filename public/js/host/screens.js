// «لخبطة» host — one renderer per phase. Each screen is mounted from a snapshot and
// then updated idempotently from later snapshots of the same phase/question.
//   const scr = SCREENS[phase](rootEl, state, ctx);  scr.update(state);  scr.onEvent(ev);  scr.destroy();
// Wording follows contract §12.4 (plain words; the electrical theme lives in the visuals only).

import { avatarSVG, logoSVG } from '../../shared/art.js';
import { GAME_LENGTHS, TITLES, QUESTION_TIMES, SCORING, LAST_PLACE_BONUS } from '../../shared/protocol.js';
import { qrSVG } from './qr.js';
import { esc, modeInfo, pts, secs, byRank, qSize, isRoundEnd, resultCols } from './util.js';
import { cardIcon } from '../../shared/cards.js';
import { showBanner } from './intro.js';
import { previousOrder, ladderFrames, stepMs, moveClass } from '../../shared/ladder.js';

const av = (p, lit = false, size = 64) => avatarSVG(p ? p.avatar : 0, { size, lit });
const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const catOf = (s, id) => (s.categories || []).find((c) => c.id === id) || null;
const centerOf = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const qOf = (s) => { const q = s.q || {}; return `سؤال ${(q.index || 0) + 1} من ${q.total || 1}`; };

// ------------------------------------------------------------------ lobby
function lobby(root, s, ctx) {
  const code = String(s.code || ctx.code || '').toUpperCase();
  const joinUrl = `${location.origin}/play.html?code=${encodeURIComponent(code)}`;
  let qr = '';
  try { qr = qrSVG(joinUrl, { ecc: 'M', quiet: 4, dark: '#000', light: '#fff', title: 'امسح عشان تدخل' }); } catch (e) { console.error(e); }
  root.innerHTML = `<section class="screen lobby">
  <div class="join-col">
    <div class="big-logo">${logoSVG({ width: 400 })}</div>
    <div class="card meter-card">
      <div class="label">رقم اللعبة</div>
      <div class="meter-digits">${[...code].map((ch) => `<span>${esc(ch)}</span>`).join('')}</div>
    </div>
    <div class="card join-row" style="padding:.7rem .8rem">
      <div class="qr">${qr}</div>
      <div class="join-text"><b>امسح الكود بكاميرا موبايلك</b><br>أو افتح الرابط ده واكتب رقم اللعبة:<span class="url">${esc(location.host)}</span></div>
    </div>
  </div>
  <div class="panel-col">
    <div class="card-dark ebox"><div class="ebox-head"><h2>اللاعبين</h2><span class="count"></span></div><div class="breakers"></div></div>
    <div class="card-dark fuses"><div class="fuses-head"><h3>الفئات</h3><span class="fc"></span></div><div class="fuse-row"></div></div>
    <div class="lobby-hint"></div>
  </div>
</section>`;
  const $br = root.querySelector('.breakers');
  const $count = root.querySelector('.ebox-head .count');
  const $fuses = root.querySelector('.fuse-row');
  const $fc = root.querySelector('.fc');
  const $hint = root.querySelector('.lobby-hint');
  const seen = new Set();
  const seenCats = new Set();
  let first = true;

  function update(st) {
    const players = st.players || [];
    const fresh = [];
    const cols = players.length < 9 ? 3 : 4;
    const slots = Math.min(16, Math.max(cols * 3, Math.ceil((players.length + 1) / cols) * cols));
    $br.style.setProperty('--cols', cols);
    $br.classList.toggle('c4', cols === 4);
    let h = '';
    players.forEach((p) => {
      const isNew = !first && !seen.has(p.pid);
      if (isNew) fresh.push(p.pid);
      const on = p.connected !== false;
      h += `<div class="breaker${on ? '' : ' off'}${isNew ? ' pop' : ''}" data-pid="${esc(p.pid)}">
  <div class="av">${av(p, false, 54)}</div>
  <div class="who"><div class="name">${esc(p.name)}</div><div class="sub">${p.isHost ? '<span class="tag">صاحب اللعبة</span>' : on ? 'دخل' : 'النت فصل… مستنيينه'}</div></div>
  <div class="side"><span class="lamp${on ? ' on' : ''}"></span><span class="lever"></span></div>
</div>`;
    });
    for (let i = players.length; i < slots; i++) h += `<div class="breaker empty">مكان فاضي</div>`;
    $br.innerHTML = h;
    players.forEach((p) => seen.add(p.pid));
    $count.textContent = `${players.length} من 16`;

    // §12.7: the host picks 1 to 6 categories and a game length
    const cats = st.categories || [];
    let fh = '';
    const newCats = [];
    cats.slice(0, 6).forEach((c) => {
      const isNew = !first && !seenCats.has(c.id);
      if (isNew) newCats.push(c.id);
      fh += `<div class="fuse set${isNew ? ' pop' : ''}"><span class="fi">${esc(c.icon || '⚡')}</span><span class="fn">${esc(c.name)}</span></div>`;
    });
    if (!cats.length) fh = '<div class="fuse empty wide"><span class="fn">صاحب اللعبة لسه بيختار</span></div>';
    $fuses.innerHTML = fh;
    cats.forEach((c) => seenCats.add(c.id));
    const len = st.options && +st.options.length;
    const gl = GAME_LENGTHS.find((g) => g.id === len);
    // §12.9: the question time and the after-time rule, next to the length
    const o = st.options || {};
    const qt = QUESTION_TIMES.find((t) => t.id === +o.time);
    $fc.innerHTML = (cats.length ? `${cats.length} ${cats.length === 1 ? 'فئة' : cats.length === 2 ? 'فئتين' : 'فئات'}` : '')
      + (len ? `<span class="len-chip">${esc(gl ? `${gl.label} · ${gl.desc}` : `${len} سؤال`)}</span>` : '')
      + (qt ? `<span class="len-chip">⏱ ${esc(qt.label)} للسؤال</span>` : '')
      + (typeof o.overtime === 'boolean' ? `<span class="len-chip${o.overtime ? '' : ' hot'}">${o.overtime ? 'ينفع تجاوب بعد الوقت' : 'الوقت يخلص، السؤال يقفل'}</span>` : '');

    const connected = players.filter((p) => p.connected !== false).length;
    let hint;
    if (connected < 1) hint = players.length ? 'مستنيين لاعب كمان على الأقل…' : 'امسحوا الكود وادخلوا من موبايلاتكم';
    else if (cats.length < 1) hint = 'صاحب اللعبة بيختار الفئات من موبايله';
    else hint = 'جاهزين! صاحب اللعبة يدوس «ابدأ اللعبة» من موبايله';
    $hint.textContent = hint;
    $hint.classList.toggle('ready', connected >= 1 && cats.length >= 1);

    if (fresh.length) {
      requestAnimationFrame(() => {
        fresh.forEach((pid, i) => {
          const el = $br.querySelector(`[data-pid="${CSS.escape(pid)}"]`);
          if (!el) return;
          setTimeout(() => { const [x, y] = centerOf(el); ctx.fx.sparks(x, y, { count: 18 }); }, 120 + i * 90);
        });
        ctx.sfx.play('join');
      });
    }
    if (newCats.length) ctx.sfx.play('tick');
    first = false;
  }
  update(s);
  return { update };
}

// ------------------------------------------------------------------ countdown
function countdown(root, s, ctx) {
  const r = s.round || {}, q = s.q || {};
  const mode = r.keyboardMode || 'normal';
  const mi = modeInfo(mode);
  const cat = catOf(s, r.categoryId);
  const qi = q.index || 0;
  const mult = r.multiplier > 1;
  // §12.9: "entering the next question" — a loading bar that fills until the question starts;
  // §12.10 E: a special question (×2 / hard keyboard) gets the sweep banner instead of a block
  root.innerHTML = `<section class="screen count">
  <div class="xfer"><div class="xf-top"><span class="xf-lbl">داخلين على</span><b class="xf-q">السؤال ${qi + 1} <small>من ${q.total || 1}</small></b><span class="xf-stage m-${esc(mode)}">${esc(mi.short)}</span></div>
    <div class="xf-bar"><i></i><span class="xf-scan"></span></div></div>
  <div class="cat-fuse">${cat && cat.icon ? `<span>${esc(cat.icon)}</span>` : ''}<span>${esc(r.categoryName || (cat && cat.name) || '')}</span></div>
  ${mode !== 'normal' ? `<div class="mode-desc-line">${esc(mi.desc)}</div>` : ''}
  ${mult ? '<span class="chip hot high-v">النقاط ×2</span>' : ''}
  ${s.cardsRefill ? '<span class="chip refill">الكروت اتجددت</span>' : ''}
  <div class="big-count" aria-live="off"></div>
</section>`;
  const $n = root.querySelector('.big-count');
  const $bar = root.querySelector('.xf-bar i');
  let ends = s.phaseEndsAt || q.startsAt || 0;
  const total = Math.max(300, ends - ctx.now());
  let last = -1;
  const tick = () => {
    if ($bar) $bar.style.transform = `scaleX(${Math.min(1, Math.max(0, 1 - (ends - ctx.now()) / total)).toFixed(3)})`;
    const left = Math.max(0, Math.ceil((ends - ctx.now()) / 1000));
    if (left !== last) {
      last = left;
      $n.textContent = left > 0 ? String(left) : '⚡';
      $n.classList.remove('tick'); void $n.offsetWidth; $n.classList.add('tick');
      if (left > 0) ctx.sfx.play('countdown');
    }
  };
  tick();
  const iv = setInterval(tick, 40);
  // the banner must be gone by the card lock, when the attack pairs come in
  showBanner(ctx, { mode, multiplier: r.multiplier, budgetMs: ((q.lockAt || ends) - ctx.now()) - 80 });
  return {
    update(st) { ends = st.phaseEndsAt || (st.q && st.q.startsAt) || ends; },
    destroy() { clearInterval(iv); },
  };
}

// ------------------------------------------------------------------ question
// §12.1/§12.3: the clock reaching q.endsAt does not end the question. The screen switches to
// an overtime banner and stays live until the phase changes. The live list shows who answered
// and how fast (players[].answerMs), never what or whether it is right.
function question(root, s, ctx) {
  const r = s.round || {}, q = s.q || {};
  const mi = modeInfo(r.keyboardMode);
  const cat = catOf(s, r.categoryId);
  root.innerHTML = `<section class="screen qscreen">
  <div class="q-chips">
    <span class="chip light">${cat && cat.icon ? esc(cat.icon) + ' ' : ''}${esc(r.categoryName || (cat && cat.name) || '')}</span>
    <span class="chip">${qOf(s)}</span>
    <span class="chip ${r.keyboardMode && r.keyboardMode !== 'normal' ? 'volt' : ''}">الكيبورد: ${esc(mi.short)}</span>
    ${r.multiplier > 1 ? `<span class="chip hot">النقاط ×${r.multiplier}</span>` : ''}
  </div>
  <div class="card q-card"><div class="q-text" style="font-size:${qSize(q.text)}rem">${esc(q.text || '')}</div></div>
  <div class="q-timebar">
    <div class="card-dark q-timer"></div>
    <div class="card-dark q-over" hidden>${s.options && s.options.overtime === false
      ? '<span class="ot-main">الوقت خلص! السؤال اتقفل</span><span class="ot-sub">اللي ما جاوبش ياخد صفر</span>'
      : `<span class="ot-main">الوقت خلص… مستنيين الباقي</span><span class="ot-sub">اللي يجاوب دلوقتي ياخد ${SCORING.LATE_POINTS} نقطة بس لو صح</span>`}</div>
    <div class="card-dark answered-count"></div>
  </div>
  <div class="plist"></div>
</section>`;
  const $list = root.querySelector('.plist');
  const $cnt = root.querySelector('.answered-count');
  const $timer = root.querySelector('.q-timer');
  const $over = root.querySelector('.q-over');
  let endsAt = q.endsAt || 0;
  let timer = ctx.fx.wireTimer($timer, {
    startsAt: q.startsAt, endsAt, now: ctx.now,
    onSecond: (sec) => { if (sec > 0 && sec <= 5) ctx.sfx.play('tick'); },
  });
  ctx.sfx.play('go');
  let overtime = false;
  const otOff = !!(s.options && s.options.overtime === false);
  const answeredAt = new Map(); // pid → ms from q.startsAt (null if unknown)
  let state = s;
  const hitsNow = () => (ctx.hits && ctx.hits[q.index]) || {};

  function checkOvertime() {
    const ot = !!endsAt && ctx.now() >= endsAt;
    if (ot === overtime) return;
    overtime = ot;
    root.querySelector('.qscreen').classList.toggle('overtime', ot);
    $timer.hidden = ot;
    $over.hidden = !ot;
    if (ot) render();
  }

  let sig = '';
  function render() {
    const st = state;
    const players = st.players || [];
    players.forEach((p) => {
      const ms = num(p.answerMs);
      if (ms != null) answeredAt.set(p.pid, ms);
      else if (p.answered && !answeredAt.has(p.pid)) answeredAt.set(p.pid, null);
    });
    const done = (p) => answeredAt.has(p.pid);
    // answered first (fastest first), then the rest in seat order
    const order = players.map((p, i) => ({ p, i })).sort((a, b) => {
      const da = done(a.p), db = done(b.p);
      if (da !== db) return da ? -1 : 1;
      if (da) return (answeredAt.get(a.p.pid) ?? 9e9) - (answeredAt.get(b.p.pid) ?? 9e9) || a.i - b.i;
      return a.i - b.i;
    }).map((x) => x.p);
    const n = players.length;
    const cols = n <= 4 ? Math.max(2, n) : n <= 8 ? 4 : 4;
    const hits = hitsNow();
    const nextSig = `${overtime}|${JSON.stringify(hits)}|` + order.map((p) => `${p.pid}|${p.name}|${p.avatar}|${p.connected !== false}|${answeredAt.has(p.pid) ? answeredAt.get(p.pid) : '-'}`).join(',');
    if (nextSig !== sig) {
      sig = nextSig;
      $list.style.setProperty('--cols', cols);
      $list.classList.toggle('dense', n > 8);
      $list.innerHTML = order.map((p) => {
        const ok = done(p);
        const ms = answeredAt.get(p.pid);
        const off = p.connected === false;
        const status = ok
          ? (ms != null ? `جاوب في <b>${esc(secs(ms))}</b>` : 'جاوب')
          : off ? 'النت فصل' : (overtime ? (otOff ? 'ما لحقش' : 'لسه بيكتب… الوقت خلص') : 'لسه بيكتب…');
        const h = hits[p.pid];
        const tag = h ? (h.blocked ? '<span class="pl-tag def">صدّ الهجوم</span>' : '<span class="pl-tag hit">اتهجم عليه</span>') : '';
        return `<div class="pl${ok ? ' done' : ''}${off && !ok ? ' off' : ''}${h && !h.blocked ? ' hacked' : ''}" data-pid="${esc(p.pid)}">
  <span class="pl-av">${av(p, ok, 34)}</span>
  <span class="pl-mid"><span class="pl-name">${esc(p.name)}${tag}</span><span class="pl-st">${status}</span></span>
  <span class="pl-tick" aria-hidden="true">${ok ? '✓' : ''}</span>
</div>`;
      }).join('');
    }
    const active = players.filter((p) => p.connected !== false || done(p));
    const k = active.filter(done).length;
    $cnt.innerHTML = `جاوب <span class="volt-num">${k}</span> من ${active.length}`;
  }
  render();
  const iv = setInterval(checkOvertime, 200);
  checkOvertime();

  return {
    update(st) {
      state = st;
      const e = st.q && st.q.endsAt;
      if (e && e !== endsAt) { // defensive: the server moved the clock
        endsAt = e;
        try { timer.stop(); } catch {}
        timer = ctx.fx.wireTimer($timer, { startsAt: st.q.startsAt, endsAt, now: ctx.now, onSecond: (sec) => { if (sec > 0 && sec <= 5) ctx.sfx.play('tick'); } });
        overtime = null; checkOvertime();
      }
      render();
    },
    onEvent(ev) {
      if (ev.kind !== 'answered') return;
      // the event carries correctness: the display must not show it before reveal (§12.3)
      if (!answeredAt.has(ev.pid)) answeredAt.set(ev.pid, null);
      render();
      const el = $list.querySelector(`[data-pid="${CSS.escape(String(ev.pid))}"] .pl-av`);
      if (el) { const [x, y] = centerOf(el); ctx.fx.sparks(x, y, { count: 8 }); }
      ctx.sfx.play('key');
    },
    destroy() { clearInterval(iv); try { timer.stop(); } catch {} },
  };
}

// ------------------------------------------------------------------ reveal
// Every player's typed word, right/wrong, time and points, sorted by answer time (§12.2 tags).
function reveal(root, s, ctx) {
  const rv = s.reveal || { results: [] };
  const players = s.players || [];
  const resBy = new Map((rv.results || []).map((r) => [r.pid, r]));
  const rows = players.map((p, i) => ({ p, i, r: resBy.get(p.pid) || null }));
  const answered = (x) => !!(x.r && (x.r.text || num(x.r.timeMs) != null));
  const timeOf = (x) => (x.r && num(x.r.timeMs) != null ? x.r.timeMs : num(x.p.answerMs) ?? 9e9);
  rows.sort((a, b) => (answered(b) - answered(a)) || timeOf(a) - timeOf(b) || a.i - b.i);
  const n = rows.length;
  const cols = resultCols(n);
  const anyOk = rows.some((x) => x.r && x.r.correct);

  root.innerHTML = `<section class="screen reveal${n > 8 ? ' dense' : ''}">
  <div class="card answer-card">
    ${s.q && s.q.text ? `<div class="q-small">${esc(s.q.text)}</div>` : ''}
    <div class="label">الإجابة الصح</div>
    <div class="ans">${esc(rv.answer || '')}</div>
  </div>
  <div class="results${n > 8 ? ' dense' : ''}" style="--cols:${cols}">
    ${rows.map((x, i) => {
      const has = answered(x);
      const ok = !!(x.r && x.r.correct);
      const typed = x.r && x.r.text ? x.r.text : '';
      const fast = rv.fastestPid && rv.fastestPid === x.p.pid;
      const cls = ok ? 'ok' : has ? 'bad' : 'bad none';
      const p = x.r ? Math.round(+x.r.points || 0) : 0;
      const tags = [];
      if (x.r && x.r.late) tags.push('<span class="tag late">بعد الوقت</span>');
      if (x.r && x.r.last) tags.push('<span class="tag last">آخر واحد</span>');
      const t = has && timeOf(x) < 9e9 ? secs(timeOf(x)) : '';
      return `<div class="res ${cls}${fast ? ' fast' : ''}" style="--i:${i}" data-pid="${esc(x.p.pid)}">
  ${fast ? '<span class="chip volt fast-badge">⚡ الأسرع</span>' : ''}
  <div class="av">${av(x.p, ok, 60)}</div>
  <div class="mid"><div class="name">${esc(x.p.name)}</div>
    <div class="typed${typed ? '' : ' none'}">${typed ? `«${esc(typed)}»` : has ? '(فاضي)' : 'ما جاوبش'}</div>
    <div class="vrow"><span class="verdict">${ok ? 'صح!' : has ? 'غلط!' : 'ما جاوبش'}</span>${tags.join('')}</div></div>
  <div class="pts"><div class="p">${p > 0 ? '+' + p : '0'}</div><div class="u">نقطة</div><div class="t">${esc(t)}</div></div>
</div>`;
    }).join('')}
  </div>
</section>`;

  const timers = [];
  timers.push(setTimeout(() => ctx.sfx.play(anyOk ? 'correct' : 'wrong'), 150));
  const bads = [...root.querySelectorAll('.res.bad:not(.none)')].slice(0, 5);
  bads.forEach((el, i) => timers.push(setTimeout(() => {
    const [x, y] = centerOf(el.querySelector('.av'));
    ctx.fx.sparks(x, y, { count: 10 });
  }, 600 + i * 120)));
  if (bads.length && !anyOk) timers.push(setTimeout(() => ctx.sfx.play('zap'), 650));
  const fast = root.querySelector('.res.fast');
  if (fast) timers.push(setTimeout(() => { const [x, y] = centerOf(fast); ctx.fx.sparks(x, y, { count: 26 }); }, 500));

  return { update() {}, destroy() { timers.forEach(clearTimeout); } };
}

// ------------------------------------------------------------------ leaderboard
function leaderboard(root, s, ctx) {
  const list = byRank(s.players || []);
  const n = list.length;
  const roundEnd = isRoundEnd(s);
  // a reminder that cards are played now; refills (§12.10 B) and who is last (§12.10 C: 2 bonus attacks)
  const conn = list.filter((p) => p.connected !== false);
  const lastP = conn.length >= 2 ? conn[conn.length - 1] : null;
  const note = `<span class="bn-cards">${cardIcon('short', 26)}${cardIcon('shield', 26)}${cardIcon('boost', 26)}</span> `
    + (s.cardsRefill ? '<b class="refill-txt">الكروت اتجددت!</b> ' : '')
    + `الكروت بتتلعب دلوقتي من الموبايل${lastP ? ` · <b>${esc(lastP.name)}</b> في الآخر: معاه ${LAST_PLACE_BONUS === 2 ? 'هجومين' : LAST_PLACE_BONUS} زيادة` : ''}`;
  // many players: two columns so rows (and names) stay big enough to read on a TV
  const twoCol = n > 8;
  root.innerHTML = `<section class="screen board">
  <div class="board-head"><h2>الترتيب</h2><span class="chip ${roundEnd ? 'volt' : 'light'}">بعد ${qOf(s)}</span></div>
  <div class="board-list${twoCol ? ' two' : ''}"></div>
  ${note ? `<div class="card board-note">${note}</div>` : ''}
</section>`;
  const $list = root.querySelector('.board-list');
  const maxScore = Math.max(1, ...list.map((p) => p.score || 0));
  const gap = Math.round(remPx() * 0.35);
  const H = $list.clientHeight || 400;
  const W = $list.clientWidth || 800;
  const perCol = twoCol ? Math.ceil(n / 2) : n;
  const colGap = Math.round(remPx() * 0.8);
  const colW = twoCol ? Math.floor((W - colGap) / 2) : W;
  const rowH = Math.max(20, Math.min(remPx() * 3.3, (H - gap * (perCol - 1)) / Math.max(1, perCol)));
  const avS = Math.round(rowH * 0.78);
  // RTL: column 0 (ranks 1…perCol) on the right, column 1 on the left
  const pos = (i) => {
    const col = twoCol && i >= perCol ? 1 : 0;
    const row = col ? i - perCol : i;
    return `translate3d(${-col * (colW + colGap)}px,${Math.round(row * (rowH + gap))}px,0)`;
  };

  const rows = list.map((p, i) => {
    const gained = p.lastCorrect && p.lastPoints ? p.lastPoints : 0;
    const old = Math.max(0, (p.score || 0) - gained);
    const prevIdx = Math.max(0, Math.min(n - 1, (p.prevRank || p.rank || i + 1) - 1));
    const mv = (p.prevRank || p.rank) - p.rank;
    const el = document.createElement('div');
    el.className = `row${i === 0 ? ' top1' : ''}${p.connected === false ? ' off' : ''}`;
    el.dataset.pid = p.pid;
    el.style.height = `${rowH}px`;
    if (twoCol) el.style.width = `${colW}px`;
    el.style.transform = pos(prevIdx);
    el.innerHTML = `<span class="rk">${p.rank || i + 1}</span>
<span class="av" style="width:${avS}px;height:${avS}px">${av(p, i === 0, avS)}</span>
<span class="nm">${esc(p.name)}</span>
${p.streak >= 2 ? `<span class="chip volt streak">${p.streak} صح ورا بعض</span>` : ''}
<span class="meter"><i style="width:${((old / maxScore) * 100).toFixed(1)}%"></i></span>
<span class="delta${gained ? '' : ' zero'}">+${gained}</span>
<span class="score">${old}</span>
<span class="move ${mv > 0 ? 'up' : mv < 0 ? 'down' : ''}">${mv > 0 ? '▲' + mv : mv < 0 ? '▼' + -mv : '–'}</span>`;
    $list.appendChild(el);
    return { el, p, i, old, gained };
  });
  if (rowH < remPx() * 2.4) root.querySelectorAll('.row .nm').forEach((e) => { e.style.fontSize = '1.05rem'; });

  const timers = [];
  let raf = 0;
  // 1) meters fill to the new score, 2) rows slide to their new rank, numbers count up
  timers.push(setTimeout(() => {
    rows.forEach(({ el, p }) => { el.querySelector('.meter i').style.width = `${(((p.score || 0) / maxScore) * 100).toFixed(1)}%`; });
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 1300);
      const e = 1 - Math.pow(1 - k, 3);
      rows.forEach(({ el, p, old }) => { el.querySelector('.score').textContent = String(Math.round(old + ((p.score || 0) - old) * e)); });
      raf = k < 1 ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
    if (rows.some((x) => x.gained)) ctx.sfx.play('tick');
  }, 300));
  // §12.10 H: rows start in the previous order and climb a place per step (a tick per step);
  // then climbed 3+ = on fire, dropped 3+ = power cut. Reduced motion: straight to the end.
  const byPid = new Map(rows.map((x) => [x.p.pid, x]));
  const frames = ladderFrames(previousOrder(list), list.map((p) => p.pid));
  frames[0].forEach((pid, i) => { const x = byPid.get(pid); if (x) { x.el.style.transform = pos(i); x.el.querySelector('.rk').textContent = String(i + 1); } });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finish = () => {
    rows.forEach(({ el, p, i }) => {
      el.style.transition = '';
      el.style.transform = pos(i);
      el.querySelector('.rk').textContent = String(p.rank || i + 1);
      const big = moveClass(p);
      if (big) el.classList.add(big);
      if (big === 'fire' && !reduce) { const [x, y] = centerOf(el.querySelector('.av')); ctx.fx.sparks(x, y, { count: 22 }); }
    });
    if (rows.some((x) => moveClass(x.p) === 'fire')) ctx.sfx.play('zap');
  };
  if (reduce || frames.length < 2) timers.push(setTimeout(finish, reduce ? 0 : 900));
  else {
    const ms = stepMs(frames.length - 1);
    frames.slice(1).forEach((frame, k) => timers.push(setTimeout(() => {
      frame.forEach((pid, i) => {
        const x = byPid.get(pid);
        if (!x) return;
        x.el.style.transition = `transform ${Math.round(ms * 0.85)}ms cubic-bezier(.2,.8,.2,1)`;
        x.el.style.transform = pos(i);
        x.el.querySelector('.rk').textContent = String(i + 1);
      });
      ctx.sfx.play('tick');
    }, 900 + k * ms)));
    timers.push(setTimeout(finish, 900 + (frames.length - 1) * ms + 60));
  }

  return {
    update() {},
    destroy() { timers.forEach(clearTimeout); if (raf) cancelAnimationFrame(raf); },
  };
}

// ------------------------------------------------------------------ final
function final(root, s, ctx) {
  const list = byRank(s.players || []);
  const top = list.slice(0, 3);
  const order = [top[1], top[0], top[2]];
  const cls = ['p2', 'p1', 'p3'];
  const titles = (s.final && s.final.titles) || [];
  const pBy = new Map((s.players || []).map((p) => [p.pid, p]));
  const crowd = list.length > 8;
  root.innerHTML = `<section class="screen final${crowd ? ' crowd' : ''}">
  <h2>${top[0] ? `${esc(top[0].name)} كسب اللعبة!` : 'خلصت اللعبة!'}</h2>
  <div class="podium">
    ${order.map((p, k) => p ? `<div class="pod ${cls[k]}"><div class="av">${av(p, true, 110)}</div><div class="nm">${esc(p.name)}</div><div class="sc">${pts(p.score)}</div><div class="block">${p.rank || (k === 1 ? 1 : k === 0 ? 2 : 3)}</div></div>` : '').join('')}
  </div>
  ${titles.length ? `<div class="titles">${titles.map((t, i) => {
    const p = pBy.get(t.pid);
    const def = TITLES[t.id] || {};
    return `<div class="card title-card" style="--i:${i}"><div class="av">${av(p, true, 52)}</div><div><div class="tn">${esc(t.name || def.name || '')}</div><div class="td">${esc(t.desc || def.desc || '')}</div><div class="tp">${esc(p ? p.name : '')}</div></div></div>`;
  }).join('')}</div>` : ''}
  ${list.length > 3 ? `<div class="rest">${list.slice(3).map((p) => `<span class="chip"><b>${p.rank}</b><span class="rn">${esc(p.name)}</span><span class="rs">${pts(p.score)}</span></span>`).join('')}</div>` : ''}
  <div class="final-hint">صاحب اللعبة يقدر يبدأ لعبة جديدة من موبايله</div>
</section>`;
  const timers = [];
  timers.push(setTimeout(() => { ctx.fx.lightning(ctx.app, { intensity: 1 }); ctx.sfx.play('thunder'); }, 200));
  timers.push(setTimeout(() => {
    ctx.sfx.play('win');
    ctx.fx.confettiBolts(6000);
    const p1 = root.querySelector('.pod.p1 .av');
    if (p1) { const [x, y] = centerOf(p1); ctx.fx.sparks(x, y, { count: 40 }); }
  }, 1400));
  return { update() {}, destroy() { timers.forEach(clearTimeout); } };
}

export const SCREENS = { lobby, countdown, question, reveal, leaderboard, final };
