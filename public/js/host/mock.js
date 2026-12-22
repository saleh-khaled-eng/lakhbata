// «لخبطة» host — DEV ONLY mock server (host.html?mock=1). Scripts snapshots + events
// through every phase so the display and every effect can be checked without the Worker.
// Follows contract Update 2: overtime + last-submitter rule (§12.1/12.2), live answerMs (§12.3),
// game length + difficulty by question number (§12.7), three cards + time options (§12.9).
// Params: &players=2..16  &len=5|10|20|30 (default 10)  &cats=1..6 (default 3)  &fast=1
//         &phase=countdown|question|reveal|leaderboard|final  &hold=1 (freeze on every step; "n" advances)
//         &time=20|40|60 (shown in the lobby)  &ot=0 (overtime off)  &err=replaced|kicked|room_full|no_room
//         &mode=normal|rows|full|auto|live &dbl=1 (force the keyboard / ×2 for every question)
//         §12.10: random schedule, attacks shown at the card lock (questions 2 and 4), refills, and the
//         first leaderboard after a jump gets one big climber (fire) and one big drop (power cut)

import {
  MODE_ORDER, buildSchedule, stagePlan, TIMING, CARD_REFILL_EVERY,
  GAME_LENGTH_DEFAULT, AWARD_EVERY, TITLES, SCORING,
} from '../../shared/protocol.js';

const NAMES = ['سارة', 'محمود', 'نور', 'يوسف', 'منة الله', 'عمر', 'هنا', 'كريم', 'ليلى', 'عبدالرحمن الكبير', 'جنى', 'مصطفى', 'رنا', 'زياد', 'فريدة', 'آدم'];
const CATS = [
  { id: 'capitals', name: 'عواصم', icon: '🏛️' },
  { id: 'animals', name: 'حيوانات', icon: '🐪' },
  { id: 'science', name: 'علوم', icon: '🔬' },
  { id: 'food', name: 'أكل', icon: '🍲' },
  { id: 'space', name: 'فضاء', icon: '🪐' },
  { id: 'football', name: 'كورة', icon: '⚽' },
];
const QS = {
  capitals: [['ما هي عاصمة اليابان؟', 'طوكيو', ['كيوتو', 'طوكيوو', 'بكين']], ['عاصمة المغرب؟', 'الرباط', ['الدار البيضاء', 'مراكش']], ['عاصمة فرنسا؟', 'باريس', ['بارس', 'ليون']], ['عاصمة السعودية؟', 'الرياض', ['جدة', 'مكة']], ['عاصمة إيطاليا؟', 'روما', ['ميلانو', 'رومة']]],
  animals: [['أسرع حيوان بري في العالم؟', 'الفهد', ['النمر', 'الغزال', 'فهد']], ['أكبر حيوان على الأرض؟', 'الحوت الأزرق', ['الفيل', 'الحوت']], ['سفينة الصحراء؟', 'الجمل', ['الحصان', 'جمل']], ['ملك الغابة؟', 'الأسد', ['النمر', 'الفيل']], ['الطائر اللي بيقلّد الكلام؟', 'الببغاء', ['الغراب', 'الحمام']]],
  science: [['وحدة قياس شدة التيار الكهربائي اسمها إيه؟', 'أمبير', ['فولت', 'وات', 'أوم']], ['مين اخترع المصباح الكهربائي؟', 'إديسون', ['تسلا', 'فاراداي']], ['الماء بيغلي عند كام درجة؟', '100', ['90', '80']], ['أخف غاز؟', 'الهيدروجين', ['الهيليوم', 'الأكسجين']], ['رمز الذهب الكيميائي؟', 'Au', ['Ag', 'Go']]],
  food: [['أكلة مصرية مشهورة فيها رز وعدس ومكرونة وصلصة وبصل محمّر وبتتاكل في كل حتة في مصر، اسمها إيه؟', 'كشري', ['كشرى', 'فول', 'محشي']], ['الفلافل في مصر اسمها إيه؟', 'طعمية', ['فلافل', 'بصارة']], ['أكلة من ورق العنب؟', 'محشي', ['ملوخية', 'فتة']], ['حلوى رمضان المشهورة بالجبنة أو القشطة؟', 'كنافة', ['بسبوسة', 'قطايف']], ['شوربة خضرا مصرية؟', 'ملوخية', ['عدس', 'بامية']]],
  space: [['أقرب كوكب للشمس؟', 'عطارد', ['الزهرة', 'المريخ']], ['الكوكب الأحمر؟', 'المريخ', ['المشتري', 'زحل']], ['أكبر كوكب؟', 'المشتري', ['زحل', 'الأرض']], ['الكوكب اللي حواليه حلقات؟', 'زحل', ['أورانوس', 'المشتري']], ['أول إنسان مشي على القمر؟', 'آرمسترونج', ['جاجارين', 'ألدرين']]],
  football: [['النادي اللي لقبه القلعة الحمراء؟', 'الأهلي', ['الزمالك', 'الاهلى']], ['كام لاعب في فريق الكورة في الملعب؟', '11', ['10', '12']], ['البلد اللي كسبت كاس العالم 2022؟', 'الأرجنتين', ['فرنسا', 'البرازيل']], ['لاعب مصري في ليفربول؟', 'صلاح', ['تريزيجيه', 'النني']], ['الماتش كام دقيقة من غير وقت ضايع؟', '90', ['80', '100']]],
};

const clone = (o) => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

export function createMockNet({ code = 'K7QX', onState = () => {}, onEvent = () => {}, onStatus = () => {}, onError = () => {}, params = new URLSearchParams() } = {}) {
  if (params.get('err')) setTimeout(() => onError({ type: 'error', code: params.get('err'), message: 'mock' }), 2500);
  const K = params.get('fast') === '1' ? 0.5 : 1;
  const NP = Math.max(2, Math.min(16, +params.get('players') || 9));
  const LEN = [5, 10, 20, 30].includes(+params.get('len')) ? +params.get('len') : GAME_LENGTH_DEFAULT;
  const NC = Math.max(1, Math.min(6, +params.get('cats') || 3));
  const jumpTo = params.get('phase') || '';
  const hold = params.get('hold') === '1';
  // the real game uses 40 s / 60 s; the mock squeezes that so a game can be watched quickly
  const QMS_EASY = 12000, QMS_HARD = 16000;
  const STAGES = Object.values(stagePlan(LEN)).filter((x) => x > 0).length;
  const SCHED = buildSchedule(LEN);   // §12.10 F
  const CD = TIMING.COUNTDOWN_MS, LOCK = TIMING.CARD_LOCK_MS;
  let emit = !jumpTo;
  let forced = false;

  const chosen = CATS.slice(0, NC);
  // questions spread evenly over the chosen categories, interleaved (§12.7)
  const plan = [];
  for (let i = 0; i < LEN; i++) {
    const c = chosen[i % NC];
    const bank = QS[c.id];
    plan.push({ cat: c, q: bank[Math.floor(i / NC) % bank.length] });
  }

  const S = {
    type: 'state', serverNow: Date.now(), code, phase: 'lobby', phaseEndsAt: 0,
    options: { length: LEN, time: Number(params.get('time')) || 40, overtime: params.get('ot') !== '0' },
    allCategories: CATS.map((c) => ({ ...c, count: 30 })),
    categories: [], players: [],
  };
  const api = { pid: 'd_mock', state: null, status: 'open', now: () => Date.now(), send() { return true; }, close() { clearTimeout(timer); } };

  function push() {
    S.serverNow = Date.now();
    const out = clone(S);
    out.players.forEach((p) => { delete p.skill; delete p.cards; });
    api.state = out;
    if (emit) onState(api.state);
  }
  function event(kind, data) { if (emit) onEvent({ type: 'event', kind, ...data }); }
  function rerank() {
    const order = S.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.score - a.p.score || a.i - b.i);
    order.forEach(({ p }, i) => { p.rank = i + 1; });
  }

  // ---------------- steps (ms may be a function evaluated after the step ran)
  const steps = [];
  const step = (phase, ms, fn) => steps.push({ phase, ms, fn });

  step('lobby', 900, () => push());
  for (let i = 0; i < NP; i++) {
    step('lobby', 650, () => {
      const p = {
        pid: 'p_' + i, name: NAMES[i], avatar: i % 12, isHost: i === 0, connected: true,
        score: 0, rank: i + 1, prevRank: i + 1, streak: 0, answered: false, answerMs: null, lastCorrect: null, lastPoints: null,
        skill: 0.45 + ((i * 37) % 50) / 100,
        cards: { short: 1, shield: 1, boost: 1 },
      };
      S.players.push(p);
      event('joined', { pid: p.pid });
      push();
    });
  }
  chosen.forEach((c) => step('lobby', 450, () => { S.categories.push({ id: c.id, name: c.name, icon: c.icon }); push(); }));
  if (NP > 3) step('lobby', 1400, () => { S.players[3].connected = false; push(); });
  if (NP > 3) step('lobby', 900, () => { S.players[3].connected = true; push(); });

  let answers = [];
  let skipped = false;
  let qTimers = [];
  let qEndsIn = 0;
  let boostNext = new Set();

  for (let qi = 0; qi < LEN; qi++) {
    const { cat, q: [text, answer, wrongs] } = plan[qi];
    const mode = params.get('mode') || SCHED[qi].mode;
    const mult = params.get('dbl') === '1' ? 2 : SCHED[qi].multiplier;
    const qms = (mode === 'normal' || mode === 'rows' ? QMS_EASY : QMS_HARD) * K;
    const awardAfter = (qi + 1) % AWARD_EVERY === 0 && qi < LEN - 1;   // long leaderboard (no cards since §12.9)

    step('countdown', CD, () => {
      delete S.allCategories;
      S.phase = 'countdown';
      const startsAt = Date.now() + CD * K;
      S.phaseEndsAt = startsAt;
      S.round = { index: MODE_ORDER.indexOf(mode), total: STAGES, keyboardMode: mode, multiplier: mult, categoryId: cat.id, categoryName: cat.name };
      S.q = { index: qi, total: LEN, startsAt, endsAt: startsAt + qms, lockAt: startsAt - LOCK * K };
      if (qi > 0 && qi % CARD_REFILL_EVERY === 0) S.cardsRefill = true; else delete S.cardsRefill;
      S.keyboard = { seed: 1000 + qi };
      delete S.reveal;
      S.players.forEach((p) => { p.answered = false; p.answerMs = null; });
      push();
      // somebody uses «مضاعفة» during the 3rd question's countdown
      if (qi === 2 && NP >= 3) {
        const who = [...S.players].sort((a, b) => b.rank - a.rank)[1];
        if (who.cards.boost > 0) {
          who.cards.boost--; boostNext.add(who.pid);
          if (emit) setTimeout(() => event('card', { card: 'boost', from: who.pid, to: who.pid, blocked: false }), 900 * K);
        }
      }
      // §12.10 D: attacks resolve at the card lock inside the countdown; everyone hears about them then
      if (NP >= 3 && (qi === 1 || qi === 3 || params.get('attacks') === '1')) {
        setTimeout(() => {
          if (S.phase !== 'countdown' || S.q.index !== qi) return;
          const byRank = [...S.players].sort((a, b) => a.rank - b.rank);
          event('card', { card: 'short', from: byRank[byRank.length - 1].pid, to: byRank[0].pid, blocked: qi === 3, bonus: qi === 1, hit: true });
          if (NP >= 5) event('card', { card: 'short', from: byRank[2].pid, to: byRank[1].pid, blocked: false, bonus: false, hit: true });
          push();
        }, (CD - LOCK) * K);
      }
    });

    step('question', () => qEndsIn, () => {
      S.phase = 'question';
      delete S.cardsRefill;
      S.q.text = text;
      S.phaseEndsAt = S.q.endsAt;
      const live = S.players.filter((p) => p.connected);
      answers = live.map((p, k) => {
        const correct = Math.random() < p.skill;
        // most answer in time, one or two go into overtime (so the overtime screen shows)
        const late = k === (qi % live.length) || Math.random() < 0.08;
        const at = late ? qms + (1500 + Math.random() * 2500) * K : (1200 + Math.random() * (qms / K - 2500)) * K;
        // now and then somebody never answers: the host then ends the question with «skip» after the clock
        const never = qi % 3 === 1 && k === live.length - 1;
        const typed = correct ? answer : wrongs[Math.floor(Math.random() * wrongs.length)];
        return { p, correct, at, typed, never };
      }).sort((a, b) => a.at - b.at);
      skipped = answers.some((a) => a.never);
      answers = answers.filter((a) => !a.never);
      qEndsIn = skipped ? Math.max(qms + 4000 * K, answers.length ? answers[answers.length - 1].at + 300 : 0) / K : (answers.length ? answers[answers.length - 1].at : qms) / K + 400;
      push();
      qTimers.forEach(clearTimeout);
      let correctRank = 0;
      qTimers = answers.map((a) => setTimeout(() => {
        if (S.phase !== 'question') return;
        a.p.answered = true;
        a.p.answerMs = Math.round(a.at / K);
        a.done = true;
        let rank;
        if (a.correct) rank = ++correctRank;
        event('answered', { pid: a.p.pid, correct: a.correct, rank });
        push();
      }, a.at));
    });

    step('reveal', 5000, () => {
      qTimers.forEach(clearTimeout);
      S.phase = 'reveal';
      S.phaseEndsAt = Date.now() + 5000 * K;
      const prev = new Map(S.players.map((p) => [p.pid, p.rank]));
      const results = [];
      let first = true;
      let fastestPid = null;
      const dur = qms / K;
      // last-submitter rule only when everybody answered (not after a host skip)
      const lastA = !skipped && answers.length >= 2 ? answers[answers.length - 1] : null;
      S.players.forEach((p) => { p.lastCorrect = false; p.lastPoints = 0; });
      answers.forEach((a) => {
        const p = a.p;
        p.answered = true;
        const t = Math.round(a.at / K);
        p.answerMs = t;
        const late = t > dur;
        let points = 0;
        if (a.correct) {
          if (late) points = SCORING.LATE_POINTS;
          else {
            const base = Math.round(1000 - (700 * t) / dur);
            const bonus = first ? 100 : 0;
            if (first) fastestPid = p.pid;
            first = false;
            const mult = 1 + 0.1 * Math.min(p.streak, 5);
            points = Math.round((base + bonus) * mult * S.round.multiplier * (boostNext.has(p.pid) ? 2 : 1));
          }
        }
        const isLast = a === lastA && late;   // §12.11: only a late last answer is capped
        if (isLast) points = Math.min(points, a.correct ? SCORING.LAST_POINTS : 0);
        if (a.correct) { p.streak += 1; p.lastCorrect = true; } else p.streak = 0;
        p.score += points; p.lastPoints = points;
        results.push({ pid: p.pid, correct: a.correct, text: a.typed, timeMs: t, points, late, last: isLast });
      });
      S.players.forEach((p) => { if (!answers.some((a) => a.p === p)) p.streak = 0; p.prevRank = prev.get(p.pid); });
      boostNext = new Set();
      rerank();
      S.reveal = { answer, fastestPid, results };
      push();
    });

    if (qi < LEN - 1) {
      step('leaderboard', awardAfter ? 8000 : 5000, () => {
        S.phase = 'leaderboard';
        S.phaseEndsAt = Date.now() + (awardAfter ? 8000 : 5000) * K;
        if ((qi + 1) % CARD_REFILL_EVERY === 0) S.cardsRefill = true; else delete S.cardsRefill;
        if (emit && !forced && jumpTo && params.get('moves') !== '0') { forced = true; forceMoves(); }
        push();
      });
    }
  }

  step('final', 999999, () => {
    S.phase = 'final';
    S.phaseEndsAt = 0;
    delete S.reveal;
    const by = (f) => [...S.players].sort((a, b) => f(b) - f(a))[0];
    const t = (id, pid) => ({ id, name: TITLES[id].name, desc: TITLES[id].desc, pid });
    S.final = {
      titles: [
        t('barq', by((p) => p.skill).pid),
        t('mowalled', by((p) => p.score).pid),
        t('fuse', by((p) => -p.skill).pid),
        t('ardy', by((p) => p.skill + p.score / 1e5).pid),
      ],
    };
    push();
  });

  /** §12.10 H (jumps): a real previous order with one big climber and one big drop */
  function forceMoves() {
    const ord = [...S.players].sort((a, b) => a.rank - b.rank);
    const prev = ord.slice();
    const n = prev.length;
    if (n >= 5) {
      const top = prev.shift(); prev.splice(4, 0, top);
      const low = ord[n - 1]; const i = prev.indexOf(low); prev.splice(i, 1); prev.splice(Math.max(0, i - 4), 0, low);
    }
    prev.forEach((p, i) => { p.prevRank = i + 1; });
  }

  // ---------------- runner
  let idx = 0;
  let timer = null;
  function run() {
    clearTimeout(timer);
    if (idx >= steps.length) return;
    const s = steps[idx++];
    if (!emit && s.phase === jumpTo) emit = true;
    try { s.fn(); } catch (e) { console.error(e); }
    if (!emit) { run(); return; }
    const ms = typeof s.ms === 'function' ? s.ms() : s.ms;
    if (ms < 999999 && !hold) timer = setTimeout(run, ms * K);
  }
  window.__mockNext = run;
  addEventListener('keydown', (e) => { if (e.key === 'n' || e.key === 'N') run(); });
  onStatus('open');
  setTimeout(run, 50);
  return api;
}
