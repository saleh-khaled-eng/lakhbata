// «لخبطة» — home: start a new game, join one by its code, or read the guide.
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol.js';
import { loadLibs, art, sfx } from './play/libs.js';
import { $, logoHTML, rankLineHTML, store, toast, fallbackSceneSVG } from './play/util.js';

const input = $('#code');
const msg = $('#code-msg');
const createBtn = $('#create');
const form = $('#join');
const displayLink = $('#display-link');
const joinToggle = $('#join-toggle');

function openJoin(focus = true) {
  form.hidden = false;
  joinToggle.setAttribute('aria-expanded', 'true');
  if (focus) input.focus();
}
joinToggle.addEventListener('click', () => {
  if (form.hidden) openJoin();
  else input.focus();
});

const clean = (v) => String(v || '').toUpperCase().split('').filter((c) => ROOM_CODE_ALPHABET.includes(c)).join('').slice(0, ROOM_CODE_LENGTH);
const say = (t, kind = 'bad') => { msg.textContent = t; msg.dataset.kind = kind; };

// prefill from ?code= or the last room
const pre = clean(new URLSearchParams(location.search).get('code') || '');
if (pre) { input.value = pre; openJoin(false); }

input.addEventListener('input', () => {
  const v = clean(input.value);
  if (v !== input.value) input.value = v;
  say('');
  paintDisplayLink();
});

function paintDisplayLink() {
  const v = clean(input.value);
  displayLink.href = v.length === ROOM_CODE_LENGTH ? `/host.html?code=${v}` : '/host.html';
}
paintDisplayLink();
displayLink.addEventListener('click', (e) => {
  const v = clean(input.value);
  if (v.length !== ROOM_CODE_LENGTH) {
    e.preventDefault();
    openJoin();
    say('اكتب رقم اللعبة الأول، وبعدين افتح شاشة العرض', 'info');
  }
});

const TOO_MANY = 'طلبات كتير من نفس الشبكة، استنى دقيقة وجرّب تاني';

createBtn.addEventListener('click', async () => {
  if (createBtn.disabled) return;
  createBtn.disabled = true;
  const label = createBtn.innerHTML;
  createBtn.textContent = 'بنجهّز اللعبة…';
  try {
    const r = await fetch('/api/rooms', { method: 'POST' });
    if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
    const data = await r.json();
    const code = clean(data && data.code);
    if (code.length !== ROOM_CODE_LENGTH) throw new Error('bad code');
    location.href = `/play.html?code=${code}`;
  } catch (err) {
    toast(err && err.status === 429 ? TOO_MANY : 'السيرفر مش بيرد دلوقتي، جرّب كمان شوية', { kind: 'bad' });
    createBtn.disabled = false;
    createBtn.innerHTML = label;
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = clean(input.value);
  if (code.length !== ROOM_CODE_LENGTH) {
    say(`رقم اللعبة ${ROOM_CODE_LENGTH} حروف وأرقام، زي ABCD`);
    input.focus();
    return;
  }
  say('بندوّر على اللعبة…', 'info');
  try {
    const r = await fetch(`/api/rooms/${code}`, { cache: 'no-store' });
    if (r.status === 404) { say('مفيش لعبة بالرقم ده، اتأكد منه تاني'); return; }
    if (r.status === 429) { say(TOO_MANY); return; }
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json().catch(() => ({}));
    if (data && data.exists === false) { say('مفيش لعبة بالرقم ده، اتأكد منه تاني'); return; }
    location.href = `/play.html?code=${code}`;
  } catch {
    say('السيرفر مش بيرد، جرّب تاني كمان شوية');
  }
});

// rank from localStorage
$('#rank').innerHTML = rankLineHTML(store.lifetime().volts);

window.addEventListener('pointerdown', () => sfx.unlock(), { once: true, capture: true });

// sound library only; the home art is a static image now
loadLibs();
