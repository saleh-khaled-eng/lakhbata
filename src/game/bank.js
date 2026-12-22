// Question bank preparation and per-game question picking. Pure; the room passes in the
// categories from questions/index.js, tests pass in fake ones.
import { normalizeAnswer } from '../../public/shared/normalize.js';
import { shuffled } from './rng.js';

/**
 * Validate/clean raw category files. Malformed questions are dropped (never crash).
 * → { list: [{ id, name, icon, questions: [{ key, q, a, alt, d }] }], byId: Map }
 */
export function prepareBank(rawCategories) {
  const list = [];
  const byId = new Map();
  for (const raw of Array.isArray(rawCategories) ? rawCategories : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || byId.has(raw.id)) continue;
    const questions = [];
    const seen = new Set();
    (Array.isArray(raw.questions) ? raw.questions : []).forEach((q, i) => {
      if (!q || typeof q.q !== 'string' || typeof q.a !== 'string') return;
      const text = q.q.trim();
      if (!text || !normalizeAnswer(q.a) || seen.has(text)) return;
      seen.add(text);
      const d = [1, 2, 3].includes(q.d) ? q.d : 2;
      const alt = (Array.isArray(q.alt) ? q.alt : []).filter((x) => typeof x === 'string' && normalizeAnswer(x));
      questions.push({ key: `${raw.id}:${i}`, q: text, a: q.a.trim(), alt, d });
    });
    const cat = {
      id: raw.id,
      name: typeof raw.name === 'string' ? raw.name : raw.id,
      icon: typeof raw.icon === 'string' ? raw.icon : '',
      questions,
    };
    list.push(cat);
    byId.set(cat.id, cat);
  }
  return { list, byId };
}

/** Public catalog for the lobby / GET /api/categories (no questions, no answers). */
export function catalogOf(bank) {
  return bank.list.map((c) => ({ id: c.id, name: c.name, icon: c.icon, count: c.questions.length }));
}

/**
 * Pick up to `count` questions from one category, mixing difficulty:
 * draws round-robin over the difficulty buckets (easy, medium, hard), each bucket shuffled,
 * preferring questions not in `used` (already asked in this room), then plays them easy→hard.
 * If the category has fewer than `count` questions, all of them are used.
 */
export function pickFromCategory(holder, category, count, used = new Set()) {
  const fresh = category.questions.filter((q) => !used.has(q.key));
  const stale = category.questions.filter((q) => used.has(q.key));
  const take = (pool, n) => {
    const buckets = [1, 2, 3].map((d) => shuffled(holder, pool.filter((q) => q.d === d)));
    const out = [];
    let i = 0;
    while (out.length < n && buckets.some((b) => b.length)) {
      const b = buckets[i % 3];
      if (b.length) out.push(b.shift());
      i++;
    }
    return out;
  };
  let picked = take(fresh, count);
  if (picked.length < count) picked = picked.concat(take(stale, count - picked.length));
  return picked.sort((x, y) => x.d - y.d).map(({ key, q, a, alt, d }) => ({ key, q, a, alt: alt.slice(), d }));
}

/**
 * Questions for a whole game (contract §12.7): `length` questions drawn evenly across the chosen
 * categories (quotas differ by at most one; a category that runs out leaves its share to the
 * others; fewer than `length` overall → all that exist), then interleaved so consecutive
 * questions rotate through the categories. Within a category questions go easy → hard.
 * The categories that get the extra question when `length` does not divide evenly are chosen
 * at random (seeded); the rotation starts with them.
 * → [{ key, q, a, alt, d, categoryId, categoryName }]
 */
export function pickForGame(holder, categories, length, used = new Set()) {
  const cats = shuffled(holder, categories.filter((c) => c && c.questions.length > 0));
  const quota = cats.map(() => 0);
  let total = 0;
  for (let progress = true; total < length && progress;) {
    progress = false;
    for (let i = 0; i < cats.length && total < length; i++) {
      if (quota[i] < cats[i].questions.length) { quota[i] += 1; total += 1; progress = true; }
    }
  }
  const lists = cats.map((c, i) => pickFromCategory(holder, c, quota[i], used)
    .map((q) => ({ ...q, categoryId: c.id, categoryName: c.name })));
  const out = [];
  for (let k = 0; out.length < total; k++) {
    for (const list of lists) if (k < list.length) out.push(list[k]);
  }
  return out;
}
