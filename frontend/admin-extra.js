/**
 * admin-extra.js — дополнительные разделы админ-панели:
 *   Промокоды · Почта (CotCloud) · Переписки (журнал Telegram/Instagram) · Форум даркнета · Предметы
 * Подключается после main.js. Использует хуки из App.adminPanelApp:
 *   window.__adminSwitchView, window.__adminApi, window.__adminPerms, window.__adminCloseMenu
 */
(function () {
  'use strict';
  if (document.body.dataset.page !== 'admin') return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = (path, opts) => window.__adminApi(path, opts || {});
  const fmtDate = (d) => { try { return new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const toast = (t) => { if (typeof window.showToast === 'function') window.showToast(t); else { const el = document.createElement('div'); el.className = 'ax-toast'; el.textContent = t; document.body.appendChild(el); setTimeout(() => el.remove(), 2400); } };

  const css = document.createElement('style');
  css.textContent = `
    .ax-card{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:14px;margin-bottom:10px}
    .ax-row{display:flex;align-items:center;gap:10px}
    .ax-grow{flex:1;min-width:0}
    .ax-title{font-weight:650;font-size:15px;word-break:break-word}
    .ax-sub{font-size:12.5px;color:rgba(255,255,255,.55);margin-top:3px;word-break:break-word}
    .ax-body{font-size:13.5px;line-height:1.45;margin-top:8px;white-space:pre-wrap;word-break:break-word;color:rgba(255,255,255,.9)}
    .ax-btn{border:0;border-radius:10px;padding:8px 12px;font:600 13px inherit;font-family:inherit;cursor:pointer;background:rgba(255,255,255,.1);color:#fff}
    .ax-btn.pri{background:#0a84ff}.ax-btn.red{background:rgba(255,69,58,.18);color:#ff6961}
    .ax-btn:disabled{opacity:.45;cursor:default}
    .ax-form{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:14px 0}
    .ax-form .full{grid-column:1/-1}
    .ax-form label{font-size:12px;color:rgba(255,255,255,.55);display:block;margin-bottom:4px}
    .ax-in{width:100%;box-sizing:border-box;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1);border-radius:10px;color:#fff;padding:10px;font:15px inherit;font-family:inherit;outline:none}
    .ax-pill{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(48,209,88,.15);color:#30d158}
    .ax-pill.off{background:rgba(255,255,255,.1);color:rgba(255,255,255,.6)}
    .ax-pill.warn{background:rgba(255,159,10,.15);color:#ffb340}
    .ax-pill.bad{background:rgba(255,69,58,.15);color:#ff6961}
    .ax-empty{text-align:center;color:rgba(255,255,255,.5);padding:30px 0;font-size:14px}
    .ax-search{margin:12px 0}
    .ax-toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);background:#222;color:#fff;padding:10px 16px;border-radius:12px;z-index:9999;font-size:14px}
    .ax-chips{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}
    .ax-chip{border:1px solid rgba(255,255,255,.12);background:transparent;color:rgba(255,255,255,.8);border-radius:999px;padding:6px 12px;font:600 12.5px inherit;font-family:inherit;cursor:pointer}
    .ax-chip.active{background:#fff;color:#000}
  `;
  document.head.appendChild(css);

  // ── Регистрация разделов ─────────────────────────────────────
  const ICONS = {
    promo: '<svg viewBox="0 0 24 24" fill="none"><rect x="3.5" y="9" width="17" height="11.5" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M2.5 9h19M12 9v11.5M12 9c-1.5-3.8-6.5-4.2-6.5-1.4C5.5 9 12 9 12 9zm0 0c1.5-3.8 6.5-4.2 6.5-1.4C18.5 9 12 9 12 9z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 6.5L12 13l8.5-6.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chats: '<svg viewBox="0 0 24 24" fill="none"><path d="M21 12a8 8 0 01-11.8 7L4 20l1.1-4.2A8 8 0 1121 12z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8.5 10.5h7M8.5 13.5h4.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    forum: '<svg viewBox="0 0 24 24" fill="none"><path d="M4 5h11v8H8l-4 3V5z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M15 9h5v9l-3-2.5h-6V13" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    items: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  };
  window.AdminViews = window.AdminViews || {};
  function register(id, title, render, opts) {
    window.AdminViews[id] = { title, render };
    const list = document.querySelector('.side-menu-list');
    const before = document.getElementById('menuLogBtn');
    if (!list || document.getElementById('view-' + id)) return;
    const btn = document.createElement('button');
    btn.className = 'side-menu-item';
    btn.dataset.view = id;
    btn.dataset.extra = '1';
    btn.innerHTML = (ICONS[opts && opts.icon] || ICONS.promo) + esc(title);
    btn.addEventListener('click', () => { window.__adminSwitchView(id); if (window.__adminCloseMenu) window.__adminCloseMenu(); });
    list.insertBefore(btn, before || null);
    const view = document.createElement('div');
    view.className = 'view';
    view.id = 'view-' + id;
    view.style.display = 'none';
    view.innerHTML = '<div class="wrap" id="ax-' + id + '"></div>';
    const anyView = document.querySelector('.view');
    (anyView ? anyView.parentNode : document.body).appendChild(view);
  }
  const root = (id) => document.getElementById('ax-' + id);

  // ════════════════════════════════════════════════════════════
  // Промокоды
  // ════════════════════════════════════════════════════════════
  async function renderPromo() {
    const el = root('promo');
    el.innerHTML = `<div class="hero-title">Промокоды</div>
      <div class="hero-desc">Код — любая фраза, например PROMO2027. Один раз на аккаунт, награда падает в кошелёк активного персонажа.</div>
      <div class="ax-card">
        <div class="ax-form">
          <div class="full"><label>Код</label><input class="ax-in" id="pcCode" maxlength="32" placeholder="PROMO2027" style="text-transform:uppercase"></div>
          <div><label>Деньги, $</label><input class="ax-in" id="pcUsd" type="number" min="0" step="0.01" placeholder="0"></div>
          <div><label>Звёзды</label><input class="ax-in" id="pcStars" type="number" min="0" step="1" placeholder="0"></div>
          <div><label>Лимит активаций</label><input class="ax-in" id="pcMax" type="number" min="1" placeholder="без лимита"></div>
          <div><label>Действует до</label><input class="ax-in" id="pcExp" type="datetime-local"></div>
          <div class="full"><label>Только аккаунтам старше, дней (против твинков)</label><input class="ax-in" id="pcAge" type="number" min="0" max="365" placeholder="0"></div>
        </div>
        <button class="ax-btn pri" id="pcCreate" style="width:100%;padding:12px">Выпустить промокод</button>
      </div>
      <div id="pcList"><div class="ax-empty">Загрузка…</div></div>`;
    el.querySelector('#pcCreate').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const body = {
        code: el.querySelector('#pcCode').value.trim(),
        rewardUsd: Number(el.querySelector('#pcUsd').value) || 0,
        rewardStars: Number(el.querySelector('#pcStars').value) || 0,
        maxUses: el.querySelector('#pcMax').value || null,
        expiresAt: el.querySelector('#pcExp').value ? new Date(el.querySelector('#pcExp').value).toISOString() : null,
        minAccountAgeDays: Number(el.querySelector('#pcAge').value) || 0,
      };
      btn.disabled = true;
      try {
        await api('/api/promo/admin', { method: 'POST', body });
        toast('Промокод ' + body.code.toUpperCase() + ' выпущен');
        renderPromo();
      } catch (er) {
        const m = { invalid_code: 'Код: 3–32 символа, буквы, цифры, «-» и «_»', invalid_reward: 'Укажите награду', code_taken: 'Такой код уже есть', reward_over_limit: 'Награда выше лимита — нужен тех-админ', invalid_expires: 'Дата окончания должна быть в будущем' };
        toast(m[er && er.data && er.data.error] || 'Не удалось выпустить промокод');
      } finally { btn.disabled = false; }
    });
    let data;
    try { data = await api('/api/promo/admin'); } catch (er) { el.querySelector('#pcList').innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; return; }
    const list = data.promos || [];
    el.querySelector('#pcList').innerHTML = list.length ? list.map((p) => {
      const expired = p.expires_at && new Date(p.expires_at) <= new Date();
      const st = !p.active ? '<span class="ax-pill off">выключен</span>' : expired ? '<span class="ax-pill warn">истёк</span>' : '<span class="ax-pill">активен</span>';
      const reward = [Number(p.reward_usd) > 0 ? '$' + Number(p.reward_usd).toLocaleString('en-US') : null, Number(p.reward_stars) > 0 ? p.reward_stars + ' звёзд' : null].filter(Boolean).join(' + ');
      return `<div class="ax-card" data-id="${p.id}">
        <div class="ax-row"><div class="ax-grow"><div class="ax-title">${esc(p.code)} ${st}</div>
          <div class="ax-sub">${esc(reward)} · активаций ${p.used_count}${p.max_uses ? ' / ' + p.max_uses : ''}${p.expires_at ? ' · до ' + fmtDate(p.expires_at) : ' · бессрочно'}${p.min_account_age_days ? ' · аккаунт от ' + p.min_account_age_days + ' дн.' : ''}${p.created_by_username ? ' · выпустил @' + esc(p.created_by_username) : ''}</div></div></div>
        <div class="ax-row" style="margin-top:10px;gap:8px">
          <button class="ax-btn" data-pc="who">Кто активировал</button>
          <button class="ax-btn ${p.active ? 'red' : ''}" data-pc="toggle">${p.active ? 'Выключить' : 'Включить'}</button>
        </div>
        <div class="pc-who"></div>
      </div>`;
    }).join('') : '<div class="ax-empty">Промокодов пока нет</div>';
    el.querySelectorAll('[data-pc]').forEach((b) => b.addEventListener('click', async () => {
      const card = b.closest('[data-id]');
      const id = card.dataset.id;
      const p = list.find((x) => String(x.id) === id);
      if (b.disabled) return;
      b.disabled = true;
      try {
        if (b.dataset.pc === 'toggle') {
          await api('/api/promo/admin/' + id, { method: 'PATCH', body: { active: !p.active } });
          renderPromo();
        } else {
          const d = await api('/api/promo/admin/' + id + '/redemptions');
          const rs = d.redemptions || [];
          card.querySelector('.pc-who').innerHTML = rs.length ? rs.map((r) => `<div class="ax-row" style="margin-top:8px" data-rid="${r.id}">
              <div class="ax-grow ax-sub">${esc(r.character_name || '—')} · @${esc(r.tg_username || '—')} · ${fmtDate(r.created_at)}${r.revoked_at ? ' · <b>отменено</b>' : ''}</div>
              ${r.revoked_at ? '' : '<button class="ax-btn red" data-revoke>Отменить</button>'}</div>`).join('') : '<div class="ax-sub" style="margin-top:8px">Никто ещё не активировал</div>';
          card.querySelectorAll('[data-revoke]').forEach((rb) => rb.addEventListener('click', async () => {
            if (rb.disabled) return; rb.disabled = true;
            try {
              const r = await api('/api/promo/admin/redemptions/' + rb.closest('[data-rid]').dataset.rid + '/revoke', { method: 'POST' });
              toast('Отменено: списано $' + r.takeUsd + (r.takeStars ? ' и ' + r.takeStars + ' звёзд' : ''));
              b.disabled = false; b.click();
            } catch (er) { toast('Не удалось отменить'); rb.disabled = false; }
          }));
        }
      } catch (er) { toast('Ошибка'); } finally { b.disabled = false; }
    }));
  }
  register('promo', 'Промокоды', renderPromo, { icon: 'promo' });

  window.AdminExtra = { register, root, api, esc, fmtDate, toast, ICONS };
})();
