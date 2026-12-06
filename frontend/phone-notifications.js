/**
 * phone-notifications.js — уведомления телефона, как на iPhone:
 *  • баннер сверху, когда телефон разблокирован;
 *  • стопка на экране блокировки (+N от: …), раскрывается по тапу;
 *  • центр уведомлений (шторка от часов) — список, смахивание влево, очистка;
 *  • красные бейджи непрочитанного на иконках;
 *  • звук (синтез, без файлов) и вибро Telegram.
 *
 * Источник — сервер: GET /api/phone/notifications (история) и WebSocket
 * { type: 'phone-notification' } (новые, мгновенно).
 */
(function () {
  'use strict';
  if (document.body.getAttribute('data-page') !== 'index') return;
  const PS = window.PhoneSettings;
  const UI = () => window.PhoneUI;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let list = [];            // все неочищенные, новые сверху
  let token = null;
  let lockExpanded = false;

  // ── API ────────────────────────────────────────────────────────
  function api(path, opts) {
    if (!token) return Promise.reject(new Error('no_token'));
    return fetch(PS.API_BASE + path, Object.assign({
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    }, opts || {})).then((r) => (r.ok ? r.json() : Promise.reject(new Error('http_' + r.status))));
  }
  function loadHistory() {
    return api('/api/phone/notifications?limit=80').then((d) => {
      list = (d.notifications || []).map(norm);
      renderAll();
    }).catch(() => {});
  }
  function markRead(app) {
    let changed = false;
    list.forEach((n) => { if (!n.read_at && (!app || n.app === app)) { n.read_at = new Date().toISOString(); changed = true; } });
    if (!changed) return;
    renderAll();
    api('/api/phone/notifications/read', { method: 'POST', body: JSON.stringify(app ? { app } : {}) }).catch(() => {});
  }
  function markReadIds(ids) {
    list.forEach((n) => { if (ids.includes(n.id)) n.read_at = new Date().toISOString(); });
    renderAll();
    api('/api/phone/notifications/read', { method: 'POST', body: JSON.stringify({ ids }) }).catch(() => {});
  }
  function clearOne(id) {
    list = list.filter((n) => n.id !== id);
    renderAll();
    api('/api/phone/notifications/clear', { method: 'POST', body: JSON.stringify({ id }) }).catch(() => {});
  }
  function clearAll() {
    list = [];
    renderAll();
    api('/api/phone/notifications/clear', { method: 'POST', body: '{}' }).catch(() => {});
  }
  function norm(n) {
    return { id: Number(n.id), app: n.app || 'system', category: n.category, title: n.title || '', body: n.body || '', data: n.data || null, created_at: n.created_at, read_at: n.read_at || null };
  }

  // ── WebSocket (живые уведомления) ─────────────────────────────
  let ws = null, wsDelay = 2000, wsTimer = null;
  function connectWS() {
    if (!token) return;
    clearTimeout(wsTimer);
    try { if (ws) ws.close(); } catch (e) { /* noop */ }
    try {
      ws = new WebSocket(PS.API_BASE.replace(/^http/, 'ws') + '/ws');
    } catch (e) { return scheduleWS(); }
    // client:'phone' — сервер не считает это соединение «в сети» в Telegram-клоне
    ws.onopen = () => { wsDelay = 2000; ws.send(JSON.stringify({ type: 'auth', token, client: 'phone' })); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === 'phone-notification' && m.notification) incoming(norm(m.notification));
      if (m.type === 'auth_ok') loadHistory(); // догоняем то, что пришло, пока сокет был оффлайн
    };
    ws.onclose = scheduleWS;
  }
  function scheduleWS() {
    clearTimeout(wsTimer);
    wsTimer = setTimeout(connectWS, wsDelay);
    wsDelay = Math.min(wsDelay * 2, 30000);
  }
  function setToken(t) {
    if (!t || t === token) return;
    token = t;
    loadHistory();
    connectWS();
  }
  window.addEventListener('phone-auth', (e) => setToken(e.detail && e.detail.token));
  if (window.PhoneAuth) setToken(window.PhoneAuth.token);

  // ── Иконки приложений и время ─────────────────────────────────
  function appIconHtml(app) {
    const slot = $((app === 'system' ? 'settings' : app) + 'Slot') || $('settingsSlot');
    const icon = slot && slot.querySelector('.app-icon');
    if (!icon) return '<div class="ncard-ico"></div>';
    const style = icon.getAttribute('style') || '';
    const cls = icon.classList.contains('settings-icon') ? ' settings' : '';
    const bg = cls ? 'background:linear-gradient(180deg,#ececf0,#b9bac1);' : '';
    return `<div class="ncard-ico${cls}" style="${esc(bg + style.replace(/cursor:[^;]+;?/g, ''))}">${icon.innerHTML}</div>`;
  }
  function appName(app) {
    if (app === 'system') return 'Cotphone';
    const a = PS.APPS.find((x) => x.id === app);
    return a ? a.name : app;
  }
  function relTime(iso) {
    const d = new Date(iso), now = new Date();
    const min = Math.floor((now - d) / 60000);
    if (!isFinite(min) || min < 1) return 'сейчас';
    if (min < 60) return min + ' ' + plural(min, 'минуту', 'минуты', 'минут') + ' назад';
    const hh = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return hh;
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Вчера, ' + hh;
    return d.getDate() + '.' + String(d.getMonth() + 1).padStart(2, '0') + ', ' + hh;
  }
  function plural(n, a, b, c) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return a;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return b;
    return c;
  }
  function cardHtml(n, extraClass) {
    // Для сообщений заголовок — имя собеседника; для остальных показываем и приложение
    let title = n.category === 'messages' ? n.title : (n.title || appName(n.app));
    const cnt = n.data && Number(n.data.count);
    if (cnt > 1) title += ' (' + cnt + ')';
    return `<div class="ncard glass ${n.read_at ? '' : 'unread'} ${extraClass || ''}" data-nid="${n.id}">
      ${appIconHtml(n.app)}
      <div class="ncard-txt">
        <div class="ncard-top"><div class="ncard-title">${esc(title)}</div><div class="ncard-time">${esc(relTime(n.created_at))}</div></div>
        ${n.body ? `<div class="ncard-body">${esc(n.body)}</div>` : ''}
      </div>
    </div>`;
  }

  // ── Звук ───────────────────────────────────────────────────────
  let audioCtx = null;
  function unlockAudio() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* без звука */ }
  }
  ['pointerdown', 'keydown'].forEach((t) => window.addEventListener(t, unlockAudio, { once: false, passive: true }));
  function playChime() {
    const s = UI() ? UI().settings : PS.load();
    if (!s.notifSound || s.cc.silent || s.cc.focus || s.volume === 0 || !audioCtx) return;
    const vol = (s.volume / 16) * 0.32;
    const t0 = audioCtx.currentTime + 0.01;
    // Мягкий «стеклянный» трёхтон
    [[1318.5, 0], [1760, 0.11], [2093, 0.22]].forEach(([f, dt]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + dt);
      g.gain.linearRampToValueAtTime(vol, t0 + dt + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, t0 + dt + 0.42);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + dt); o.stop(t0 + dt + 0.45);
    });
  }

  // ── Новое уведомление ─────────────────────────────────────────
  function openAppId() {
    const c = document.querySelector('.app-container.open');
    if (!c) return null;
    return c.id === 'appContainer' ? 'wallet' : c.id.replace('Container', '');
  }
  let tgActiveChat = null; // какой чат сейчас открыт в Telegram-клоне
  window.addEventListener('message', (e) => {
    if (e.origin === window.location.origin && e.data && e.data.type === 'tg-active-chat') tgActiveChat = e.data.chatId != null ? String(e.data.chatId) : null;
  });
  function incoming(n) {
    // Телефон неодобренного персонажа заблокирован — уведомления другого персонажа не показываем.
    if (window.PhoneCharacters && window.PhoneCharacters.isLocked()) return;
    // Сгруппированное уведомление (тот же id) — обновить и поднять наверх
    list = list.filter((x) => x.id !== n.id);
    list.unshift(n);
    const s = UI() ? UI().settings : PS.load();
    const locked = window.PhoneLock ? window.PhoneLock.isLocked() : true;
    // Баннер не нужен, только если открыт именно тот чат (или то же приложение для не-чатов)
    const chatId = n.data && n.data.chatId != null ? String(n.data.chatId) : null;
    const inThatApp = !locked && openAppId() === n.app && (!chatId || chatId === tgActiveChat);
    if (inThatApp) { markReadIds([n.id]); return; }
    renderAll();
    if (s.cc.focus) return; // «Не беспокоить»: молча в центр уведомлений
    playChime();
    try { const h = window.Telegram.WebApp.HapticFeedback; h && h.notificationOccurred('success'); } catch (e) { /* noop */ }
    if (locked) {
      if (UI() && UI().screenIsOff) UI().wake(); // экран загорается, как на iPhone
      lockExpanded = false;
      renderLock();
    } else {
      showBanner(n);
    }
  }

  // ── Баннер ─────────────────────────────────────────────────────
  const host = $('bannerHost');
  function showBanner(n) {
    host.querySelectorAll('.banner').forEach((b) => dismiss(b));
    const b = document.createElement('div');
    b.className = 'banner';
    b.innerHTML = cardHtml(n);
    host.appendChild(b);
    requestAnimationFrame(() => requestAnimationFrame(() => b.classList.add('in')));
    let timer = setTimeout(() => dismiss(b), 4800);
    let sy = 0, dy = 0, dragging = false;
    b.addEventListener('pointerdown', (e) => { sy = e.clientY; dy = 0; dragging = true; clearTimeout(timer); b.style.transition = 'none'; });
    b.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dy = Math.min(0, e.clientY - sy);
      b.style.transform = `translateY(${dy}px)`;
    });
    const up = () => {
      if (!dragging) return;
      dragging = false;
      b.style.transition = ''; b.style.transform = '';
      if (dy < -30) { dismiss(b); return; }
      if (Math.abs(dy) < 6) {
        dismiss(b);
        markRead(n.app);
        UI() && UI().openAppFromSystem(n.app);
        return;
      }
      timer = setTimeout(() => dismiss(b), 3000);
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  }
  function dismiss(b) {
    if (!b.isConnected || b.classList.contains('out')) return;
    b.classList.add('out');
    setTimeout(() => b.remove(), 400);
  }

  // ── Экран блокировки ──────────────────────────────────────────
  const lockBox = $('lockNotifs');
  function renderLock() {
    const unread = list.filter((n) => !n.read_at);
    if (!unread.length) { lockBox.innerHTML = ''; return; }
    if (lockExpanded || unread.length === 1) {
      lockBox.innerHTML = `<div class="lock-expanded">${unread.map((n) => cardHtml(n)).join('')}</div>` +
        (unread.length > 1 ? '<div class="lock-notifs-hide" data-lock="collapse">Свернуть</div>' : '');
      return;
    }
    const [first, second] = unread;
    const rest = unread.slice(2);
    const apps = Array.from(new Set(rest.map((n) => appName(n.app))));
    lockBox.innerHTML = `<div class="lock-stack" data-lock="expand">
      ${cardHtml(first)}
      <div class="stack-ghost glass">${appIconHtml(second.app)}<b>${esc(appName(second.app))}</b>&nbsp;<span style="font-weight:500;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(second.category === 'messages' ? second.title : (second.body || second.title))}</span></div>
      ${rest.length ? `<div class="stack-ghost g2 glass">+${rest.length} от: ${esc(apps.slice(0, 3).join(', '))}${apps.length > 3 ? '…' : ''}</div>` : ''}
    </div>`;
  }
  lockBox.addEventListener('click', (e) => {
    e.stopPropagation(); // не разблокировать телефон тапом по уведомлению
    const act = e.target.closest('[data-lock]');
    if (act && act.getAttribute('data-lock') === 'expand') { lockExpanded = true; renderLock(); return; }
    if (act && act.getAttribute('data-lock') === 'collapse') { lockExpanded = false; renderLock(); return; }
    const card = e.target.closest('.ncard');
    if (card) openFromCard(Number(card.getAttribute('data-nid')));
  });
  // Свайп по уведомлениям не должен тянуть экран блокировки вверх
  ['touchstart', 'mousedown'].forEach((t) => lockBox.addEventListener(t, (e) => e.stopPropagation()));

  function openFromCard(id) {
    const n = list.find((x) => x.id === id);
    if (!n) return;
    markRead(n.app);
    if (window.PhoneControl) window.PhoneControl.closeShades();
    UI() && UI().openAppFromSystem(n.app);
  }

  // ── Центр уведомлений ─────────────────────────────────────────
  const ncList = $('ncList');
  function renderCenter() {
    if (!list.length) { ncList.innerHTML = '<div class="nc-empty">Нет новых уведомлений</div>'; return; }
    ncList.innerHTML = list.map((n) => cardHtml(n)).join('');
  }
  $('ncClear').addEventListener('click', (e) => { e.stopPropagation(); clearAll(); });
  // Смахнуть карточку влево — удалить; тап — открыть приложение
  (function () {
    let card = null, sx = 0, sy = 0, dx = 0, mode = null;
    ncList.addEventListener('pointerdown', (e) => {
      card = e.target.closest('.ncard'); if (!card) return;
      sx = e.clientX; sy = e.clientY; dx = 0; mode = null;
    });
    ncList.addEventListener('pointermove', (e) => {
      if (!card) return;
      const mx = e.clientX - sx, my = e.clientY - sy;
      if (!mode) {
        if (Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) { mode = 'swipe'; card.classList.add('swiping'); try { card.setPointerCapture(e.pointerId); } catch (er) { /* noop */ } }
        else if (Math.abs(my) > 8) mode = 'scroll';
      }
      if (mode === 'swipe') { dx = Math.min(0, mx); card.style.transform = `translateX(${dx}px)`; }
    });
    const up = () => {
      if (!card) return;
      const c = card; card = null;
      c.classList.remove('swiping');
      if (mode === 'swipe') {
        if (dx < -90) { c.classList.add('removing'); setTimeout(() => clearOne(Number(c.getAttribute('data-nid'))), 260); }
        else c.style.transform = '';
      } else if (!mode) {
        openFromCard(Number(c.getAttribute('data-nid')));
      }
    };
    ncList.addEventListener('pointerup', up);
    ncList.addEventListener('pointercancel', up);
  })();

  // ── Бейджи на иконках ─────────────────────────────────────────
  function renderBadges() {
    const counts = {};
    list.forEach((n) => { if (!n.read_at) counts[n.app] = (counts[n.app] || 0) + 1; });
    document.querySelectorAll('#appGrid .app-slot').forEach((slot) => {
      const app = slot.id.replace('Slot', '');
      const n = counts[app === 'settings' ? 'system' : app] || 0;
      let b = slot.querySelector('.app-badge');
      if (!b) { b = document.createElement('div'); b.className = 'app-badge'; slot.appendChild(b); }
      if (n) b.textContent = n > 99 ? '99+' : String(n);
      b.classList.toggle('show', n > 0);
    });
  }

  function renderAll() {
    renderBadges();
    renderLock();
    if ($('notifCenter').classList.contains('open')) renderCenter();
  }

  // Открыли приложение → его уведомления прочитаны
  new MutationObserver(() => {
    const app = openAppId();
    if (app && !(window.PhoneLock && window.PhoneLock.isLocked())) markRead(app === 'settings' ? 'system' : app);
  }).observe($('phone'), { subtree: true, attributes: true, attributeFilter: ['class'] });

  // Относительное время «N минут назад» обновляется само
  setInterval(() => { renderLock(); if ($('notifCenter').classList.contains('open')) renderCenter(); }, 60000);

  window.PhoneNotifications = {
    renderCenter, markRead, clearAll,
    /** Для отладки/демо: показать локальное уведомление */
    push(n) { incoming(norm(Object.assign({ id: Date.now(), created_at: new Date().toISOString(), app: 'system', category: 'system' }, n))); },
    get list() { return list.slice(); },
  };
})();
