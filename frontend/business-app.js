(function () {

  const API_BASE = window.CotphoneApiBase;
  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;
  let CURRENT_USER_ID = null;

  window.addEventListener('error', (e) => {
    try{
      const t = document.getElementById('toast');
      if(t){
        t.textContent = 'JS ошибка: ' + (e.message || 'unknown') + ' (' + (e.filename||'').split('/').pop() + ':' + e.lineno + ')';
        t.classList.add('show');
        setTimeout(() => t.classList.remove('show'), 6000);
      }
    }catch(_){}
  });

  let FORWARDED_INIT_DATA = null;
  let forwardedInitDataResolve;
  const forwardedInitDataPromise = new Promise(r => { forwardedInitDataResolve = r; });
  window.addEventListener('message', function(e){
    const m = e.data;
    if (m && m.type === 'tg-init-data') {
      FORWARDED_INIT_DATA = m.initData || '';
      forwardedInitDataResolve(FORWARDED_INIT_DATA);
    }
    if (m && m.type === 'app-opened') {
      renderCatalog();
      checkInviteGate();
    }
  });

  async function getInitData() {
    const tg = window.Telegram && window.Telegram.WebApp;
    const own = tg ? tg.initData : '';
    if (own) return own;
    if (window.self !== window.top) {
      return Promise.race([
        forwardedInitDataPromise,
        new Promise(r => setTimeout(() => r(FORWARDED_INIT_DATA || ''), 1500))
      ]);
    }
    return '';
  }

  // ── Полноэкранный гейт приглашения в бизнес ─────────────────────
  // Пока есть неотвеченное приглашение, поверх всего приложения
  // показывается блокирующий экран с аватаром/названием бизнеса и
  // кнопками "Принять"/"Отклонить". Взаимодействовать с остальным
  // приложением нельзя, пока не ответишь.
  let inviteGateBusy = false;
  let inviteGateQueue = [];
  async function checkInviteGate(){
    if(inviteGateBusy) return;
    if(bannedOverlayShown || noCharOverlayShown) return;
    try{
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      const d = await apiGet('/api/business/invites').catch(() => null);
      inviteGateQueue = (d && d.invites) || [];
    }catch(e){ return; }
    renderInviteGate();
  }
  function renderInviteGate(){
    const overlay = document.getElementById('inviteGateOverlay');
    if(!overlay) return;
    if(!inviteGateQueue.length){ overlay.classList.add('hidden'); return; }
    const inv = inviteGateQueue[inviteGateQueue.length - 1];
    const avatarEl = document.getElementById('gateAvatar');
    avatarEl.innerHTML = inv.avatar_url ? `<img src="${bizAvatarSrc(inv.avatar_url)}" alt="">` : escapeHtml((inv.name||'Б')[0].toUpperCase());
    document.getElementById('gateTitle').textContent = inv.name;
    document.getElementById('gateSub').textContent = inv.description
      ? inv.description
      : 'Вас зовут вступить в команду этого бизнеса.';
    const counterEl = document.getElementById('gateCounter');
    if(inviteGateQueue.length > 1){
      counterEl.style.display = '';
      counterEl.textContent = `Ещё приглашений: ${inviteGateQueue.length - 1}`;
    } else {
      counterEl.style.display = 'none';
    }
    overlay.classList.remove('hidden');

    const acceptBtn = document.getElementById('gateAcceptBtn');
    const declineBtn = document.getElementById('gateDeclineBtn');
    acceptBtn.disabled = false; declineBtn.disabled = false;
    acceptBtn.onclick = () => respondInviteGate(inv.id, 'accept');
    declineBtn.onclick = () => respondInviteGate(inv.id, 'decline');
  }
  async function respondInviteGate(inviteId, action){
    if(inviteGateBusy) return;
    inviteGateBusy = true;
    document.getElementById('gateAcceptBtn').disabled = true;
    document.getElementById('gateDeclineBtn').disabled = true;
    try{
      await apiPost(`/api/business/invites/${inviteId}/${action}`);
      showToast(action === 'accept' ? 'Вы вступили в бизнес' : 'Приглашение отклонено');
      inviteGateQueue = inviteGateQueue.filter(i => i.id !== inviteId);
      inviteGateBusy = false;
      if(inviteGateQueue.length){
        renderInviteGate();
      } else {
        document.getElementById('inviteGateOverlay').classList.add('hidden');
      }
      renderCatalog();
      renderMine();
    }catch(e){
      console.error(e);
      inviteGateBusy = false;
      if(action === 'accept' && (e?.data?.error === 'already_in_another_business' || e?.data?.error === 'business_limit')){
        showToast('У персонажа уже 2 бизнеса — это максимум');
      } else {
        showToast(action === 'accept' ? 'Не удалось принять приглашение' : 'Не удалось отклонить');
      }
      document.getElementById('gateAcceptBtn').disabled = false;
      document.getElementById('gateDeclineBtn').disabled = false;
    }
  }

  let bannedOverlayShown = false;
  function showBannedOverlay(reason){
    if(bannedOverlayShown) return;
    bannedOverlayShown = true;
    const overlay = document.getElementById('bannedOverlay');
    if(reason){
      document.getElementById('bannedReasonLabel').style.display = '';
      document.getElementById('bannedReasonText').style.display = '';
      document.getElementById('bannedReasonText').textContent = reason;
    } else {
      document.getElementById('bannedNoReason').style.display = '';
    }
    overlay.classList.remove('hidden');
    try{
      if(window.parent && window.parent !== window){
        window.parent.postMessage({ type: 'user-banned', reason: reason || null }, window.location.origin);
      }
    }catch(e){}
  }

  let noCharOverlayShown = false;
  function showNoCharacterOverlay(){
    if(noCharOverlayShown || bannedOverlayShown) return;
    noCharOverlayShown = true;
    const overlay = document.getElementById('noCharOverlay');
    if(overlay) overlay.classList.remove('hidden');
  }
  const noCharGovBtnEl = document.getElementById('noCharGovBtn');
  if(noCharGovBtnEl) noCharGovBtnEl.addEventListener('click', () => {
    try{
      if(window.parent && window.parent !== window){
        window.parent.postMessage({ type: 'open-app', app: 'gov' }, window.location.origin);
      }
    }catch(e){}
  });

  async function ensureAuth() {
    if (AUTH_TOKEN) {
      try {
        const r = await fetch(API_BASE + '/api/auth/me', { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
        if (r.ok) {
          const d = await r.json().catch(() => ({}));
          if (d && d.user && d.user.id != null) CURRENT_USER_ID = d.user.id;
          return true;
        }
        if (r.status === 403) {
          const d = await r.json().catch(() => ({}));
          if (d && d.error === 'banned') { showBannedOverlay(d.reason); return false; }
        }
      } catch(e){}
    }
    const initData = await getInitData();
    if (!initData) return false;
    try {
      const r = await fetch(API_BASE + '/api/auth/telegram', {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ initData })
      });
      if (!r.ok) {
        if (r.status === 403) {
          const d = await r.json().catch(() => ({}));
          if (d && d.error === 'banned') showBannedOverlay(d.reason);
        }
        return false;
      }
      const d = await r.json();
      AUTH_TOKEN = d.token;
      sessionStorage.setItem('authToken', AUTH_TOKEN);
      if (d.user && d.user.id != null) CURRENT_USER_ID = d.user.id;
      return true;
    } catch(e){ return false; }
  }

  function escapeAttrUrl(url){
    const s = String(url == null ? '' : url);
    if(/^(https?:)?\/\//i.test(s)) return escapeHtml(s);
    return escapeHtml(API_BASE + s);
  }
  function fmtUsd(n){
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function bizAvatarSrc(v){ return escapeAttrUrl(v || ''); }
  function bizMoney(n){ return fmtUsd(n); }

  // ── Полноэкранное меню настройки зарплаты сотрудника ────────────────
  let salaryModalCtx = null; // { businessId, member }

  function renderSalaryModalStatus(member){
    const statusEl = document.getElementById('salaryModalStatus');
    if(!statusEl) return;
    const amount = Number(member.salary_amount || 0);
    let html;
    if(amount > 0){
      html = `Сейчас: <b>${bizMoney(amount)}</b> каждые ${member.salary_interval_days} дн.`;
      if(member.next_pay_at) html += `<br>Следующая выплата: <b>${bizDateShort(member.next_pay_at)}</b>`;
    } else {
      html = 'Зарплата пока не настроена.';
    }
    if(Number(member.salary_debt) > 0){
      html += `<span class="salary-modal-debt">Накопленный долг: ${bizMoney(member.salary_debt)}</span>`;
    }
    statusEl.innerHTML = html;
  }

  function renderSalaryModalIntervals(selectedDays){
    const grid = document.getElementById('salaryModalIntervalGrid');
    if(!grid) return;
    let html = '';
    for(let d = 1; d <= 7; d++){
      html += `<button type="button" class="salary-interval-chip ${d === selectedDays ? 'active' : ''}" data-interval-chip="${d}">${d} дн.</button>`;
    }
    grid.innerHTML = html;
    grid.querySelectorAll('[data-interval-chip]').forEach(chip => {
      chip.addEventListener('click', () => {
        grid.querySelectorAll('[data-interval-chip]').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
      });
    });
  }

  function openSalaryModal(businessId, member){
    salaryModalCtx = { businessId, member };
    const modal = document.getElementById('salaryModal');
    if(!modal) return;

    const nameEl = document.getElementById('salaryModalName');
    if(nameEl) nameEl.textContent = member.full_name || member.display_name || 'Сотрудник';

    const amountInput = document.getElementById('salaryModalAmount');
    const curAmount = Number(member.salary_amount || 0);
    if(amountInput) amountInput.value = curAmount > 0 ? curAmount : '';

    const curInterval = Number(member.salary_interval_days) || 3;
    renderSalaryModalIntervals(curInterval);
    renderSalaryModalStatus(member);

    const saveBtn = document.getElementById('salaryModalSave');
    if(saveBtn) saveBtn.disabled = false;

    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
  }

  function closeSalaryModal(){
    const modal = document.getElementById('salaryModal');
    if(modal) modal.classList.remove('open');
    document.body.style.overflow = '';
    salaryModalCtx = null;
  }

  (function initSalaryModalOnce(){
    if(window.__salaryModalBound) return;
    window.__salaryModalBound = true;

    const modal = document.getElementById('salaryModal');
    if(!modal) return;

    document.getElementById('salaryModalClose')?.addEventListener('click', closeSalaryModal);
    document.getElementById('salaryModalCancel')?.addEventListener('click', closeSalaryModal);

    document.getElementById('salaryModalSave')?.addEventListener('click', async () => {
      if(!salaryModalCtx) return;
      const { businessId, member } = salaryModalCtx;
      const amountInput = document.getElementById('salaryModalAmount');
      const activeChip = document.querySelector('#salaryModalIntervalGrid [data-interval-chip].active');
      const amount = Number(amountInput?.value || 0);
      const interval = parseInt(activeChip?.getAttribute('data-interval-chip') || '3', 10);

      if(!(amount >= 0)){ showToast('Укажите зарплату (0 — отключить)'); return; }

      const saveBtn = document.getElementById('salaryModalSave');
      if(saveBtn.disabled) return;
      saveBtn.disabled = true;
      try{
        await apiPatch(`/api/business/${businessId}/members/${member.user_id}/salary`, { amount, intervalDays: interval });
        showToast(amount > 0 ? `Зарплата $${amount} раз в ${interval} дн. сохранена` : 'Зарплата отключена');
        closeSalaryModal();
        setTimeout(() => loadAndRenderMyBusiness({ business_id: businessId }), 300);
      }catch(e){
        console.error(e);
        showToast('Не удалось сохранить зарплату');
        saveBtn.disabled = false;
      }
    });
  })();
  function bizDateShort(iso){
    if(!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('ru-RU', { day:'numeric', month:'short' }) + ' ' +
           d.toLocaleTimeString('ru-RU', { hour:'2-digit', minute:'2-digit' });
  }
  function bizTimeAgo(isoOrTs){
    const ts = typeof isoOrTs === 'string' ? new Date(isoOrTs).getTime() : isoOrTs;
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if(min < 1) return 'только что';
    if(min < 60) return `${min} мин назад`;
    const hr = Math.floor(min / 60);
    if(hr < 24) return `${hr} ч назад`;
    return `${Math.floor(hr / 24)} дн назад`;
  }

  let toastTimer = null;
  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  async function apiGet(path){
    const r = await fetch(API_BASE + path, { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('get_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }
  async function apiPost(path, body){
    const r = await fetch(API_BASE + path, {
      method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+AUTH_TOKEN },
      body: JSON.stringify(body || {})
    });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('post_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }
  async function apiPatch(path, body){
    const r = await fetch(API_BASE + path, {
      method:'PATCH', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+AUTH_TOKEN },
      body: JSON.stringify(body || {})
    });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('patch_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }
  async function apiDelete(path){
    const r = await fetch(API_BASE + path, { method:'DELETE', headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('delete_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }

  function compressImage(file){
    return new Promise((resolve) => {
      if(file.type === 'image/gif' || file.size < 300 * 1024){ resolve(file); return; }
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        const MAX = 1600;
        let { width, height } = img;
        if(width > MAX || height > MAX){
          const scale = MAX / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(objUrl);
          if(!blob || blob.size >= file.size){ resolve(file); return; }
          resolve(new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(objUrl); resolve(file); };
      img.src = objUrl;
    });
  }
  async function uploadImage(file){
    const compressed = await compressImage(file);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + '/api/upload/image');
      if(AUTH_TOKEN) xhr.setRequestHeader('Authorization', 'Bearer ' + AUTH_TOKEN);
      xhr.onload = () => {
        let data = {};
        try{ data = JSON.parse(xhr.responseText); }catch(e){}
        if(xhr.status >= 200 && xhr.status < 300) resolve(data.url);
        else reject(new Error(data.error || 'upload_failed'));
      };
      xhr.onerror = () => reject(new Error('network_error'));
      const fd = new FormData();
      fd.append('image', compressed);
      xhr.send(fd);
    });
  }

  function switchTab(which){
    document.getElementById('tabCatalog').classList.toggle('active', which === 'catalog');
    document.getElementById('tabMine').classList.toggle('active', which === 'mine');
    document.getElementById('viewCatalog').classList.toggle('active', which === 'catalog');
    document.getElementById('viewMine').classList.toggle('active', which === 'mine');
    if(which === 'catalog') renderCatalog();
    if(which === 'mine') renderMine();
  }
  window.switchTab = switchTab;

  // ────────────────────────────────────────────────────────────────
  // КАТАЛОГ БИЗНЕСОВ
  // ────────────────────────────────────────────────────────────────
  async function renderCatalog(){
    const body = document.getElementById('catalogBody');
    if(!body) return;
    body.innerHTML = '<div class="biz-loading">Загрузка…</div>';
    try{
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      const { businesses } = await apiGet('/api/business');
      if(!businesses || businesses.length === 0){
        body.innerHTML = `<div class="biz-section"><div class="biz-section-title">Все бизнесы (0)</div>
          <div class="biz-hint">Пока нет ни одного бизнеса. Создайте первый во вкладке «Мой бизнес».</div></div>`;
        return;
      }
      let html = `<div class="biz-section"><div class="biz-section-title">Все бизнесы (${businesses.length})</div>`;
      businesses.forEach(b => {
        html += `<div class="biz-catalog-card" data-open-business="${b.id}">
          <div class="biz-avatar">${b.avatar_url ? `<img src="${bizAvatarSrc(b.avatar_url)}" alt="">` : escapeHtml((b.name||'Б')[0].toUpperCase())}</div>
          <div style="flex:1; min-width:0;">
            <div class="biz-name">${escapeHtml(b.name)}</div>
            <div class="biz-sub">${escapeHtml(b.description)}</div>
            <div class="biz-hint" style="margin-top:5px; margin-bottom:0;">${b.members_count} чел. · ${escapeHtml(b.location_text || '')}</div>
            <span class="biz-tag ${b.is_legal ? 'legal' : 'illegal'}">${b.is_legal ? 'Легальный' : 'Нелегальный'}</span>
          </div>
          <div class="biz-catalog-arrow"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        </div>`;
      });
      html += '</div>';
      body.innerHTML = html;
      body.querySelectorAll('[data-open-business]').forEach(card => {
        card.addEventListener('click', () => openBusinessDetail(parseInt(card.getAttribute('data-open-business'), 10)));
      });
    }catch(e){
      console.error('renderCatalog failed', e);
      if(e && e.status === 403 && e.data){
        if(e.data.error === 'banned'){ showBannedOverlay(e.data.reason); return; }
        if(e.data.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
      }
      body.innerHTML = '<div class="biz-loading">Не удалось загрузить каталог.</div>';
    }
  }

  async function openBusinessDetail(businessId){
    const overlay = document.getElementById('detailOverlay');
    const content = document.getElementById('detailContent');
    content.innerHTML = '<div class="biz-loading">Загрузка…</div>';
    overlay.classList.add('open');
    try{
      const details = await apiGet('/api/business/' + businessId);
      const b = details.business;
      let html = `
        <div class="biz-hero-card">
          <div class="biz-hero-top">
            <div class="biz-avatar hero">${b.avatar_url ? `<img src="${bizAvatarSrc(b.avatar_url)}" alt="">` : escapeHtml((b.name||'Б')[0].toUpperCase())}</div>
            <div style="min-width:0;">
              <div class="biz-hero-name">${escapeHtml(b.name)}</div>
              <span class="biz-tag ${b.is_legal ? 'legal' : 'illegal'}" style="margin-top:6px;">${b.is_legal ? 'Легальный бизнес' : 'Нелегальный бизнес'}</span>
            </div>
          </div>
          <div class="biz-desc">${escapeHtml(b.description)}</div>
          <div class="biz-meta-row">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M12 21s7-6.5 7-11.5A7 7 0 0 0 5 9.5C5 14.5 12 21 12 21Z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="9.5" r="2.3" stroke="currentColor" stroke-width="1.6"/></svg>
            <span>${escapeHtml(b.location_text || '—')}</span>
          </div>
        </div>
        <div class="owner-card">
          <div class="owner-avatar">${escapeHtml((b.owner_name || 'B')[0].toUpperCase())}</div>
          <div class="owner-info">
            <div class="owner-name">${escapeHtml(b.owner_name || 'Владелец')}</div>
            <div class="owner-sub">${b.owner_username ? '@' + escapeHtml(b.owner_username) : 'Username не указан'}</div>
          </div>
          ${b.owner_username
            ? `<a class="owner-write-btn" href="https://t.me/${escapeHtml(b.owner_username)}" target="_blank" rel="noopener">Написать</a>`
            : `<span class="owner-write-btn disabled">Нет юз.</span>`}
        </div>`;
      content.innerHTML = html;
    }catch(e){
      console.error(e);
      content.innerHTML = '<div class="biz-loading">Не удалось загрузить бизнес.</div>';
    }
  }
  document.getElementById('detailOverlay').addEventListener('click', (e) => {
    if(e.target.id === 'detailOverlay') e.currentTarget.classList.remove('open');
  });

  // ────────────────────────────────────────────────────────────────
  // МОЙ БИЗНЕС (заявка / управление / членство)
  // ────────────────────────────────────────────────────────────────
  let createAvatar = '';
  let createUploading = false;
  let createLegal = true;

  async function renderMine(){
    const body = document.getElementById('mineBody');
    if(!body) return;
    body.innerHTML = '<div class="biz-loading">Загрузка…</div>';

    let mine = null;
    try{
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      mine = await apiGet('/api/business/mine' + (window.__bizSelected ? '?id=' + window.__bizSelected : ''));
    }catch(e){
      console.error('renderMine failed', e);
      if(e && e.status === 403 && e.data){
        if(e.data.error === 'banned'){ showBannedOverlay(e.data.reason); return; }
        if(e.data.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
      }
      body.innerHTML = '<div class="biz-loading">Не удалось загрузить данные.</div>';
      return;
    }

    let html = '';

    if(mine && mine.memberships && mine.memberships.length > 1){
      // До 2 бизнесов на персонажа — переключатель между ними
      html += '<div class="multi-switch">' + mine.memberships.map(m =>
        `<button class="multi-chip${mine.membership && m.business_id === mine.membership.business_id ? ' active' : ''}" data-biz-pick="${m.business_id}">${escapeHtml(m.name)}${m.role === 'owner' ? ' <span>владелец</span>' : ''}</button>`
      ).join('') + '</div>';
    }
    if(mine && mine.membership){
      html += '<div id="mineManageZone"><div class="biz-loading">Загрузка бизнеса…</div></div>';
    }

    if(mine && mine.application && mine.application.status === 'pending' &&
       !(mine.membership && mine.membership.role === 'owner')){
      const a = mine.application;
      html += `<div class="biz-section"><div class="biz-notice-card">
        <div class="biz-notice-icon warn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v5l3.5 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <div class="biz-notice-text">
          <b>Заявка «${escapeHtml(a.name)}» на рассмотрении</b>
          <span>Администрация рассматривает заявку. Результат придёт в бот.</span>
        </div>
      </div></div>`;
    }

    if(mine && mine.application && mine.application.status === 'rejected'){
      html += `<div class="biz-section"><div class="biz-notice-card">
        <div class="biz-notice-icon bad">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        </div>
        <div class="biz-notice-text">
          <b>Заявка «${escapeHtml(mine.application.name)}» отклонена</b>
          <span>${mine.application.reject_reason ? escapeHtml(mine.application.reject_reason) : 'Вы можете подать новую заявку ниже.'}</span>
        </div>
      </div></div>`;
    }

    if(mine && mine.canCreate){
      html += renderCreateForm();
    }

    body.innerHTML = html;
    bindCreateForm(body);
    body.querySelectorAll('[data-biz-pick]').forEach(b => b.addEventListener('click', () => {
      window.__bizSelected = parseInt(b.getAttribute('data-biz-pick'), 10);
      renderMine();
    }));

    if(mine && mine.membership){
      loadAndRenderMyBusiness(mine.membership);
    }
  }

  function renderCreateForm(){
    return `
    <div class="biz-section" id="createSection">
      <div class="biz-section-title">Создать бизнес</div>

      <div class="form-label">Аватар бизнеса</div>
      <div class="photo-picker" id="avatarPicker">
        ${createAvatar
          ? `<img src="${bizAvatarSrc(createAvatar)}" alt="">`
          : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>Аватар бизнеса (необязательно)</span>`}
      </div>
      <input type="file" id="avatarInput" accept="image/*" style="display:none;">

      <div class="form-label">Имя персонажа</div>
      <input class="form-input" id="characterNameInput" placeholder="Как зовут вашего персонажа?" maxlength="60">

      <div class="form-label">Название бизнеса</div>
      <input class="form-input" id="nameInput" placeholder="Как называется бизнес?" maxlength="40">

      <div class="form-label">Суть и деятельность</div>
      <textarea class="form-textarea" id="descInput" maxlength="500" placeholder="Чем занимается бизнес, какие услуги или товары…"></textarea>
      <div class="desc-counter" id="descCounter">0 / 500</div>

      <div class="form-label">Тип бизнеса</div>
      <div class="legal-toggle">
        <div class="legal-opt legal selected" id="legalOptTrue">Легальный</div>
        <div class="legal-opt illegal" id="legalOptFalse">Нелегальный</div>
      </div>

      <div class="form-label">Местоположение</div>
      <input class="form-input" id="locationInput" placeholder="Где находится бизнес?" maxlength="300">

      <div class="form-label">Ссылка на группу</div>
      <input class="form-input" id="groupUrlInput" type="url" placeholder="https://t.me/...">

      <button class="submit-btn" id="createSubmitBtn" style="margin-top:18px;">Отправить заявку админам</button>
      <div class="biz-hint">Обязательны все поля выше. Создать бизнес можно только с одобренным персонажем. Заявку рассматривает администрация.</div>
    </div>`;
  }

  function bindCreateForm(scope){
    const section = scope.querySelector('#createSection');
    if(!section) return;
    const avatarPicker = section.querySelector('#avatarPicker');
    const avatarInput = section.querySelector('#avatarInput');
    const descInput = section.querySelector('#descInput');
    const descCounter = section.querySelector('#descCounter');
    const legalTrue = section.querySelector('#legalOptTrue');
    const legalFalse = section.querySelector('#legalOptFalse');

    function applyLegalUi(){
      legalTrue.classList.toggle('selected', createLegal === true);
      legalFalse.classList.toggle('selected', createLegal === false);
    }
    applyLegalUi();
    legalTrue.addEventListener('click', () => { createLegal = true; applyLegalUi(); });
    legalFalse.addEventListener('click', () => { createLegal = false; applyLegalUi(); });

    if(descInput && descCounter){
      const updateCounter = () => {
        const len = descInput.value.length;
        descCounter.textContent = `${len} / 500`;
        descCounter.style.color = len >= 500 ? 'var(--danger)' : '';
      };
      descInput.addEventListener('input', updateCounter);
      updateCounter();
    }

    if(avatarPicker) avatarPicker.addEventListener('click', () => avatarInput.click());
    avatarInput.addEventListener('change', async () => {
      const file = avatarInput.files && avatarInput.files[0];
      if(!file) return;
      if(file.size > 6 * 1024 * 1024){ showToast('Файл слишком большой (макс. 6 МБ)'); return; }
      const nameLower = (file.name || '').toLowerCase();
      const isHeic = /image\/hei(c|f)/i.test(file.type) || /\.hei[cf]$/i.test(nameLower);
      if(isHeic){ showToast('HEIC не поддерживается. Используйте JPG/PNG'); return; }
      createUploading = true;
      avatarPicker.innerHTML = `<div class="ph-progress">Загрузка…</div>`;
      try{
        createAvatar = await uploadImage(file);
        createUploading = false;
        avatarPicker.innerHTML = `<img src="${bizAvatarSrc(createAvatar)}" alt="">`;
      }catch(e){
        console.error(e);
        showToast('Не удалось загрузить аватар');
        createUploading = false;
        avatarPicker.innerHTML = createAvatar
          ? `<img src="${bizAvatarSrc(createAvatar)}" alt="">`
          : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>Аватар бизнеса (необязательно)</span>`;
      }
    });

    section.querySelector('#createSubmitBtn').addEventListener('click', async () => {
      if(createUploading){ showToast('Дождитесь загрузки аватара'); return; }
      const characterName = section.querySelector('#characterNameInput').value.trim();
      const name = section.querySelector('#nameInput').value.trim();
      const description = section.querySelector('#descInput').value.trim();
      const locationText = section.querySelector('#locationInput').value.trim();
      const groupUrl = section.querySelector('#groupUrlInput').value.trim();

      if(characterName.length < 2){ showToast('Укажите имя персонажа'); return; }
      if(name.length < 3){ showToast('Название минимум 3 символа'); return; }
      if(!description){ showToast('Добавьте суть и деятельность бизнеса'); return; }
      if(description.length > 500){ showToast(`Описание слишком длинное (${description.length}/500)`); return; }
      if(!locationText){ showToast('Укажите местоположение'); return; }
      if(!groupUrl){ showToast('Добавьте ссылку на группу'); return; }

      const btn = section.querySelector('#createSubmitBtn');
      if(btn.disabled) return;
      btn.disabled = true;
      try{
        await apiPost('/api/business', {
          characterName, name, description, isLegal: createLegal,
          locationText, groupUrl, avatarUrl: createAvatar || undefined
        });
        showToast('Заявка отправлена админам');
        createAvatar = '';
        createLegal = true;
        await renderMine();
      }catch(e){
        console.error(e);
        const map = {
          no_approved_character: 'Нужен одобренный персонаж',
          name_taken: 'Такое название уже занято',
          already_own_business: 'У вас уже есть бизнес',
          business_limit: 'У персонажа уже 2 бизнеса (вместе с заявками) — это максимум',
          already_in_another_business: 'Вы уже состоите в другом бизнесе — сначала выйдите из него',
          group_url_required: 'Ссылка на группу обязательна',
          invalid_group_url: 'Некорректная ссылка на группу',
          description_required: 'Добавьте описание',
          description_too_long: 'Описание слишком длинное (максимум 500 символов)',
          location_required: 'Укажите местоположение',
          location_too_long: 'Слишком длинное местоположение (максимум 300 символов)',
          invalid_name: 'Название должно быть от 3 до 40 символов',
          invalid_character_name: 'Имя персонажа должно быть от 2 до 60 символов',
          invalid_avatar: 'Некорректный аватар',
        };
        showToast(map[e?.data?.error] || 'Не удалось отправить заявку');
        btn.disabled = false;
      }
    });
  }

  const BIZ_TX_LABELS = {
    deposit:  ['Пополнение кассы', 'plus'],
    withdraw: ['Вывод из кассы', 'minus'],
    salary:   ['Выплата зарплаты', 'minus'],
    salary_debt: ['Долг по зарплате', 'minus'],
  };

  async function loadAndRenderMyBusiness(membership){
    const zone = document.getElementById('mineManageZone');
    if(!zone) return;
    let details;
    try{
      details = await apiGet('/api/business/' + membership.business_id);
    }catch(e){
      console.error(e);
      zone.innerHTML = '<div class="biz-loading">Не удалось загрузить бизнес.</div>';
      return;
    }
    const isOwner = details.myRole === 'owner';
    const b = details.business;

    let html = `<div class="biz-section"><div class="biz-section-title">Мой бизнес</div>
    <div class="biz-hero-card">
      <div class="biz-hero-top">
        <div class="biz-avatar hero">${b.avatar_url ? `<img src="${bizAvatarSrc(b.avatar_url)}" alt="">` : escapeHtml((b.name||'Б')[0].toUpperCase())}</div>
        <div style="min-width:0;">
          <div class="biz-hero-name">${escapeHtml(b.name)}</div>
          <span class="biz-hero-tag ${isOwner ? '' : 'member'}">${isOwner ? 'Владелец' : 'Сотрудник'}</span>
        </div>
      </div>
      ${b.description ? `<div class="biz-desc">${escapeHtml(b.description)}</div>` : ''}
      <div class="biz-meta-row">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M12 21s7-6.5 7-11.5A7 7 0 0 0 5 9.5C5 14.5 12 21 12 21Z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="9.5" r="2.3" stroke="currentColor" stroke-width="1.6"/></svg>
        <span>${escapeHtml(b.location_text || '—')}</span>
      </div>
      <span class="biz-tag ${b.is_legal ? 'legal' : 'illegal'}" style="margin-top:10px;">${b.is_legal ? 'Легальный' : 'Нелегальный'}</span>
    </div>`;

    html += `
    <div class="biz-balance-card">
      <div class="biz-balance-label">Касса бизнеса</div>
      <div class="biz-balance-num" id="bizTreasuryNum">${bizMoney(b.balance)}</div>
      <div class="biz-money-form">
        <input type="number" id="bizDepositInput" placeholder="Пополнить сумму…" inputmode="decimal" min="0">
        <button class="biz-btn solid" id="bizDepositBtn" style="flex:0 0 auto;">Внести</button>
      </div>`;
    if(isOwner){
      html += `
      <div class="biz-money-form">
        <input type="number" id="bizWithdrawInput" placeholder="Вывести сумму…" inputmode="decimal" min="0">
        <button class="biz-btn outline" id="bizWithdrawBtn" style="flex:0 0 auto;">Вывести</button>
      </div>
      <div class="biz-hint">Выводить кассу может только владелец. Зарплаты выплачиваются из кассы автоматически каждые N дней.</div>`;
    } else {
      html += `<div class="biz-hint">Пополнить кассу может любой, даже не сотрудник. Ваша зарплата выплачивается из неё автоматически.</div>`;
    }
    html += '</div>';

    html += `<div class="biz-section"><div class="biz-section-title">Сотрудники (${(details.members||[]).length})</div><div id="bizMembersList">`;
    (details.members || []).forEach(m => {
      const isMe = String(m.user_id) === String(CURRENT_USER_ID);
      html += `<div class="biz-member-row" data-member-uid="${m.user_id}">
        <div class="biz-member-top">
          <div class="biz-member-info">
            <div class="biz-member-name">${escapeHtml(m.full_name || m.display_name)}${isMe ? ' · вы' : ''}</div>
            <div class="biz-member-meta">${m.passport_number ? 'Паспорт #' + m.passport_number : '@' + escapeHtml(m.display_name)}</div>
          </div>
          <span class="biz-role-chip ${m.role === 'owner' ? 'owner' : ''}">${m.role === 'owner' ? 'Владелец' : 'Сотрудник'}</span>
          ${isOwner && m.role !== 'owner' ? `<button class="biz-icon-btn" data-kick-uid="${m.user_id}" aria-label="Уволить">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
          </button>` : ''}
        </div>`;

      if(m.role === 'owner'){
        html += `<div class="biz-salary-line"><span>Управляет бизнесом, кассой и зарплатами</span></div>`;
      } else {
        const salaryTxt = (m.salary_amount && Number(m.salary_amount) > 0)
          ? `<b>${bizMoney(m.salary_amount)}</b> каждые ${m.salary_interval_days} дн.`
          : 'Зарплата не настроена';
        const debtTxt = Number(m.salary_debt) > 0 ? `<span class="biz-debt-note">Долг: ${bizMoney(m.salary_debt)}</span>` : '';
        const nextTxt = m.next_pay_at ? ` · след. выплата ${bizDateShort(m.next_pay_at)}` : '';
        html += `<div class="biz-salary-line"><span>${salaryTxt}${nextTxt} ${debtTxt}</span>
          ${isOwner ? `<span class="biz-salary-toggle" data-sal-open="${m.user_id}">Выдавать ЗП</span>` : ''}
        </div>`;
      }
      html += '</div>';
    });
    html += '</div></div>';

    if(isOwner){
      html += `
      <div class="biz-section-title" style="margin-top:20px;">Пригласить сотрудника</div>
      <div class="biz-search-wrap">
        <input type="text" id="bizInviteSearch" placeholder="Имя, № паспорта или @username в Telegram" autocomplete="off">
      </div>
      <div id="bizInviteResults"></div>`;
    }

    const txs = details.transactions || [];
    html += `<div class="biz-section"><div class="biz-section-title">История кассы</div><div class="biz-balance-card">`;
    if(txs.length === 0){
      html += `<div class="biz-hint" style="margin-top:0;">Операций пока нет.</div>`;
    } else {
      txs.forEach(t => {
        const [label, dir] = BIZ_TX_LABELS[t.kind] || [t.kind, ''];
        const sign = dir === 'plus' ? '+' : '−';
        html += `<div class="biz-tx-row">
          <div>
            <div class="biz-tx-kind ${dir}">${label}</div>
            <div class="biz-tx-meta">${escapeHtml(t.actor_name || '')} · ${bizDateShort(t.created_at)}</div>
          </div>
          <div class="biz-tx-amount ${dir}">${sign}${bizMoney(Math.abs(Number(t.amount)))}</div>
        </div>`;
      });
    }
    html += '</div></div>';

    if(isOwner){
      html += `<button class="biz-btn" id="bizInvoiceBtn">Счета за услуги</button><button class="biz-btn" id="bizTransferBtn">Передать владение</button><button class="biz-btn danger" id="bizDeleteBtn" style="margin-top:18px; width:100%;">Закрыть бизнес</button>`;
    } else {
      html += `<button class="biz-btn danger" id="bizLeaveBtn" style="margin-top:18px; width:100%;">Уволиться</button>`;
    }

    html += '</div>';
    zone.innerHTML = html;

    bindManagement(details, isOwner);
  }

  function bindManagement(details, isOwner){
    const zone = document.getElementById('mineManageZone');
    if(!zone) return;
    const businessId = details.business.id;

    function updateTreasury(v){
      const el = document.getElementById('bizTreasuryNum');
      if(el) el.textContent = bizMoney(v);
    }

    const depBtn = zone.querySelector('#bizDepositBtn');
    if(depBtn) depBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#bizDepositInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму пополнения'); return; }
      if(depBtn.disabled) return;
      depBtn.disabled = true;
      try{
        const res = await apiPost(`/api/business/${businessId}/deposit`, { amount });
        input.value = '';
        updateTreasury(res.businessBalance);
        const paidCount = (res.payouts?.paid?.length || 0) + (res.payouts?.debtsRepaid?.length || 0);
        showToast(paidCount > 0 ? `Касса пополнена. Выплат: ${paidCount}` : 'Касса пополнена');
        setTimeout(() => loadAndRenderMyBusiness({ business_id: businessId }), 400);
      }catch(e){
        console.error(e);
        const map = {
          insufficient_personal_funds: 'Недостаточно средств в кошельке',
          wallet_not_found: 'Кошелёк не найден',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось пополнить кассу');
        depBtn.disabled = false;
      }
    });

    const wdBtn = zone.querySelector('#bizWithdrawBtn');
    if(wdBtn) wdBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#bizWithdrawInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму вывода'); return; }
      if(wdBtn.disabled) return;
      wdBtn.disabled = true;
      try{
        const res = await apiPost(`/api/business/${businessId}/withdraw`, { amount });
        input.value = '';
        updateTreasury(res.businessBalance);
        showToast('Выведено в ваш кошелёк');
      }catch(e){
        console.error(e);
        const map = {
          insufficient_treasury: 'В кассе недостаточно средств',
          owner_only: 'Выводить может только владелец',
          wallet_not_found: 'Кошелёк не найден',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось вывести средства');
        wdBtn.disabled = false;
      }
    });

    zone.querySelectorAll('[data-sal-open]').forEach(t => {
      t.addEventListener('click', () => {
        const uid = t.getAttribute('data-sal-open');
        const member = (details.members || []).find(m => String(m.user_id) === String(uid));
        if(member) openSalaryModal(businessId, member);
      });
    });

    zone.querySelectorAll('[data-kick-uid]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-kick-uid');
        const row = btn.closest('.biz-member-row');
        const name = row ? row.querySelector('.biz-member-name')?.textContent : '';
        if(!confirm(`Уволить ${name || 'сотрудника'} из бизнеса?`)) return;
        try{
          await apiPost(`/api/business/${businessId}/kick`, { userId: parseInt(uid, 10) });
          showToast('Сотрудник уволен');
          loadAndRenderMyBusiness({ business_id: businessId });
        }catch(e){
          console.error(e);
          const map = { member_has_unpaid_debt: 'У сотрудника непогашенный долг по зарплате — сначала пополните кассу' };
          showToast(map[e?.data?.error] || 'Не удалось уволить сотрудника');
        }
      });
    });

    const searchInput = zone.querySelector('#bizInviteSearch');
    if(searchInput){
      let debounce = null;
      searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
          const q = searchInput.value.trim();
          const resultsEl = zone.querySelector('#bizInviteResults');
          if(q.length < 1){ resultsEl.innerHTML = ''; return; }
          try{
            const { users } = await apiGet(`/api/business/${businessId}/search-users?q=` + encodeURIComponent(q));
            if(users.length === 0){ resultsEl.innerHTML = '<div class="biz-hint">Никого не найдено.</div>'; return; }
            resultsEl.innerHTML = users.map(u => `
              <div class="biz-member-row" style="margin-top:8px;">
                <div class="biz-member-top">
                  <div class="biz-member-info">
                    <div class="biz-member-name">${escapeHtml(u.full_name)}</div>
                    <div class="biz-member-meta">Паспорт #${u.passport_number} · @${escapeHtml(u.display_name)}${u.tg_username ? ` · TG: @${escapeHtml(u.tg_username)}` : ''}</div>
                  </div>
                  <button class="biz-btn solid small" data-invite-uid="${u.user_id}">Позвать</button>
                </div>
              </div>`).join('');
            resultsEl.querySelectorAll('[data-invite-uid]').forEach(ibtn => {
              ibtn.addEventListener('click', async () => {
                if(ibtn.disabled) return;
                ibtn.disabled = true;
                ibtn.textContent = 'Отправлено';
                try{
                  await apiPost(`/api/business/${businessId}/invite`, { userId: parseInt(ibtn.getAttribute('data-invite-uid'), 10) });
                  showToast('Приглашение отправлено');
                }catch(e){
                  console.error(e);
                  const map = { invite_already_sent: 'Приглашение уже отправлено', already_member: 'Уже состоит в бизнесе', user_in_another_business: 'У игрока уже 2 бизнеса — это максимум' };
                  showToast(map[e?.data?.error] || 'Не удалось отправить приглашение');
                  ibtn.disabled = false;
                  ibtn.textContent = 'Позвать';
                }
              });
            });
          }catch(e){
            console.error(e);
          }
        }, 350);
      });
    }

    zone.querySelector('#bizInvoiceBtn')?.addEventListener('click', () => window.RpLinks?.open('gov','invoices'));
    window.RpLinks?.bind(zone.querySelector('#bizTransferBtn'), 'business', businessId, (path, opts) => apiPost(path, opts.body), showToast);
    const leaveBtn = zone.querySelector('#bizLeaveBtn');
    if(leaveBtn) leaveBtn.addEventListener('click', async () => {
      if(!confirm('Уволиться из бизнеса?')) return;
      try{
        await apiPost(`/api/business/${businessId}/leave`);
        showToast('Вы уволились');
        renderMine();
      }catch(e){
        console.error(e);
        showToast('Не удалось уволиться');
      }
    });

    const deleteBtn = zone.querySelector('#bizDeleteBtn');
    if(deleteBtn) deleteBtn.addEventListener('click', async () => {
      const ok = confirm(`Закрыть «${details.business.name}»? Сотрудники будут уволены, остаток кассы сгорит. Это нельзя отменить.`);
      if(!ok) return;
      if(deleteBtn.disabled) return;
      deleteBtn.disabled = true;
      try{
        await apiDelete(`/api/business/${businessId}`);
        showToast('Бизнес закрыт');
        createAvatar = '';
        renderMine();
      }catch(e){
        console.error(e);
        showToast('Не удалось закрыть бизнес');
        deleteBtn.disabled = false;
      }
    });
  }

  (async () => {
    await ensureAuth();
    renderCatalog();
    checkInviteGate();
  })();
})();
