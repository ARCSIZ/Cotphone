(function () {

  const API_BASE = window.CotphoneApiBase;
  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;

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
  window.addEventListener('unhandledrejection', (e) => {
    try{
      const t = document.getElementById('toast');
      if(t){
        t.textContent = 'Promise ошибка: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason));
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
      document.body.classList.remove('app-hidden');
      fetchMarket();
      fetchMine();
      checkInviteGate();
    }
    if (m && m.type === 'app-closed') {
      document.body.classList.add('app-hidden');
    }
  });
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('app-hidden', document.hidden);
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

  // ── Полноэкранный гейт приглашения в банду ──────────────────────
  let inviteGateBusy = false;
  let inviteGateQueue = [];
  async function checkInviteGate(){
    if(inviteGateBusy) return;
    if(bannedOverlayShown || noCharOverlayShown) return;
    try{
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      const r = await fetch(API_BASE + '/api/crime-factions/invites', { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
      const d = await r.json().catch(() => null);
      if(!r.ok) return;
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
    avatarEl.innerHTML = inv.avatar_url ? `<img src="${escapeAttrUrl(inv.avatar_url)}" alt="">` : escapeHtml((inv.name||'Б')[0].toUpperCase());
    document.getElementById('gateTitle').textContent = inv.name;
    document.getElementById('gateSub').textContent = inv.description
      ? inv.description
      : 'Вас зовут вступить в эту банду.';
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
      const r = await fetch(API_BASE + `/api/crime-factions/invites/${inviteId}/${action}`, {
        method:'POST', headers:{ 'Authorization':'Bearer '+AUTH_TOKEN }
      });
      const d = await r.json().catch(() => null);
      if(!r.ok){ const err = new Error('post_failed'); err.data = d; throw err; }
      showToast(action === 'accept' ? 'Вы вступили в банду' : 'Приглашение отклонено');
      inviteGateQueue = inviteGateQueue.filter(i => i.id !== inviteId);
      inviteGateBusy = false;
      if(inviteGateQueue.length){
        renderInviteGate();
      } else {
        document.getElementById('inviteGateOverlay').classList.add('hidden');
      }
      fetchMine();
    }catch(e){
      console.error(e);
      inviteGateBusy = false;
      if(action === 'accept' && e?.data?.error === 'already_in_another_faction'){
        showToast('Вы уже состоите в другой банде — сначала выйдите из неё');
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

  let CURRENT_USER_ID = null;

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

  let toastTimer = null;
  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  const CATEGORIES = [
    { id:'other',       label:'Разное' },
    { id:'documents',   label:'Документы' },
    { id:'electronics', label:'Электроника' },
    { id:'services',    label:'Услуги' },
    { id:'vehicles',    label:'Транспорт' },
    { id:'weapons',     label:'Оружие' },
    { id:'valuables',   label:'Ценности' },
  ];
  function catLabel(id){ return (CATEGORIES.find(c => c.id === id) || CATEGORIES[0]).label; }

  // Мост для darknet-plus.js (Форум / Бизнес)
  window.DNX = {
    async api(path, opts = {}){
      if(!AUTH_TOKEN) await ensureAuth();
      const r = await fetch(API_BASE + path, { method: opts.method || 'GET', headers: { 'Authorization': 'Bearer ' + AUTH_TOKEN, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      const d = await r.json().catch(() => ({}));
      if(!r.ok){ const e = new Error(d.error || ('http_' + r.status)); e.data = d; e.status = r.status; throw e; }
      return d;
    },
    toast: (m) => showToast(m), fmtUsd: (n) => fmtUsd(n), esc: (x) => escapeHtml(x),
  };
  function switchTab(which){
    // универсально: вкладки с data-tab (Форум, Бизнес) из darknet-plus.js
    document.querySelectorAll('.header-tab[data-tab]').forEach((t) => t.classList.toggle('active', t.dataset.tab === which));
    document.querySelectorAll('.view[data-view]').forEach((v) => v.classList.toggle('active', v.dataset.view === which));
    if(typeof window.DNX_onTab === 'function') window.DNX_onTab(which);
    document.getElementById('tabMarket').classList.toggle('active', which === 'market');
    document.getElementById('tabMine').classList.toggle('active', which === 'mine');
    const tabGangsEl = document.getElementById('tabGangs');
    if(tabGangsEl) tabGangsEl.classList.toggle('active', which === 'gangs');
    document.getElementById('viewMarket').classList.toggle('active', which === 'market');
    document.getElementById('viewMine').classList.toggle('active', which === 'mine');
    const viewGangsEl = document.getElementById('viewGangs');
    if(viewGangsEl) viewGangsEl.classList.toggle('active', which === 'gangs');
    const fabEl = document.getElementById('fabAdd');
    if(fabEl) fabEl.classList.toggle('gx-hidden', which !== 'market' && which !== 'mine');
    if(which === 'mine') fetchMine();
    if(which === 'gangs') renderGangs();
  }

  let marketCache = [];
  let marketFirstLoad = false;

  function renderMarketSkeleton(){
    const wrap = document.getElementById('marketSkeleton');
    let html = '';
    for(let i=0;i<6;i++){
      html += `<div class="skeleton-card"><div class="skeleton-ph"></div><div class="skeleton-lines">
        <div class="skeleton-line" style="width:80%;"></div>
        <div class="skeleton-line" style="width:40%;"></div>
      </div></div>`;
    }
    wrap.innerHTML = html;
    wrap.style.display = '';
  }

  // Помечаем изображение видимым только после фактической загрузки/декодирования —
  // без этого браузер вставляет пустой <img> и фото "выскакивает" рывком, когда байты
  // наконец приходят. Плавный fade-in вместо рывка.
  function attachPhotoFade(img){
    if(!img) return;
    if(img.complete && img.naturalWidth > 0){ img.classList.add('loaded'); return; }
    img.addEventListener('load', () => img.classList.add('loaded'), { once:true });
    img.addEventListener('error', () => img.classList.add('loaded'), { once:true });
  }

  function noPhotoSvg(){
    return `<svg class="no-photo" width="30" height="30" viewBox="0 0 24 24" fill="none"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l.9-1.5A1.5 1.5 0 0 1 10.3 3.7h3.4a1.5 1.5 0 0 1 1.3.8L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8Z" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12.5" r="3" stroke="currentColor" stroke-width="1.4"/></svg>`;
  }

  function buildListingCard(item){
    const card = document.createElement('div');
    card.className = 'listing-card';
    card.dataset.id = item.id;
    card.innerHTML = `
      <div class="listing-photo">
        ${item.imageUrl
          ? `<img src="${escapeAttrUrl(item.imageUrl)}" alt="" loading="lazy" decoding="async">`
          : noPhotoSvg()}
        <div class="listing-cat-badge">${escapeHtml(catLabel(item.category))}</div>
      </div>
      <div class="listing-body">
        <div class="listing-title">${escapeHtml(item.title)}</div>
        <div class="listing-price">${fmtUsd(item.price)}</div>
        <div class="listing-seller">${escapeHtml(item.sellerName)}</div>
      </div>
    `;
    attachPhotoFade(card.querySelector('img'));
    card.addEventListener('click', () => openDetail(marketCache.find(x => String(x.id) === String(item.id))));
    return card;
  }

  // Точечно обновляет уже существующую карточку без пересоздания её <img> —
  // именно повторное создание <img> при каждом обновлении списка (даже если
  // изменилась только цена ОДНОГО товара) было причиной дёрганья/лагов:
  // все фото на экране перезагружались и передекодировались разом.
  function patchListingCard(card, item, prevItem){
    if(!prevItem || prevItem.imageUrl !== item.imageUrl){
      const photoEl = card.querySelector('.listing-photo');
      const oldImg = photoEl.querySelector('img');
      const oldSvg = photoEl.querySelector('.no-photo');
      if(oldImg) oldImg.remove();
      if(oldSvg) oldSvg.remove();
      if(item.imageUrl){
        const img = document.createElement('img');
        img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
        img.src = escapeAttrUrl(item.imageUrl);
        photoEl.insertBefore(img, photoEl.firstChild);
        attachPhotoFade(img);
      } else {
        photoEl.insertAdjacentHTML('afterbegin', noPhotoSvg());
      }
    }
    if(!prevItem || prevItem.category !== item.category){
      card.querySelector('.listing-cat-badge').textContent = catLabel(item.category);
    }
    if(!prevItem || prevItem.title !== item.title){
      card.querySelector('.listing-title').textContent = item.title;
    }
    if(!prevItem || prevItem.price !== item.price){
      card.querySelector('.listing-price').textContent = fmtUsd(item.price);
    }
    if(!prevItem || prevItem.sellerName !== item.sellerName){
      card.querySelector('.listing-seller').textContent = item.sellerName;
    }
  }

  let _marketById = new Map(); // id -> item, снимок последнего рендера для диффа
  function renderMarket(list){
    marketCache = list || [];
    const grid = document.getElementById('marketGrid');
    const empty = document.getElementById('marketEmpty');
    const error = document.getElementById('marketError');
    document.getElementById('marketSkeleton').style.display = 'none';
    error.classList.remove('visible');

    if(!marketCache.length){
      grid.innerHTML = '';
      empty.classList.add('visible');
      _marketById = new Map();
      return;
    }
    empty.classList.remove('visible');

    const nextById = new Map(marketCache.map(it => [String(it.id), it]));
    const existingCards = new Map();
    grid.querySelectorAll('.listing-card').forEach(card => existingCards.set(card.dataset.id, card));

    // Удаляем карточки товаров, которых больше нет в списке.
    existingCards.forEach((card, id) => {
      if(!nextById.has(id)) card.remove();
    });

    // Строим/обновляем карточки в правильном порядке, переиспользуя существующие
    // DOM-узлы (и их уже загруженные <img>) там, где товар не изменился.
    let prevNode = null;
    marketCache.forEach(item => {
      const id = String(item.id);
      let card = existingCards.get(id);
      const prevItem = _marketById.get(id);
      if(card){
        patchListingCard(card, item, prevItem);
      } else {
        card = buildListingCard(item);
      }
      // Гарантируем правильный порядок в гриде без лишних перемещений неизменных узлов.
      const afterNode = prevNode ? prevNode.nextSibling : grid.firstChild;
      if(afterNode !== card) grid.insertBefore(card, afterNode);
      prevNode = card;
    });

    _marketById = nextById;
  }

  let _fetchMarketInFlight = null;
  let _fetchMarketLastCallAt = 0;
  async function fetchMarket(_retried){
    // Guard against the multiple triggers (focus, pageshow, visibilitychange,
    // app-opened) firing almost simultaneously when switching back into the
    // app: without this, several overlapping requests each re-render the
    // whole grid via innerHTML, which flickers and briefly shows empty
    // (black) image placeholders while new <img> tags reload.
    if (_fetchMarketInFlight) return _fetchMarketInFlight;
    const now = Date.now();
    if (!_retried && now - _fetchMarketLastCallAt < 400) return;
    _fetchMarketLastCallAt = now;

    _fetchMarketInFlight = (async () => {
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      if(!marketFirstLoad) renderMarketSkeleton();
      try{
        const r = await fetch(API_BASE + '/api/darknet/listings', { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
        if (r.status === 401){
          AUTH_TOKEN=null; sessionStorage.removeItem('authToken');
          const ok = await ensureAuth();
          if(ok && !_retried) return fetchMarket(true);
          return;
        }
        if (r.status === 403){
          const d = await r.json().catch(()=>({}));
          if (d && d.error === 'banned'){ showBannedOverlay(d.reason); return; }
          if (d && d.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
        }
        if(!r.ok) throw new Error('http_'+r.status);
        const d = await r.json();
        renderMarket(d.listings || []);
        marketFirstLoad = true;
      }catch(e){
        document.getElementById('marketSkeleton').style.display = 'none';
        if(!marketFirstLoad){
          document.getElementById('marketGrid').innerHTML = '';
          document.getElementById('marketEmpty').classList.remove('visible');
          document.getElementById('marketError').classList.add('visible');
        }
      }
    })();
    try{ await _fetchMarketInFlight; } finally { _fetchMarketInFlight = null; }
  }

  function openDetail(item){
    const initials = (item.sellerName || '?').slice(0,2).toUpperCase();
    const hasHandle = !!item.sellerHandle;
    const avatarInner = item.sellerAvatarUrl
      ? `<img src="${escapeAttrUrl(item.sellerAvatarUrl)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">`
      : escapeHtml(initials);
    const content = `
      ${item.imageUrl
        ? `<div class="detail-photo"><img src="${escapeAttrUrl(item.imageUrl)}" alt=""></div>`
        : ''}
      <div class="detail-title">${escapeHtml(item.title)}</div>
      <div class="detail-price">${fmtUsd(item.price)}</div>
      ${item.description ? `<div class="detail-desc">${escapeHtml(item.description)}</div>` : ''}
      <div class="detail-seller">
        <div class="detail-seller-avatar">${avatarInner}</div>
        <div class="detail-seller-info">
          <div class="detail-seller-name">${escapeHtml(item.sellerName)}</div>
          <div class="detail-seller-sub">${hasHandle ? '@'+escapeHtml(item.sellerHandle) : 'Профиль скрыт'}</div>
        </div>
      </div>
      <button class="btn-primary ${hasHandle ? '' : 'disabled'}" id="contactSellerBtn" ${hasHandle ? '' : 'disabled'}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M21.05 3.2L2.5 10.45c-1.25.5-1.24 1.2-.23 1.51l4.64 1.45 10.74-6.77c.51-.31.97-.14.59.2L8.5 15.34l-.26 4.8c.38 0 .55-.17.76-.38l1.82-1.77 3.78 2.8c.7.38 1.2.19 1.37-.65L21.9 4.7c.25-1.01-.38-1.47-1.05-.5h.2z" fill="currentColor"/></svg>
        ${hasHandle ? 'Написать продавцу' : 'Контакт недоступен'}
      </button>
    `;
    document.getElementById('detailContent').innerHTML = content;
    if(hasHandle){
      document.getElementById('contactSellerBtn').addEventListener('click', () => {

        window.parent.postMessage({ type: 'open-telegram-chat', handle: item.sellerHandle }, window.location.origin);
      });
    }
    document.getElementById('detailOverlay').classList.add('open');
  }
  const detailOverlayEl = document.getElementById('detailOverlay');
  if(detailOverlayEl) detailOverlayEl.addEventListener('click', (e) => {
    if(e.target.id === 'detailOverlay') detailOverlayEl.classList.remove('open');
  });

  async function fetchMine(_retried){
    if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
    try{
      const r = await fetch(API_BASE + '/api/darknet/my', { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
      if(r.status === 401){
        AUTH_TOKEN=null; sessionStorage.removeItem('authToken');
        const ok = await ensureAuth();
        if(ok && !_retried) return fetchMine(true);
        return;
      }
      if(r.status === 403){
        const d = await r.json().catch(()=>({}));
        if (d && d.error === 'banned'){ showBannedOverlay(d.reason); return; }
        if (d && d.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
      }
      if(!r.ok) return;
      const d = await r.json();
      renderMine(d.listings || []);
    }catch(e){}
  }
  function buildMyRow(item){
    const row = document.createElement('div');
    row.className = 'my-row';
    row.dataset.id = item.id;
    row.innerHTML = `
      <div class="my-thumb">
        ${item.imageUrl ? `<img src="${escapeAttrUrl(item.imageUrl)}" alt="" loading="lazy" decoding="async">` : ''}
      </div>
      <div class="my-info">
        <div class="my-title">${escapeHtml(item.title)}</div>
        <div class="my-meta">${fmtUsd(item.price)}</div>
        <div class="my-status ${item.status === 'active' ? 'active' : 'sold'}">${item.status === 'active' ? 'Активно' : item.status === 'sold' ? 'Продано' : 'Снято'}</div>
      </div>
      <div class="my-actions">
        ${item.status === 'active' ? `<button class="my-btn" data-action="sold">Продано</button>` : ''}
        <button class="my-btn danger" data-action="delete">Удалить</button>
      </div>
    `;
    attachPhotoFade(row.querySelector('img'));
    bindMyRowActions(row, item.id);
    return row;
  }

  function bindMyRowActions(row, id){
    row.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const action = btn.getAttribute('data-action');
        btn.disabled = true;
        try{
          if(action === 'sold'){
            await apiPatch('/api/darknet/listings/'+id, { status:'sold' });
            showToast('Отмечено как проданное');
          } else if(action === 'delete'){
            await apiDelete('/api/darknet/listings/'+id);
            showToast('Объявление удалено');
          }
          fetchMine();
          fetchMarket();
        }catch(err){
          showToast('Не удалось выполнить действие');
          btn.disabled = false;
        }
      });
    });
  }

  function patchMyRow(row, item, prevItem){
    if(!prevItem || prevItem.imageUrl !== item.imageUrl){
      const thumb = row.querySelector('.my-thumb');
      thumb.innerHTML = '';
      if(item.imageUrl){
        const img = document.createElement('img');
        img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
        img.src = escapeAttrUrl(item.imageUrl);
        thumb.appendChild(img);
        attachPhotoFade(img);
      }
    }
    if(!prevItem || prevItem.title !== item.title) row.querySelector('.my-title').textContent = item.title;
    if(!prevItem || prevItem.price !== item.price) row.querySelector('.my-meta').textContent = fmtUsd(item.price);
    if(!prevItem || prevItem.status !== item.status){
      const statusEl = row.querySelector('.my-status');
      statusEl.className = 'my-status ' + (item.status === 'active' ? 'active' : 'sold');
      statusEl.textContent = item.status === 'active' ? 'Активно' : item.status === 'sold' ? 'Продано' : 'Снято';
      // Кнопка "Продано" зависит от статуса — перестраиваем блок действий только тут.
      const actions = row.querySelector('.my-actions');
      actions.innerHTML = `
        ${item.status === 'active' ? `<button class="my-btn" data-action="sold">Продано</button>` : ''}
        <button class="my-btn danger" data-action="delete">Удалить</button>
      `;
      bindMyRowActions(row, item.id);
    }
  }

  let _mineById = new Map();
  function renderMine(list){
    const wrap = document.getElementById('mineList');
    const empty = document.getElementById('mineEmpty');
    if(!list.length){ wrap.innerHTML = ''; empty.classList.add('visible'); _mineById = new Map(); return; }
    empty.classList.remove('visible');

    const nextById = new Map(list.map(it => [String(it.id), it]));
    const existingRows = new Map();
    wrap.querySelectorAll('.my-row').forEach(row => existingRows.set(row.dataset.id, row));

    existingRows.forEach((row, id) => { if(!nextById.has(id)) row.remove(); });

    let prevNode = null;
    list.forEach(item => {
      const id = String(item.id);
      let row = existingRows.get(id);
      const prevItem = _mineById.get(id);
      if(row){
        patchMyRow(row, item, prevItem);
      } else {
        row = buildMyRow(item);
      }
      const afterNode = prevNode ? prevNode.nextSibling : wrap.firstChild;
      if(afterNode !== row) wrap.insertBefore(row, afterNode);
      prevNode = row;
    });

    _mineById = nextById;
  }
  async function apiPatch(path, body){
    const r = await fetch(API_BASE + path, {
      method:'PATCH', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+AUTH_TOKEN },
      body: JSON.stringify(body)
    });
    if(!r.ok) throw new Error('patch_failed');
    return r.json();
  }
  async function apiDelete(path){
    const r = await fetch(API_BASE + path, { method:'DELETE', headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
    if(!r.ok) throw new Error('delete_failed');
    return r.json();
  }

  const createOverlay = document.getElementById('createOverlay');
  const usernameGate = document.getElementById('usernameGate');
  let selectedCategory = 'other';
  let pendingImageUrl = null;
  let uploadingImage = false;

  const fabAddEl = document.getElementById('fabAdd');
  if(fabAddEl){
    fabAddEl.addEventListener('click', () => {
      openCreate().catch((e) => { showToast('Ошибка: ' + (e && e.message ? e.message : 'unknown')); });
    });
  } else {
    showToast('Ошибка интерфейса: не найдена кнопка +');
  }

  function renderCatScroll(){
    const catScrollEl = document.getElementById('catScroll');
    if(!catScrollEl) return;
    catScrollEl.innerHTML = CATEGORIES.map(c =>
      `<div class="cat-chip ${c.id === selectedCategory ? 'selected' : ''}" data-cat="${c.id}">${escapeHtml(c.label)}</div>`
    ).join('');
    catScrollEl.querySelectorAll('.cat-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        selectedCategory = chip.getAttribute('data-cat');
        renderCatScroll();
      });
    });
  }

  (function enableDesktopCatScroll(){
    const catScrollEl = document.getElementById('catScroll');
    if(!catScrollEl) return;
    catScrollEl.addEventListener('wheel', (e) => {
      if(e.deltaY === 0) return;
      e.preventDefault();
      catScrollEl.scrollLeft += e.deltaY;
    }, { passive:false });
  })();
  try{ renderCatScroll(); }catch(e){ showToast('Ошибка категорий: ' + e.message); }

  function resetCreateForm(){
    const titleEl = document.getElementById('titleInput');
    const descEl = document.getElementById('descInput');
    const priceEl = document.getElementById('priceInput');
    if(titleEl) titleEl.value = '';
    if(descEl) descEl.value = '';
    if(priceEl) priceEl.value = '';
    selectedCategory = 'other';
    renderCatScroll();
    pendingImageUrl = null;
    renderPhotoPicker();
  }

  function renderPhotoPicker(){
    const el = document.getElementById('photoPicker');
    if(!el) return;
    if(uploadingImage){
      el.innerHTML = `<div class="ph-progress">Загрузка фото…</div>`;
      return;
    }
    if(pendingImageUrl){
      el.innerHTML = `<img src="${escapeAttrUrl(pendingImageUrl)}" alt="">
        <div class="ph-remove" id="removePhotoBtn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg></div>`;
      const removeBtn = document.getElementById('removePhotoBtn');
      if(removeBtn) removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        pendingImageUrl = null;
        renderPhotoPicker();
      });
    } else {
      el.innerHTML = `
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l.9-1.5A1.5 1.5 0 0 1 10.3 3.7h3.4a1.5 1.5 0 0 1 1.3.8L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8Z" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12.5" r="3.3" stroke="currentColor" stroke-width="1.6"/></svg>
        <span>Добавить фото (необязательно)</span>`;
    }
  }
  try{ renderPhotoPicker(); }catch(e){ showToast('Ошибка фото-виджета: ' + e.message); }

  const photoPickerEl = document.getElementById('photoPicker');
  if(photoPickerEl){
    photoPickerEl.addEventListener('click', () => {
      if(uploadingImage || pendingImageUrl) return;
      const input = document.getElementById('photoInput');
      if(input){ input.value = ''; input.click(); }
      else { showToast('Ошибка: не найден выбор файла'); }
    });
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
  const photoInputEl = document.getElementById('photoInput');
  if(photoInputEl){
    photoInputEl.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if(!file) return;

      const nameLower = (file.name || '').toLowerCase();
      const isHeic = /image\/hei(c|f)/i.test(file.type) || /\.hei[cf]$/i.test(nameLower);
      if(isHeic){
        showToast('HEIC не поддерживается. Смените формат фото на JPG/PNG в настройках камеры или через "Сохранить как"');
        return;
      }
      const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
      if(file.type && !ALLOWED.includes(file.type)){
        showToast('Формат не поддерживается. Используйте JPG, PNG, WEBP или GIF');
        return;
      }

      uploadingImage = true;
      renderPhotoPicker();
      try{
        pendingImageUrl = await uploadImage(file);
      }catch(err){
        const map = {
          unsupported_file_type: 'Формат не поддерживается. Используйте JPG, PNG, WEBP или GIF',
          no_file: 'Файл не получен, попробуйте выбрать ещё раз',
          network_error: 'Нет соединения с сервером. Проверьте интернет',
        };
        showToast(map[err && err.message] || 'Не удалось загрузить фото');
      }
      uploadingImage = false;
      renderPhotoPicker();
    });
  }

  async function openCreate(){

    const fab = document.getElementById('fabAdd');
    if(fab && fab.classList.contains('loading')) return;
    if(fab) fab.classList.add('loading');
    try{
      if (!AUTH_TOKEN) {
        const ok = await ensureAuth();
        if (!ok) { showToast('Не удалось авторизоваться. Откройте приложение через Telegram и попробуйте снова'); return; }
      }
      try{
        const r = await fetch(API_BASE + '/api/telegram/profile', { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
        if(r.status === 401){
          AUTH_TOKEN = null; sessionStorage.removeItem('authToken');
          const ok = await ensureAuth();
          if(!ok){ showToast('Сессия истекла. Попробуйте снова'); return; }
        } else if(r.status === 404){
          if(usernameGate) usernameGate.classList.add('open');
          return;
        } else if(r.ok){
          const d = await r.json();
          if(!d.profile || !d.profile.onboarded || !d.profile.handle){
            if(usernameGate) usernameGate.classList.add('open');
            return;
          }
        } else {
          showToast('Не удалось проверить профиль, попробуйте ещё раз');
          return;
        }
      }catch(e){
        showToast('Нет соединения с сервером. Проверьте интернет');
        return;
      }
      resetCreateForm();
      if(createOverlay) createOverlay.classList.add('open');
    } finally {
      if(fab) fab.classList.remove('loading');
    }
  }

  const usernameGateCloseEl = document.getElementById('usernameGateClose');
  if(usernameGateCloseEl) usernameGateCloseEl.addEventListener('click', () => { if(usernameGate) usernameGate.classList.remove('open'); });
  if(createOverlay) createOverlay.addEventListener('click', (e) => { if(e.target === createOverlay) createOverlay.classList.remove('open'); });

  const submitBtnEl = document.getElementById('submitBtn');
  if(submitBtnEl) submitBtnEl.addEventListener('click', async () => {
    const title = (document.getElementById('titleInput') || {value:''}).value.trim();
    const description = (document.getElementById('descInput') || {value:''}).value.trim();
    const price = Number((document.getElementById('priceInput') || {value:''}).value);
    if(!title){ showToast('Укажите название'); return; }
    if(title.length > 80){ showToast('Название слишком длинное (макс. 80)'); return; }
    if(description.length > 1500){ showToast('Описание слишком длинное (макс. 1500)'); return; }
    if(!(price > 0)){ showToast('Укажите цену'); return; }
    if(price >= 1e16){ showToast('Слишком большая цена'); return; }
    if(uploadingImage){ showToast('Дождитесь загрузки фото'); return; }

    const btn = document.getElementById('submitBtn');
    if(btn.disabled) return;
    btn.disabled = true;
    try{
      const r = await fetch(API_BASE + '/api/darknet/listings', {
        method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+AUTH_TOKEN },
        body: JSON.stringify({ title, description, price, category: selectedCategory, imageUrl: pendingImageUrl })
      });
      if(r.status === 401){
        AUTH_TOKEN = null; sessionStorage.removeItem('authToken');
        showToast('Сессия истекла, авторизуемся заново…');
        const ok = await ensureAuth();
        if(ok) showToast('Готово, нажмите «Опубликовать» ещё раз');
        else showToast('Не удалось авторизоваться. Откройте приложение через Telegram');
        return;
      }
      const d = await r.json().catch(() => ({}));
      if(!r.ok){
        if(r.status === 403 && d && d.error === 'banned'){ showBannedOverlay(d.reason); return; }
        if(r.status === 403 && d && d.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
        const map = {
          invalid_title: 'Некорректное название',
          invalid_description: 'Слишком длинное описание',
          invalid_price: 'Некорректная цена',
          invalid_image: 'Некорректное фото',
          no_telegram_clone_profile: 'Нужен профиль в Telegram, чтобы вас могли найти',
        };
        showToast(map[d.error] || 'Не удалось опубликовать объявление');
        if(d.error === 'no_telegram_clone_profile'){
          createOverlay.classList.remove('open');
          usernameGate.classList.add('open');
        }
        return;
      }
      createOverlay.classList.remove('open');
      showToast('Объявление опубликовано');
      fetchMarket();
      fetchMine();
    }catch(e){
      showToast('Не удалось опубликовать объявление');
    }finally{
      btn.disabled = false;
    }
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchMarket(); });
  window.addEventListener('focus', fetchMarket);
  window.addEventListener('pageshow', fetchMarket);

  (async () => {
    await ensureAuth();
    fetchMarket();
    checkInviteGate();
  })();

  // ────────────────────────────────────────────────────────────────
  // БАНДЫ (криминальные фракции) — те же принципы, что у гос-фракций
  // в USA.gov (заявка → одобрение админом → казна/зарплаты/приглашения),
  // но со своим API (/api/crime-factions) и тёмным даркнет-дизайном.
  // ────────────────────────────────────────────────────────────────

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
  async function gxApiPatch(path, body){
    const r = await fetch(API_BASE + path, {
      method:'PATCH', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+AUTH_TOKEN },
      body: JSON.stringify(body || {})
    });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('patch_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }
  async function gxApiDelete(path){
    const r = await fetch(API_BASE + path, { method:'DELETE', headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
    let data = null;
    try{ data = await r.json(); }catch(e){}
    if(!r.ok){ const err = new Error('delete_failed'); err.data = data; err.status = r.status; throw err; }
    return data;
  }

  function gxAvatarSrc(v){ return escapeAttrUrl(v || ''); }
  function gxMoney(n){ return fmtUsd(n); }
  function gxDateShort(iso){
    if(!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('ru-RU', { day:'numeric', month:'short' }) + ' ' +
           d.toLocaleTimeString('ru-RU', { hour:'2-digit', minute:'2-digit' });
  }
  function gxTimeAgo(isoOrTs){
    const ts = typeof isoOrTs === 'string' ? new Date(isoOrTs).getTime() : isoOrTs;
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if(min < 1) return 'только что';
    if(min < 60) return `${min} мин назад`;
    const hr = Math.floor(min / 60);
    if(hr < 24) return `${hr} ч назад`;
    return `${Math.floor(hr / 24)} дн назад`;
  }

  const GX_TX_LABELS = {
    deposit:  ['Пополнение общака', 'plus'],
    withdraw: ['Вывод из общака', 'minus'],
    salary:   ['Выплата доли', 'minus'],
    salary_debt: ['Долг по доле', 'minus'],
  };

  let gangCreateUploading = false;
  let gangCreateAvatar = '';

  async function renderGangs(opts){
    const silent = opts && opts.silent;
    const body = document.getElementById('gangsBody');
    if(!body) return;
    if(!silent) body.innerHTML = '<div class="gx-loading">Загрузка…</div>';

    let mine = null, catalog = [];
    try{
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      const results = await Promise.all([
        apiGet('/api/crime-factions/mine'),
        apiGet('/api/crime-factions').then(d => d.factions || []).catch(() => []),
      ]);
      mine = results[0];
      catalog = results[1];
    }catch(e){
      console.error('renderGangs failed', e);
      if(e && e.status === 403 && e.data){
        if(e.data.error === 'banned'){ showBannedOverlay(e.data.reason); return; }
        if(e.data.error === 'no_approved_character'){ showNoCharacterOverlay(); return; }
      }
      if(!silent) body.innerHTML = '<div class="gx-loading">Не удалось загрузить банды.</div>';
      return;
    }

    let html = '';

    if(mine && mine.membership && mine.membership.faction_id){
      html += '<div id="gxManageZone"><div class="gx-loading">Загрузка банды…</div></div>';
    }

    if(mine && mine.application && mine.application.status === 'pending' &&
       !(mine.membership && mine.membership.role === 'owner')){
      const a = mine.application;
      html += `<div class="gx-section">
        <div class="gx-notice-card">
          <div class="gx-notice-icon warn">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v5l3.5 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
          <div class="gx-notice-text">
            <b>Заявка «${escapeHtml(a.name)}» на рассмотрении</b>
            <span>Администрация даркнета рассматривает заявку. Результат придёт в бот.</span>
          </div>
        </div>
      </div>`;
    }

    if(mine && mine.application && mine.application.status === 'rejected'){
      html += `<div class="gx-section">
        <div class="gx-notice-card">
          <div class="gx-notice-icon bad">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </div>
          <div class="gx-notice-text">
            <b>Заявка «${escapeHtml(mine.application.name)}» отклонена</b>
            <span>${mine.application.reject_reason ? escapeHtml(mine.application.reject_reason) : 'Вы можете подать новую заявку ниже.'}</span>
          </div>
        </div>
      </div>`;
    }

    if(mine && mine.canCreate){
      html += renderGxCreateForm();
    }

    html += `<div class="gx-section"><div class="gx-section-title">Все банды (${catalog.length})</div>`;
    if(catalog.length === 0){
      html += `<div class="gx-hint">Пока нет ни одной банды. Создайте первую.</div>`;
    } else {
      catalog.forEach(f => {
        html += `<div class="gx-catalog-card">
          <div class="gx-avatar">${f.avatar_url ? `<img src="${gxAvatarSrc(f.avatar_url)}" alt="">` : escapeHtml((f.name||'Б')[0].toUpperCase())}</div>
          <div style="flex:1; min-width:0;">
            <div class="gx-name">${escapeHtml(f.name)}</div>
            <div class="gx-sub">${escapeHtml(f.description)}</div>
            <div class="gx-hint" style="margin-top:5px;">${f.members_count} чел. · вступление по приглашению</div>
          </div>
        </div>`;
      });
    }
    html += '</div>';

    body.innerHTML = html;

    bindGxCreateForm(body);

    if(mine && mine.membership && mine.membership.faction_id){
      loadAndRenderMyGang(mine.membership);
    }
  }

  function renderGxCreateForm(){
    return `
    <div class="gx-section gx-form-wrap" id="gxCreateSection">
      <div class="gx-section-title">Создать банду</div>
      <div class="gx-photo-picker" id="gxAvatarPicker">
        ${gangCreateAvatar
          ? `<img src="${gxAvatarSrc(gangCreateAvatar)}" alt="">`
          : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>Эмблема банды (необязательно)</span>`}
      </div>
      <input type="file" id="gxAvatarInput" accept="image/*" style="display:none;">

      <div class="form-label">Название банды</div>
      <input class="form-input" id="gxNameInput" placeholder="Как называется банда?" maxlength="40">

      <div class="form-label">Описание</div>
      <textarea class="form-textarea" id="gxDescInput" maxlength="500" placeholder="Чем занимается банда, цели, требования к новичкам…"></textarea>
      <div class="gx-desc-counter" id="gxDescCounter">0 / 500</div>

      <div class="form-label">Ссылка на группу (обязательно)</div>
      <input class="form-input" id="gxGroupUrlInput" type="url" placeholder="https://t.me/...">

      <button class="submit-btn" id="gxSubmitBtn" style="margin-top:18px;">Отправить заявку админам</button>
      <div class="gx-hint">Обязательны: название, описание и ссылка на группу. Создать банду можно только с одобренным персонажем. Заявку рассматривает администрация даркнета.</div>
    </div>`;
  }

  function bindGxCreateForm(scope){
    const section = scope.querySelector('#gxCreateSection');
    if(!section) return;
    const avatarPicker = section.querySelector('#gxAvatarPicker');
    const avatarInput = section.querySelector('#gxAvatarInput');
    const descInput = section.querySelector('#gxDescInput');
    const descCounter = section.querySelector('#gxDescCounter');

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
      gangCreateUploading = true;
      avatarPicker.innerHTML = `<div class="ph-progress">Загрузка…</div>`;
      try{
        gangCreateAvatar = await uploadImage(file);
        gangCreateUploading = false;
        avatarPicker.innerHTML = `<img src="${gxAvatarSrc(gangCreateAvatar)}" alt="">`;
      }catch(e){
        console.error(e);
        showToast('Не удалось загрузить эмблему');
        gangCreateUploading = false;
        avatarPicker.innerHTML = gangCreateAvatar
          ? `<img src="${gxAvatarSrc(gangCreateAvatar)}" alt="">`
          : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>Эмблема банды (необязательно)</span>`;
      }
    });

    section.querySelector('#gxSubmitBtn').addEventListener('click', async () => {
      if(gangCreateUploading){ showToast('Дождитесь загрузки эмблемы'); return; }
      const name = section.querySelector('#gxNameInput').value.trim();
      const description = section.querySelector('#gxDescInput').value.trim();
      const groupUrl = section.querySelector('#gxGroupUrlInput').value.trim();
      if(name.length < 3){ showToast('Название минимум 3 символа'); return; }
      if(!description){ showToast('Добавьте описание'); return; }
      if(description.length > 500){ showToast(`Описание слишком длинное (${description.length}/500)`); return; }
      if(!groupUrl){ showToast('Добавьте ссылку на группу'); return; }
      const btn = section.querySelector('#gxSubmitBtn');
      if(btn.disabled) return;
      btn.disabled = true;
      try{
        await apiPost('/api/crime-factions', { name, description, groupUrl, avatarUrl: gangCreateAvatar || undefined });
        showToast('Заявка отправлена админам');
        gangCreateAvatar = '';
        await renderGangs();
      }catch(e){
        console.error(e);
        const map = {
          no_approved_character: 'Нужен одобренный персонаж',
          name_taken: 'Такое название уже занято',
          already_own_faction: 'У вас уже есть банда',
          already_in_another_faction: 'Вы уже состоите в другой банде — сначала выйдите из неё',
          group_url_required: 'Ссылка на группу обязательна',
          invalid_group_url: 'Некорректная ссылка на группу',
          description_required: 'Добавьте описание',
          description_too_long: 'Описание слишком длинное (максимум 500 символов)',
          invalid_name: 'Название должно быть от 3 до 40 символов',
          invalid_avatar: 'Некорректная эмблема',
        };
        showToast(map[e?.data?.error] || 'Не удалось отправить заявку');
        btn.disabled = false;
      }
    });
  }

  async function loadAndRenderMyGang(membership){
    const zone = document.getElementById('gxManageZone');
    if(!zone) return;
    let details;
    try{
      details = await apiGet('/api/crime-factions/' + membership.faction_id);
    }catch(e){
      console.error(e);
      zone.innerHTML = '<div class="gx-loading">Не удалось загрузить банду.</div>';
      return;
    }
    const isOwner = details.myRole === 'owner';
    const f = details.faction;

    let html = `<div class="gx-section"><div class="gx-section-title">Моя банда</div>
    <div class="gx-hero-card">
      <div class="gx-hero-top">
        <div class="gx-avatar gx-hero-avatar">${f.avatar_url ? `<img src="${gxAvatarSrc(f.avatar_url)}" alt="">` : escapeHtml((f.name||'Б')[0].toUpperCase())}</div>
        <div style="min-width:0;">
          <div class="gx-hero-name">${escapeHtml(f.name)}</div>
          <span class="gx-hero-tag">${isOwner ? 'Главарь' : 'Участник'}</span>
        </div>
      </div>
      ${f.description ? `<div class="gx-desc">${escapeHtml(f.description)}</div>` : ''}
    </div>`;

    html += `
    <div class="gx-balance-card">
      <div class="gx-balance-label">Общак банды</div>
      <div class="gx-balance-num" id="gxTreasuryNum">${gxMoney(f.balance)}</div>
      <div class="gx-money-form">
        <input type="number" id="gxDepositInput" placeholder="Пополнить сумму…" inputmode="decimal" min="0">
        <button class="gx-btn solid" id="gxDepositBtn" style="flex:0 0 auto;">Внести</button>
      </div>`;
    if(isOwner){
      html += `
      <div class="gx-money-form">
        <input type="number" id="gxWithdrawInput" placeholder="Вывести сумму…" inputmode="decimal" min="0">
        <button class="gx-btn outline" id="gxWithdrawBtn" style="flex:0 0 auto;">Вывести</button>
      </div>
      <div class="gx-hint">Выводить общак может только главарь. Доли выплачиваются из общака автоматически каждые N дней.</div>`;
    } else {
      html += `<div class="gx-hint">Пополнить общак может любой участник. Доли выплачиваются из него автоматически.</div>`;
    }
    html += '</div>';

    html += `<div class="gx-section"><div class="gx-section-title">Состав (${(details.members||[]).length})</div><div id="gxMembersList">`;
    (details.members || []).forEach(m => {
      const isMe = String(m.user_id) === String(CURRENT_USER_ID);
      html += `<div class="gx-member-row" data-member-uid="${m.user_id}">
        <div class="gx-member-top">
          <div class="gx-member-info">
            <div class="gx-member-name">${escapeHtml(m.full_name || m.display_name)}${isMe ? ' · вы' : ''}</div>
            <div class="gx-member-meta">${m.passport_number ? 'Паспорт #' + m.passport_number : '@' + escapeHtml(m.display_name)}</div>
          </div>
          <span class="gx-role-chip ${m.role === 'owner' ? 'owner' : ''}">${m.role === 'owner' ? 'Главарь' : 'Участник'}</span>
          ${isOwner && m.role !== 'owner' ? `<button class="gx-icon-btn" data-kick-uid="${m.user_id}" aria-label="Исключить">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
          </button>` : ''}
        </div>`;

      if(m.role === 'owner'){
        html += `<div class="gx-salary-line"><span>Управляет бандой, общаком и долями</span></div>`;
      } else {
        const salaryTxt = (m.salary_amount && Number(m.salary_amount) > 0)
          ? `<b>${gxMoney(m.salary_amount)}</b> каждые ${m.salary_interval_days} дн.`
          : 'Доля не настроена';
        const debtTxt = Number(m.salary_debt) > 0 ? `<span class="gx-debt-note">Долг: ${gxMoney(m.salary_debt)}</span>` : '';
        const nextTxt = m.next_pay_at ? ` · след. выплата ${gxDateShort(m.next_pay_at)}` : '';
        html += `<div class="gx-salary-line"><span>${salaryTxt}${nextTxt} ${debtTxt}</span></div>`;
        if(isOwner){
          const curAmount = Number(m.salary_amount || 0);
          html += `
          <div class="gx-salary-editor">
            <div class="gx-salary-editor-row">
              <input type="number" data-sal-input="${m.user_id}" placeholder="Доля $" value="${curAmount > 0 ? curAmount : ''}" inputmode="decimal" min="0">
              <select data-sal-interval="${m.user_id}">`;
          for(let d = 1; d <= 7; d++){
            const sel = Number(m.salary_interval_days) === d ? 'selected' : '';
            html += `<option value="${d}" ${sel}>${d} дн.</option>`;
          }
          html += `</select>
              <button class="gx-btn solid small" data-sal-save="${m.user_id}">Сохр.</button>
            </div>
          </div>`;
        }
      }
      html += '</div>';
    });
    html += '</div>';

    if(isOwner){
      html += `
      <div class="gx-section-title" style="margin-top:20px;">Пригласить игрока</div>
      <div class="gx-search-wrap">
        <input type="text" id="gxInviteSearch" placeholder="Имя, № паспорта или @username в Telegram" autocomplete="off">
      </div>
      <div id="gxInviteResults"></div>`;
    }

    const txs = details.transactions || [];
    html += `<div class="gx-section"><div class="gx-section-title">История общака</div><div class="gx-balance-card">`;
    if(txs.length === 0){
      html += `<div class="gx-hint" style="margin-top:0;">Операций пока нет.</div>`;
    } else {
      txs.forEach(t => {
        const [label, dir] = GX_TX_LABELS[t.kind] || [t.kind, ''];
        const sign = dir === 'plus' ? '+' : '−';
        html += `<div class="gx-tx-row">
          <div>
            <div class="gx-tx-kind ${dir}">${label}</div>
            <div class="gx-tx-meta">${escapeHtml(t.actor_name || '')} · ${gxDateShort(t.created_at)}</div>
          </div>
          <div class="gx-tx-amount ${dir}">${sign}${gxMoney(Math.abs(Number(t.amount)))}</div>
        </div>`;
      });
    }
    html += '</div></div>';

    if(isOwner){
      html += `<button class="gx-btn danger" id="gxDeleteBtn" style="margin-top:18px; width:100%;">Расформировать банду</button>`;
    } else {
      html += `<button class="gx-btn danger" id="gxLeaveBtn" style="margin-top:18px; width:100%;">Покинуть банду</button>`;
    }

    html += '</div>';
    zone.innerHTML = html;

    bindGxManagement(details, isOwner);
  }

  function bindGxManagement(details, isOwner){
    const zone = document.getElementById('gxManageZone');
    if(!zone) return;
    const factionId = details.faction.id;

    function updateTreasury(v){
      const el = document.getElementById('gxTreasuryNum');
      if(el) el.textContent = gxMoney(v);
    }

    const depBtn = zone.querySelector('#gxDepositBtn');
    if(depBtn) depBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#gxDepositInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму пополнения'); return; }
      if(depBtn.disabled) return;
      depBtn.disabled = true;
      try{
        const res = await apiPost(`/api/crime-factions/${factionId}/deposit`, { amount });
        input.value = '';
        updateTreasury(res.factionBalance);
        const paidCount = (res.payouts?.paid?.length || 0) + (res.payouts?.debtsRepaid?.length || 0);
        showToast(paidCount > 0 ? `Общак пополнен. Выплат: ${paidCount}` : 'Общак пополнен');
        setTimeout(() => loadAndRenderMyGang({ faction_id: factionId }), 400);
      }catch(e){
        console.error(e);
        const map = {
          insufficient_personal_funds: 'Недостаточно средств в кошельке',
          wallet_not_found: 'Кошелёк не найден',
          not_a_member: 'Вы не состоите в банде',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось пополнить общак');
        depBtn.disabled = false;
      }
    });

    const wdBtn = zone.querySelector('#gxWithdrawBtn');
    if(wdBtn) wdBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#gxWithdrawInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму вывода'); return; }
      if(wdBtn.disabled) return;
      wdBtn.disabled = true;
      try{
        const res = await apiPost(`/api/crime-factions/${factionId}/withdraw`, { amount });
        input.value = '';
        updateTreasury(res.factionBalance);
        showToast('Выведено в ваш кошелёк');
      }catch(e){
        console.error(e);
        const map = {
          insufficient_treasury: 'В общаке недостаточно средств',
          owner_only: 'Выводить может только главарь',
          wallet_not_found: 'Кошелёк не найден',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось вывести средства');
        wdBtn.disabled = false;
      }
    });

    zone.querySelectorAll('[data-sal-save]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-sal-save');
        const amount = Number(zone.querySelector(`[data-sal-input="${uid}"]`).value);
        const interval = parseInt(zone.querySelector(`[data-sal-interval="${uid}"]`).value, 10);
        if(!(amount >= 0)){ showToast('Укажите долю (0 — отключить)'); return; }
        if(btn.disabled) return;
        btn.disabled = true;
        try{
          await gxApiPatch(`/api/crime-factions/${factionId}/members/${uid}/salary`, { amount, intervalDays: interval });
          showToast(amount > 0 ? `Доля $${amount} каждые ${interval} дн. сохранена` : 'Доля отключена');
          setTimeout(() => loadAndRenderMyGang({ faction_id: factionId }), 300);
        }catch(e){
          console.error(e);
          showToast('Не удалось сохранить долю');
          btn.disabled = false;
        }
      });
    });

    zone.querySelectorAll('[data-kick-uid]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-kick-uid');
        const row = btn.closest('.gx-member-row');
        const name = row ? row.querySelector('.gx-member-name')?.textContent : '';
        if(!confirm(`Исключить ${name || 'участника'} из банды?`)) return;
        try{
          await apiPost(`/api/crime-factions/${factionId}/kick`, { userId: parseInt(uid, 10) });
          showToast('Участник исключён');
          loadAndRenderMyGang({ faction_id: factionId });
        }catch(e){
          console.error(e);
          showToast('Не удалось исключить участника');
        }
      });
    });

    const searchInput = zone.querySelector('#gxInviteSearch');
    if(searchInput){
      let debounce = null;
      searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
          const q = searchInput.value.trim();
          const resultsEl = zone.querySelector('#gxInviteResults');
          if(q.length < 1){ resultsEl.innerHTML = ''; return; }
          try{
            const { users } = await apiGet(`/api/crime-factions/${factionId}/search-users?q=` + encodeURIComponent(q));
            if(users.length === 0){ resultsEl.innerHTML = '<div class="gx-hint">Никого не найдено.</div>'; return; }
            resultsEl.innerHTML = users.map(u => `
              <div class="gx-member-row" style="margin-top:8px;">
                <div class="gx-member-top">
                  <div class="gx-member-info">
                    <div class="gx-member-name">${escapeHtml(u.full_name)}</div>
                    <div class="gx-member-meta">Паспорт #${u.passport_number} · @${escapeHtml(u.display_name)}${u.tg_username ? ` · TG: @${escapeHtml(u.tg_username)}` : ''}</div>
                  </div>
                  <button class="gx-btn solid small" data-invite-uid="${u.user_id}">Позвать</button>
                </div>
              </div>`).join('');
            resultsEl.querySelectorAll('[data-invite-uid]').forEach(ibtn => {
              ibtn.addEventListener('click', async () => {
                if(ibtn.disabled) return;
                ibtn.disabled = true;
                ibtn.textContent = 'Отправлено';
                try{
                  await apiPost(`/api/crime-factions/${factionId}/invite`, { userId: parseInt(ibtn.getAttribute('data-invite-uid'), 10) });
                  showToast('Приглашение отправлено');
                }catch(e){
                  console.error(e);
                  const map = { invite_already_sent: 'Приглашение уже отправлено', already_member: 'Уже состоит в банде', user_in_another_faction: 'Игрок уже состоит в другой банде' };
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

    const leaveBtn = zone.querySelector('#gxLeaveBtn');
    if(leaveBtn) leaveBtn.addEventListener('click', async () => {
      if(!confirm('Покинуть банду?')) return;
      try{
        await apiPost(`/api/crime-factions/${factionId}/leave`);
        showToast('Вы покинули банду');
        renderGangs();
      }catch(e){
        console.error(e);
        showToast('Не удалось выйти из банды');
      }
    });

    const deleteBtn = zone.querySelector('#gxDeleteBtn');
    if(deleteBtn) deleteBtn.addEventListener('click', async () => {
      const ok = confirm(`Расформировать «${details.faction.name}»? Участники будут исключены, остаток общака сгорит. Это нельзя отменить.`);
      if(!ok) return;
      if(deleteBtn.disabled) return;
      deleteBtn.disabled = true;
      try{
        await gxApiDelete(`/api/crime-factions/${factionId}`);
        showToast('Банда расформирована');
        gangCreateAvatar = '';
        renderGangs();
      }catch(e){
        console.error(e);
        showToast('Не удалось расформировать банду');
        deleteBtn.disabled = false;
      }
    });
  }

  window.switchTab = switchTab;
})();
