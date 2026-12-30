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

  // ════════════════════════════════════════════════════════════
  // Почта CotCloud
  // ════════════════════════════════════════════════════════════
  async function renderMail(q) {
    const el = root('mail');
    el.innerHTML = `<div class="hero-title">Почта</div><div class="hero-desc">Все письма CotCloud, включая удалённые пользователями. Удаление здесь убирает письмо у обоих.</div>
      <input class="ax-in ax-search" id="mlQ" placeholder="Поиск: адрес, тема, текст" value="${esc(q || '')}"><div id="mlList"><div class="ax-empty">Загрузка…</div></div>`;
    let t = null;
    el.querySelector('#mlQ').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => renderMail(e.target.value), 400); });
    let d;
    try { d = await api('/api/admin/mail' + (q ? '?q=' + encodeURIComponent(q) : '')); } catch (er) { el.querySelector('#mlList').innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; return; }
    const list = d.messages || [];
    el.querySelector('#mlList').innerHTML = list.length ? list.map((m) => `<div class="ax-card" data-id="${m.id}">
      <div class="ax-row"><div class="ax-grow"><div class="ax-title">${esc(m.subject || 'Без темы')}
        ${m.deleted_by_admin_at ? '<span class="ax-pill bad">удалено админом</span>' : (m.deleted_by_sender_at || m.deleted_by_recipient_at) ? '<span class="ax-pill warn">удалено пользователем</span>' : ''}</div>
        <div class="ax-sub">${esc(m.from_addr)}${m.from_tg ? ' (@' + esc(m.from_tg) + ')' : ''} → ${esc(m.to_addr)}${m.to_tg ? ' (@' + esc(m.to_tg) + ')' : ''} · ${fmtDate(m.created_at)}${m.read_at ? ' · прочитано' : ''}</div></div>
        ${m.deleted_by_admin_at ? '' : '<button class="ax-btn red" data-del>Удалить</button>'}</div>
      <div class="ax-body">${esc(m.body)}</div></div>`).join('') : '<div class="ax-empty">Писем нет</div>';
    el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Удалить письмо у отправителя и получателя?')) return;
      b.disabled = true;
      try { await api('/api/admin/mail/' + b.closest('[data-id]').dataset.id + '/delete', { method: 'POST' }); toast('Письмо удалено'); renderMail(q); }
      catch (er) { toast('Не удалось удалить'); b.disabled = false; }
    }));
  }
  register('mail', 'Почта', () => renderMail(''), { icon: 'mail' });

  // ════════════════════════════════════════════════════════════
  // Переписки: журнал Telegram + Instagram Direct
  // ════════════════════════════════════════════════════════════
  const ACT = { send: 'отправил', edit: 'изменил', delete_me: 'удалил у себя', delete_all: 'удалил у всех', forward: 'переслал', group_create: 'создал группу', group_add: 'добавил в группу', group_leave: 'вышел из группы', group_rename: 'переименовал группу', chat_delete: 'удалил чат', admin_delete: 'удалено админом' };
  let chatsTab = 'tg', chatsAction = '';
  async function renderChatsLog(q) {
    const el = root('chats');
    el.innerHTML = `<div class="hero-title">Переписки</div><div class="hero-desc">Журнал безопасности: отправка, правки, удаления и пересылки в Telegram, а также Instagram Direct. Удалённое пользователями остаётся видно здесь.</div>
      <div class="ax-chips">${[['tg', 'Telegram'], ['ig', 'Instagram Direct']].map(([k, l]) => `<button class="ax-chip${chatsTab === k ? ' active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>
      ${chatsTab === 'tg' ? `<div class="ax-chips">${[['', 'Все'], ['edit', 'Правки'], ['delete_all', 'Удалено у всех'], ['delete_me', 'Удалено у себя'], ['forward', 'Пересылки'], ['group_create', 'Группы']].map(([k, l]) => `<button class="ax-chip${chatsAction === k ? ' active' : ''}" data-act="${k}">${l}</button>`).join('')}</div>` : ''}
      <input class="ax-in ax-search" id="clQ" placeholder="Поиск по тексту или нику" value="${esc(q || '')}"><div id="clList"><div class="ax-empty">Загрузка…</div></div>`;
    el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { chatsTab = b.dataset.tab; renderChatsLog(''); }));
    el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => { chatsAction = b.dataset.act; renderChatsLog(q); }));
    let t = null;
    el.querySelector('#clQ').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => renderChatsLog(e.target.value), 400); });
    const listEl = el.querySelector('#clList');
    try {
      if (chatsTab === 'ig') {
        const d = await api('/api/admin/ig-dm' + (q ? '?q=' + encodeURIComponent(q) : ''));
        listEl.innerHTML = (d.messages || []).map((m) => `<div class="ax-card"><div class="ax-sub">@${esc(m.sender_handle || '?')} → @${esc(m.recipient_handle || '?')} · ${fmtDate(m.created_at)} ${m.deleted_at ? '<span class="ax-pill bad">удалено</span>' : ''}</div>
          <div class="ax-body">${m.post_id ? '[поделился публикацией #' + m.post_id + '] ' : ''}${esc(m.text || '')}</div></div>`).join('') || '<div class="ax-empty">Сообщений нет</div>';
        return;
      }
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (chatsAction) params.set('action', chatsAction);
      const d = await api('/api/admin/tg-log?' + params.toString());
      listEl.innerHTML = (d.log || []).map((l) => {
        const who = (l.actor_character || l.actor_name || '?') + (l.actor_handle ? ' @' + l.actor_handle : '') + (l.actor_tg ? ' · tg @' + l.actor_tg : '');
        const where = l.chat_kind === 'group' ? 'группа «' + (l.chat_title || '') + '»' : 'чат #' + (l.chat_id || '—');
        return `<div class="ax-card" data-chat="${l.chat_id || ''}"><div class="ax-row"><div class="ax-grow"><div class="ax-sub"><b style="color:#fff">${esc(who)}</b> ${esc(ACT[l.action] || l.action)} · ${esc(where)} · ${fmtDate(l.created_at)}</div></div>
          ${l.chat_id ? '<button class="ax-btn" data-open>Переписка</button>' : ''}${l.message_id && (l.action === 'send' || l.action === 'forward') ? '<button class="ax-btn red" data-mdel="' + l.message_id + '">Удалить</button>' : ''}</div>
          ${l.text_before ? `<div class="ax-body" style="opacity:.6;text-decoration:${l.action === 'edit' ? 'line-through' : 'none'}">${esc(l.text_before)}</div>` : ''}
          ${l.text_after ? `<div class="ax-body">${esc(l.text_after)}</div>` : ''}</div>`;
      }).join('') || '<div class="ax-empty">Записей нет</div>';
      listEl.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openChatLog(b.closest('[data-chat]').dataset.chat)));
      listEl.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => {
        if (!confirm('Удалить сообщение у всех участников?')) return;
        try { await api('/api/admin/tg-messages/' + b.dataset.mdel + '/delete', { method: 'POST' }); toast('Удалено'); renderChatsLog(q); } catch (er) { toast('Не удалось'); }
      }));
    } catch (er) { listEl.innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; }
  }
  async function openChatLog(chatId) {
    const el = root('chats');
    el.innerHTML = '<div class="ax-empty">Загрузка…</div>';
    try {
      const d = await api('/api/admin/tg-chats/' + chatId + '/messages');
      el.innerHTML = `<button class="ax-btn" id="clBack">Назад к журналу</button>
        <div class="hero-desc" style="margin-top:12px">Участники: ${(d.members || []).map((m) => esc(m.display_name || '?') + ' @' + esc(m.handle || '')).join(', ')}</div>
        ${(d.messages || []).map((m) => `<div class="ax-card"><div class="ax-sub"><b style="color:#fff">${esc(m.sender_name || '?')}</b> · ${fmtDate(m.sent_at)}${m.edited_at ? ' · изменено' : ''}${m.deleted_at ? ' <span class="ax-pill bad">удалено у всех</span>' : ''}${m.fwd_name ? ' · переслано от ' + esc(m.fwd_name) : ''}</div>
          <div class="ax-body">${m.voice_url ? '[голосовое] ' : ''}${m.photo_url ? '[фото] ' : ''}${esc(m.text || '')}</div></div>`).join('')}`;
      el.querySelector('#clBack').addEventListener('click', () => renderChatsLog(''));
    } catch (er) { el.innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; }
  }
  register('chats', 'Переписки', () => renderChatsLog(''), { icon: 'chats' });

  // ════════════════════════════════════════════════════════════
  // Предметы: каталог + выдача
  // ════════════════════════════════════════════════════════════
  async function renderItems() {
    const el = root('items');
    el.innerHTML = `<div class="hero-title">Предметы</div><div class="hero-desc">Каталог предметов для инвентаря. Создайте предмет и выдайте его персонажу по номеру паспорта.</div>
      <div class="ax-card"><div class="ax-form">
        <div class="full"><label>Название</label><input class="ax-in" id="itName" maxlength="60" placeholder="Например, Аптечка"></div>
        <div class="full"><label>Описание</label><input class="ax-in" id="itDesc" maxlength="300"></div>
        <div><label>Иконка</label><select class="ax-in" id="itIcon">${['box', 'food', 'tool', 'weapon', 'document', 'key', 'medkit', 'money', 'phone', 'bag'].map((x) => `<option>${x}</option>`).join('')}</select></div>
        <div><label>Цвет</label><input class="ax-in" id="itColor" type="color" value="#5e5ce6" style="height:42px;padding:4px"></div>
        <div><label>Макс. в стопке</label><input class="ax-in" id="itMax" type="number" value="99" min="1" max="999"></div>
        <div><label>Можно передавать</label><select class="ax-in" id="itTrade"><option value="1">Да</option><option value="0">Нет</option></select></div>
      </div><button class="ax-btn pri" id="itCreate" style="width:100%;padding:12px">Создать предмет</button></div>
      <div id="itList"><div class="ax-empty">Загрузка…</div></div>`;
    const create = el.querySelector('#itCreate');
    if ((window.__adminPerms?.().rank || 0) < 4) create.closest('.ax-card')?.remove();
    create.addEventListener('click', async (e) => {
      const b = e.currentTarget; if (b.disabled) return; b.disabled = true;
      try {
        await api('/api/admin/items', { method: 'POST', body: { name: el.querySelector('#itName').value, description: el.querySelector('#itDesc').value, icon: el.querySelector('#itIcon').value, color: el.querySelector('#itColor').value, maxStack: el.querySelector('#itMax').value, tradable: el.querySelector('#itTrade').value === '1' } });
        toast('Предмет создан'); renderItems();
      } catch (er) { toast(er && er.data && er.data.error === 'name_required' ? 'Укажите название' : 'Не удалось создать'); b.disabled = false; }
    });
    let d;
    try { d = await api('/api/admin/items'); } catch (er) { el.querySelector('#itList').innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; return; }
    el.querySelector('#itList').innerHTML = (d.items || []).map((i) => `<div class="ax-card" data-id="${i.id}"><div class="ax-row">
        <div style="width:38px;height:38px;border-radius:10px;background:${esc(i.color)};flex-shrink:0"></div>
        <div class="ax-grow"><div class="ax-title">${esc(i.name)}</div><div class="ax-sub">${esc(i.icon)} · до ${i.max_stack} в стопке${i.tradable ? '' : ' · не передаётся'}${i.description ? ' · ' + esc(i.description) : ''}</div></div></div>
        <div class="ax-row" style="margin-top:10px;gap:6px"><input class="ax-in" placeholder="Паспорт №" data-pass style="flex:1"><input class="ax-in" type="number" value="1" min="1" data-qty style="width:70px"><button class="ax-btn pri" data-give>Выдать</button></div></div>`).join('')
      + ((d.log || []).length ? '<div class="hero-desc" style="margin-top:16px">Последние операции</div>' + d.log.map((l) => `<div class="ax-sub" style="margin:6px 0">${fmtDate(l.created_at)} · ${esc(l.action)} · ${esc(l.item_name || '?')} × ${l.quantity}${l.actor_character ? ' · ' + esc(l.actor_character) : ''}</div>`).join('') : '')
      || '<div class="ax-empty">Предметов пока нет</div>';
    el.querySelectorAll('[data-give]').forEach((b) => b.addEventListener('click', async () => {
      const card = b.closest('[data-id]');
      const passport = card.querySelector('[data-pass]').value;
      if (!passport) { toast('Укажите номер паспорта'); return; }
      b.disabled = true;
      try { const r = await api('/api/admin/items/' + card.dataset.id + '/give', { method: 'POST', body: { passport, quantity: card.querySelector('[data-qty]').value } }); toast('Выдано: ' + (r.character || '')); renderItems(); }
      catch (er) { toast(({ passport_not_found: 'Паспорт не найден', no_space: 'У персонажа нет места' })[er && er.data && er.data.error] || 'Не удалось выдать'); b.disabled = false; }
    }));
  }
  register('items', 'Предметы', renderItems, { icon: 'items' });

  // ════════════════════════════════════════════════════════════
  // Даркнет: заявки на криминальные бизнесы + модерация форума
  // ════════════════════════════════════════════════════════════
  let dnTab = 'biz';
  async function renderDarknet() {
    const el = root('dnforum');
    el.innerHTML = `<div class="hero-title">Форум и бизнесы</div><div class="hero-desc">Даркнет. Игроки видят только анонимные ники Ghost-XXXX. Здесь показан реальный персонаж и аккаунт.</div>
      <div class="ax-chips">${[['biz', 'Криминальные бизнесы'], ['forum', 'Форум']].map(([k, l]) => `<button class="ax-chip${dnTab === k ? ' active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div><div id="dnList"><div class="ax-empty">Загрузка…</div></div>`;
    el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { dnTab = b.dataset.tab; renderDarknet(); }));
    const list = el.querySelector('#dnList');
    const act = async (path, body) => { try { await api(path, { method: 'POST', body }); toast('Готово'); renderDarknet(); } catch (e) { toast(e && e.data && e.data.error === 'owner_business_limit' ? 'У владельца уже 2 бизнеса' : 'Не удалось'); } };
    try {
      if (dnTab === 'biz') {
        const d = await api('/api/dn/admin/biz');
        list.innerHTML = (d.businesses || []).map((b) => `<div class="ax-card" data-id="${b.id}"><div class="ax-row"><div class="ax-grow">
          <div class="ax-title">${esc(b.name)} <span class="ax-pill ${b.status === 'approved' ? 'ok' : b.status === 'pending' ? 'warn' : 'bad'}">${({ approved: 'открыт', pending: 'заявка', rejected: 'отклонён' })[b.status] || b.status}</span></div>
          <div class="ax-sub">${esc(b.kind)} · ${esc(b.owner_character || '?')}${b.owner_tg ? ' · @' + esc(b.owner_tg) : ''} · касса $${Number(b.balance).toLocaleString('en-US')} · ${fmtDate(b.created_at)}</div></div></div>
          ${b.description ? `<div class="ax-body">${esc(b.description)}</div>` : ''}
          ${b.status === 'pending' ? '<div class="ax-row" style="margin-top:10px;gap:8px"><button class="ax-btn pri" data-ok>Одобрить</button><button class="ax-btn red" data-no>Отклонить</button></div>' : ''}</div>`).join('') || '<div class="ax-empty">Заявок нет</div>';
        list.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; act('/api/dn/admin/biz/' + b.closest('[data-id]').dataset.id + '/approve'); }));
        list.querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () => { const r = prompt('Причина отказа'); if (r === null) return; act('/api/dn/admin/biz/' + b.closest('[data-id]').dataset.id + '/reject', { reason: r }); }));
      } else {
        const d = await api('/api/dn/admin/forum');
        list.innerHTML = (d.threads || []).map((t) => `<div class="ax-card" data-id="${t.id}" data-author="${t.author_id}"><div class="ax-row"><div class="ax-grow">
          <div class="ax-title">${esc(t.title)} ${t.deleted_at ? '<span class="ax-pill bad">удалена</span>' : t.locked ? '<span class="ax-pill warn">закрыта</span>' : ''}</div>
          <div class="ax-sub">${esc(t.author_nick)} = ${esc(t.author_character || '?')}${t.author_tg ? ' · @' + esc(t.author_tg) : ''} · ответов ${t.replies} · ${fmtDate(t.created_at)}</div></div></div>
          <div class="ax-body">${esc(t.body)}</div>
          <div class="ax-row" style="margin-top:10px;gap:6px;flex-wrap:wrap"><button class="ax-btn" data-posts>Ответы</button>${t.deleted_at ? '' : `<button class="ax-btn" data-op="${t.locked ? 'unlock' : 'lock'}">${t.locked ? 'Открыть' : 'Закрыть'}</button><button class="ax-btn red" data-op="delete">Удалить</button>`}<button class="ax-btn red" data-ban>Бан на форуме</button></div><div data-postlist></div></div>`).join('') || '<div class="ax-empty">Тем нет</div>';
        list.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', () => act('/api/dn/admin/forum/' + b.closest('[data-id]').dataset.id + '/' + b.dataset.op)));
        list.querySelectorAll('[data-ban]').forEach((b) => b.addEventListener('click', () => { if (confirm('Закрыть этому персонажу доступ к форуму?')) act('/api/dn/admin/forum/ban/' + b.closest('[data-id]').dataset.author); }));
        list.querySelectorAll('[data-posts]').forEach((b) => b.addEventListener('click', async () => {
          const card = b.closest('[data-id]'), box = card.querySelector('[data-postlist]');
          const d2 = await api('/api/dn/admin/forum/' + card.dataset.id);
          box.innerHTML = (d2.posts || []).map((p) => `<div class="ax-card" style="margin:8px 0 0" data-pid="${p.id}"><div class="ax-sub">${esc(p.author_nick)} = ${esc(p.author_character || '?')} · ${fmtDate(p.created_at)}${p.deleted_at ? ' <span class="ax-pill bad">удалён</span>' : ''}</div><div class="ax-body">${esc(p.body)}</div>${p.deleted_at ? '' : '<button class="ax-btn red" data-pdel style="margin-top:6px">Удалить ответ</button>'}</div>`).join('') || '<div class="ax-empty">Ответов нет</div>';
          box.querySelectorAll('[data-pdel]').forEach((x) => x.addEventListener('click', () => act('/api/dn/admin/forum/posts/' + x.closest('[data-pid]').dataset.pid + '/delete')));
        }));
      }
    } catch (e) { list.innerHTML = '<div class="ax-empty">Не удалось загрузить</div>'; }
  }
  register('dnforum', 'Форум и крим. бизнесы', renderDarknet, { icon: 'forum' });

  window.AdminExtra = { register, root, api, esc, fmtDate, toast, ICONS };
})();

