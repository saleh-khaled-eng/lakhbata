// Lobby: game code + share, the players, host picks the game settings (length §12.7, question
// time + after-time rule §12.9) and 1–6 categories.
import {
  C2S, LIMITS, GAME_LENGTHS, GAME_LENGTH_DEFAULT, QUESTION_TIMES, QUESTION_TIME_DEFAULT, OVERTIME_CHOICES, OVERTIME_DEFAULT, SCORING,
} from '../../shared/protocol.js';
import { esc, avatarHTML, toast, BOLT, questionsText, categoriesText, playersText } from './util.js';

const MAX_CATS = LIMITS.CATEGORIES_PER_GAME; // up to 6
const MIN_CATS = 1;
const LENGTHS = Array.isArray(GAME_LENGTHS) && GAME_LENGTHS.length ? GAME_LENGTHS
  : [{ id: 5, label: 'قصير', desc: '5 أسئلة' }, { id: 10, label: 'متوسط', desc: '10 أسئلة' }, { id: 20, label: 'طويل', desc: '20 سؤال' }, { id: 30, label: 'طويل جدًا', desc: '30 سؤال' }];
const DEFAULT_LEN = GAME_LENGTH_DEFAULT || 10;

const TIMES = Array.isArray(QUESTION_TIMES) && QUESTION_TIMES.length ? QUESTION_TIMES
  : [{ id: 20, label: '20 ثانية' }, { id: 40, label: '40 ثانية' }, { id: 60, label: 'دقيقة' }];
const OT = Array.isArray(OVERTIME_CHOICES) && OVERTIME_CHOICES.length ? OVERTIME_CHOICES
  : [{ id: true, label: 'ينفع تجاوب بعد الوقت' }, { id: false, label: 'الوقت يخلص، السؤال يقفل' }];

/** The room's options with defaults filled in (older servers only send `length`). */
export function gameOptions(s) {
  const o = (s && s.options) || {};
  return {
    length: Number(o.length) > 0 ? Number(o.length) : DEFAULT_LEN,
    time: Number(o.time) > 0 ? Number(o.time) : (QUESTION_TIME_DEFAULT || 40),
    overtime: typeof o.overtime === 'boolean' ? o.overtime : OVERTIME_DEFAULT !== false,
    locked: o.locked === true,
  };
}

export const gameLength = (s) => {
  const n = Number(s && s.options && s.options.length);
  return n > 0 ? n : DEFAULT_LEN;
};

export function lobbyScreen(el, ctx) {
  el.classList.add('lobby', 'scroll');
  el.innerHTML = `
    <div class="panel code-card">
      <div class="code-lbl">رقم اللعبة</div>
      <div class="code-big ltr" aria-label="رقم اللعبة ${esc(ctx.code.split('').join(' '))}">${esc(ctx.code)}</div>
      <div class="code-actions">
        <button class="btn small share" type="button" data-act="share">ابعت اللينك للصحاب</button>
        <a class="mini-link" href="/host.html?code=${encodeURIComponent(ctx.code)}" target="_blank" rel="noopener">شاشة العرض</a>
        <a class="mini-link" href="/guide.html?from=lobby&amp;code=${encodeURIComponent(ctx.code)}">إزاي تتلعب؟</a>
      </div>
    </div>
    <h2 class="sec-title"><span>اللاعبين</span><span class="sec-count" data-r="pcount"></span></h2>
    <div class="breakers" data-r="players"></div>
    <h2 class="sec-title"><span>إعدادات اللعبة</span></h2>
    <div class="opts" data-r="opts"></div>
    <h2 class="sec-title"><span>الفئات</span><span class="sec-count" data-r="ccount"></span></h2>
    <div data-r="fuses"></div>
    <div class="start-bar" data-r="start"></div>`;

  const R = (n) => el.querySelector(`[data-r="${n}"]`);
  let pending = null; // optimistic category order while the server catches up
  const pendingOpt = {}; // optimistic option values while the server catches up

  function chosenIds(s) {
    return pending || s.categories.map((c) => c.id);
  }

  function sendCats(ids) {
    pending = ids;
    ctx.send(C2S.SET_CATEGORIES, { ids });
    update(ctx);
  }

  el.addEventListener('click', async (e) => {
    const s = ctx.state;
    if (!s) return;
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    const isHost = !!(s.you && s.you.isHost);
    if (act === 'share') share(ctx.code);
    else if (act === 'fuse' && isHost) {
      const id = t.dataset.id;
      const ids = chosenIds(s).slice();
      const at = ids.indexOf(id);
      if (at >= 0) ids.splice(at, 1);
      else if (ids.length >= MAX_CATS) { toast(`أقصى حاجة ${MAX_CATS} فئات، شيل واحدة الأول`); return; }
      else ids.push(id);
      sendCats(ids);
    } else if (act === 'random' && isHost) {
      const all = (s.allCategories || []).map((c) => c.id);
      for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
      sendCats(all.slice(0, MAX_CATS));
    } else if (act === 'clear' && isHost) {
      sendCats([]);
    } else if (act === 'opt' && isHost) {
      const k = t.dataset.k;
      const v = k === 'overtime' || k === 'locked' ? t.dataset.v === 'true' : Number(t.dataset.v);
      pendingOpt[k] = v;
      ctx.send(C2S.SET_OPTIONS, { [k]: v });
      update(ctx);
    } else if (act === 'start' && isHost) {
      if (t.getAttribute('aria-disabled') === 'true') { toast(t.dataset.why || 'لسه مش جاهزين'); return; }
      ctx.send(C2S.START);
    } else if (act === 'kick' && isHost) {
      const p = ctx.player(t.dataset.pid);
      if (p && confirm(`تشيل ${p.name} من اللعبة؟`)) ctx.send(C2S.KICK, { pid: p.pid });
    }
  });

  function update(c) {
    const s = c.state;
    const you = s.you || {};
    const isHost = !!you.isHost;
    const serverIds = s.categories.map((x) => x.id);
    if (pending && pending.join() === serverIds.join()) pending = null;
    const ids = chosenIds(s);
    const all = s.allCategories || [];
    const byId = new Map([...all, ...s.categories].map((x) => [x.id, x]));
    const connected = s.players.filter((p) => p.connected).length;
    const server = gameOptions(s);
    for (const k of Object.keys(pendingOpt)) if (pendingOpt[k] === server[k]) delete pendingOpt[k];
    const opt = { ...server, ...pendingOpt };
    const len = opt.length;

    // players
    R('pcount').textContent = `${s.players.length}/${LIMITS.MAX_PLAYERS}`;
    R('players').innerHTML = s.players.map((p) => `
      <div class="breaker${p.connected ? ' on' : ''}${p.pid === you.pid ? ' me' : ''}">
        <span class="lamp" aria-hidden="true"></span>
        ${avatarHTML(p.avatar, { size: 38, lit: p.connected })}
        <span class="b-name">${esc(p.name)}${p.pid === you.pid ? ' <small>(إنت)</small>' : ''}</span>
        ${p.isHost ? '<span class="b-host">صاحب اللعبة</span>' : ''}
        ${!p.connected ? '<span class="b-off">مش متصل</span>' : ''}
        ${isHost && p.pid !== you.pid ? `<button class="b-kick" type="button" data-act="kick" data-pid="${esc(p.pid)}" aria-label="شيل ${esc(p.name)}">✕</button>` : ''}
        <span class="b-switch" aria-hidden="true"></span>
      </div>`).join('');

    // settings: three compact segmented pickers; everyone sees them, only the host can change them
    const seg = (k, label, items) => `
      <div class="opt-row" role="group" aria-label="${esc(label)}">
        <span class="opt-l">${esc(label)}</span>
        <div class="segs n${items.length}">${items.map((it) => `<button type="button" class="seg2" ${isHost ? `data-act="opt" data-k="${k}" data-v="${String(it.id)}"` : 'disabled'} aria-pressed="${it.id === opt[k]}">${it.html}</button>`).join('')}</div>
      </div>`;
    R('opts').innerHTML = `
      ${seg('length', 'عدد الأسئلة', LENGTHS.map((l) => ({ id: l.id, html: `<b>${l.id}</b><small>${esc(l.label)}</small>` })))}
      ${seg('time', 'وقت السؤال', TIMES.map((t) => ({ id: t.id, html: `<b>${esc(t.label)}</b>` })))}
      ${seg('overtime', 'بعد الوقت', OT.map((o) => ({ id: o.id, html: `<b class="sm">${esc(o.label)}</b>` })))}
      ${seg('locked', 'الغرفة', [{ id: false, html: '<b class="sm">مفتوحة</b>' }, { id: true, html: '<b class="sm">🔒 اقفل الغرفة</b>' }])}
      <p class="opt-hint">${opt.overtime ? `لو الوقت خلص تقدر تكمّل، بس الصح بعد الوقت بـ${SCORING.LATE_POINTS} نقطة بس` : 'لما الوقت يخلص السؤال يقفل للكل، واللي ما جاوبش ياخد صفر'}${opt.locked ? ' · الغرفة مقفولة، محدش جديد يقدر يدخل' : ''}${isHost ? '' : ' · صاحب اللعبة بيختار'}</p>`;

    // categories
    R('ccount').textContent = `${ids.length}/${MAX_CATS}`;
    if (isHost) {
      R('fuses').innerHTML = `
        <div class="fuse-tools">
          <span class="seg-lbl hint-pill">اختار من فئة لـ${MAX_CATS} فئات</span>
          <div class="fuse-quick">
            <button type="button" class="chip-btn" data-act="random">🎲 اختار لي</button>
            ${ids.length ? '<button type="button" class="chip-btn" data-act="clear">امسح الكل</button>' : ''}
          </div>
        </div>
        <div class="fuses pick">
          ${all.length ? all.map((cat) => {
            const at = ids.indexOf(cat.id);
            return `<button type="button" class="fuse${at >= 0 ? ' in' : ''}" data-act="fuse" data-id="${esc(cat.id)}" aria-pressed="${at >= 0}">
              <span class="f-cap" aria-hidden="true"></span>
              <span class="f-icon" aria-hidden="true">${esc(cat.icon || '⚡')}</span>
              <span class="f-name">${esc(cat.name)}</span>
              ${at >= 0 ? `<span class="f-order">${at + 1}</span>` : ''}
              <span class="f-cap" aria-hidden="true"></span>
            </button>`;
          }).join('') : '<p class="muted">بنحمّل الفئات…</p>'}
        </div>`;
    } else {
      const chips = ids.map((id, i) => {
        const cat = byId.get(id);
        return cat ? `<div class="fuse in"><span class="f-cap"></span><span class="f-icon">${esc(cat.icon || '⚡')}</span><span class="f-name">${esc(cat.name)}</span><span class="f-order">${i + 1}</span><span class="f-cap"></span></div>` : '';
      }).join('');
      R('fuses').innerHTML = `${chips ? `<div class="fuses chosen">${chips}</div>` : ''}
        <p class="muted center">${ids.length < MIN_CATS ? 'صاحب اللعبة بيختار الفئات…' : `${questionsText(len)} من ${categoriesText(ids.length)}`}</p>`;
    }

    // start bar
    if (isHost) {
      let why = '';
      if (connected < LIMITS.MIN_PLAYERS) why = 'محتاجين لاعب كمان على الأقل عشان نبدأ';
      else if (ids.length < MIN_CATS) why = 'اختار فئة واحدة على الأقل';
      R('start').innerHTML = `
        ${why ? `<p class="why">${esc(why)}</p>` : `<p class="why ok">كله جاهز! ${playersText(s.players.length)} · ${questionsText(len)} من ${categoriesText(ids.length)}</p>`}
        <button class="btn big start" type="button" data-act="start" aria-disabled="${!!why}" data-why="${esc(why)}">${BOLT} ابدأ اللعبة</button>`;
    } else {
      R('start').innerHTML = `<p class="why wait"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> مستنيين صاحب اللعبة يبدأ</p>`;
    }
  }

  return { update };
}

async function share(code) {
  const url = `${location.origin}/play.html?code=${encodeURIComponent(code)}`;
  const text = `تعالى العب لخبطة معانا! رقم اللعبة: ${code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'لخبطة', text, url }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('اتنسخ اللينك، ابعته للصحاب ✔', { kind: 'ok' });
  } catch {
    prompt('انسخ اللينك ده:', url);
  }
}
