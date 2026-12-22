// «لخبطة» — guide: «رجوع» returns to where the player came from (home, or the lobby with its code).
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol.js';
import { loadLibs, art } from './play/libs.js';
import { fallbackSceneSVG } from './play/util.js';
import { cardIcon, CARD_INFO, CARDS_RULE } from '../shared/cards.js';

// the same card icons and one-line descriptions as in the game (§12.9, §12.10 J)
for (const el of document.querySelectorAll('.g-ico[data-card]')) el.innerHTML = cardIcon(el.dataset.card, 36);
for (const el of document.querySelectorAll('[data-what]')) { const c = CARD_INFO[el.dataset.what]; if (c) el.textContent = c.what; }
for (const el of document.querySelectorAll('[data-rule]')) el.textContent = `${CARDS_RULE}.`;

const params = new URLSearchParams(location.search);
const code = String(params.get('code') || '').toUpperCase().split('').filter((c) => ROOM_CODE_ALPHABET.includes(c)).join('').slice(0, ROOM_CODE_LENGTH);
const fromLobby = params.get('from') === 'lobby' && code.length === ROOM_CODE_LENGTH;
const target = fromLobby ? `/play.html?code=${code}` : '/';

for (const id of ['back', 'back2']) {
  const a = document.getElementById(id);
  if (!a) continue;
  a.href = target;
  if (id === 'back2' && fromLobby) a.textContent = 'رجوع للعبة';
  a.addEventListener('click', (e) => {
    // came straight from that page in this tab: go back in history (keeps its scroll and state)
    try {
      const ref = document.referrer ? new URL(document.referrer) : null;
      if (ref && ref.origin === location.origin && ref.pathname + ref.search === target && history.length > 1) {
        e.preventDefault();
        history.back();
      }
    } catch { /* follow the link */ }
  });
}

loadLibs().then(() => {
  const scene = document.getElementById('scene');
  if (!art.mountScene(scene, { variant: 'day' })) scene.innerHTML = fallbackSceneSVG();
});
