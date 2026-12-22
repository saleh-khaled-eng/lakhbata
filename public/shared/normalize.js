// «لخبطة» — answer normalization, shared by the Worker (judge) and the browser (preview only).
// Contract §7. Plain ESM, no dependencies.
//
//   normalizeAnswer('  الْقَاهِرَة ') → 'القاهره'
//   isCorrect('القاهره', { a: 'القاهرة', alt: [] }) → true
//   isCorrect('بارس', { a: 'باريس' }) → false   (no fuzzy matching)

// tashkeel U+064B–U+0652, superscript alef U+0670, plus the combining madda/hamza marks
// U+0653–U+0655 (what a decomposed أ/إ/آ/ؤ/ئ leaves behind), and tatweel U+0640.
const MARKS = /[\u064B-\u0655\u0670\u0640]/g;

const MAP = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا',
  'ة': 'ه',
  'ى': 'ي',
  'ؤ': 'و',
  'ئ': 'ي',
  'ء': '',
  // Persian/Urdu look-alikes some phone keyboards produce
  'ی': 'ي', 'ې': 'ي', 'ک': 'ك', 'ە': 'ه', 'ۀ': 'ه', 'ہ': 'ه',
};
const MAP_RE = new RegExp('[' + Object.keys(MAP).join('') + ']', 'g');

/** Canonical comparison form of an answer (never throws; non-strings → ''). */
export function normalizeAnswer(str) {
  if (typeof str !== 'string') return '';
  let s = str;
  // NFKC folds Arabic presentation forms (e.g. the lam-alef ligature) into base letters
  // and recomposes decomposed hamza/madda sequences.
  try { s = s.normalize('NFKC'); } catch { /* very old engines */ }
  s = s.replace(MARKS, '');
  s = s.replace(MAP_RE, (ch) => MAP[ch]);
  // drop whitespace, punctuation, symbols and any leftover combining marks
  s = s.replace(/[^\p{L}\p{N}]/gu, '');
  return s.toLowerCase();
}

/**
 * Comparison form that also ignores the definite article: a leading «ال» is dropped from
 * every word (when at least two letters remain), so «الأسد» = «أسد» and
 * «الكرة الطائرة» = «كرة طائرة». Both sides are compared in this form.
 */
export function looseAnswer(str) {
  if (typeof str !== 'string') return '';
  return str
    .split(/\s+/)
    .map((w) => {
      const n = normalizeAnswer(w);
      return n.length >= 4 && n.startsWith('ال') ? n.slice(2) : n;
    })
    .join('');
}

/**
 * True when `input` matches the question's `a` or any of its `alt` after normalization,
 * with or without «ال» on any word. No fuzzy matching beyond that.
 */
export function isCorrect(input, question) {
  if (!question) return false;
  const n = normalizeAnswer(input);
  if (!n) return false;
  const loose = looseAnswer(input);
  const alts = Array.isArray(question.alt) ? question.alt : [];
  for (const cand of [question.a, ...alts]) {
    if (normalizeAnswer(cand) === n) return true;
    if (loose && looseAnswer(cand) === loose) return true;
  }
  return false;
}
