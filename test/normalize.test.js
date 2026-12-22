import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAnswer, isCorrect, looseAnswer } from '../public/shared/normalize.js';

const ch = (code) => String.fromCharCode(code);
const FATHA = ch(0x064e), DAMMA = ch(0x064f), KASRA = ch(0x0650), SUKUN = ch(0x0652), SHADDA = ch(0x0651);
const TANWEEN_FATH = ch(0x064b), SUPERSCRIPT_ALEF = ch(0x0670), TATWEEL = ch(0x0640);

test('strips tashkeel, shadda, tanween and superscript alef', () => {
  assert.equal(normalizeAnswer('ال' + 'ق' + FATHA + 'ا' + 'ه' + KASRA + 'ر' + FATHA + 'ة'), 'القاهره');
  assert.equal(normalizeAnswer('م' + DAMMA + 'ح' + FATHA + 'م' + SHADDA + FATHA + 'د'), 'محمد');
  assert.equal(normalizeAnswer('ك' + TANWEEN_FATH + 'ت' + SUKUN), 'كت');
  assert.equal(normalizeAnswer('ه' + SUPERSCRIPT_ALEF + 'ذا'), 'هذا');
});

test('strips tatweel', () => {
  assert.equal(normalizeAnswer('بـ' + TATWEEL + TATWEEL + 'اريس'), 'باريس');
});

test('alef forms → ا', () => {
  assert.equal(normalizeAnswer('أسد'), 'اسد');
  assert.equal(normalizeAnswer('إبرة'), 'ابره');
  assert.equal(normalizeAnswer('آدم'), 'ادم');
  assert.equal(normalizeAnswer('ٱلله'), 'الله');
});

test('ة → ه, ى → ي, ؤ → و, ئ → ي, ء dropped', () => {
  assert.equal(normalizeAnswer('مدرسة'), 'مدرسه');
  assert.equal(normalizeAnswer('مستشفى'), 'مستشفي');
  assert.equal(normalizeAnswer('لؤلؤ'), 'لولو');
  assert.equal(normalizeAnswer('بئر'), 'بير');
  assert.equal(normalizeAnswer('سماء'), 'سما');
  assert.equal(normalizeAnswer('ماء'), 'ما');
});

test('removes all whitespace and punctuation', () => {
  assert.equal(normalizeAnswer('  البحر   الأحمر  '), 'البحرالاحمر');
  assert.equal(normalizeAnswer('أبو ظبي'), normalizeAnswer('أبوظبي'));
  assert.equal(normalizeAnswer('القاهرة!؟.،'), 'القاهره');
  assert.equal(normalizeAnswer('"مصر"'), 'مصر');
  assert.equal(normalizeAnswer('\tمصر\n'), 'مصر');
});

test('normalizeAnswer keeps a leading ال; isCorrect ignores it on any word', () => {
  assert.equal(normalizeAnswer('الأسد'), 'الاسد');
  assert.notEqual(normalizeAnswer('الأسد'), normalizeAnswer('أسد'));
  assert.equal(looseAnswer('الكرة الطائرة'), looseAnswer('كرة طائرة'));
  assert.equal(isCorrect('أسد', { a: 'الأسد', alt: [] }), true);
  assert.equal(isCorrect('الأسد', { a: 'أسد', alt: [] }), true);
  assert.equal(isCorrect('كرة طائرة', { a: 'الكرة الطائرة', alt: [] }), true);
  assert.equal(isCorrect('الكرة طائرة', { a: 'كرة الطائرة', alt: [] }), true);
  assert.equal(isCorrect('اسماعيليه', { a: 'الإسماعيلية', alt: [] }), true);
  assert.equal(isCorrect('بارس', { a: 'الباريس', alt: [] }), false, 'still no fuzzy matching');
  assert.equal(isCorrect('ال', { a: 'ال', alt: [] }), true, 'a bare «ال» is not stripped to nothing');
  assert.equal(isCorrect('لون', { a: 'اللون', alt: [] }), true);
});

test('no fuzzy matching: «بارس» ≠ «باريس»', () => {
  assert.equal(isCorrect('بارس', { a: 'باريس', alt: [] }), false);
  assert.equal(isCorrect('باريز', { a: 'باريس', alt: [] }), false);
  assert.equal(isCorrect('باريسس', { a: 'باريس', alt: [] }), false);
  assert.equal(isCorrect('باريس', { a: 'باريس', alt: [] }), true);
});

test('isCorrect matches a or any alt, with all normalizations', () => {
  const q = { a: 'القاهرة', alt: ['مصر القاهرة'] };
  assert.equal(isCorrect('القاهره', q), true);
  assert.equal(isCorrect('ال' + 'ق' + FATHA + 'اهرة', q), true);
  assert.equal(isCorrect(' القاهرة ', q), true);
  assert.equal(isCorrect('مصرالقاهره', q), true);
  assert.equal(isCorrect('قاهرة', q), true, 'leading ال ignored');
  assert.equal(isCorrect('قاهر', q), false);
  assert.equal(isCorrect('عمان', { a: 'عمّان', alt: [] }), true);
  assert.equal(isCorrect('اسماعيليه', { a: 'الإسماعيلية', alt: ['إسماعيلية'] }), true);
  assert.equal(isCorrect('مستشفي', { a: 'مستشفى' }), true);
});

test('presentation forms and decomposed hamza fold to base letters', () => {
  // lam-alef ligature (U+FEFB) and alef + combining hamza above (U+0654)
  assert.equal(normalizeAnswer('س' + ch(0xfefb) + 'م'), 'سلام');
  assert.equal(normalizeAnswer('ا' + ch(0x0654) + 'سد'), 'اسد');
});

test('junk input never throws and never matches', () => {
  for (const bad of [undefined, null, 42, {}, [], '', '   ', '؟؟', '...']) {
    assert.doesNotThrow(() => normalizeAnswer(bad));
    assert.equal(isCorrect(bad, { a: 'باريس' }), false);
  }
  assert.equal(normalizeAnswer(undefined), '');
  assert.equal(isCorrect('باريس', null), false);
  assert.equal(isCorrect('باريس', { a: 'باريس', alt: 'not-an-array' }), true);
});
