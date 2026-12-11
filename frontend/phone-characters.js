/**
 * phone-characters.js — несколько персонажей на одном аккаунте.
 *
 * У каждого персонажа свой «телефон»: сервер сам отдаёт данные активного
 * персонажа (кошелёк, Telegram, Instagram, уведомления…), а здесь:
 *  - после входа узнаём активного персонажа (GET /api/phone/profile) и
 *    подключаем его раскладку/обои/тему (PhoneSettings хранит их по персонажу);
 *  - если анкета активного персонажа не одобрена — блокируем телефон
 *    (доступны только USA.gov и «Настройки»);
 *  - переключение персонажа (из «Настроек → Cotphone ID») с анимацией
 *    и перезагрузкой телефона.
 */
(function () {
  'use strict';
  const PS = window.PhoneSettings;
  const API_BASE = (PS && PS.API_BASE) || '';
  const ALLOWED_WHEN_LOCKED = ['gov', 'settings', 'admin'];

  let profile = null;
  let token = null;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (n) => String(n || '').split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase();

  function api(path, opts) {
    return fetch(API_BASE + path, Object.assign({
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    }, opts || {})).then((r) => r.json().then((d) => (r.ok ? d : Promise.reject(Object.assign(new Error(d.error || 'http'), { code: d.error, missing: d.missing })))));
  }

  // ── Стили (держим здесь, чтобы модуль был самодостаточным) ──────
  const css = document.createElement('style');
  css.textContent = `
    .char-lock{position:absolute;inset:0;z-index:60;display:none;align-items:center;justify-content:center;padding:0 26px;
      background:rgba(0,0,0,.38);-webkit-backdrop-filter:blur(18px) saturate(1.2);backdrop-filter:blur(18px) saturate(1.2)}
    body.char-locked .char-lock{display:flex}
    .char-lock-card{width:100%;max-width:300px;border-radius:26px;padding:24px 20px 18px;text-align:center;color:#fff;
      background:rgba(30,30,34,.72);border:1px solid rgba(255,255,255,.12);box-shadow:0 20px 50px rgba(0,0,0,.35)}
    .char-lock-av{width:72px;height:72px;border-radius:50%;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;
      background:linear-gradient(135deg,#5e5ce6,#bf5af2);font:600 26px -apple-system,system-ui,sans-serif;overflow:hidden}
    .char-lock-av img{width:100%;height:100%;object-fit:cover}
    .char-lock-name{font:600 19px -apple-system,system-ui,sans-serif;letter-spacing:-.2px}
    .char-lock-status{display:inline-flex;align-items:center;gap:6px;margin:8px 0 6px;padding:4px 10px;border-radius:999px;
      font:600 12px -apple-system,system-ui,sans-serif;background:rgba(255,159,10,.18);color:#ffb340}
    .char-lock-status.bad{background:rgba(255,69,58,.18);color:#ff6961}
    .char-lock-text{font:400 13.5px/1.4 -apple-system,system-ui,sans-serif;color:rgba(255,255,255,.72);margin-bottom:16px}
    .char-lock-btn{display:block;width:100%;border:0;border-radius:14px;padding:12px;margin-top:8px;cursor:pointer;
      font:600 15px -apple-system,system-ui,sans-serif;color:#fff;background:#0a84ff}
    .char-lock-btn.sec{background:rgba(255,255,255,.12)}
    .char-lock.shake .char-lock-card{animation:charShake .4s}
    @keyframes charShake{20%{transform:translateX(-8px)}40%{transform:translateX(7px)}60%{transform:translateX(-5px)}80%{transform:translateX(3px)}}
    .lock-char{position:relative;z-index:2;font:600 13px -apple-system,system-ui,sans-serif;color:rgba(255,255,255,.78);text-align:center;margin-top:4px;
      text-shadow:0 1px 6px rgba(0,0,0,.35)}
    .char-switch{position:absolute;inset:0;z-index:950;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
      background:#000;color:#fff;opacity:0;transition:opacity .35s ease;pointer-events:all;border-radius:inherit}
    .char-switch.show{opacity:1}
    .char-switch .char-lock-av{width:84px;height:84px;margin:0;transform:scale(.85);transition:transform .5s cubic-bezier(.2,.9,.3,1.2)}
    .char-switch.show .char-lock-av{transform:scale(1)}
    .char-switch-name{font:600 18px -apple-system,system-ui,sans-serif}
    .char-switch-sub{font:400 13px -apple-system,system-ui,sans-serif;color:rgba(255,255,255,.55)}
    .sub-gate{position:absolute;inset:0;z-index:940;display:none;align-items:center;justify-content:center;padding:0 22px;border-radius:inherit;
      background:radial-gradient(120% 80% at 50% 0%,#1d3a5f 0%,#0b0f17 60%,#05070b 100%)}
    .sub-gate.show{display:flex}
    .sub-card{width:100%;max-width:310px;text-align:center;color:#fff;font-family:-apple-system,system-ui,sans-serif}
    .sub-ic{width:66px;height:66px;border-radius:50%;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#37aee2,#1e96c8)}
    .sub-title{font-size:21px;font-weight:700;letter-spacing:-.3px}
    .sub-text{font-size:14px;line-height:1.45;color:rgba(255,255,255,.65);margin:8px 0 18px}
    .sub-btn{display:flex;align-items:center;justify-content:center;width:100%;border:0;border-radius:14px;padding:13px 14px;margin-top:8px;cursor:pointer;
      font:600 15px -apple-system,system-ui,sans-serif;color:#fff;background:#2aabee}
    .sub-btn.link{justify-content:space-between;background:rgba(255,255,255,.08)}
    .sub-btn.link span{font-weight:500;color:#5ac8fa;font-size:14px}
    .sub-btn:disabled{opacity:.6}
    .char-spinner{width:22px;height:22px;border-radius:50%;border:2.5px solid rgba(255,255,255,.2);border-top-color:#fff;animation:charSpin .8s linear infinite}
    @keyframes charSpin{to{transform:rotate(360deg)}}
  `;
  document.head.appendChild(css);

  function avatar(c) {
    if (c && c.photo) return `<img src="${esc(API_BASE + c.photo)}" alt="">`;
    return esc(initials(c && c.fullName) || '?');
  }

  // ── Заблокированный телефон (анкета не одобрена) ────────────────
  let lockEl = null;
  function ensureLockEl() {
    if (lockEl) return lockEl;
    const home = document.getElementById('homescreen');
    if (!home) return null;
    lockEl = document.createElement('div');
    lockEl.className = 'char-lock';
    lockEl.id = 'charLock';
    home.appendChild(lockEl);
    lockEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cl]');
      if (!b) return;
      if (b.dataset.cl === 'gov' && typeof window.openApp === 'function') window.openApp('gov');
      if (b.dataset.cl === 'settings' && typeof window.openApp === 'function') window.openApp('settings');
    });
    return lockEl;
  }
  function renderLock() {
    const locked = isLocked();
    document.body.classList.toggle('char-locked', locked);
    if (!locked) return;
    const el = ensureLockEl();
    if (!el) return;
    const c = profile.activeCharacter;
    let status = '', text = '', bad = false;
    if (profile.locked === 'no_character' || !c) {
      status = 'Нет персонажа';
      text = 'Создайте персонажа в USA.gov. Телефон откроется, когда анкету одобрят.';
    } else if (profile.locked === 'rejected') {
      status = 'Анкета отклонена'; bad = true;
      text = (c.rejectReason ? 'Причина: ' + esc(c.rejectReason) + '. ' : '') + 'Исправьте анкету в USA.gov и подайте снова.';
    } else {
      status = 'Анкета на рассмотрении';
      text = 'Телефон этого персонажа откроется после одобрения анкеты администрацией.';
    }
    const others = (profile.characters || []).filter((x) => !c || x.id !== c.id).length;
    el.innerHTML = `<div class="char-lock-card">
        <div class="char-lock-av">${avatar(c)}</div>
        <div class="char-lock-name">${esc(c ? c.fullName : 'Cotphone')}</div>
        <div class="char-lock-status${bad ? ' bad' : ''}">${status}</div>
        <div class="char-lock-text">${text}</div>
        <button class="char-lock-btn" data-cl="gov">Открыть USA.gov</button>
        ${others ? '<button class="char-lock-btn sec" data-cl="settings">Сменить персонажа</button>' : ''}
      </div>`;
  }
  function flashLock() {
    const el = ensureLockEl();
    if (!el) return;
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    if (window.PhoneUI && window.PhoneUI.haptic) window.PhoneUI.haptic('error');
  }

  // Имя персонажа на экране блокировки
  function renderLockScreenName() {
    const date = document.getElementById('lockDate');
    if (!date) return;
    let el = document.getElementById('lockChar');
    const c = profile && profile.activeCharacter;
    const many = profile && (profile.characters || []).length > 1;
    if (!c || !many) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'lockChar'; el.className = 'lock-char'; date.insertAdjacentElement('afterend', el); }
    el.textContent = c.fullName;
  }

  function isLocked() { return !!(profile && profile.locked); }

  // ── Синхронизация активного персонажа ───────────────────────────
  let wasLocked = null, lockPoll = null;
  function applyProfile(p) {
    // Анкету одобрили, пока телефон был заблокирован — перезапускаем телефон уже от имени персонажа.
    if (wasLocked && !p.locked) { setTimeout(() => window.location.reload(), 300); }
    wasLocked = !!p.locked;
    if (p.locked && !lockPoll) lockPoll = setInterval(refresh, 20000);
    if (!p.locked && lockPoll) { clearInterval(lockPoll); lockPoll = null; }
    profile = p;
    window.PhoneProfile = p;
    const id = p.activeCharacter ? p.activeCharacter.id : null;
    if (PS && PS.setActiveCharacterId(id)) {
      // Раскладка/обои этого персонажа (впервые на этом устройстве или сменили на другом)
      const s = PS.load();
      if (window.PhoneUI && window.PhoneUI.applySettings) window.PhoneUI.applySettings(s);
      if (window.PhoneGrid && window.PhoneGrid.relayout) window.PhoneGrid.relayout();
    }
    renderLock();
    renderLockScreenName();
    window.dispatchEvent(new CustomEvent('phone-profile', { detail: p }));
  }
  function refresh() {
    if (!token) return Promise.resolve(null);
    return api('/api/phone/profile').then((p) => { hideSubGate(); applyProfile(p); return p; }).catch((e) => {
      if (e && e.code === 'subscription_required') showSubGate(e.missing || []);
      else console.warn('[characters] profile failed', e);
      return null;
    });
  }

  // ── Обязательная подписка на канал/группу проекта ─────────────
  let subEl = null;
  function openTgLink(url) {
    try { const tg = window.Telegram && window.Telegram.WebApp; if (tg && tg.openTelegramLink && /^https:\/\/t\.me\//.test(url)) { tg.openTelegramLink(url); return; } } catch (e) { /* noop */ }
    window.open(url, '_blank', 'noopener');
  }
  function showSubGate(missing) {
    const host = document.getElementById('phone') || document.body;
    if (!subEl) {
      subEl = document.createElement('div');
      subEl.className = 'sub-gate';
      host.appendChild(subEl);
      subEl.addEventListener('click', (e) => {
        const link = e.target.closest('[data-sub-url]');
        if (link) { openTgLink(link.dataset.subUrl); return; }
        const re = e.target.closest('[data-sub-recheck]');
        if (re && !re.disabled) {
          re.disabled = true; re.textContent = 'Проверяем…';
          api('/api/phone/subscription?recheck=1').then((r) => {
            if (r.ok) window.location.reload();
            else { showSubGate(r.missing || []); }
          }).catch(() => { re.disabled = false; re.textContent = 'Я подписался'; });
        }
      });
    }
    subEl.innerHTML = `<div class="sub-card">
      <div class="sub-ic"><svg width="30" height="30" viewBox="0 0 24 24" fill="none"><path d="M21.5 4.5L2.8 11.7c-.9.4-.9 1.2 0 1.5l4.7 1.5 1.8 5.6c.2.6.6.7 1.1.3l2.7-2.2 4.9 3.6c.7.4 1.2.2 1.4-.7l3-14.2c.3-1.1-.4-1.6-1.2-1.3z" fill="#fff"/></svg></div>
      <div class="sub-title">Подпишитесь, чтобы продолжить</div>
      <div class="sub-text">Cotphone доступен участникам проекта COTTAVEN. Подпишитесь и нажмите «Я подписался».</div>
      ${missing.map((m) => `<button class="sub-btn link" data-sub-url="${esc(m.url)}">${esc(m.title)}<span>Открыть</span></button>`).join('')}
      <button class="sub-btn" data-sub-recheck>Я подписался</button>
    </div>`;
    subEl.classList.add('show');
  }
  function hideSubGate() { if (subEl) subEl.classList.remove('show'); }

  /** Переключить телефон на другого персонажа: анимация → сервер → перезагрузка телефона. */
  function switchTo(id) {
    id = Number(id);
    if (!token || (profile && profile.activeCharacter && profile.activeCharacter.id === id)) return Promise.resolve(false);
    const c = profile && (profile.characters || []).find((x) => x.id === id);
    const host = document.getElementById('phone') || document.body;
    const ov = document.createElement('div');
    ov.className = 'char-switch';
    ov.innerHTML = `<div class="char-lock-av">${avatar(c)}</div>
      <div class="char-switch-name">${esc(c ? c.fullName : '')}</div>
      <div class="char-switch-sub">Переключаем телефон…</div><div class="char-spinner"></div>`;
    host.appendChild(ov);
    requestAnimationFrame(() => ov.classList.add('show'));
    return api('/api/phone/profile', { method: 'PATCH', body: JSON.stringify({ activeCharacterId: id }) })
      .then((p) => {
        if (PS) PS.setActiveCharacterId(p.activeCharacter ? p.activeCharacter.id : null);
        setTimeout(() => window.location.reload(), 650);
        return true;
      })
      .catch((e) => {
        ov.classList.remove('show');
        setTimeout(() => ov.remove(), 400);
        throw e;
      });
  }

  window.addEventListener('phone-auth', (e) => { token = e.detail && e.detail.token; refresh(); });
  if (window.PhoneAuth && window.PhoneAuth.token) { token = window.PhoneAuth.token; refresh(); }

  window.PhoneCharacters = {
    get profile() { return profile; },
    isLocked, flashLock, switchTo, refresh,
    isAllowedWhenLocked: (app) => ALLOWED_WHEN_LOCKED.includes(app),
  };
})();
