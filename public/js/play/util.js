// Small DOM + storage helpers shared by the home and play pages.
import { art } from './libs.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** html`...` → string with ${} values escaped unless wrapped in raw(). */
export function raw(s) { return { __raw: String(s ?? '') }; }
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < vals.length) {
      const v = vals[i];
      if (Array.isArray(v)) out += v.map((x) => (x && x.__raw != null ? x.__raw : esc(x))).join('');
      else if (v && v.__raw != null) out += v.__raw;
      else if (v === false || v == null) out += '';
      else out += esc(v);
    }
  });
  return raw(out);
}
export const setHTML = (el, h) => { el.innerHTML = h && h.__raw != null ? h.__raw : String(h ?? ''); };

export const fmtNum = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
/** points with their unit: «840 نقطة» (contract §12.4) */
export const pts = (n) => `${fmtNum(n)} نقطة`;
export const volts = pts; // old name, kept for callers

/* ---------- avatars: art.js if present, otherwise our own badge ---------- */
export const AVATARS = [
  { e: '💡', n: 'لمبة' }, { e: '🔌', n: 'فيشة' }, { e: '🔋', n: 'بطارية' }, { e: '🧯', n: 'طفاية' },
  { e: '🗼', n: 'برج' }, { e: '🎚️', n: 'مفتاح' }, { e: '🌀', n: 'دوامة' }, { e: '🔘', n: 'بريزة' },
  { e: '⏱️', n: 'ساعة' }, { e: '🧲', n: 'مغناطيس' }, { e: '⚡', n: 'شرارة' }, { e: '🏮', n: 'فانوس' },
];
const AV_BG = ['#2f7f93', '#2e6650', '#1f4f60', '#3a5e6b', '#5c9a55', '#2f6f7e'];

export function avatarHTML(index, { size = 44, lit = false } = {}) {
  const i = ((Number(index) || 0) % 12 + 12) % 12;
  const svg = art.avatarSVG(i, { size, lit });
  if (svg) return `<span class="av" style="--s:${size}px">${svg}</span>`;
  const a = AVATARS[i];
  return `<span class="av av-fb${lit ? ' lit' : ''}" style="--s:${size}px;--bg:${AV_BG[i % AV_BG.length]}" role="img" aria-label="${a.n}"><span>${a.e}</span></span>`;
}

export function logoHTML(width = 220) {
  const svg = art.logoSVG({ width });
  if (svg) return `<span class="logo-art">${svg}</span>`;
  return `<span class="wordmark" style="--w:${width}px" role="img" aria-label="لخبطة"><span class="wm-bolt" aria-hidden="true">${BOLT}</span><span class="wm-text" aria-hidden="true">لخبطة</span></span>`;
}

export const BOLT = '<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path d="M13.5 1 4 13.5h6.2L8.8 23 20 9.6h-6.4z" fill="var(--volt)" stroke="var(--ink)" stroke-width="1.6" stroke-linejoin="round"/></svg>';

/* ---------- toast ---------- */
let toastTimer = 0;
export function toast(msg, { kind = '', ms = 2600 } = {}) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.className = 'toast show ' + kind;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast ' + kind; }, ms);
}

/* ---------- storage ---------- */
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
export const store = {
  profile() {
    const p = LS.get('lakhbata.profile', null);
    if (!p || typeof p !== 'object') return null;
    return { name: String(p.name || '').slice(0, 14), avatar: ((Number(p.avatar) || 0) % 12 + 12) % 12 };
  },
  setProfile(p) { LS.set('lakhbata.profile', { name: p.name, avatar: p.avatar }); },
  muted() { return !!LS.get('lakhbata.muted', false); },
  setMuted(b) { LS.set('lakhbata.muted', !!b); },
  lastRoom() { return LS.get('lakhbata.lastRoom', null); },
  setLastRoom(code) { LS.set('lakhbata.lastRoom', code); },
  lifetime() {
    const l = LS.get('lakhbata.lifetime', null) || {};
    return { volts: Math.max(0, Number(l.volts) || 0), games: Math.max(0, Number(l.games) || 0), credited: Array.isArray(l.credited) ? l.credited : [] };
  },
  /** add a finished game's score exactly once (keyed by a game fingerprint) */
  creditGame(key, score) {
    const l = store.lifetime();
    if (l.credited.includes(key)) return { ...l, added: 0, already: true };
    l.volts += Math.max(0, Math.round(Number(score) || 0));
    l.games += 1;
    l.credited = [...l.credited.slice(-30), key];
    LS.set('lakhbata.lifetime', l);
    return { ...l, added: score, already: false };
  },
};

/* ---------- lifetime rank (contract §8, names from §12.4) ---------- */
export const RANKS = [
  { name: 'مبتدئ', min: 0, max: 5000 },
  { name: 'شاطر', min: 5000, max: 20000 },
  { name: 'محترف', min: 20000, max: 60000 },
  { name: 'أسطورة', min: 60000, max: Infinity },
];
export function rankFor(total) {
  const t = Math.max(0, Number(total) || 0);
  const i = RANKS.findIndex((r) => t < r.max);
  const idx = i === -1 ? RANKS.length - 1 : i;
  const r = RANKS[idx];
  const next = RANKS[idx + 1] || null;
  const progress = next ? (t - r.min) / (r.max - r.min) : 1;
  return { ...r, index: idx, next, progress: Math.max(0, Math.min(1, progress)), toNext: next ? r.max - t : 0 };
}

export function rankCardHTML(total, { compact = false } = {}) {
  const r = rankFor(total);
  const pct = Math.round(r.progress * 100);
  return `<div class="rank-card${compact ? ' compact' : ''}">
    <div class="rank-top"><span class="rank-label">رتبتك</span><b class="rank-name">${esc(r.name)}</b><span class="volt">${pts(total)}</span></div>
    <div class="rank-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
    <div class="rank-next">${r.next ? `فاضل ${pts(r.toNext)} وتبقى <b>${esc(r.next.name)}</b>` : 'وصلت لأعلى رتبة، يا أسطورة!'}</div>
  </div>`;
}

/** one small line for footers: «رتبتك: مبتدئ · 1,200 نقطة» */
export function rankLineHTML(total) {
  const r = rankFor(total);
  return `رتبتك: <b>${esc(r.name)}</b> · ${pts(total)}`;
}

/** Arabic counting: 1 «سؤال واحد», 2 «سؤالين», 3–10 «5 أسئلة», 11+ «20 سؤال» */
export function countText(n, [one, two, few, many]) {
  n = Math.max(0, Math.round(Number(n) || 0));
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}
export const questionsText = (n) => countText(n, ['سؤال واحد', 'سؤالين', 'أسئلة', 'سؤال']);
export const categoriesText = (n) => countText(n, ['فئة واحدة', 'فئتين', 'فئات', 'فئة']);
export const playersText = (n) => countText(n, ['لاعب واحد', 'لاعبين', 'لاعبين', 'لاعب']);

/* ---------- fallback scene (used only when art.js is missing): the city photo under a dark gradient ---------- */
export function fallbackSceneSVG() {
  return '<div class="fb-city" aria-hidden="true"></div>';
}
