// DEV ONLY — fake room for testing the phone screen without the server (rules of contract §12).
// Loaded only with ?mock=1. Params:
//   phase=lobby|countdown|question|reveal|leaderboard|final   jump straight to a phase (default: lobby)
//   q=N (0-based question index for jumps)  len=5|10|20|30 (game length)  cats=1..6 (categories for jumps)
//   mode=normal|rows|full|auto|live (force the keyboard)  dbl=1 (force a ×2 question)  shorted=1 (a bot attacks me next question)
//   shield=1 (with shorted=1: I hold an active shield, so the attack is blocked)  last=me (I am last → 2 bonus attacks, §12.10 C)
//   refill=1 (jump: show «الكروت اتجددت»)  — jumps put one fire row (climbed 4) and one power-cut row (dropped 4) on the board
//   time=20|40|60 (question time option)  ot=0 (overtime off: the question closes at the clock)
//   answered=1 correct=0|1 (I already answered in a question jump)
//   over=1 (question jump: the clock already ran out → overtime)
//   late=1 (reveal jump: my answer came after the clock)  last=1 (reveal jump: I answered last → last-submitter rule)
//   slow=1 (one bot never answers, so the host must use «كمّل من غير اللي ما جاوبش»)
//   hold=1 (never auto-advance)  qms=40000 (question clock)  host=0 (be a guest)  bots=5  cards=0 (start with no cards)  fast=4
//   err=replaced|kicked|… (fake server error)
//   noms=1 (omit players[].answerMs and reveal late/last, like an older server)
import {
  TIMING, SCORING, GAME_LENGTH_DEFAULT, AWARD_EVERY, QUESTION_TIME_DEFAULT,
  MODE_ORDER, LAST_PLACE_BONUS, CARD_REFILL_EVERY, stagePlan, buildSchedule,
} from '../../shared/protocol.js';

const CATS = [
  { id: 'capitals', name: 'عواصم', icon: '🏛️', count: 30 },
  { id: 'animals', name: 'حيوانات', icon: '🐪', count: 28 },
  { id: 'food', name: 'أكلات', icon: '🍲', count: 25 },
  { id: 'football', name: 'كورة', icon: '⚽', count: 32 },
  { id: 'movies', name: 'أفلام ومسلسلات', icon: '🎬', count: 27 },
  { id: 'science', name: 'علوم', icon: '🔬', count: 30 },
  { id: 'geo', name: 'جغرافيا', icon: '🗺️', count: 26 },
  { id: 'history', name: 'تاريخ', icon: '📜', count: 24 },
  { id: 'songs', name: 'أغاني', icon: '🎵', count: 22 },
  { id: 'proverbs', name: 'أمثال شعبية', icon: '💬', count: 20 },
];
const QS = [
  ['ما عاصمة فرنسا؟', 'باريس'],
  ['أكبر كوكب في المجموعة الشمسية؟', 'المشتري'],
  ['حيوان بيتقال عليه سفينة الصحراء؟', 'الجمل'],
  ['أطول نهر في العالم؟', 'النيل'],
  ['في أي مدينة مصرية توجد الأهرامات الثلاثة وتمثال أبو الهول اللي بناهم الفراعنة من آلاف السنين؟', 'الجيزة'],
  ['عاصمة اليابان؟', 'طوكيو'],
  ['أكلة مصرية فيها عدس ورز ومكرونة وصلصة؟', 'كشري'],
  ['ملك الغابة؟', 'الاسد'],
  ['أقرب كوكب للشمس؟', 'عطارد'],
  ['الغاز اللي بنتنفسه عشان نعيش؟', 'اكسجين'],
];
const BOTS = ['سارة', 'عمر', 'منى', 'كريم', 'هنا', 'يوسف', 'ليلى', 'زياد', 'نور', 'مازن', 'رنا', 'خالد', 'جنى', 'سليم', 'دينا'];

const norm = (s) => String(s || '')
  .replace(/[ً-ْٰـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
  .replace(/[\s\p{P}]/gu, '');

const startCards = () => ({ short: 1, shield: 1, boost: 1 }); // §12.9
const attackedMode = (m) => (m === 'normal' || m === 'rows' ? 'full' : m);   // full / auto / live stay

export function connectMock(opts, params) {
  const { name, avatar, onState, onEvent, onStatus, onError } = opts;
  const P = (k, d) => (params.has(k) ? params.get(k) : d);
  const hold = P('hold', '0') === '1';
  const noMs = P('noms', '0') === '1';
  const f = Math.max(1, Number(P('fast', 1)) || 1); // fast=4 → every timer ÷4
  const T = { cd: TIMING.COUNTDOWN_MS / f, lock: TIMING.CARD_LOCK_MS / f, rv: TIMING.REVEAL_MS / f, lb: TIMING.LEADERBOARD_MS / f, lbEnd: TIMING.ROUND_END_LEADERBOARD_MS / f };
  const qmsParam = params.has('qms') ? Number(P('qms', 40000)) : null;
  const nBots = Math.max(0, Math.min(15, Number(P('bots', 5))));
  const iAmHost = P('host', '1') !== '0';
  const forcedMode = P('mode', null);
  const EVERY = AWARD_EVERY || 5;
  let timer = 0;
  let lockT = 0;
  let finishPending = false;
  let nextFn = null;
  let botTimers = [];
  let joinSeq = 0;
  let arrival = 0;

  const mkPlayer = (pid, nm, av, extra = {}) => ({
    pid, name: nm, avatar: av, isHost: false, connected: true, score: 0, rank: 1, prevRank: null,
    streak: 0, answered: false, lastCorrect: null, lastPoints: 0, joinAt: joinSeq++,
    cards: startCards(), attackedBy: null, blockedBy: null, boost: false, shield: false,
    lastAttackedQ: -10, bonus: 0, ans: null, ...extra,
  });

  const me = mkPlayer('p_me', name, avatar);
  const S = {
    phase: 'lobby', phaseEndsAt: 0, length: Number(P('len', GAME_LENGTH_DEFAULT || 10)) || 10, cats: [], plan: [], players: [],
    qIndex: 0, startsAt: 0, endsAt: 0, seed: 1, reveal: null, titles: null, firstCorrect: false,
    time: Number(P('time', QUESTION_TIME_DEFAULT || 40)) || 40, overtime: P('ot', '1') !== '0',
    attacks: {}, // to → { from, bonus } for the coming question
    schedule: [], lockAt: 0, locked: false, refillQ: -1, lastPid: null,
  };
  if (iAmHost) { me.isHost = true; S.players.push(me); }

  const api = {
    pid: me.pid, state: null, status: 'connecting',
    now: () => Date.now(),
    send(type, p = {}) { setTimeout(() => handle(type, p), 40); return true; },
    close() { clearTimeout(timer); clearTimeout(lockT); botTimers.forEach(clearTimeout); api.status = 'closed'; onStatus('closed'); },
  };

  // questions drawn evenly over the chosen categories and interleaved (§12.7)
  function buildPlan() {
    const n = Math.max(1, S.cats.length);
    S.plan = Array.from({ length: S.length }, (_, i) => ({ q: QS[i % QS.length], cat: S.cats[i % n] || CATS[0] }));
    S.schedule = buildSchedule(S.length);   // §12.10 F: random order, drawn once at start
  }
  const total = () => S.plan.length || S.length;
  const slot = () => S.schedule[S.qIndex] || { mode: 'normal', multiplier: 1 };
  const stageMode = () => forcedMode || slot().mode;
  const mult = () => (P('dbl', '0') === '1' ? 2 : slot().multiplier);
  const question = () => (S.plan[S.qIndex] || { q: QS[0] }).q;
  const durMs = () => (qmsParam ? qmsParam / f : (S.time * 1000) / f);
  const coming = () => (S.phase === 'leaderboard' ? S.qIndex + 1 : S.phase === 'countdown' ? S.qIndex : null);
  const attackOf = (pid) => { for (const [to, a] of Object.entries(S.attacks)) if (a.from === pid) return to; return null; };
  const safeOf = (p) => coming() != null && p.lastAttackedQ === coming() - 1;
  const locked = () => S.phase === 'countdown' && S.locked;
  function lastPlace() {
    const live = S.players.filter((x) => x.connected).sort((a, b) => a.rank - b.rank);
    if (live.length < 2) return null;
    return P('last', '') === 'me' ? me : live[live.length - 1];
  }
  /** §12.10 C: bonus attacks usable now (only by the current last, from question 1, before the lock) */
  function bonusAttacks(p) {
    const c = coming();
    if (c == null || c < 1 || !p.connected || locked()) return 0;
    return lastPlace() === p ? p.bonus : 0;
  }
  function syncLast() {
    const L = lastPlace();
    const pid = L ? L.pid : null;
    if (pid !== S.lastPid) { if (L) L.bonus = LAST_PLACE_BONUS; S.lastPid = pid; }
  }
  const stages = () => Object.values(stagePlan(total())).filter((x) => x > 0).length;

  function rerank() {
    const sorted = S.players.slice().sort((a, b) => b.score - a.score || a.joinAt - b.joinAt);
    sorted.forEach((p, i) => { p.rank = i + 1; });
  }

  function snapshot() {
    const inGame = S.phase !== 'lobby';
    const s = {
      type: 'state', serverNow: Date.now(), code: opts.code, phase: S.phase, phaseEndsAt: S.phaseEndsAt,
      options: { length: S.length, time: S.time, overtime: S.overtime, locked: !!S.locked },
      categories: S.cats.map(({ id, name: n, icon }) => ({ id, name: n, icon })),
      players: S.players.map((p) => {
        const o = {
          pid: p.pid, name: p.name, avatar: p.avatar, isHost: p.isHost, connected: p.connected,
          score: p.score, rank: p.rank, prevRank: p.prevRank, streak: p.streak, answered: p.answered,
          lastCorrect: p.lastCorrect, lastPoints: p.lastPoints, safe: safeOf(p),
        };
        if (!noMs) o.answerMs = S.phase === 'question' && p.ans ? p.ans.timeMs : null;
        return o;
      }),
      keyboard: { seed: S.seed },
    };
    if (!inGame) s.allCategories = CATS;
    if (inGame) {
      const cat = (S.plan[S.qIndex] || {}).cat || CATS[0];
      s.round = {
        index: MODE_ORDER.indexOf(stageMode()), total: stages(),
        keyboardMode: stageMode(), multiplier: mult(), categoryId: cat.id, categoryName: cat.name,
      };
      s.q = { index: S.qIndex, total: total(), startsAt: S.startsAt, endsAt: S.endsAt, lockAt: S.lockAt };
      const c = coming();
      if (c != null && (c === S.refillQ || P('refill', '0') === '1')) s.cardsRefill = true;
      if (S.phase !== 'countdown') s.q.text = question()[0];
    }
    if ((S.phase === 'reveal' || S.phase === 'leaderboard') && S.reveal) {
      s.reveal = JSON.parse(JSON.stringify(S.reveal));
      if (noMs) s.reveal.results.forEach((r) => { delete r.late; delete r.last; });
    }
    if (S.phase === 'final') s.final = { titles: S.titles || [] };
    if (S.players.includes(me)) {
      s.you = {
        pid: me.pid, isHost: me.isHost, answered: me.answered,
        correct: me.ans ? me.ans.correct : null, points: me.ans ? me.ans.points : 0, // provisional until reveal
        keyboardMode: inGame ? (me.attackedBy ? attackedMode(stageMode()) : stageMode()) : 'normal',
        shorted: !!me.attackedBy, shorted_by: me.attackedBy, blocked_by: me.blockedBy,
        boostActive: me.boost, shieldActive: me.shield, attacking: attackOf(me.pid), bonusAttacks: bonusAttacks(me),
        cards: { ...me.cards },
      };
    }
    return s;
  }
  function emit() { const s = JSON.parse(JSON.stringify(snapshot())); api.state = s; onState(s); }
  function event(kind, data) { onEvent({ type: 'event', kind, ...data }); }
  function after(ms, fn) { clearTimeout(timer); nextFn = fn; if (!hold) timer = setTimeout(() => { nextFn = null; fn(); }, ms); }

  /* ---------- phases ---------- */
  function goCountdown() {
    S.phase = 'countdown';
    S.seed = (Math.random() * 2 ** 31) >>> 0;
    S.startsAt = Date.now() + T.cd; S.endsAt = S.startsAt + durMs(); S.phaseEndsAt = S.startsAt;
    S.lockAt = S.startsAt - T.lock; S.locked = false;
    S.reveal = null;
    for (const p of S.players) { p.answered = false; p.ans = null; }
    emit();
    // §12.10 D: the card lock fires even with hold=1, so the attack splash can be looked at
    clearTimeout(lockT);
    lockT = setTimeout(() => { if (S.phase === 'countdown' && !S.locked) { lockCards(); emit(); } }, Math.max(0, S.lockAt - Date.now()));
    after(T.cd, goQuestion);
  }
  /** attacks resolve at the card lock inside the countdown (a shield blocks), then everyone hears about it */
  function lockCards() {
    if (S.locked) return;
    S.locked = true;
    for (const [to, a] of Object.entries(S.attacks)) {
      const t = S.players.find((x) => x.pid === to);
      if (!t) continue;
      if (t.shield) t.blockedBy = a.from; else t.attackedBy = a.from;
      t.lastAttackedQ = S.qIndex;
      event('card', { card: 'short', from: a.from, to, blocked: !!t.shield, bonus: !!a.bonus, hit: true });
    }
    S.attacks = {};
  }
  function goQuestion(startedAgo = 0) {
    clearTimeout(lockT);
    lockCards();
    S.phase = 'question';
    S.startsAt = Math.min(S.startsAt, Date.now() - startedAgo); S.endsAt = S.startsAt + durMs(); S.phaseEndsAt = S.endsAt;
    S.firstCorrect = false;
    emit();
    scheduleBots();
    clearTimeout(timer); nextFn = null;
    if (!S.overtime) {
      // overtime off: the question closes for everyone at the clock (+ grace)
      if (!hold) timer = setTimeout(() => { if (S.phase === 'question') finish('time'); }, Math.max(0, S.endsAt - Date.now()) + 600);
      return;
    }
    // the clock does NOT end the question (§12.1). A bot host moves on a while after the clock when I am a guest.
    if (!me.isHost && !hold) timer = setTimeout(() => { if (S.phase === 'question') finish('skip'); }, Math.max(0, S.endsAt - Date.now()) + 12000 / f);
  }
  function scheduleBots() {
    botTimers.forEach(clearTimeout);
    const slowOne = P('slow', '0') === '1' ? S.players.find((p) => p !== me && !p.isHost) : null;
    botTimers = S.players.filter((p) => p !== me && p.connected && !p.answered && p !== slowOne).map((p) => setTimeout(() => {
      if (S.phase !== 'question' || p.answered) return;
      answer(p, Math.random() < 0.65 ? question()[1] : 'غلط');
    }, (2000 + Math.random() * 14000) / f));
  }
  function answer(p, text, forceT) {
    if (S.phase !== 'question' || p.answered) return;
    const dur = S.endsAt - S.startsAt;
    const t = Math.max(0, forceT != null ? forceT : Date.now() - S.startsAt);
    const late = t > dur;
    if (late && !S.overtime) { if (p === me) onError({ code: 'bad_request', message: 'الوقت خلص' }); return; }
    const correct = norm(text) === norm(question()[1]);
    let points = 0;
    if (correct && late) points = SCORING.LATE_POINTS;
    else if (correct) {
      const base = Math.round(1000 - 700 * t / dur);
      const first = S.firstCorrect ? 0 : 100;
      S.firstCorrect = true;
      points = Math.round((base + first) * (1 + 0.1 * Math.min(p.streak, 5)) * mult() * (p.boost ? 2 : 1));
    }
    p.answered = true;
    p.ans = { text, correct, points, timeMs: t, late, last: false, seq: ++arrival };
    const rank = correct ? S.players.filter((x) => x.ans && x.ans.correct).length : undefined;
    event('answered', { pid: p.pid, correct, rank });
    emit();
    if (S.players.filter((x) => x.connected).every((x) => x.answered)) {
      clearTimeout(timer);
      if (!hold) timer = setTimeout(() => finish('all'), 400);
      else finishPending = true;
    }
  }
  function finish(reason) {
    if (S.phase !== 'question') return;
    finishPending = false;
    const answered = S.players.filter((p) => p.ans);
    if (reason === 'all' && S.overtime && answered.length >= 2) {
      const lastP = answered.slice().sort((a, b) => b.ans.seq - a.ans.seq)[0];
      if (lastP.ans.late) {   // §12.11: only a late last answer is capped
        lastP.ans.points = Math.min(lastP.ans.points, SCORING.LAST_POINTS);
        lastP.ans.last = true;
      }
    }
    goReveal();
  }
  function goReveal() {
    botTimers.forEach(clearTimeout);
    S.phase = 'reveal';
    S.phaseEndsAt = Date.now() + T.rv;
    const results = [];
    for (const p of S.players) p.prevRank = p.rank;
    for (const p of S.players) {
      const a = p.ans;
      p.lastCorrect = !!(a && a.correct);
      p.lastPoints = a ? a.points : 0;
      if (a && a.correct) { p.score += a.points; p.streak += 1; } else p.streak = 0;
      if (a) results.push({ pid: p.pid, correct: a.correct, text: a.text, timeMs: a.timeMs, points: a.points, late: a.late, last: a.last, shorted: !!p.attackedBy, boosted: p.boost });
      p.attackedBy = null; p.blockedBy = null; p.boost = false; p.shield = false; // effects last one question
    }
    rerank();
    syncLast();
    const fastest = results.filter((r) => r.correct).sort((a, b) => a.timeMs - b.timeMs)[0];
    S.reveal = { answer: question()[1], fastestPid: fastest ? fastest.pid : null, results };
    emit();
    const last = S.qIndex >= total() - 1;
    after(T.rv, last ? goFinal : goBoard);
  }
  function goBoard() {
    S.phase = 'leaderboard';
    const handOut = (S.qIndex + 1) % EVERY === 0 && S.qIndex < total() - 1; // long leaderboard only (no cards, §12.9)
    S.phaseEndsAt = Date.now() + (handOut ? T.lbEnd : T.lb);
    // §12.10 B: every card back to one for everyone before questions 4, 7, 10 …
    if ((S.qIndex + 1) % CARD_REFILL_EVERY === 0) { for (const x of S.players) x.cards = startCards(); S.refillQ = S.qIndex + 1; }
    botCards();
    emit();
    after(handOut ? T.lbEnd : T.lb, () => { S.qIndex++; goCountdown(); });
  }
  /** Bots sometimes play cards on the leaderboard (boost, shield, an attack on a random player — maybe me). */
  function botCards() {
    for (const b of S.players) {
      if (b === me || !b.connected) continue;
      if (b.cards.boost > 0 && Math.random() < 0.25) { b.cards.boost--; b.boost = true; event('card', { card: 'boost', from: b.pid, to: b.pid, blocked: false }); }
      if (b.cards.shield > 0 && Math.random() < 0.2) { b.cards.shield--; b.shield = true; }
      if (b.cards.short > 0 && Math.random() < 0.2) {
        const pool = S.players.filter((x) => x !== b && x.connected && !safeOf(x) && !S.attacks[x.pid] && !attackOf(b.pid));
        const t = pool[Math.floor(Math.random() * pool.length)];
        if (t) { b.cards.short--; S.attacks[t.pid] = { from: b.pid, bonus: false }; }
      }
    }
  }
  function goFinal() {
    S.phase = 'final'; S.phaseEndsAt = 0;
    const by = (fn) => S.players.slice().sort((a, b) => fn(b) - fn(a))[0];
    const top = by((p) => p.score);
    S.titles = [
      { id: 'barq', name: 'الأسرع', desc: 'أسرع واحد في الإجابات الصح', pid: top.pid },
      { id: 'mowalled', name: 'أطول سلسلة', desc: 'أكتر إجابات صح ورا بعض', pid: by((p) => p.streak).pid },
      { id: 'fuse', name: 'أكثر أخطاء', desc: 'أكتر واحد جاوب غلط', pid: by((p) => -p.score).pid },
      { id: 'ardy', name: 'الأدق', desc: 'أكتر واحد جاوب صح', pid: by((p) => p.score + p.joinAt).pid },
    ];
    emit();
  }

  /** §12.10 H (jumps): a real previous order with one big climber (fire) and one big drop (power cut) */
  function forceMoves() {
    const ord = S.players.slice().sort((a, b) => a.rank - b.rank);
    const prev = ord.slice();
    const n = prev.length;
    if (n >= 5) {
      const top = prev.shift(); prev.splice(4, 0, top);                         // rank 1 was 5th
      const low = ord[n - 1]; const i = prev.indexOf(low); prev.splice(i, 1); prev.splice(Math.max(0, i - 4), 0, low);   // last was 4 higher
      if (n >= 7) { const a = prev.indexOf(ord[2]), b = prev.indexOf(ord[3]); [prev[a], prev[b]] = [prev[b], prev[a]]; }
    }
    prev.forEach((x, i) => { x.prevRank = i + 1; });
  }

  /* ---------- client frames ---------- */
  function handle(type, p) {
    const host = me.isHost;
    switch (type) {
      case 'set_categories':
        if (!host || S.phase !== 'lobby') return onError({ code: 'not_host' });
        S.cats = (p.ids || []).slice(0, 6).map((id) => CATS.find((c) => c.id === id)).filter(Boolean);
        return emit();
      case 'set_options':
        if (!host) return onError({ code: 'not_host' });
        if ([5, 10, 20, 30].includes(p.length)) S.length = p.length;
        if ([20, 40, 60].includes(p.time)) S.time = p.time;
        if (typeof p.overtime === 'boolean') S.overtime = p.overtime;
        if (typeof p.locked === 'boolean') S.locked = p.locked;
        return emit();
      case 'start':
        if (!host) return onError({ code: 'not_host' });
        if (S.cats.length < 1 || S.players.filter((x) => x.connected).length < 2) return onError({ code: 'bad_request', message: 'لسه مش جاهزين' });
        S.qIndex = 0;
        buildPlan();
        S.players.forEach((x) => { x.cards = startCards(); x.lastAttackedQ = -10; x.bonus = 0; });
        S.lastPid = null; S.refillQ = -1;
        return goCountdown();
      case 'answer':
        return answer(me, String(p.text || '').slice(0, 30));
      case 'use_card': {
        if (!['leaderboard', 'countdown'].includes(S.phase)) return onError({ code: 'bad_request', message: 'الكروت بتتلعب قبل السؤال بس' });
        if (locked()) return onError({ code: 'bad_request', message: 'الكروت اتقفلت، السؤال هيبدأ' });
        if (p.card === 'boost') {
          if (me.cards.boost < 1 || me.boost) return onError({ code: 'bad_request', message: 'المضاعفة شغّالة خلاص' });
          me.cards.boost--; me.boost = true;
          event('card', { card: 'boost', from: me.pid, to: me.pid, blocked: false });
          return emit();
        }
        if (p.card === 'shield') {
          if (me.cards.shield < 1 || me.shield) return onError({ code: 'bad_request', message: 'الدفاع شغّال خلاص' });
          me.cards.shield--; me.shield = true;
          event('card', { card: 'shield', from: me.pid, to: me.pid, blocked: false });
          return emit();
        }
        if (p.card === 'short') {
          if (attackOf(me.pid)) return onError({ code: 'bad_request', message: 'إنت هجمت خلاص على حد في السؤال ده' });
          const bonus = bonusAttacks(me) > 0;
          if (!bonus && me.cards.short < 1) return onError({ code: 'bad_request', message: 'مش معاك كارت هجوم' });
          const target = S.players.find((x) => x.pid === p.target && x !== me && x.connected);
          if (!target) return onError({ code: 'bad_request', message: 'اختار هتهجم على مين' });
          if (safeOf(target)) return onError({ code: 'bad_request', message: `${target.name} اتهجم عليه في السؤال اللي فات، اختار حد تاني` });
          if (S.attacks[target.pid]) return onError({ code: 'bad_request', message: `فيه حد سبقك وهجم على ${target.name}، اختار حد تاني` });
          if (bonus) me.bonus -= 1; else me.cards.short--;
          S.attacks[target.pid] = { from: me.pid, bonus };
          event('card', { card: 'short', from: me.pid, to: target.pid, blocked: false, bonus });
          return emit();
        }
        return onError({ code: 'bad_request' });
      }
      case 'skip':
        if (!host) return onError({ code: 'not_host' });
        if (S.phase === 'question') {
          if (finishPending) return finish('all');
          if (Date.now() < S.endsAt) return onError({ code: 'bad_request' });
          return finish('skip');
        }
        if (nextFn) { const fn = nextFn; clearTimeout(timer); nextFn = null; fn(); }
        return;
      case 'play_again':
        if (!host) return onError({ code: 'not_host' });
        S.phase = 'lobby'; S.qIndex = 0; S.reveal = null; S.titles = null;
        for (const x of S.players) Object.assign(x, { score: 0, rank: 1, prevRank: null, streak: 0, answered: false, lastCorrect: null, lastPoints: 0, cards: startCards(), ans: null, attackedBy: null, blockedBy: null, boost: false, shield: false, lastAttackedQ: -10, bonus: 0 });
        S.lastPid = null; S.refillQ = -1; clearTimeout(lockT);
        rerank();
        return emit();
      case 'kick':
        S.players = S.players.filter((x) => x.pid !== p.pid || x === me);
        event('left', { pid: p.pid });
        return emit();
      default:
    }
  }

  /* ---------- boot ---------- */
  onStatus('connecting');
  // &err=replaced|kicked|room_full|no_room → that server error arrives 2.5 s after boot
  if (P('err', '')) setTimeout(() => { if (api.status !== 'closed') onError({ type: 'error', code: P('err', ''), message: 'mock' }); }, 2500);
  setTimeout(() => {
    api.status = 'open';
    onStatus('open');
    const bots = BOTS.slice(0, nBots).map((n, i) => mkPlayer('p_bot' + i, n, (i * 5 + 1) % 12));
    if (!iAmHost) { bots[0].isHost = true; S.players.push(bots[0]); S.players.push(me); bots.shift(); }
    const jump = P('phase', 'lobby');
    if (jump === 'lobby') {
      emit();
      bots.forEach((b, i) => setTimeout(() => { S.players.push(b); rerank(); event('joined', { pid: b.pid }); emit(); }, 900 * (i + 1)));
      if (!iAmHost) { // the bot host picks categories after a while
        setTimeout(() => { S.cats = CATS.slice(0, 2); emit(); }, 2500);
        setTimeout(() => { S.cats = CATS.slice(0, 4); emit(); }, 4500);
      }
      return;
    }
    // jump: set up a mid-game room
    S.players.push(...bots);
    S.cats = CATS.slice(0, Math.max(1, Math.min(6, Number(P('cats', 6)) || 6)));
    buildPlan();
    S.qIndex = Math.max(0, Math.min(total() - 1, Number(P('q', jump === 'leaderboard' ? EVERY - 1 : 0)) || 0));
    S.players.forEach((x, i) => {
      x.score = Math.round(Math.random() * 600 + 200) * (S.qIndex + 1); x.streak = i % 4;
      x.lastCorrect = i % 3 !== 0; x.lastPoints = x.lastCorrect ? 700 + i * 13 : 0;
      x.cards = startCards();
    });
    rerank();
    forceMoves();
    syncLast();
    if (P('last', '') === 'me') me.bonus = LAST_PLACE_BONUS;
    if (P('cards', '1') === '0') me.cards = { short: 0, shield: 0, boost: 0 };
    if (P('shorted', '0') === '1') {
      const bot = S.players.find((x) => x !== me);
      S.attacks[me.pid] = { from: bot.pid, bonus: false };
      if (P('shield', '0') === '1') { me.shield = true; me.cards.shield = 0; }
      // a player attacked on the previous question cannot be picked: show one bot as `safe`
      const other = S.players.find((x) => x !== me && x !== bot);
      if (other) other.lastAttackedQ = S.qIndex - 1;
    }
    if (jump === 'final') { S.qIndex = total() - 1; return goFinal(); }
    goCountdown();
    if (jump === 'countdown') return;
    clearTimeout(timer);
    const over = P('over', '0') === '1' || P('late', '0') === '1';
    goQuestion(over ? durMs() + 2500 : 1500);
    const dur = S.endsAt - S.startsAt;
    const others = S.players.filter((b) => b !== me);
    if (jump === 'question') {
      // a few bots already answered, on time
      others.slice(0, Math.ceil(others.length / 2)).forEach((b, i) => answer(b, i % 3 ? question()[1] : 'غلط', 2200 + i * 1700));
      if (P('answered', '0') === '1') answer(me, P('correct', '1') !== '0' ? question()[1] : 'بارس', over ? dur + 1800 : undefined);
      if (over && hold) botTimers.forEach(clearTimeout);
      return;
    }
    // reveal / leaderboard: everybody answers (I go last with last=1), the question ends because all answered
    const iLast = P('last', '0') === '1';
    const meAns = () => answer(me, P('correct', '1') !== '0' ? question()[1] : 'بارس', P('late', '0') === '1' ? dur + 2300 : 3100 + (iLast ? 9000 : 0));
    if (!iLast) meAns();
    others.forEach((b, i) => answer(b, Math.random() < 0.7 ? question()[1] : 'غلط', 1800 + i * 1300));
    if (iLast) meAns();
    clearTimeout(timer);
    finish('all');
    if (jump === 'reveal') { clearTimeout(timer); if (!hold) after(T.rv, S.qIndex >= total() - 1 ? goFinal : goBoard); return; }
    clearTimeout(timer);
    forceMoves();
    goBoard();
  }, 300);

  return api;
}
