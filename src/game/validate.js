// Client input validation. Everything coming off the wire goes through here first.
import { LIMITS, C2S, ROLE, CARD, GAME_LENGTHS, QUESTION_TIMES } from '../../public/shared/protocol.js';

export const MAX_FRAME_BYTES = 4096;
const PID_RE = /^[A-Za-z0-9_-]{3,64}$/;
// control chars, bidi overrides/isolates, zero-width chars and BOM/specials
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g;

const len = (s) => Array.from(s).length;

export function validPid(pid) {
  return typeof pid === 'string' && PID_RE.test(pid);
}

/** Clean a display name → string, or null if invalid (empty or too long). */
export function cleanName(name) {
  if (typeof name !== 'string') return null;
  const s = name.replace(BAD_CHARS, '').replace(/\s+/g, ' ').trim();
  if (!s || len(s) > LIMITS.NAME_MAX) return null;
  return s;
}

export function cleanAvatar(avatar) {
  const n = Number(avatar);
  return Number.isInteger(n) && n >= 0 && n < LIMITS.AVATARS ? n : 0;
}

/** Clean an answer → string, or null if not a string / empty / too long. */
export function cleanAnswer(text) {
  if (typeof text !== 'string') return null;
  const s = text.replace(BAD_CHARS, '').replace(/\s+/g, ' ').trim();
  if (!s || len(s) > LIMITS.ANSWER_MAX) return null;
  return s;
}

/**
 * Parse one raw WebSocket frame into a normalised message, or { error } when malformed.
 * Only known fields are copied, so nothing unexpected reaches the engine.
 */
export function parseFrame(raw) {
  if (typeof raw !== 'string') return { error: 'binary frames are not supported' };
  if (raw.length > MAX_FRAME_BYTES) return { error: 'frame too large' };
  let m;
  try { m = JSON.parse(raw); } catch { return { error: 'invalid JSON' }; }
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.type !== 'string') return { error: 'missing type' };
  switch (m.type) {
    case C2S.JOIN:
      if (m.role !== ROLE.PLAYER && m.role !== ROLE.DISPLAY) return { error: 'bad role' };
      if (!validPid(m.pid)) return { error: 'bad pid' };
      return { type: m.type, role: m.role, pid: m.pid, name: m.name, avatar: m.avatar };
    case C2S.PING:
      return { type: m.type, t: typeof m.t === 'number' && Number.isFinite(m.t) ? m.t : 0 };
    case C2S.SET_CATEGORIES:
      if (!Array.isArray(m.ids) || m.ids.length > LIMITS.CATEGORIES_PER_GAME || !m.ids.every((x) => typeof x === 'string' && x.length <= 40)) {
        return { error: 'bad ids' };
      }
      return { type: m.type, ids: m.ids.slice() };
    case C2S.SET_OPTIONS: {
      // any subset of { length, time, overtime, locked } (§12.9, §12.12), at least one, each validated
      const out = { type: m.type };
      if ('length' in m) {
        if (!GAME_LENGTHS.some((l) => l.id === m.length)) return { error: 'bad length' };
        out.length = m.length;
      }
      if ('time' in m) {
        if (!QUESTION_TIMES.some((t) => t.id === m.time)) return { error: 'bad time' };
        out.time = m.time;
      }
      if ('overtime' in m) {
        if (typeof m.overtime !== 'boolean') return { error: 'bad overtime' };
        out.overtime = m.overtime;
      }
      if ('locked' in m) {
        if (typeof m.locked !== 'boolean') return { error: 'bad locked' };
        out.locked = m.locked;
      }
      if (Object.keys(out).length < 2) return { error: 'bad options' };
      return out;
    }
    case C2S.ANSWER:
      return { type: m.type, text: m.text, at: typeof m.at === 'number' && Number.isFinite(m.at) ? m.at : null };
    case C2S.USE_CARD:
      if (m.card !== CARD.SHORT && m.card !== CARD.SHIELD && m.card !== CARD.BOOST) return { error: 'bad card' };
      // «هجوم» names its target by public seat id (§12.9); the engine checks it
      return { type: m.type, card: m.card, target: m.card === CARD.SHORT && validPid(m.target) ? m.target : null };
    case C2S.KICK:
      if (!validPid(m.pid)) return { error: 'bad pid' };
      return { type: m.type, target: m.pid };
    case C2S.START:
    case C2S.SKIP:
    case C2S.PLAY_AGAIN:
      return { type: m.type };
    default:
      return { error: 'unknown type' };
  }
}
