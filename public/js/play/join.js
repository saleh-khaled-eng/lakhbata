// Pre-game screens: join form (name + avatar), messages, loading.
import { esc, avatarHTML, logoHTML, toast, store, rankCardHTML, AVATARS } from './util.js';
import { LIMITS } from '../../shared/protocol.js';

export function joinScreen({ code, profile, error, onJoin }) {
  return (el) => {
    let avatar = profile ? profile.avatar : Math.floor(Math.random() * 12);
    el.classList.add('join', 'scroll');
    el.innerHTML = `
      <div class="join-head">
        <div class="logo-wrap">${logoHTML(170)}</div>
        <p class="join-sub">داخل لعبة رقم <b class="code-inline ltr">${esc(code)}</b></p>
      </div>
      <form class="panel join-form" novalidate>
        ${error ? `<p class="form-err" role="alert">${esc(error)}</p>` : ''}
        <label class="field">
          <span class="field-label">اسمك إيه؟</span>
          <input name="name" type="text" maxlength="${LIMITS.NAME_MAX}" autocomplete="nickname" enterkeyhint="go"
                 placeholder="مثلاً: سارة" value="${esc(profile ? profile.name : '')}" required>
        </label>
        <div class="field">
          <span class="field-label">اختار شكلك</span>
          <div class="av-grid" role="radiogroup" aria-label="الشكل">
            ${AVATARS.map((a, i) => `<button type="button" class="av-pick" role="radio" data-i="${i}" aria-label="${a.n}" aria-checked="${i === avatar}">${avatarHTML(i, { size: 46, lit: i === avatar })}</button>`).join('')}
          </div>
        </div>
        <button class="btn join-go" type="submit">ادخل اللعبة</button>
      </form>
      ${rankCardHTML(store.lifetime().volts, { compact: true })}
      <a class="link-home" href="/">الرئيسية</a>`;

    const form = el.querySelector('form');
    const input = form.elements.name;
    const grid = el.querySelector('.av-grid');
    grid.addEventListener('click', (e) => {
      const b = e.target.closest('.av-pick');
      if (!b) return;
      avatar = Number(b.dataset.i);
      grid.querySelectorAll('.av-pick').forEach((x) => {
        const on = Number(x.dataset.i) === avatar;
        x.setAttribute('aria-checked', String(on));
        x.innerHTML = avatarHTML(Number(x.dataset.i), { size: 46, lit: on });
      });
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = input.value.replace(/\s+/g, ' ').trim().slice(0, LIMITS.NAME_MAX);
      if (!name) {
        toast('اكتب اسمك الأول', { kind: 'bad' });
        input.focus();
        return;
      }
      input.blur();
      onJoin({ name, avatar });
    });
    if (!profile || !profile.name) setTimeout(() => input.focus({ preventScroll: true }), 50);
  };
}

export function messageScreen({ title, body, action = 'home' }) {
  return (el) => {
    el.classList.add('message', 'scroll');
    el.innerHTML = `
      <div class="logo-wrap">${logoHTML(150)}</div>
      <div class="panel msg-card" role="alert">
        <div class="msg-icon" aria-hidden="true">🔌</div>
        <h2>${esc(title)}</h2>
        <p>${body}</p>
        <div class="msg-actions">
          ${action === 'homeAndRetry' ? '<button class="btn secondary" data-act="retry" type="button">جرّب تاني</button>' : ''}
          ${action === 'here' ? '<button class="btn" data-act="retry" type="button">كمّل هنا</button>' : ''}
          <a class="btn${action === 'here' ? ' secondary' : ''}" href="/">الرئيسية</a>
        </div>
      </div>`;
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="retry"]')) location.reload();
    });
  };
}

export function loadingScreen(text) {
  return (el) => {
    el.classList.add('loading');
    el.innerHTML = `<div class="loader" aria-hidden="true"><i></i><i></i><i></i></div><p class="center-msg">${esc(text)}</p>`;
  };
}
