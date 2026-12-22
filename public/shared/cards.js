// «لخبطة» — the three cards (contract §12.9): names, colours and inline SVG icons, shared by the
// phone, the display and the guide so they look the same everywhere.
//   هجوم  (wire id `short`)  red, two crossed swords
//   دفاع  (wire id `shield`) cyan, a shield
//   مضاعفة (wire id `boost`)  green, a big ×2

export const CARD_INFO = Object.freeze({
  short: { id: 'short', name: 'هجوم', color: '#ff3b5c', what: 'اختار لاعب وهنّج الكيبورد بتاعه' },
  shield: { id: 'shield', name: 'دفاع', color: '#27e0ff', what: 'تصدّ أي هجوم عليك' },
  boost: { id: 'boost', name: 'مضاعفة', color: '#3dff8b', what: 'نقطك في السؤال ده \u2066×2\u2069' },
});
export const CARD_ORDER = Object.freeze(['short', 'shield', 'boost']);
/** §12.10 B/C in one line (guide, lobby hint). */
export const CARDS_RULE = 'كل كارت بيتجدد كل 3 أسئلة، وآخر واحد في الترتيب معاه هجومين زيادة';

const SWORDS = `<path d="M5 4h3.2l12 12-2.2 2.2-12-12z" fill="currentColor"/><path d="M27 4h-3.2l-12 12 2.2 2.2 12-12z" fill="currentColor"/>`
  + `<path d="M15.6 19.6 19.6 15.6M16.4 15.6l4 4M11.6 15.6l4 4M15.6 15.6l-4 4" stroke="currentColor" stroke-width="2.6" stroke-linecap="square"/>`
  + `<path d="M20 20l5.2 5.2M12 20l-5.2 5.2" stroke="currentColor" stroke-width="3" stroke-linecap="square"/>`
  + `<rect x="24.6" y="24.6" width="3.6" height="3.6" fill="currentColor"/><rect x="3.8" y="24.6" width="3.6" height="3.6" fill="currentColor"/>`;
const SHIELD = `<path d="M16 2.8 27.5 6.6v9.2L16 29.2 4.5 15.8V6.6z" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="miter"/>`
  + `<path d="M16 7.4l7 2.3v5.4l-7 8.2z" fill="currentColor"/><path d="M16 7.4v15.9l-7-8.2V9.7z" fill="currentColor" opacity=".35"/>`;
const DOUBLE = `<text x="16" y="23.5" text-anchor="middle" direction="ltr" font-size="19" font-weight="800" font-family="Changa, system-ui, sans-serif" fill="currentColor">×2</text>`;

/** Inline SVG icon for a card id ('short' | 'shield' | 'boost'). */
export function cardIcon(id, size = 32) {
  const body = id === 'short' ? SWORDS : id === 'shield' ? SHIELD : DOUBLE;
  return `<svg viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true" focusable="false">${body}</svg>`;
}
