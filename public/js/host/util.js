// «لخبطة» host — small pure helpers (no DOM state).
import { MODE_DESC } from '../../shared/keyboard.js';
import { AWARD_EVERY } from '../../shared/protocol.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// plain names (contract §12.4); the one-line description is shared with the phone
export const MODE = {
  normal: { name: 'كيبورد عادي', short: 'عادي', desc: MODE_DESC.normal, from: 'الكيبورد عادي' },
  rows: { name: 'ترتيب الصفوف اتغيّر', short: 'الصفوف اتغيّرت', desc: MODE_DESC.rows, from: 'ترتيب الصفوف اتغيّر من دلوقتي' },
  full: { name: 'الحروف ملخبطة', short: 'الحروف ملخبطة', desc: MODE_DESC.full, from: 'الحروف ملخبطة من دلوقتي' },
  auto: { name: 'الكيبورد بيتبدل لوحده', short: 'بيتبدل لوحده', desc: MODE_DESC.auto, from: 'الكيبورد بيتبدل لوحده' },
  live: { name: 'الحروف بتتلخبط مع كل حرف', short: 'بتتلخبط مع كل حرف', desc: MODE_DESC.live, from: 'من دلوقتي الحروف بتتلخبط مع كل حرف' },
};
export const modeInfo = (m) => MODE[m] || MODE.normal;

/** Format points: 2450 → "2450 نقطة". */
export const pts = (n) => `${Math.round(+n || 0)} نقطة`;

/** ms → "3.1 ث" */
export const secs = (ms) => (ms == null ? '' : `${(Math.max(0, +ms) / 1000).toFixed(1)} ث`);

/** Players sorted by rank (then join order as given). */
export function byRank(players = []) {
  return players.map((p, i) => ({ p, i })).sort((a, b) => (a.p.rank || 99) - (b.p.rank || 99) || a.i - b.i).map((x) => x.p);
}

/**
 * Scene variant + storm intensity (§12.10 F: hard and ×2 questions come in random order now):
 * day for the first easy questions, a storm that grows with the question number, full storm for
 * the ×2 questions and the hardest keyboards, night with the city lit at the end.
 */
export function sceneFor(s) {
  if (!s || s.phase === 'lobby' || !s.round) return { variant: 'day', intensity: 0.3, lit: false };
  if (s.phase === 'final') return { variant: 'night', intensity: 0, lit: true };
  const mode = s.round.keyboardMode || 'normal';
  const qi = s.q ? s.q.index || 0 : 0;
  const qt = Math.max(1, s.q ? s.q.total || 1 : 1);
  if (s.round.multiplier > 1 || mode === 'live' || mode === 'auto') return { variant: 'storm', intensity: 1, lit: false };
  if (mode === 'normal' && qi < 2) return { variant: 'day', intensity: 0.3, lit: false };
  // round to 0.05 so the scene is not re-set on every question
  const k = Math.round((0.35 + 0.5 * (qi / Math.max(1, qt - 1))) * 20) / 20;
  return { variant: 'storm', intensity: Math.min(0.85, k), lit: false };
}

/** Which screen to show, and a key that changes whenever the screen must be rebuilt. */
export function screenKey(s) {
  if (!s) return 'none';
  const qi = s.q ? s.q.index : -1;
  switch (s.phase) {
    case 'lobby': return 'lobby';
    case 'final': return 'final';
    case 'countdown': case 'question': case 'reveal': case 'leaderboard': return `${s.phase}:${qi}`;
    default: return 'lobby';
  }
}

/** Question text size (rem) by length so long questions still fit. */
export function qSize(text = '') {
  const n = [...String(text)].length;
  if (n <= 24) return 4.2;
  if (n <= 45) return 3.5;
  if (n <= 75) return 2.9;
  if (n <= 110) return 2.4;
  return 2;
}

/** Is this the long leaderboard after every AWARD_EVERY-th question (never after the last)? No cards since §12.9. */
export function isRoundEnd(s) {
  if (!s || !s.q) return false;
  const qi = s.q.index || 0, total = s.q.total || 0;
  return (qi + 1) % AWARD_EVERY === 0 && qi < total - 1;
}

/** Number of grid columns for n result cards. */
export function resultCols(n) {
  if (n <= 4) return Math.max(1, n);
  if (n <= 6) return 3;
  if (n <= 12) return 4;
  return 4;
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
