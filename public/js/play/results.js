// Reveal, leaderboard («الترتيب») and final screens.
import { C2S, TITLES, AWARD_EVERY } from '../../shared/protocol.js';
import { esc, avatarHTML, pts, fmtNum, store, rankCardHTML, rankFor } from './util.js';
import { fx, sfx } from './libs.js';
import { cardsBarHTML, bindCards, progressText } from './round.js';
import { previousOrder, ladderFrames, stepMs, moveClass } from '../../shared/ladder.js';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const byRank = (players) => players.slice().sort((a, b) => (a.rank - b.rank) || 0);
const secs = (ms) => (Math.max(0, ms) / 1000).toFixed(1);
const paint = (el, h) => { if (el.__h === h) return false; el.__h = h; el.innerHTML = h; return true; };

/* ---------------- reveal ---------------- */
/** short reason when the server lowered my points (§12.2) */
function reasonFor(r) {
  if (!r) return '';
  if (r.last) return r.points > 0 ? `آخر واحد جاوب وبعد الوقت، فخدت ${pts(r.points)} بس` : '';
  if (r.late) return `جاوبت بعد الوقت، فخدت ${pts(r.points)} بس`;
  return '';
}

export function revealScreen(el, ctx) {
  el.classList.add('reveal', 'scroll');
  let fired = false;
  function update(c) {
    const s = c.state;
    const rv = s.reveal || {};
    const y = s.you || {};
    const results = rv.results || [];
    const mine = results.find((r) => r.pid === y.pid);
    const nCorrect = results.filter((r) => r.correct).length;
    const me = c.me || {};

    let myBlock;
    if (mine && mine.correct) {
      const why = reasonFor(mine);
      myBlock = `<div class="result-card ok"><div class="r-big">صح!</div><div class="r-pts volt">${mine.points > 0 ? `<bdi dir="ltr">+${fmtNum(mine.points)}</bdi> نقطة` : '0 نقطة'}</div>
        <div class="r-sub">في ${secs(mine.timeMs)} ثانية${me.streak > 1 ? ` · ${me.streak} إجابات صح ورا بعض` : ''}</div>
        ${why ? `<div class="r-why">${esc(why)}</div>` : ''}</div>`;
    } else if (mine && mine.text) {
      myBlock = `<div class="result-card bad"><div class="r-big">غلط!</div><div class="r-sub">كتبت <s>«${esc(mine.text)}»</s> · صفر نقاط</div></div>`;
    } else {
      myBlock = `<div class="result-card timeup"><div class="r-big">ما جاوبتش</div><div class="r-sub">ولا يهمك، السؤال الجاي بتاعك</div></div>`;
    }

    // everyone's typed word, sorted by time (now it can be shown: §12.3)
    const rows = results.slice().sort((a, b) => (a.timeMs ?? Infinity) - (b.timeMs ?? Infinity)).map((r) => {
      const p = c.player(r.pid) || { name: 'لاعب', avatar: 0 };
      const tags = [];
      if (r.pid === rv.fastestPid) tags.push('<span class="rt fast">الأسرع</span>');
      if (r.late) tags.push('<span class="rt">بعد الوقت</span>');
      if (r.last) tags.push('<span class="rt">آخر واحد</span>');
      return `<li class="rr ${r.correct ? 'ok' : 'bad'}${r.pid === y.pid ? ' me' : ''}">
        <span class="rr-mark" aria-label="${r.correct ? 'صح' : 'غلط'}">${r.correct ? '✔' : '✘'}</span>
        <span class="rr-main"><span class="rr-name">${esc(p.name)}${r.pid === y.pid ? ' (إنت)' : ''} ${tags.join('')}</span><span class="rr-text">«${esc(r.text || '')}»</span></span>
        <span class="rr-time">${secs(r.timeMs)} ث</span>
        <span class="rr-pts">${r.points > 0 ? `<bdi dir="ltr">+${fmtNum(r.points)}</bdi>` : '0'}</span>
      </li>`;
    });
    const missing = s.players.filter((p) => !results.some((r) => r.pid === p.pid)).map((p) => `<li class="rr none${p.pid === y.pid ? ' me' : ''}">
        <span class="rr-mark" aria-hidden="true">–</span>
        <span class="rr-main"><span class="rr-name">${esc(p.name)}${p.pid === y.pid ? ' (إنت)' : ''}</span><span class="rr-text">ما جاوبش</span></span>
        <span class="rr-time"></span><span class="rr-pts">0</span>
      </li>`);

    paint(el, `
      <div class="panel ans-card">
        <div class="ans-lbl">الإجابة الصح</div>
        <div class="ans-text">${esc(rv.answer || '')}</div>
      </div>
      ${myBlock}
      <div class="panel all-res">
        <div class="ar-head">إجابات الكل <small>${nCorrect} من ${results.length + missing.length} جاوبوا صح</small></div>
        <ol class="rr-list">${rows.join('')}${missing.join('')}</ol>
      </div>`);

    if (!fired) {
      fired = true;
      if (mine && mine.correct) {
        const card = el.querySelector('.result-card');
        const r = card && card.getBoundingClientRect();
        if (r) fx.sparks(r.left + r.width / 2, r.top + 30, { count: 12 });
      }
    }
  }
  return { update };
}

/* ---------------- leaderboard ---------------- */
// The card tiles at the bottom: what the player still holds (refilled every 3 questions, §12.10 B)
// plus the last-place bonus attacks (§12.10 C).
const EVERY = AWARD_EVERY || 5;

export function boardScreen(el, ctx) {
  // fixed head + pinned card bar; only the list scrolls (so the cards never fall off-screen)
  el.classList.add('board');
  el.innerHTML = `
    <div class="board-top" data-r="top"></div>
    <div class="meters-wrap" data-r="wrap"><ol class="meters" data-r="list"></ol></div>
    <div class="board-cards" data-r="cards"></div>`;
  const R = (n) => el.querySelector(`[data-r="${n}"]`);
  const wrap = R('wrap');
  bindCards(el, ctx);
  let animated = false;
  let centred = false;
  let barMs = null;
  let ladderT = 0;
  let ladderDone = false;

  function keepMeInView(force) {
    const row = wrap.querySelector('.meter.me');
    if (!row) return;
    const top = row.offsetTop, h = row.offsetHeight, view = wrap.clientHeight;
    if (!force && top >= wrap.scrollTop && top + h <= wrap.scrollTop + view) return;
    wrap.scrollTop = Math.max(0, top - (view - h) / 2);
  }

  function update(c) {
    const s = c.state;
    const y = s.you || {};
    const q = s.q || {};
    const r = s.round || {};
    void r;
    const longBreak = q.total != null && (q.index + 1) % EVERY === 0 && q.index < q.total - 1;
    const players = byRank(s.players);
    if (barMs == null) barMs = Math.max(0, (s.phaseEndsAt || 0) - c.now());   // once: a repaint must not restart it
    const left = barMs;

    paint(R('top'), `
      <div class="board-head">
        <h2>الترتيب</h2>
        <span class="chip">${progressText(q)}</span>
      </div>
      <div class="next-bar${longBreak ? ' long' : ''}" aria-hidden="true"><i style="animation-duration:${left}ms"></i><span>السؤال ${(q.index ?? 0) + 2} جاي</span></div>`);

    const keep = wrap.scrollTop;
    const listChanged = paint(R('list'), players.map((p) => {
        const moved = (p.prevRank && p.rank) ? p.prevRank - p.rank : 0;
        const big = ladderDone ? moveClass(p) : '';
        return `<li class="meter${p.pid === y.pid ? ' me' : ''}${p.connected ? '' : ' off'}${big ? ' ' + big : ''}" data-pid="${esc(p.pid)}" data-move="${moved}" data-big="${moveClass(p)}">
          <span class="m-rank">${p.rank}</span>
          ${avatarHTML(p.avatar, { size: 36, lit: p.lastCorrect === true })}
          <span class="m-main">
            <span class="m-name">${esc(p.name)}${p.pid === y.pid ? ' <small>(إنت)</small>' : ''}</span>
            <span class="m-tags">
              ${p.streak >= 2 ? `<span class="tag-s">${p.streak} صح ورا بعض</span>` : ''}
              ${p.lastCorrect === true && p.lastPoints ? `<span class="tag-p"><bdi dir="ltr">+${fmtNum(p.lastPoints)}</bdi></span>` : ''}
            </span>
          </span>
          <span class="m-move ${moved > 0 ? 'up' : moved < 0 ? 'down' : 'same'}" aria-label="${moved > 0 ? `طلع ${moved}` : moved < 0 ? `نزل ${-moved}` : 'ثابت'}">${moved > 0 ? `▲${moved}` : moved < 0 ? `▼${-moved}` : '•'}</span>
          <span class="m-score volt">${pts(p.score)}</span>
        </li>`;
      }).join(''));
    paint(R('cards'), cardsBarHTML(c));

    if (listChanged) wrap.scrollTop = keep;
    if (!centred) { centred = true; keepMeInView(true); }
    else if (listChanged) keepMeInView(false);

    if (!animated) {
      animated = true;
      runLadder(players);
    } else if (listChanged && !ladderDone) {
      // a repaint mid-climb: jump to the end state
      clearTimeout(ladderT);
      finishLadder();
    }
  }

  /** §12.10 H: previous order → new order, a place per step, a tick per step, then fire / power cut. */
  function runLadder(players) {
    const rows = new Map([...el.querySelectorAll('.meter')].map((r) => [r.dataset.pid, r]));
    const to = players.map((p) => p.pid);
    const frames = ladderFrames(previousOrder(players), to);
    if (reduceMotion() || frames.length < 2 || rows.size < 2) { finishLadder(); return; }
    const list = [...rows.values()];
    const pitch = list[1].offsetTop - list[0].offsetTop;
    const finalIdx = new Map(to.map((pid, i) => [pid, i]));
    const place = (frame, animate) => frame.forEach((pid, i) => {
      const row = rows.get(pid);
      if (!row) return;
      row.style.transition = animate ? `transform ${Math.round(ms * 0.8)}ms cubic-bezier(.2,.8,.2,1)` : 'none';
      row.style.transform = `translateY(${(i - finalIdx.get(pid)) * pitch}px)`;
      const n = row.querySelector('.m-rank');
      if (n) n.textContent = String(i + 1);
    });
    const ms = stepMs(frames.length - 1);
    place(frames[0], false);
    void el.offsetWidth;
    let k = 0;
    const next = () => {
      k++;
      if (k >= frames.length) { finishLadder(); return; }
      place(frames[k], true);
      sfx.play('tick');
      ladderT = setTimeout(next, ms);
    };
    ladderT = setTimeout(next, 450);   // a beat on the old order first
  }

  function finishLadder() {
    ladderDone = true;
    const s = ctx.state;
    for (const row of el.querySelectorAll('.meter')) {
      row.style.transition = '';
      row.style.transform = '';
      const p = s && s.players.find((x) => x.pid === row.dataset.pid);
      const n = row.querySelector('.m-rank');
      if (p && n) n.textContent = String(p.rank);
      const big = row.dataset.big;
      if (big && !row.classList.contains(big)) {
        row.classList.add(big);
        if (big === 'fire' && !reduceMotion()) {
          const r = row.getBoundingClientRect();
          fx.sparks(r.left + r.width * 0.25, r.top + r.height / 2, { count: 14 });
        }
      }
    }
  }
  return { update, destroy() { clearTimeout(ladderT); } };
}

/* ---------------- final ---------------- */
export function finalScreen(el, ctx) {
  el.classList.add('final', 'scroll');
  let credited = null;
  let celebrated = false;
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="again"]')) ctx.send(C2S.PLAY_AGAIN);
  });

  function credit(c) {
    if (credited) return credited;
    const s = c.state;
    const me = c.me;
    const before = store.lifetime().volts;
    if (!me || (me.score <= 0 && me.lastCorrect == null)) {
      credited = { before, after: before, added: 0 };
      return credited;
    }
    if (c.mock) { // test room: show the effect but never touch the real lifetime volts
      credited = { before, after: before + me.score, added: me.score };
      return credited;
    }
    const titles = ((s.final && s.final.titles) || []).map((t) => `${t.id}:${t.pid}`).join(',');
    const key = `${s.code}|${me.pid}|${me.score}|${s.q ? s.q.total : ''}|${titles}`;
    const res = store.creditGame(key, me.score);
    credited = res.already ? { before: res.volts - me.score, after: res.volts, added: me.score, again: true } : { before, after: res.volts, added: me.score };
    return credited;
  }

  function update(c) {
    const s = c.state;
    const y = s.you || {};
    const players = byRank(s.players);
    const top = players.slice(0, 3);
    const me = c.me;
    const cr = credit(c);
    const rBefore = rankFor(cr.before), rAfter = rankFor(cr.after);
    const titles = (s.final && s.final.titles) || [];
    const ICON = { barq: '⚡', mowalled: '🔁', fuse: '😅', ardy: '🎯' };
    const order = [top[1], top[0], top[2]]; // visual: 2nd · 1st · 3rd (1st in the middle)

    paint(el, `
      <h2 class="final-title">${top[0] ? `${esc(top[0].name)} كسب اللعبة! 🏆` : 'خلصت اللعبة!'}</h2>
      <div class="podium">${order.map((p, i) => p ? `
        <div class="pod pod-${[2, 1, 3][i]}${p.pid === y.pid ? ' me' : ''}">
          ${avatarHTML(p.avatar, { size: [2, 1, 3][i] === 1 ? 64 : 50, lit: true })}
          <span class="pod-name">${esc(p.name)}</span>
          <span class="pod-score volt">${pts(p.score)}</span>
          <span class="pod-block"><b>${[2, 1, 3][i]}</b></span>
        </div>` : '<div class="pod pod-empty"></div>').join('')}</div>
      ${me ? `<p class="my-place">إنت المركز <b>${me.rank}</b> من ${players.length} · <span class="volt">${pts(me.score)}</span></p>` : ''}
      ${titles.length ? `<div class="titles">${titles.map((t) => {
        const p = c.player(t.pid);
        const T = (TITLES && TITLES[t.id]) || t;
        return `<div class="title-card panel"><span class="t-ico" aria-hidden="true">${ICON[t.id] || '🏅'}</span>
          <span class="t-txt"><b>${esc(T.name || t.name)}</b><small>${esc(T.desc || t.desc || '')}</small></span>
          <span class="t-who">${p ? avatarHTML(p.avatar, { size: 30 }) : ''}<span>${esc(p ? p.name : '')}</span></span></div>`;
      }).join('')}</div>` : ''}
      <div class="panel life">
        ${cr.added > 0 ? `<p class="life-add">اتضاف لرصيدك <b class="volt"><bdi dir="ltr">+${fmtNum(cr.added)}</bdi> نقطة</b></p>` : ''}
        ${rAfter.index > rBefore.index ? `<p class="promo">ترقية! بقيت <b>${esc(rAfter.name)}</b> 🎉</p>` : ''}
        ${rankCardHTML(cr.after)}
      </div>
      <div class="final-actions">
        ${y.isHost ? '<button class="btn big" type="button" data-act="again">⚡ ارجع للغرفة</button>' : '<p class="why wait">مستنيين صاحب الغرفة يرجّعكم ليها</p>'}
        <a class="final-exit" href="/">خروج</a>
      </div>`);

    if (!celebrated) {
      celebrated = true;
      fx.confettiBolts(me && me.rank === 1 ? 4000 : 2500);
      if (me && me.rank === 1) { fx.lightning(document.body, { intensity: 1 }); sfx.play('thunder'); }
    }
  }
  return { update };
}
