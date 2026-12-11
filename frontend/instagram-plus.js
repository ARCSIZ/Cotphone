/**
 * instagram-plus.js — Instagram Direct: список диалогов, переписка,
 * «Поделиться» публикацией, кнопка «Сообщение» в профиле.
 * Работает через мост window.IGX из App.instagramApp (main.js).
 */
(function () {
  'use strict';
  if (document.body.dataset.page !== 'instagram') return;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const API = (window.PhoneSettings && window.PhoneSettings.API_BASE) || 'https://cotphone.fly.dev';
  let G = null;

  const css = document.createElement('style');
  css.textContent = `
  .igd-page{ position:fixed; inset:0; z-index:400; background:var(--bg); color:var(--text); display:flex; flex-direction:column; transform:translateX(100%); transition:transform .32s cubic-bezier(.3,1,.4,1); }
  .igd-page.show{ transform:none; }
  .igd-head{ height:52px; margin-top:44px; display:flex; align-items:center; gap:10px; padding:0 12px; flex-shrink:0; border-bottom:.5px solid var(--border, rgba(128,128,128,.25)); }
  .igd-head .back{ width:36px; height:36px; display:flex; align-items:center; justify-content:center; cursor:pointer; color:var(--text); background:none; border:0; }
  .igd-head .t{ flex:1; font-weight:700; font-size:17px; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:10px; }
  .igd-av{ width:44px; height:44px; border-radius:50%; overflow:hidden; background:#c7c7cc; flex-shrink:0; display:flex; align-items:center; justify-content:center; color:#fff; font-weight:700; }
  .igd-av img{ width:100%; height:100%; object-fit:cover; }
  .igd-head .igd-av{ width:30px; height:30px; font-size:12px; }
  .igd-body{ flex:1; overflow-y:auto; }
  .igd-row{ display:flex; align-items:center; gap:12px; padding:9px 16px; cursor:pointer; }
  .igd-row:active{ background:rgba(128,128,128,.12); }
  .igd-row .tx{ flex:1; min-width:0; }
  .igd-row b{ display:block; font-size:15px; font-weight:600; }
  .igd-row small{ display:block; font-size:14px; color:var(--text-2, #8e8e93); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .igd-row.unread small{ color:var(--text); font-weight:600; }
  .igd-dot{ width:9px; height:9px; border-radius:50%; background:#0095f6; flex-shrink:0; }
  .igd-empty{ text-align:center; color:#8e8e93; padding:70px 30px; font-size:15px; line-height:1.45; }
  .igd-empty b{ display:block; color:var(--text); font-size:20px; margin-bottom:6px; }
  .igd-msgs{ padding:12px 12px 6px; display:flex; flex-direction:column; gap:3px; }
  .igd-m{ max-width:74%; padding:9px 13px; border-radius:22px; font-size:15px; line-height:1.35; word-break:break-word; align-self:flex-start; background:var(--bubble-in, #efefef); color:var(--text); -webkit-user-select:none; user-select:none; -webkit-touch-callout:none; }
  html.dark .igd-m{ background:#262626; }
  .igd-m.out{ align-self:flex-end; background:linear-gradient(135deg,#6a3cff,#a43cff 55%,#d83cff); color:#fff; }
  .igd-m.post{ padding:0; overflow:hidden; border-radius:16px; width:210px; background:#262626; color:#fff; cursor:pointer; }
  .igd-m.post .ph{ padding:8px 10px; font-size:13px; font-weight:600; }
  .igd-m.post img{ display:block; width:100%; aspect-ratio:1; object-fit:cover; }
  .igd-m.post .cap{ padding:8px 10px; font-size:13px; opacity:.85; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .igd-time{ align-self:center; font-size:12px; color:#8e8e93; margin:10px 0 4px; }
  .igd-input{ display:flex; align-items:center; gap:8px; margin:8px 12px 16px; padding:6px 6px 6px 16px; border-radius:24px; border:1px solid rgba(128,128,128,.35); }
  .igd-input input{ flex:1; border:0; outline:none; background:transparent; color:var(--text); font:15px -apple-system,system-ui,sans-serif; user-select:text; -webkit-user-select:text; min-width:0; }
  .igd-input button{ border:0; background:none; color:#0095f6; font:600 15px -apple-system,system-ui,sans-serif; cursor:pointer; padding:6px 10px; }
  .igd-input button:disabled{ opacity:.35; }
  .igd-search{ margin:10px 14px; padding:9px 12px; border-radius:10px; background:rgba(128,128,128,.14); }
  .igd-search input{ width:100%; border:0; outline:none; background:transparent; color:var(--text); font:15px -apple-system,system-ui,sans-serif; user-select:text; -webkit-user-select:text; }
  .igd-btn-msg{ flex:1; }
  `;
  document.head.appendChild(css);

  const ICON_DM = '<svg width="25" height="25" viewBox="0 0 24 24" fill="none"><path d="M12 2.5C6.7 2.5 2.5 6.4 2.5 11.3c0 2.6 1.2 5 3.2 6.6v3.6l3.3-1.8c.9.3 1.9.4 3 .4 5.3 0 9.5-3.9 9.5-8.8S17.3 2.5 12 2.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M6.5 13.8l3.4-3.6 2.6 2.2 4.9-3.4-3.4 3.6-2.6-2.2-4.9 3.4Z" fill="currentColor"/></svg>';
  const BACK = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const av = (url, name) => url ? `<div class="igd-av"><img src="${API}${esc(url)}" alt=""></div>` : `<div class="igd-av">${esc(String(name || '?').slice(0, 1).toUpperCase())}</div>`;
  const ago = (iso) => { try { const d = (Date.now() - new Date(iso).getTime()) / 1000; if (d < 60) return 'сейчас'; if (d < 3600) return Math.floor(d / 60) + ' мин.'; if (d < 86400) return Math.floor(d / 3600) + ' ч.'; return Math.floor(d / 86400) + ' дн.'; } catch (e) { return ''; } };

  function page(html) {
    const el = document.createElement('div');
    el.className = 'igd-page';
    el.innerHTML = html;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 340); if (el._onClose) el._onClose(); };
    el.querySelector('[data-back]').addEventListener('click', close);
    return { el, close };
  }

  // ── Список диалогов ──────────────────────────────────────────
  async function openInbox() {
    const p = page(`<div class="igd-head"><button class="back" data-back>${BACK}</button><div class="t">${esc(G.me ? G.me.handle : 'Direct')}</div></div>
      <div class="igd-search"><input placeholder="Поиск" data-q></div>
      <div class="igd-body" data-list><div class="igd-empty">Загрузка…</div></div>`);
    let threads = [];
    const render = (q) => {
      const ql = (q || '').toLowerCase();
      const list = threads.filter((t) => !ql || String(t.other_handle).toLowerCase().includes(ql) || String(t.other_name || '').toLowerCase().includes(ql));
      const el = p.el.querySelector('[data-list]');
      if (!threads.length) { el.innerHTML = '<div class="igd-empty"><b>Ваши сообщения</b>Отправляйте личные фото и сообщения друзьям. Откройте профиль и нажмите «Сообщение».</div>'; return; }
      el.innerHTML = list.map((t) => {
        const mine = G.me && Number(t.last_sender) === Number(G.me.user_id);
        const text = t.last_post ? (mine ? 'Вы поделились публикацией' : 'Поделился(-ась) публикацией') : (mine ? 'Вы: ' : '') + (t.last_text || '');
        return `<div class="igd-row${t.unread ? ' unread' : ''}" data-t="${t.thread_id}">${av(t.other_avatar, t.other_handle)}<div class="tx"><b>${esc(t.other_handle)}</b><small>${esc(text)} · ${ago(t.last_at)}</small></div>${t.unread ? '<span class="igd-dot"></span>' : ''}</div>`;
      }).join('') || '<div class="igd-empty">Ничего не найдено</div>';
      el.querySelectorAll('[data-t]').forEach((r) => r.addEventListener('click', () => {
        const t = threads.find((x) => String(x.thread_id) === r.dataset.t);
        openThread(Number(r.dataset.t), { user_id: t.other_id, handle: t.other_handle, avatar_url: t.other_avatar }, () => load());
      }));
    };
    const load = async () => {
      try { const d = await G.api('/api/instagram/dm'); threads = d.threads || []; render(p.el.querySelector('[data-q]').value); updateBadge(); }
      catch (e) { p.el.querySelector('[data-list]').innerHTML = '<div class="igd-empty">Не удалось загрузить</div>'; }
    };
    p.el.querySelector('[data-q]').addEventListener('input', (e) => render(e.target.value));
    load();
  }

  // ── Переписка ────────────────────────────────────────────────
  async function openThread(threadId, other, onClose) {
    const p = page(`<div class="igd-head"><button class="back" data-back>${BACK}</button><div class="t">${av(other.avatar_url, other.handle)}<span>${esc(other.handle || '')}</span></div></div>
      <div class="igd-body" data-body><div class="igd-msgs" data-msgs></div></div>
      <div class="igd-input"><input placeholder="Сообщение…" maxlength="2000" data-in><button data-send disabled>Отправить</button></div>`);
    const msgsEl = p.el.querySelector('[data-msgs]');
    const body = p.el.querySelector('[data-body]');
    const input = p.el.querySelector('[data-in]');
    const sendBtn = p.el.querySelector('[data-send]');
    const seen = new Set();
    let lastAt = 0;
    const bubble = (m) => {
      const mine = G.me && Number(m.sender_id) === Number(G.me.user_id);
      if (m.post_id) {
        return `<div class="igd-m post${mine ? ' out' : ''}" data-mid="${m.id}" data-post="${m.post_id}"><div class="ph">${esc(m.post_handle || '')}</div>${m.post_image ? `<img src="${API}${esc(m.post_image)}" alt="">` : ''}<div class="cap">${esc(m.post_caption || '')}</div></div>${m.text ? `<div class="igd-m${mine ? ' out' : ''}" data-mid="${m.id}">${esc(m.text)}</div>` : ''}`;
      }
      return `<div class="igd-m${mine ? ' out' : ''}" data-mid="${m.id}" title="${mine ? 'Правый клик или долгое нажатие — удалить' : ''}">${esc(m.text || '')}</div>`;
    };
    const add = (list) => {
      let html = '';
      list.forEach((m) => {
        if (seen.has(m.id)) return;
        seen.add(m.id);
        const t = new Date(m.created_at).getTime();
        if (t - lastAt > 30 * 60 * 1000) html += `<div class="igd-time">${new Date(m.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>`;
        lastAt = t;
        html += bubble(m);
      });
      if (!html) return;
      const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
      msgsEl.insertAdjacentHTML('beforeend', html);
      if (atBottom || list.some((m) => G.me && Number(m.sender_id) === Number(G.me.user_id))) body.scrollTop = body.scrollHeight;
    };
    const load = async () => {
      try { const d = await G.api('/api/instagram/dm/' + threadId + '/messages'); add(d.messages || []); } catch (e) { /* noop */ }
    };
    await load();
    body.scrollTop = body.scrollHeight;
    const poll = setInterval(load, 4000);
    const onWs = (e) => { const d = e.data; if (d && d.type === 'ig-dm' && Number(d.threadId) === threadId) add([d.message]); };
    window.addEventListener('message', onWs);
    p.el._onClose = () => { clearInterval(poll); window.removeEventListener('message', onWs); if (onClose) onClose(); updateBadge(); };
    input.addEventListener('input', () => { sendBtn.disabled = !input.value.trim(); });
    const send = async () => {
      const text = input.value.trim();
      if (!text || sendBtn.dataset.busy) return;
      sendBtn.dataset.busy = '1';
      input.value = ''; sendBtn.disabled = true;
      try { const d = await G.api('/api/instagram/dm/' + threadId + '/messages', { method: 'POST', body: { text } }); add([d.message]); }
      catch (e) { G.toast('Не удалось отправить'); input.value = text; sendBtn.disabled = false; }
      finally { delete sendBtn.dataset.busy; }
    };
    sendBtn.addEventListener('click', send);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    // удаление своего сообщения: правый клик / долгое нажатие
    // Раньше на Android долгое нажатие вызывало удаление дважды (наш таймер + системный
    // contextmenu), а малейшее дрожание пальца отменяло долгое нажатие. Теперь один вызов
    // на жест и допуск 8 px.
    let lp = null, sx = 0, sy = 0, busy = false;
    const askDelete = async (el) => {
      if (busy) return;
      const mid = Number(el.dataset.mid);
      if (!el.classList.contains('out')) return;
      busy = true;
      const ok = confirm('Удалить сообщение у всех?');
      setTimeout(() => { busy = false; }, 600);
      if (!ok) return;
      try { await G.api('/api/instagram/dm/messages/' + mid, { method: 'DELETE' }); msgsEl.querySelectorAll(`[data-mid="${mid}"]`).forEach((x) => x.remove()); }
      catch (er) { G.toast('Не удалось удалить'); }
    };
    msgsEl.addEventListener('contextmenu', (e) => { const el = e.target.closest('.igd-m'); if (el) { e.preventDefault(); clearTimeout(lp); askDelete(el); } });
    msgsEl.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('.igd-m');
      if (!el || e.pointerType === 'mouse') return;
      sx = e.clientX; sy = e.clientY;
      lp = setTimeout(() => askDelete(el), 500);
    });
    msgsEl.addEventListener('pointermove', (e) => { if (lp && Math.hypot(e.clientX - sx, e.clientY - sy) > 8) { clearTimeout(lp); lp = null; } });
    ['pointerup', 'pointercancel'].forEach((ev) => msgsEl.addEventListener(ev, () => { clearTimeout(lp); lp = null; }));
    msgsEl.addEventListener('click', (e) => {
      const post = e.target.closest('[data-post]');
      if (post) { G.toast('Публикация от ' + (post.querySelector('.ph').textContent || '')); }
    });
    setTimeout(() => input.focus(), 350);
  }

  async function openDmWith(userId) {
    try {
      const d = await G.api('/api/instagram/dm/open', { method: 'POST', body: { userId } });
      openThread(d.threadId, d.other);
    } catch (e) { G.toast('Не удалось открыть переписку'); }
  }

  // ── «Поделиться» публикацией ─────────────────────────────────
  async function share(post) {
    let users = [];
    try {
      const [dm, fl] = await Promise.all([
        G.api('/api/instagram/dm').catch(() => ({ threads: [] })),
        G.me ? G.api('/api/instagram/users/' + G.me.user_id + '/following').catch(() => ({ users: [] })) : { users: [] },
      ]);
      const seen = new Set();
      (dm.threads || []).forEach((t) => { if (!seen.has(t.other_id)) { seen.add(t.other_id); users.push({ user_id: t.other_id, handle: t.other_handle, avatar_url: t.other_avatar }); } });
      ((fl.users || fl.following || [])).forEach((u) => { if (!seen.has(u.user_id)) { seen.add(u.user_id); users.push(u); } });
    } catch (e) { /* noop */ }
    const p = page(`<div class="igd-head"><button class="back" data-back>${BACK}</button><div class="t">Поделиться</div></div>
      <div class="igd-search"><input placeholder="Поиск" data-q></div><div class="igd-body" data-list></div>`);
    const render = (q) => {
      const ql = (q || '').toLowerCase();
      const list = users.filter((u) => !ql || String(u.handle).toLowerCase().includes(ql));
      const el = p.el.querySelector('[data-list]');
      el.innerHTML = list.map((u) => `<div class="igd-row" data-u="${u.user_id}">${av(u.avatar_url, u.handle)}<div class="tx"><b>${esc(u.handle)}</b><small>${esc(u.display_name || '')}</small></div><span style="color:#0095f6;font-weight:600">Отправить</span></div>`).join('')
        || '<div class="igd-empty">Подпишитесь на кого-нибудь, чтобы делиться публикациями.</div>';
      el.querySelectorAll('[data-u]').forEach((r) => r.addEventListener('click', async () => {
        if (r.dataset.sent) return;
        r.dataset.sent = '1';
        try {
          const o = await G.api('/api/instagram/dm/open', { method: 'POST', body: { userId: Number(r.dataset.u) } });
          await G.api('/api/instagram/dm/' + o.threadId + '/messages', { method: 'POST', body: { postId: post.id } });
          r.querySelector('span:last-child').textContent = 'Отправлено';
          r.querySelector('span:last-child').style.color = '#8e8e93';
        } catch (e) { delete r.dataset.sent; G.toast('Не удалось отправить'); }
      }));
    };
    render('');
    p.el.querySelector('[data-q]').addEventListener('input', (e) => render(e.target.value));
  }

  // ── Значок непрочитанных на кнопке Direct ────────────────────
  async function updateBadge() {
    try {
      const d = await G.api('/api/instagram/dm');
      const n = (d.threads || []).reduce((s, t) => s + (t.unread ? 1 : 0), 0);
      const b = document.getElementById('igdBadge');
      if (b) { b.hidden = !n; b.textContent = n; }
    } catch (e) { /* noop */ }
  }

  function init() {
    G = window.IGX;
    if (!G || init.done) return;
    init.done = true;
    window.IGX_share = share;
    // Кнопка Direct в шапке ленты
    const actions = document.querySelector('#screenFeed .topbar-actions');
    if (actions && !document.getElementById('btnDirect')) {
      const b = document.createElement('div');
      b.className = 'icon-btn'; b.id = 'btnDirect'; b.title = 'Сообщения';
      b.style.position = 'relative';
      b.innerHTML = ICON_DM + '<span id="igdBadge" hidden style="position:absolute;top:-2px;right:-4px;min-width:18px;height:18px;border-radius:9px;background:#ff3040;color:#fff;font:700 11px/18px -apple-system,system-ui,sans-serif;text-align:center;padding:0 4px;box-sizing:border-box"></span>';
      b.addEventListener('click', openInbox);
      actions.appendChild(b);
    }
    // Кнопка «Сообщение» в чужом профиле
    const row = document.querySelector('#screenUser .profile-btn-row');
    if (row && !document.getElementById('btnMessage')) {
      const m = document.createElement('button');
      m.className = 'follow-btn secondary igd-btn-msg'; m.id = 'btnMessage'; m.textContent = 'Сообщение';
      m.style.cssText = 'background:rgba(128,128,128,.18);color:var(--text)';
      m.addEventListener('click', () => { if (G.currentUserId) openDmWith(G.currentUserId); });
      row.appendChild(m);
      const f = document.getElementById('btnFollow'); if (f) f.style.flex = '1';
      row.style.display = 'flex'; row.style.gap = '8px';
    }
    updateBadge();
    setInterval(updateBadge, 20000);
  }
  if (window.IGX) init(); else window.addEventListener('igx-ready', init);
})();
