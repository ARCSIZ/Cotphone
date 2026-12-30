(function () {

  const API_BASE = window.CotphoneApiBase;

  function photoSrc(v){
    if(!v) return '';
    return /^https?:\/\//.test(v) ? v : API_BASE + v;
  }

  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;
  let CURRENT_USER = null;

  async function apiRequest(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (AUTH_TOKEN) headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;
    const res = await fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error((data && data.error) || ('http_' + res.status));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  let FORWARDED_INIT_DATA = null;
  let forwardedInitDataResolve;
  const forwardedInitDataPromise = new Promise((resolve) => { forwardedInitDataResolve = resolve; });
  window.addEventListener('message', function(event){
    const msg = event.data;
    if (msg && msg.type === 'tg-init-data') {
      FORWARDED_INIT_DATA = msg.initData || '';
      forwardedInitDataResolve(FORWARDED_INIT_DATA);
    }
  });
  function getInitData() {
    const tg = window.Telegram && window.Telegram.WebApp;
    const ownInitData = tg ? tg.initData : '';
    if (ownInitData) return Promise.resolve(ownInitData);
    const isInIframe = window.self !== window.top;
    if (!isInIframe) return Promise.resolve('');

    return Promise.race([
      forwardedInitDataPromise,
      new Promise((resolve) => setTimeout(() => resolve(FORWARDED_INIT_DATA || ''), 1500)),
    ]);
  }
  async function loginWithTelegram() {
    const initData = await getInitData();
    if (!initData) throw new Error('not_in_telegram');
    const data = await apiRequest('/api/auth/telegram', { method: 'POST', body: { initData } });
    AUTH_TOKEN = data.token; CURRENT_USER = data.user;
    sessionStorage.setItem('authToken', AUTH_TOKEN);
    return data;
  }
  async function restoreSession() {
    if (!AUTH_TOKEN) return null;
    try {
      const data = await apiRequest('/api/auth/me');
      CURRENT_USER = data.user;
      return data.user;
    } catch (e) {

      if (!e || !e.status || e.status === 401 || e.status === 403) {
        AUTH_TOKEN = null; sessionStorage.removeItem('authToken');
      }
      return null;
    }
  }
  async function ensureAuth() {
    let user = await restoreSession();
    if (!user) { await loginWithTelegram(); user = await restoreSession(); }
    return user;
  }

  let currentTab = 'pending';
  let openCaseNumber = null;
  let applicationsCache = [];

  let loadApplicationsSeq = 0;
  async function loadApplications(){
    const seq = ++loadApplicationsSeq;
    try{
      const { applications } = await apiRequest('/api/admin/applications');
      if(seq !== loadApplicationsSeq) return applicationsCache;
      applicationsCache = applications;
      return applications;
    }catch(e){
      console.error('loadApplications failed', e);
      return applicationsCache;
    }
  }

  const CRYPTO_SYMBOLS = ['BTC', 'ETH', 'USDT', 'USDC', 'XRP', 'SOL', 'BNB', 'DOGE', 'ADA', 'TON'];
  function timeAgo(isoOrTs){
    const ts = typeof isoOrTs === 'string' ? new Date(isoOrTs).getTime() : isoOrTs;
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if(min < 1) return 'только что';
    if(min < 60) return `${min} мин назад`;
    const hr = Math.floor(min / 60);
    if(hr < 24) return `${hr} ч назад`;
    const d = Math.floor(hr / 24);
    return `${d} дн назад`;
  }

  const FIELD_LABELS = [
    ['lastName','Фамилия'], ['firstName','Имя'], ['middleName','Второе имя'],
    ['gender','Пол'], ['birthDate','Дата рождения'], ['birthPlace','Место рождения'],
    ['citizenship','Гражданство'], ['psyche','Психика'], ['health','Проблемы со здоровьем'],
    ['painTolerance','Болевой порог'], ['height','Рост'], ['weight','Вес'], ['robloxNick','Ник в Roblox']
  ];

  let MY_ROLE = 'user';
  let MY_PERMS = { canManageMoney:false, canDeleteCharacter:false, canBan:false, canManageRoles:false, canManagePresident:false, assignableRoles:[] };

  const ROLE_LABELS = { tech_admin:'Технический владелец', owner:'Владелец', supervisor:'Следящий', curator:'Куратор', economy:'СЗЭ', admin:'Администратор', reviewer:'Проверяющий анкеты', user:'Игрок' };

  async function loadMyPermissions(){
    try{
      const data = await apiRequest('/api/admin/me');
      MY_ROLE = data.role;
      MY_PERMS = data.permissions;
    }catch(e){
      console.error('loadMyPermissions failed', e);
    }
    document.getElementById('myRoleLabel').textContent = ROLE_LABELS[MY_ROLE] || MY_ROLE;

    // Тех. работы — тот же уровень доступа, что и управление ролями
    // (tech_admin/owner), см. roles.js/canManageRoles на бэкенде.
    const maintBtn = document.getElementById('menuMaintenanceBtn');
    if(maintBtn) maintBtn.style.display = MY_PERMS.canManageRoles ? '' : 'none';
    const ranks = { players:2, factions:2, crimeFactions:2, instagram:2, darknet:2,
      dnforum:2, promo:3, items:3, log:4, mail:5, chats:5 };
    document.querySelectorAll('.side-menu-item[data-view]').forEach(item => {
      const minimum = ranks[item.dataset.view];
      if (minimum) item.hidden = (MY_PERMS.rank || 0) < minimum;
    });
    document.querySelectorAll('[data-admin-min]').forEach(item => {
      item.hidden = (MY_PERMS.rank || 0) < Number(item.dataset.adminMin);
    });
  }

  let currentView = 'applications';
  const VIEW_TITLES = { review:'Заявки USA.gov', stats:'Моя статистика', applications:'Анкеты', players:'Игроки', factions:'Фракции', crimeFactions:'Криминальные фракции', business:'Бизнесы', licenses:'Лицензии', instagram:'Instagram', darknet:'Даркнет', log:'Журнал', maintenance:'Тех. работы' };

  function switchView(view){
    currentView = view;
    document.querySelectorAll('.view').forEach(v => v.style.display = 'none');
    document.getElementById('view-' + view).style.display = 'block';
    const extra = window.AdminViews && window.AdminViews[view];
    document.getElementById('navViewTitle').textContent = VIEW_TITLES[view] || (extra && extra.title) || 'Админ';
    document.querySelectorAll('.side-menu-item').forEach(item => {
      item.classList.toggle('active', item.dataset.view === view);
    });
    if(view === 'applications') render();
    else if(view === 'players') renderPlayersList();
    else if(view === 'factions') renderFactionsView();
    else if(view === 'crimeFactions') renderCrimeFactionsView();
    else if(view === 'business') renderBusinessView();
    else if(view === 'licenses') renderLicensesView();
    else if(view === 'instagram') renderInstaPosts();
    else if(view === 'darknet') renderDarknetListings();
    else if(view === 'log') renderLog();
    else if(view === 'maintenance') loadMaintenanceView();
    else if(view === 'review' || view === 'stats') {
      const frame = document.querySelector('#view-' + view + ' iframe');
      frame.src = 'rp-app.html?' + new URLSearchParams({view, embedded:'1'});
    }
    else if(extra && extra.render) extra.render();
  }
  // Доп. разделы админки (admin-extra.js: промокоды, почта, переписки, форум)
  window.__adminSwitchView = switchView;
  window.__adminApi = apiRequest;
  window.__adminPerms = () => MY_PERMS;

  // ── Тех. работы ────────────────────────────────────────────────
  // Доступно только тех. админу и владельцам (тот же набор ролей, что и
  // управление ролями — canManageRoles), как и на бэкенде в roles.js.
  async function loadMaintenanceView(){
    const statusEl = document.getElementById('maintStatusValue');
    const metaEl = document.getElementById('maintStatusMeta');
    const toggleEl = document.getElementById('maintToggleInput');
    const msgInput = document.getElementById('maintMsgInput');
    statusEl.textContent = 'Загрузка…';
    statusEl.className = 'maint-status-value';
    try{
      const data = await apiRequest('/api/admin/maintenance');
      const m = data.maintenance;
      applyMaintenanceStatusUI(m);
      toggleEl.checked = !!m.enabled;
      msgInput.value = m.message || '';
    }catch(e){
      statusEl.textContent = 'Ошибка загрузки';
      console.error('loadMaintenanceView failed', e);
    }
  }

  function applyMaintenanceStatusUI(m){
    const statusEl = document.getElementById('maintStatusValue');
    const metaEl = document.getElementById('maintStatusMeta');
    if(m.enabled){
      statusEl.textContent = 'Включены';
      statusEl.className = 'maint-status-value on';
    } else {
      statusEl.textContent = 'Выключены';
      statusEl.className = 'maint-status-value off';
    }
    if(m.updatedAt){
      metaEl.style.display = '';
      metaEl.textContent = `Изменено: ${timeAgo(m.updatedAt)}`;
    } else {
      metaEl.style.display = 'none';
    }
  }

  const maintToggleInputEl = document.getElementById('maintToggleInput');
  if(maintToggleInputEl){
    maintToggleInputEl.addEventListener('change', async () => {
      const enabled = maintToggleInputEl.checked;
      const message = document.getElementById('maintMsgInput').value.trim();
      try{
        const data = await apiRequest('/api/admin/maintenance', {
          method: 'POST',
          body: { enabled, message: message || undefined }
        });
        applyMaintenanceStatusUI(data.maintenance);
      }catch(e){
        maintToggleInputEl.checked = !enabled; // откатываем переключатель при ошибке
        console.error('toggle maintenance failed', e);
        alert('Не удалось изменить статус тех. работ');
      }
    });
  }

  const maintSaveBtnEl = document.getElementById('maintSaveBtn');
  if(maintSaveBtnEl){
    maintSaveBtnEl.addEventListener('click', async () => {
      maintSaveBtnEl.disabled = true;
      const enabled = document.getElementById('maintToggleInput').checked;
      const message = document.getElementById('maintMsgInput').value.trim();
      try{
        const data = await apiRequest('/api/admin/maintenance', {
          method: 'POST',
          body: { enabled, message: message || undefined }
        });
        applyMaintenanceStatusUI(data.maintenance);
      }catch(e){
        console.error('save maintenance message failed', e);
        alert('Не удалось сохранить');
      }finally{
        maintSaveBtnEl.disabled = false;
      }
    });
  }


  let confirmResolver = null;
  function askConfirm(title, desc){
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmDesc').textContent = desc;
    document.getElementById('confirmOverlay').classList.add('open');
    return new Promise(resolve => { confirmResolver = resolve; });
  }
  document.getElementById('confirmOkBtn').addEventListener('click', () => {
    document.getElementById('confirmOverlay').classList.remove('open');
    if(confirmResolver) confirmResolver(true);
    confirmResolver = null;
  });
  document.getElementById('confirmCancelBtn').addEventListener('click', () => {
    document.getElementById('confirmOverlay').classList.remove('open');
    if(confirmResolver) confirmResolver(false);
    confirmResolver = null;
  });

  let reasonResolver = null;
  function askReason(title, desc){
    document.getElementById('reasonTitle').textContent = title;
    document.getElementById('reasonDesc').textContent = desc;
    const input = document.getElementById('reasonInput');
    input.value = '';
    document.getElementById('reasonError').style.display = 'none';
    document.getElementById('reasonOverlay').classList.add('open');
    setTimeout(() => input.focus(), 50);
    return new Promise(resolve => { reasonResolver = resolve; });
  }
  document.getElementById('reasonOkBtn').addEventListener('click', () => {
    const val = document.getElementById('reasonInput').value.trim();
    if(!val){
      document.getElementById('reasonError').style.display = 'block';
      return;
    }
    document.getElementById('reasonOverlay').classList.remove('open');
    if(reasonResolver) reasonResolver(val);
    reasonResolver = null;
  });
  document.getElementById('reasonCancelBtn').addEventListener('click', () => {
    document.getElementById('reasonOverlay').classList.remove('open');
    if(reasonResolver) reasonResolver(null);
    reasonResolver = null;
  });

  let playersCache = [];
  let playerSearchDebounce = null;
  let openPlayerId = null;

  function playerInitials(p){
    const n = (p.display_name || p.tg_username || '').trim();
    return n ? n.slice(0,2).toUpperCase() : 'US';
  }

  async function loadPlayers(q){
    try{
      const query = q ? ('?q=' + encodeURIComponent(q)) : '';
      const { users } = await apiRequest('/api/admin/users' + query);
      playersCache = users;
      return users;
    }catch(e){
      console.error('loadPlayers failed', e);
      return playersCache;
    }
  }

  function buildPlayerCardHtml(p){
    const roleTag = p.role && p.role !== 'user' ? `<span class="role-badge ${p.role}">${escapeHtml(ROLE_LABELS[p.role]||p.role)}</span>` : '';
    const bannedTag = p.is_banned ? `<span class="banned-tag">БАН</span>` : '';
    const flagTag = p.flagged ? `<span class="banned-tag" style="color:var(--amber); background:rgba(255,180,60,0.12); border-color:rgba(255,180,60,0.3);">КОНТРОЛЬ</span>` : '';
    const presidentTag = p.is_president ? `<span class="banned-tag" style="color:#E8B93B; background:rgba(232,185,59,0.12); border-color:rgba(232,185,59,0.3);">ПРЕЗИДЕНТ</span>` : '';
    return `<div class="player-card-top">
      <div class="player-avatar">${p.character_photo ? `<img src="${escapeHtml(photoSrc(p.character_photo))}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" onerror="this.parentElement.textContent=${jsAttrStr(playerInitials(p))};">` : escapeHtml(playerInitials(p))}</div>
      <div class="player-info">
        <div class="player-name"><span class="name-text">${escapeHtml(p.display_name || 'Без имени')}</span>${bannedTag}${flagTag}${presidentTag}</div>
        <div class="player-meta">@${escapeHtml(p.tg_username || '—')} · ID ${escapeHtml(String(p.tg_id))} · ${p.character_count||0} перс.${p.roblox_nicks ? ' · Roblox: ' + escapeHtml(p.roblox_nicks) : ''}</div>
      </div>
      <div class="player-card-side">
        ${roleTag}
        <div class="player-balance">$${Number(p.usd_balance||0).toFixed(2)}</div>
      </div>
    </div>`;
  }

  async function renderPlayersList(q){
    const listEl = document.getElementById('playersList');
    const users = await loadPlayers(q);
    if(users.length === 0){
      listEl.innerHTML = `<div class="empty-state">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.6"/><path d="M21 21l-4.3-4.3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <b>Никого не найдено</b>
        <span>Попробуйте другой запрос.</span>
      </div>`;
      return;
    }
    listEl.innerHTML = users.map(p => `<div class="player-card" data-uid="${p.id}">${buildPlayerCardHtml(p)}</div>`).join('');
    listEl.querySelectorAll('.player-card').forEach(card => {
      card.addEventListener('click', () => openPlayerSheet(parseInt(card.dataset.uid,10)));
    });
  }

  document.getElementById('playerSearchInput').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(playerSearchDebounce);
    playerSearchDebounce = setTimeout(() => renderPlayersList(val), 300);
  });

  function roleRank(role){ return { user:0, reviewer:1, admin:2, economy:3, curator:4, supervisor:5, owner:6, tech_admin:7 }[role] ?? 0; }

  async function openPlayerSheet(userId){

    const p = playersCache.find(x => String(x.id) === String(userId));
    if(!p) return;
    openPlayerId = p.id;

    document.getElementById('playerSheetAvatar').innerHTML = p.character_photo
      ? `<img src="${escapeHtml(photoSrc(p.character_photo))}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" onerror="this.parentElement.textContent=${jsAttrStr(playerInitials(p))};">`
      : escapeHtml(playerInitials(p));
    document.getElementById('playerSheetName').textContent = p.display_name || 'Без имени';
    document.getElementById('playerSheetMeta').textContent = `@${p.tg_username || '—'} · ID ${p.tg_id}`;
    document.getElementById('playerSheetBalance').textContent = '$' + Number(p.usd_balance||0).toFixed(2);
    document.getElementById('playerSheetRole').textContent = ROLE_LABELS[p.role] || 'Игрок';
    document.getElementById('playerSheetBanStatus').textContent = p.is_banned ? ('Забанен' + (p.ban_reason ? ` (${p.ban_reason})` : '')) : 'Активен';
    document.getElementById('playerSheetBanStatus').style.color = p.is_banned ? 'var(--red)' : '';
    const presRow = document.getElementById('playerSheetPresidentRow');
    presRow.style.display = p.is_president ? 'flex' : 'none';

    const moneyZone = document.getElementById('playerMoneyZone');
    const MONEY_PRESETS = [100, 500, 1000, -100, -500];
    if(MY_PERMS.canManageMoney){
      moneyZone.innerHTML = `
        <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Изменить баланс</div>
        <div class="money-presets">
          ${MONEY_PRESETS.map(v => `<button class="money-preset-btn ${v<0?'neg':''}" data-preset="${v}">${v>0?'+':''}${v}</button>`).join('')}
        </div>
        <select id="moneyCharSelect" class="log-filter-select" style="width:100%;margin-top:10px;"><option value="">Загрузка персонажей…</option></select>
        <div class="inline-form">
          <input type="number" id="moneyAmountInput" placeholder="Сумма, например 100 или -50" inputmode="decimal">
          <button id="moneyApplyBtn">Применить</button>
        </div>`;
      const amountInput = document.getElementById('moneyAmountInput');
      // Деньги идут в кошелёк выбранного персонажа (у каждого свой телефон)
      const charSel = document.getElementById('moneyCharSelect');
      apiRequest(`/api/admin/users/${userId}/characters`).then(d => {
        const list = (d.characters || []).filter(c => c.personaUserId);
        charSel.innerHTML = list.length
          ? list.map(c => `<option value="${c.personaUserId}">${escapeHtml(c.fullName)} · $${Number(c.balance||0).toFixed(2)}${(c.businesses||[]).length ? ' · бизнесов: ' + c.businesses.length : ''}</option>`).join('')
          : '<option value="">Нет одобренных персонажей — кошелёк аккаунта</option>';
      }).catch(() => { charSel.innerHTML = '<option value="">Кошелёк аккаунта</option>'; });
      moneyZone.querySelectorAll('[data-preset]').forEach(btn => {

        btn.addEventListener('click', () => { amountInput.value = btn.dataset.preset; amountInput.focus(); });
      });
      document.getElementById('moneyApplyBtn').addEventListener('click', async () => {
        const input = document.getElementById('moneyAmountInput');
        const btn = document.getElementById('moneyApplyBtn');
        const amount = Number(input.value);
        if(!amount){ showToast('Введите сумму'); return; }

        if(btn.disabled) return;
        btn.disabled = true;
        try{
          const pick = document.getElementById('moneyCharSelect');
          const personaUserId = pick && pick.value ? parseInt(pick.value, 10) : undefined;
          const res = await apiRequest(`/api/admin/users/${userId}/adjust-balance`, { method:'POST', body:{ amount, personaUserId } });
          if (pick && pick.selectedOptions[0]) pick.selectedOptions[0].textContent = pick.selectedOptions[0].textContent.replace(/\$[\d.,]+/, '$' + Number(res.newBalance).toFixed(2));
          showToast(amount > 0 ? `Начислено $${amount}` : `Списано $${Math.abs(amount)}`);
          p.usd_balance = res.newBalance;
          document.getElementById('playerSheetBalance').textContent = '$' + Number(res.newBalance).toFixed(2);
          input.value = '';
        }catch(e){ console.error(e); showToast('Не удалось изменить баланс'); }
        finally{ btn.disabled = false; }
      });
    } else { moneyZone.innerHTML = ''; }

    const cryptoZone = document.getElementById('playerCryptoZone');
    if(MY_PERMS.canManageMoney){
      const holdings = p.crypto_holdings || [];
      const holdingsLine = holdings.length
        ? holdings.map(h => `${Number(h.amount)} ${h.symbol}`).join(' · ')
        : 'Крипты нет';
      cryptoZone.innerHTML = `
        <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Изменить крипто-баланс</div>
        <div style="font-size:12.5px; color:var(--text-dim); margin-top:6px;">${escapeHtml(holdingsLine)}</div>
        <div class="inline-form">
          <select id="cryptoSymbolSelect" class="log-filter-select" style="flex:0 0 110px;">
            ${CRYPTO_SYMBOLS.map(s => `<option value="${s}">${s}</option>`).join('')}
          </select>
          <input type="number" id="cryptoAmountInput" placeholder="Сумма, например 0.5 или -0.2" inputmode="decimal">
        </div>
        <div class="inline-form">
          <button id="cryptoApplyBtn" style="flex:1;">Применить</button>
          <button id="cryptoZeroBtn" class="money-preset-btn neg" style="flex:0 0 auto; padding:0 16px;">Обнулить</button>
        </div>`;
      const applyCrypto = async (amountOverride) => {
        const symbol = document.getElementById('cryptoSymbolSelect').value;
        const input = document.getElementById('cryptoAmountInput');
        const applyBtn = document.getElementById('cryptoApplyBtn');
        const zeroBtn = document.getElementById('cryptoZeroBtn');
        let amount = amountOverride !== undefined ? amountOverride : Number(input.value);
        if(amountOverride === undefined && !amount){ showToast('Введите сумму'); return; }
        if(applyBtn.disabled || zeroBtn.disabled) return;
        applyBtn.disabled = true; zeroBtn.disabled = true;
        try{
          const res = await apiRequest(`/api/admin/users/${userId}/adjust-crypto`, { method:'POST', body:{ symbol, amount } });
          showToast(amount > 0 ? `Начислено ${amount} ${symbol}` : `Списано ${Math.abs(amount)} ${symbol}`);
          const idx = holdings.findIndex(h => h.symbol === symbol);
          if(res.newAmount > 0){
            if(idx >= 0) holdings[idx].amount = res.newAmount; else holdings.push({ symbol, amount: res.newAmount });
          } else if(idx >= 0){
            holdings.splice(idx, 1);
          }
          p.crypto_holdings = holdings;
          openPlayerSheet(userId);
        }catch(e){ console.error(e); showToast('Не удалось изменить крипто-баланс'); }
        finally{ applyBtn.disabled = false; zeroBtn.disabled = false; }
      };
      document.getElementById('cryptoApplyBtn').addEventListener('click', () => applyCrypto());
      document.getElementById('cryptoZeroBtn').addEventListener('click', () => {
        const symbol = document.getElementById('cryptoSymbolSelect').value;
        const h = holdings.find(x => x.symbol === symbol);
        const current = h ? Number(h.amount) : 0;
        if(!current){ showToast('У игрока и так 0 ' + symbol); return; }
        applyCrypto(-current);
      });
    } else { cryptoZone.innerHTML = ''; }

    const banZone = document.getElementById('playerBanZone');
    if(MY_PERMS.canBan && roleRank(p.role) < roleRank(MY_ROLE)){
      if(p.is_banned){
        banZone.innerHTML = `<div class="action-grid" style="grid-template-columns:1fr;">
          <button class="action-tile positive" id="unbanBtn">
            <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            Разбанить игрока
          </button>
        </div>`;
        document.getElementById('unbanBtn').addEventListener('click', async () => {
          try{
            await apiRequest(`/api/admin/users/${userId}/unban`, { method:'POST' });
            p.is_banned = false; p.ban_reason = null;
            document.getElementById('playerSheetBanStatus').textContent = 'Активен';
            showToast('Игрок разбанен');
            renderPlayersList(document.getElementById('playerSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось разбанить'); }
        });
      } else {
        banZone.innerHTML = `
          <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Забанить игрока</div>
          <div class="inline-form">
            <input type="text" id="banReasonInput" placeholder="Причина (необязательно)">
            <button id="banApplyBtn" style="background:var(--red); color:#fff;">Забанить</button>
          </div>`;
        document.getElementById('banApplyBtn').addEventListener('click', async () => {
          const reason = document.getElementById('banReasonInput').value.trim();
          const ok = await askConfirm('Забанить игрока?', 'Игрок не сможет пользоваться сайтом до разбана.');
          if(!ok) return;
          const btn = document.getElementById('banApplyBtn');
          if(btn.disabled) return;
          btn.disabled = true;
          try{
            await apiRequest(`/api/admin/users/${userId}/ban`, { method:'POST', body:{ reason: reason || undefined } });
            p.is_banned = true; p.ban_reason = reason || null;
            showToast('Игрок забанен');
            openPlayerSheet(userId);
            renderPlayersList(document.getElementById('playerSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось забанить'); btn.disabled = false; }
        });
      }
    } else { banZone.innerHTML = ''; }

    const flagZone = document.getElementById('playerFlagZone');
    if(p.flagged){
      flagZone.innerHTML = `
        <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">На контроле${p.flag_note ? ': ' + escapeHtml(p.flag_note) : ''}</div>
        <div class="action-grid" style="grid-template-columns:1fr; margin-top:10px;">
          <button class="action-tile" id="unflagBtn">Снять с контроля</button>
        </div>`;
      document.getElementById('unflagBtn').addEventListener('click', async () => {
        try{
          await apiRequest(`/api/admin/users/${userId}/flag`, { method:'POST', body:{ flagged:false } });
          p.flagged = false; p.flag_note = null;
          showToast('Снято с контроля');
          openPlayerSheet(userId);
          renderPlayersList(document.getElementById('playerSearchInput').value);
        }catch(e){ console.error(e); showToast('Не удалось снять с контроля'); }
      });
    } else {
      flagZone.innerHTML = `
        <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Поставить на контроль</div>
        <div class="inline-form">
          <input type="text" id="flagNoteInput" placeholder="Заметка (необязательно)">
          <button id="flagApplyBtn">Отметить</button>
        </div>`;
      document.getElementById('flagApplyBtn').addEventListener('click', async () => {
        const note = document.getElementById('flagNoteInput').value.trim();
        const btn = document.getElementById('flagApplyBtn');
        if(btn.disabled) return;
        btn.disabled = true;
        try{
          await apiRequest(`/api/admin/users/${userId}/flag`, { method:'POST', body:{ flagged:true, note: note || undefined } });
          p.flagged = true; p.flag_note = note || null;
          showToast('Поставлен на контроль');
          openPlayerSheet(userId);
          renderPlayersList(document.getElementById('playerSearchInput').value);
        }catch(e){ console.error(e); showToast('Не удалось поставить на контроль'); }
        finally{ btn.disabled = false; }
      });
    }

    const roleZone = document.getElementById('playerRoleZone');
    if(MY_PERMS.canManageRoles && roleRank(p.role) < roleRank(MY_ROLE) && userId !== CURRENT_USER?.id){
      let rows = '';
      MY_PERMS.assignableRoles.forEach(r => {
        if(p.role === r) return;
        rows += `<div class="role-option-row">
          <span>Выдать роль «${escapeHtml(ROLE_LABELS[r])}»</span>
          <button class="role-option-btn" data-grant-role="${r}">Выдать</button>
        </div>`;
      });
      if(p.role !== 'user' && MY_PERMS.assignableRoles.includes(p.role)){
        rows += `<div class="role-option-row">
          <span>Снять роль «${escapeHtml(ROLE_LABELS[p.role])}»</span>
          <button class="role-option-btn danger" data-grant-role="user">Забрать</button>
        </div>`;
      }
      roleZone.innerHTML = rows ? `<div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Управление ролью</div>${rows}` : '';
      roleZone.querySelectorAll('[data-grant-role]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const newRole = btn.dataset.grantRole;
          const ok = await askConfirm(
            newRole === 'user' ? 'Забрать роль?' : `Выдать роль «${ROLE_LABELS[newRole]}»?`,
            newRole === 'user' ? 'Пользователь потеряет права администрации.' : 'Пользователь получит новые права в админке.'
          );
          if(!ok) return;
          try{
            const res = await apiRequest(`/api/admin/users/${userId}/role`, { method:'POST', body:{ role:newRole } });
            p.role = res.user.role;
            showToast('Роль обновлена');
            openPlayerSheet(userId);
            renderPlayersList(document.getElementById('playerSearchInput').value);
          }catch(e){
            console.error(e);
            showToast(e?.data?.error === 'insufficient_role' ? 'Недостаточно прав' : 'Не удалось изменить роль');
          }
        });
      });
    } else { roleZone.innerHTML = ''; }

    const presidentZone = document.getElementById('playerPresidentZone');
    if(MY_PERMS.canManagePresident){
      if(p.is_president){
        presidentZone.innerHTML = `
          <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Казна страны</div>
          <div class="action-grid" style="grid-template-columns:1fr; margin-top:10px;">
            <button class="action-tile" id="revokePresidentBtn">Забрать роль президента</button>
          </div>`;
        document.getElementById('revokePresidentBtn').addEventListener('click', async () => {
          const ok = await askConfirm('Забрать роль президента?', 'Игрок больше не сможет снимать средства из казны страны.');
          if(!ok) return;
          try{
            await apiRequest(`/api/admin/users/${userId}/president`, { method:'POST', body:{ isPresident:false } });
            p.is_president = false;
            showToast('Роль президента снята');
            openPlayerSheet(userId);
            renderPlayersList(document.getElementById('playerSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось снять роль президента'); }
        });
      } else {
        presidentZone.innerHTML = `
          <div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Казна страны</div>
          <div class="action-grid" style="grid-template-columns:1fr; margin-top:10px;">
            <button class="action-tile" id="grantPresidentBtn">Выдать роль президента</button>
          </div>
          <div class="hero-desc" style="margin-top:8px; font-size:12px;">Президент — единственная должность, дающая право снимать деньги из общей казны страны. Выдача новому игроку автоматически забирает роль у предыдущего президента.</div>`;
        document.getElementById('grantPresidentBtn').addEventListener('click', async () => {
          const ok = await askConfirm('Выдать роль президента?', 'Игрок сможет снимать средства из казны страны. Если президент уже назначен, он потеряет эту роль.');
          if(!ok) return;
          try{
            const res = await apiRequest(`/api/admin/users/${userId}/president`, { method:'POST', body:{ isPresident:true } });
            p.is_president = true;
            if(res.previousPresident){
              const prev = playersCache.find(x => String(x.id) === String(res.previousPresident.id));
              if(prev) prev.is_president = false;
            }
            showToast('Роль президента выдана');
            openPlayerSheet(userId);
            renderPlayersList(document.getElementById('playerSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось выдать роль президента'); }
        });
      }
    } else { presidentZone.innerHTML = ''; }

    const charZone = document.getElementById('playerCharactersZone');
    charZone.innerHTML = `<div class="hero-desc" style="margin-top:18px; margin-bottom:0;">Персонажи (${p.character_count||0}/3)</div><div id="playerCharList"></div>`;
    try{
      const { characters } = await apiRequest(`/api/admin/users/${userId}/characters`);
      const charListEl = document.getElementById('playerCharList');
      if(!characters || characters.length === 0){
        charListEl.innerHTML = `<div class="hero-desc" style="margin-top:8px;">Персонажей нет.</div>`;
      } else {
        charListEl.innerHTML = characters.map(c => `
          <div class="char-mini-row" data-case="${escapeHtml(c.case_number)}" role="button" tabindex="0" style="cursor:pointer;">
            <div class="app-card-info">
              <div class="app-card-name">${escapeHtml(c.full_name)}</div>
              <div class="app-card-meta">Слот ${c.slot} · ${c.status === 'approved' ? 'Одобрен' : c.status === 'rejected' ? 'Отклонён' : 'На рассмотрении'}</div>
            </div>
            ${MY_PERMS.canDeleteCharacter ? `<button class="char-mini-del" data-del-case="${escapeHtml(c.case_number)}" aria-label="Удалить">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>` : ''}
          </div>`).join('');

        charListEl.querySelectorAll('.char-mini-row').forEach(row => {
          row.addEventListener('click', () => openSheet(row.dataset.case));
          row.addEventListener('keydown', (e) => {
            if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); openSheet(row.dataset.case); }
          });
        });
        charListEl.querySelectorAll('[data-del-case]').forEach(btn => {
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const caseNumber = btn.dataset.delCase;
            const ok = await askConfirm('Удалить персонажа?', 'Слот освободится, персонажа будет не восстановить.');
            if(!ok) return;
            try{
              await apiRequest('/api/admin/applications/' + encodeURIComponent(caseNumber), { method:'DELETE' });
              showToast('Персонаж удалён');
              openPlayerSheet(userId);
              renderPlayersList(document.getElementById('playerSearchInput').value);
            }catch(e){ console.error(e); showToast('Не удалось удалить персонажа'); }
          });
        });
      }
    }catch(e){ console.error('load player characters failed', e); }

    document.getElementById('playerSheetOverlay').classList.add('open');
    document.getElementById('playerSheet').classList.add('open');
  }
  function closePlayerSheet(){
    document.getElementById('playerSheetOverlay').classList.remove('open');
    document.getElementById('playerSheet').classList.remove('open');
    openPlayerId = null;
  }
  document.getElementById('playerSheetOverlay').addEventListener('click', closePlayerSheet);
  document.getElementById('playerSheetCloseBtn').addEventListener('click', closePlayerSheet);
  document.getElementById('playerSheetHandle').addEventListener('click', closePlayerSheet);

  document.getElementById('myStatsBtn').addEventListener('click', openMyStatsSheet);

  async function openMyStatsSheet(){
    if(!CURRENT_USER?.id) return;
    const contentEl = document.getElementById('myStatsContent');
    contentEl.innerHTML = `<div class="hero-desc" style="margin-top:16px;">Загрузка…</div>`;
    document.getElementById('myStatsOverlay').classList.add('open');
    document.getElementById('myStatsSheet').classList.add('open');
    try{
      const { stats: s } = await apiRequest(`/api/admin/stats/${CURRENT_USER.id}`);
      const totalCharacters = s.characters_approved + s.characters_rejected;
      const totalFactions = s.factions_approved + s.factions_rejected;
      contentEl.innerHTML = `
        <div class="audit-stats-row" style="margin-top:6px;">
          <div class="audit-stat"><b>${s.total_actions}</b><span>всего действий</span></div>
        </div>
        ${auditSection(`Анкеты персонажей (просмотрено: ${totalCharacters})`, `
          <div class="audit-row"><span>Одобрено</span><span class="audit-row-time" style="color:var(--green);">${s.characters_approved}</span></div>
          <div class="audit-row"><span>Отклонено</span><span class="audit-row-time" style="color:var(--red);">${s.characters_rejected}</span></div>
          <div class="audit-row"><span>Удалено персонажей</span><span class="audit-row-time">${s.characters_deleted}</span></div>
        `)}
        ${auditSection(`Заявки на фракции (просмотрено: ${totalFactions})`, `
          <div class="audit-row"><span>Одобрено</span><span class="audit-row-time" style="color:var(--green);">${s.factions_approved}</span></div>
          <div class="audit-row"><span>Отклонено</span><span class="audit-row-time" style="color:var(--red);">${s.factions_rejected}</span></div>
          <div class="audit-row"><span>Расформировано</span><span class="audit-row-time">${s.factions_deleted}</span></div>
        `)}
        ${auditSection('Прочее', `
          <div class="audit-row"><span>Банов</span><span class="audit-row-time">${s.bans}</span></div>
          <div class="audit-row"><span>Разбанов</span><span class="audit-row-time">${s.unbans}</span></div>
          <div class="audit-row"><span>Начислений</span><span class="audit-row-time">${s.balance_adds}</span></div>
          <div class="audit-row"><span>Списаний</span><span class="audit-row-time">${s.balance_removes}</span></div>
        `)}
        <div class="hero-desc" style="margin-top:4px;">Ту же статистику можно получить в личке бота командой /me.</div>`;
    }catch(e){
      console.error('my stats load failed', e);
      contentEl.innerHTML = `<div class="empty-state"><b>Не удалось загрузить</b><span>Попробуйте ещё раз.</span></div>`;
    }
  }
  function closeMyStatsSheet(){
    document.getElementById('myStatsOverlay').classList.remove('open');
    document.getElementById('myStatsSheet').classList.remove('open');
  }
  document.getElementById('myStatsOverlay').addEventListener('click', closeMyStatsSheet);
  document.getElementById('myStatsCloseBtn').addEventListener('click', closeMyStatsSheet);
  document.getElementById('myStatsHandle').addEventListener('click', closeMyStatsSheet);

  document.getElementById('openAuditBtn').addEventListener('click', () => openAuditSheet(openPlayerId));

  const AUDIT_TX_KIND_LABELS = {
    transfer_out:'Перевёл', transfer_in:'Получил', crypto_receive:'Крипто-приём',
    swap:'Обмен', admin_adjust:'Корректировка админом',
  };

  async function openAuditSheet(userId){
    if(!userId) return;
    const contentEl = document.getElementById('auditContent');
    contentEl.innerHTML = `<div class="hero-desc" style="margin-top:16px;">Загрузка…</div>`;
    document.getElementById('auditSheetOverlay').classList.add('open');
    document.getElementById('auditSheet').classList.add('open');
    try{
      const data = await apiRequest(`/api/admin/users/${userId}/audit`);
      contentEl.innerHTML = renderAuditContent(data);
    }catch(e){
      console.error('audit load failed', e);
      contentEl.innerHTML = `<div class="empty-state"><b>Не удалось загрузить</b><span>Попробуйте ещё раз.</span></div>`;
    }
  }
  function closeAuditSheet(){
    document.getElementById('auditSheetOverlay').classList.remove('open');
    document.getElementById('auditSheet').classList.remove('open');
  }
  document.getElementById('auditSheetOverlay').addEventListener('click', closeAuditSheet);
  document.getElementById('auditSheetCloseBtn').addEventListener('click', closeAuditSheet);
  document.getElementById('auditSheetHandle').addEventListener('click', closeAuditSheet);

  function auditSection(title, innerHtml){
    return `<div class="audit-section"><div class="audit-section-title">${escapeHtml(title)}</div>${innerHtml}</div>`;
  }

  function renderAuditContent(data){
    const u = data.user;
    let html = '';

    html += `<div class="audit-header">
      <div class="sheet-name">${escapeHtml(u.display_name || u.tg_first_name || 'Без имени')}</div>
      <div class="sheet-case">@${escapeHtml(u.tg_username || '—')} · ID ${escapeHtml(String(u.tg_id))} · с нами ${timeAgo(u.created_at)}</div>
      <div class="audit-header-tags">
        ${u.role !== 'user' ? `<span class="role-badge ${u.role}">${escapeHtml(ROLE_LABELS[u.role]||u.role)}</span>` : ''}
        ${u.is_banned ? `<span class="banned-tag">БАН${u.ban_reason ? ': ' + escapeHtml(u.ban_reason) : ''}</span>` : ''}
        ${u.flagged ? `<span class="banned-tag" style="color:var(--amber); background:rgba(255,180,60,0.12); border-color:rgba(255,180,60,0.3);">КОНТРОЛЬ${u.flag_note ? ': ' + escapeHtml(u.flag_note) : ''}</span>` : ''}
      </div>
      <div class="audit-balance">$${Number(u.usd_balance||0).toFixed(2)}</div>
    </div>`;

    const modStats = data.moderationStatsIfAdmin;
    if(modStats && Number(modStats.total) > 0){
      html += auditSection('Статистика модерации', `
        <div class="audit-stats-row">
          <div class="audit-stat"><b>${modStats.total}</b><span>всего действий</span></div>
          <div class="audit-stat" style="color:var(--green);"><b>${modStats.approved}</b><span>одобрил</span></div>
          <div class="audit-stat" style="color:var(--red);"><b>${modStats.rejected}</b><span>отклонил</span></div>
        </div>`);
    }

    const chars = data.characters || [];
    html += auditSection(`Персонажи (${chars.length}/3)`, chars.length === 0
      ? `<div class="audit-empty">Персонажей нет.</div>`
      : chars.map(c => `<div class="audit-row">
          <span>«${escapeHtml(c.full_name)}» · слот ${c.slot} · ${c.passport_number ? 'паспорт #' + c.passport_number : 'паспорт не выдан'}</span>
          <span class="app-status-chip ${c.status}" style="font-size:10px; padding:3px 8px;">${c.status === 'approved' ? 'Одобрен' : c.status === 'rejected' ? 'Отклонён' : 'Ожидает'}</span>
        </div>`).join(''));

    const txs = data.transactions || [];
    html += auditSection('Последние переводы', txs.length === 0
      ? `<div class="audit-empty">Переводов нет.</div>`
      : txs.map(t => `<div class="audit-row">
          <span>${escapeHtml(AUDIT_TX_KIND_LABELS[t.kind] || t.kind)} · ${Number(t.amount).toFixed(t.asset === 'USD' ? 2 : 6)} ${escapeHtml(t.asset)}${t.note ? ' · ' + escapeHtml(t.note) : ''}</span>
          <span class="audit-row-time">${timeAgo(t.created_at)}</span>
        </div>`).join(''));

    const posts = data.posts || [];
    html += auditSection('Посты Instagram', posts.length === 0
      ? `<div class="audit-empty">Постов нет.</div>`
      : posts.map(p => `<div class="audit-row">
          <span>${p.caption ? escapeHtml(String(p.caption).slice(0,60)) : '(без подписи)'} · лайков: ${p.likes_count||0}</span>
          <span class="audit-row-time">${timeAgo(p.created_at)}</span>
        </div>`).join(''));

    const actionsOnUser = data.actionsOnUser || [];
    html += auditSection('Действия администрации над игроком', actionsOnUser.length === 0
      ? `<div class="audit-empty">Пока ничего.</div>`
      : actionsOnUser.map(a => `<div class="audit-row">
          <span>${escapeHtml(LOG_ACTION_LABELS[a.action] || a.action)} — @${escapeHtml(a.actor_username || '—')}</span>
          <span class="audit-row-time">${timeAgo(a.created_at)}</span>
        </div>`).join(''));

    return html;
  }

  let currentFactionTab = 'pending';
  let adminFactionsCache = [];
  let loadFactionsSeq = 0;

  async function loadAdminFactions(){
    const seq = ++loadFactionsSeq;
    try{
      const { factions } = await apiRequest('/api/admin/factions');
      if(seq !== loadFactionsSeq) return adminFactionsCache;
      adminFactionsCache = factions;
      return factions;
    }catch(e){
      console.error('loadAdminFactions failed', e);
      return adminFactionsCache;
    }
  }

  function factionAvatarHtml(f){
    return f.avatar_url
      ? `<img src="${escapeHtml(photoSrc(f.avatar_url))}" alt="">`
      : escapeHtml((f.name || 'Ф').slice(0, 1).toUpperCase());
  }

  function buildFactionCardHtml(f){
    const statusLabel = f.status === 'pending' ? 'На рассмотрении' : f.status === 'approved' ? 'Активна' : 'Отклонена';
    const actions = f.status === 'pending' ? `
      <div class="app-card-actions">
        <button class="mini-btn approve" data-faction-action="approve" data-fid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Одобрить
        </button>
        <button class="mini-btn reject" data-faction-action="reject" data-fid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Отклонить
        </button>
      </div>` : `
      <div class="app-card-actions">
        <button class="mini-btn reject" data-faction-action="disband" data-fid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Расформировать
        </button>
      </div>`;
    return `<div class="faction-card-top">
        <div class="faction-avatar">${factionAvatarHtml(f)}</div>
        <div style="flex:1; min-width:0;">
          <div class="faction-name">${escapeHtml(f.name)}</div>
          <div class="faction-meta">Владелец: ${escapeHtml(f.owner_name || '—')}${f.owner_username ? ` (@${escapeHtml(f.owner_username)})` : ''} · ID ${f.owner_tg_id}</div>
          <div class="faction-meta">Участников: ${f.members_count || 0}${f.status === 'approved' ? ` · Казна: $${Number(f.balance||0).toFixed(2)}` : ''} · ${timeAgo(f.created_at)}</div>
        </div>
        <div class="app-status-chip ${f.status}">${statusLabel}</div>
      </div>
      ${f.description ? `<div class="faction-desc">${escapeHtml(f.description)}</div>` : ''}
      ${f.group_url ? `<div class="faction-meta" style="margin-top:10px;">Группа: <a class="faction-link" href="${escapeHtml(f.group_url)}" target="_blank" rel="noopener">${escapeHtml(f.group_url)}</a></div>` : ''}
      ${f.status !== 'pending' && (f.reviewed_by_username || f.reviewed_by_name) ? `<div class="app-card-reviewed" style="margin-top:8px;">${reviewerLine(f)}</div>` : ''}
      ${f.status === 'rejected' && f.reject_reason ? `<div class="app-card-reason">${escapeHtml(f.reject_reason)}</div>` : ''}
      ${actions}`;
  }

  async function renderFactionsView(){
    const list = await loadAdminFactions();
    const pending = list.filter(f => f.status === 'pending');
    const approved = list.filter(f => f.status === 'approved');
    const rejected = list.filter(f => f.status === 'rejected');

    document.getElementById('fStatPending').textContent = pending.length;
    document.getElementById('fStatApproved').textContent = approved.length;
    document.getElementById('fStatRejected').textContent = rejected.length;
    document.getElementById('fcPending').textContent = pending.length;
    document.getElementById('fcApproved').textContent = approved.length;
    document.getElementById('fcRejected').textContent = rejected.length;

    const badge = document.getElementById('factionPendingBadge');
    if(badge){
      badge.textContent = pending.length;
      badge.style.display = pending.length > 0 ? 'flex' : 'none';
    }

    const shown = { pending, approved, rejected }[currentFactionTab] || [];
    const listEl = document.getElementById('factionsList');
    if(shown.length === 0){
      if(listEl.dataset.emptyState !== '1'){
        listEl.innerHTML = `<div class="empty-state">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M3 21h18M5 21V8l7-5 7 5v13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <b>Пусто</b>
          <span>Здесь появятся фракции этой категории.</span>
        </div>`;
        listEl.dataset.emptyState = '1';
      }
      return;
    }
    listEl.dataset.emptyState = '0';
    const staleEmpty = listEl.querySelector('.empty-state');
    if(staleEmpty) staleEmpty.remove();

    renderFactionsDiff(listEl, shown);
  }

  function renderFactionsDiff(listEl, shown){
    const existing = new Map();
    listEl.querySelectorAll('.faction-card').forEach(card => existing.set(String(card.dataset.fid), card));
    const seen = new Set();
    let prevNode = null;

    shown.forEach(f => {
      const key = String(f.id);
      seen.add(key);
      const html = buildFactionCardHtml(f);
      let card = existing.get(key);
      if(!card){
        card = document.createElement('div');
        card.className = 'faction-card';
        card.dataset.fid = f.id;
        card.innerHTML = html;
        bindFactionCardActions(card);
      } else if(card.dataset.sig !== html){

        card.innerHTML = html;
        bindFactionCardActions(card);
      }
      card.dataset.sig = html;

      const afterNode = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if(afterNode !== card) listEl.insertBefore(card, afterNode);
      prevNode = card;
    });

    existing.forEach((card, fid) => {
      if(!seen.has(fid)) card.remove();
    });
  }

  function bindFactionCardActions(card){
    card.querySelectorAll('[data-faction-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const fid = parseInt(btn.dataset.fid, 10);
        const action = btn.dataset.factionAction;
        if(action === 'approve' || action === 'reject'){
          setFactionStatus(fid, action === 'approve' ? 'approved' : 'rejected');
        } else if(action === 'disband'){
          const f = adminFactionsCache.find(x => x.id === fid);
          const ok = await askConfirm(
            'Расформировать фракцию?',
            `«${f ? f.name : ''}» и весь её состав будут удалены безвозвратно. Казна фракции сгорит.`
          );
          if(!ok) return;
          try{
            await apiRequest('/api/admin/factions/' + fid, { method:'DELETE' });
            showToast('Фракция расформирована');
            renderFactionsView();
          }catch(e){
            console.error(e);
            showToast('Не удалось расформировать фракцию');
          }
        }
      });
    });
  }

  async function setFactionStatus(fid, status){
    let reason;
    if(status === 'rejected'){
      const f = adminFactionsCache.find(x => x.id === fid);
      reason = await askReason('Отказать фракции?', `«${f ? f.name : ''}» получит уведомление с указанной причиной.`);
      if(reason === null) return;
    }
    try{
      await apiRequest('/api/admin/factions/' + fid, { method:'PATCH', body:{ status, reason } });
      showToast(status === 'approved' ? 'Фракция одобрена' : 'Заявка отклонена');
      await renderFactionsView();
    }catch(e){
      console.error('setFactionStatus failed', e);
      const map = {
        reason_required: 'Укажите причину отказа',
        owner_in_another_faction: 'Владелец уже состоит в другой фракции — заявка возвращена на рассмотрение',
      };
      showToast(map[e?.data?.error] || 'Не удалось обновить статус');
      if(e?.data?.error === 'owner_in_another_faction'){
        await renderFactionsView();
      }
    }
  }

  async function refreshPendingFactionBadge(){
    try{
      const { factions } = await apiRequest('/api/admin/factions?status=pending');
      const badge = document.getElementById('factionPendingBadge');
      if(badge){
        badge.textContent = factions.length;
        badge.style.display = factions.length > 0 ? 'flex' : 'none';
      }
    }catch(e){  }
  }

  // ── Криминальные фракции (банды) — зеркало логики гос-фракций выше,
  // но отдельные DOM id/переменные/эндпоинты, чтобы не пересекаться. ──

  let currentCrimeFactionTab = 'pending';
  let adminCrimeFactionsCache = [];
  let loadCrimeFactionsSeq = 0;

  async function loadAdminCrimeFactions(){
    const seq = ++loadCrimeFactionsSeq;
    try{
      const { factions } = await apiRequest('/api/admin/crime-factions');
      if(seq !== loadCrimeFactionsSeq) return adminCrimeFactionsCache;
      adminCrimeFactionsCache = factions;
      return factions;
    }catch(e){
      console.error('loadAdminCrimeFactions failed', e);
      return adminCrimeFactionsCache;
    }
  }

  function buildCrimeFactionCardHtml(f){
    const statusLabel = f.status === 'pending' ? 'На рассмотрении' : f.status === 'approved' ? 'Активна' : 'Отклонена';
    const actions = f.status === 'pending' ? `
      <div class="app-card-actions">
        <button class="mini-btn approve" data-cfaction-action="approve" data-cfid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Одобрить
        </button>
        <button class="mini-btn reject" data-cfaction-action="reject" data-cfid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Отклонить
        </button>
      </div>` : `
      <div class="app-card-actions">
        <button class="mini-btn reject" data-cfaction-action="disband" data-cfid="${f.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Расформировать
        </button>
      </div>`;
    return `<div class="faction-card-top">
        <div class="faction-avatar">${factionAvatarHtml(f)}</div>
        <div style="flex:1; min-width:0;">
          <div class="faction-name">${escapeHtml(f.name)}</div>
          <div class="faction-meta">Владелец: ${escapeHtml(f.owner_name || '—')}${f.owner_username ? ` (@${escapeHtml(f.owner_username)})` : ''} · ID ${f.owner_tg_id}</div>
          <div class="faction-meta">Участников: ${f.members_count || 0}${f.status === 'approved' ? ` · Общак: $${Number(f.balance||0).toFixed(2)}` : ''} · ${timeAgo(f.created_at)}</div>
        </div>
        <div class="app-status-chip ${f.status}">${statusLabel}</div>
      </div>
      ${f.description ? `<div class="faction-desc">${escapeHtml(f.description)}</div>` : ''}
      ${f.group_url ? `<div class="faction-meta" style="margin-top:10px;">Группа: <a class="faction-link" href="${escapeHtml(f.group_url)}" target="_blank" rel="noopener">${escapeHtml(f.group_url)}</a></div>` : ''}
      ${f.status !== 'pending' && (f.reviewed_by_username || f.reviewed_by_name) ? `<div class="app-card-reviewed" style="margin-top:8px;">${reviewerLine(f)}</div>` : ''}
      ${f.status === 'rejected' && f.reject_reason ? `<div class="app-card-reason">${escapeHtml(f.reject_reason)}</div>` : ''}
      ${actions}`;
  }

  async function renderCrimeFactionsView(){
    const list = await loadAdminCrimeFactions();
    const pending = list.filter(f => f.status === 'pending');
    const approved = list.filter(f => f.status === 'approved');
    const rejected = list.filter(f => f.status === 'rejected');

    document.getElementById('cfStatPending').textContent = pending.length;
    document.getElementById('cfStatApproved').textContent = approved.length;
    document.getElementById('cfStatRejected').textContent = rejected.length;
    document.getElementById('cfcPending').textContent = pending.length;
    document.getElementById('cfcApproved').textContent = approved.length;
    document.getElementById('cfcRejected').textContent = rejected.length;

    const badge = document.getElementById('crimeFactionPendingBadge');
    if(badge){
      badge.textContent = pending.length;
      badge.style.display = pending.length > 0 ? 'flex' : 'none';
    }

    const shown = { pending, approved, rejected }[currentCrimeFactionTab] || [];
    const listEl = document.getElementById('crimeFactionsList');
    if(shown.length === 0){
      if(listEl.dataset.emptyState !== '1'){
        listEl.innerHTML = `<div class="empty-state">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M3 21h18M5 21V8l7-5 7 5v13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <b>Пусто</b>
          <span>Здесь появятся банды этой категории.</span>
        </div>`;
        listEl.dataset.emptyState = '1';
      }
      return;
    }
    listEl.dataset.emptyState = '0';
    const staleEmpty = listEl.querySelector('.empty-state');
    if(staleEmpty) staleEmpty.remove();

    renderCrimeFactionsDiff(listEl, shown);
  }

  function renderCrimeFactionsDiff(listEl, shown){
    const existing = new Map();
    listEl.querySelectorAll('.faction-card').forEach(card => existing.set(String(card.dataset.cfid), card));
    const seen = new Set();
    let prevNode = null;

    shown.forEach(f => {
      const key = String(f.id);
      seen.add(key);
      const html = buildCrimeFactionCardHtml(f);
      let card = existing.get(key);
      if(!card){
        card = document.createElement('div');
        card.className = 'faction-card';
        card.dataset.cfid = f.id;
        card.innerHTML = html;
        bindCrimeFactionCardActions(card);
      } else if(card.dataset.sig !== html){
        card.innerHTML = html;
        bindCrimeFactionCardActions(card);
      }
      card.dataset.sig = html;

      const afterNode = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if(afterNode !== card) listEl.insertBefore(card, afterNode);
      prevNode = card;
    });

    existing.forEach((card, cfid) => {
      if(!seen.has(cfid)) card.remove();
    });
  }

  function bindCrimeFactionCardActions(card){
    card.querySelectorAll('[data-cfaction-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cfid = parseInt(btn.dataset.cfid, 10);
        const action = btn.dataset.cfactionAction;
        if(action === 'approve' || action === 'reject'){
          setCrimeFactionStatus(cfid, action === 'approve' ? 'approved' : 'rejected');
        } else if(action === 'disband'){
          const f = adminCrimeFactionsCache.find(x => x.id === cfid);
          const ok = await askConfirm(
            'Расформировать банду?',
            `«${f ? f.name : ''}» и весь её состав будут удалены безвозвратно. Общак банды сгорит.`
          );
          if(!ok) return;
          try{
            await apiRequest('/api/admin/crime-factions/' + cfid, { method:'DELETE' });
            showToast('Банда расформирована');
            renderCrimeFactionsView();
          }catch(e){
            console.error(e);
            showToast('Не удалось расформировать банду');
          }
        }
      });
    });
  }

  async function setCrimeFactionStatus(cfid, status){
    let reason;
    if(status === 'rejected'){
      const f = adminCrimeFactionsCache.find(x => x.id === cfid);
      reason = await askReason('Отказать банде?', `«${f ? f.name : ''}» получит уведомление с указанной причиной.`);
      if(reason === null) return;
    }
    try{
      await apiRequest('/api/admin/crime-factions/' + cfid, { method:'PATCH', body:{ status, reason } });
      showToast(status === 'approved' ? 'Банда одобрена' : 'Заявка отклонена');
      await renderCrimeFactionsView();
    }catch(e){
      console.error('setCrimeFactionStatus failed', e);
      const map = {
        reason_required: 'Укажите причину отказа',
        owner_in_another_faction: 'Владелец уже состоит в другой банде — заявка возвращена на рассмотрение',
      };
      showToast(map[e?.data?.error] || 'Не удалось обновить статус');
      if(e?.data?.error === 'owner_in_another_faction'){
        await renderCrimeFactionsView();
      }
    }
  }

  async function refreshPendingCrimeFactionBadge(){
    try{
      const { factions } = await apiRequest('/api/admin/crime-factions?status=pending');
      const badge = document.getElementById('crimeFactionPendingBadge');
      if(badge){
        badge.textContent = factions.length;
        badge.style.display = factions.length > 0 ? 'flex' : 'none';
      }
    }catch(e){  }
  }

  // ── Бизнесы (приложение "Business") — зеркало логики фракций выше,
  // но отдельные DOM id/переменные/эндпоинты, чтобы не пересекаться. ──

  let currentBusinessTab = 'pending';
  let adminBusinessCache = [];
  let loadBusinessSeq = 0;

  async function loadAdminBusiness(){
    const seq = ++loadBusinessSeq;
    try{
      const { businesses } = await apiRequest('/api/admin/business');
      if(seq !== loadBusinessSeq) return adminBusinessCache;
      adminBusinessCache = businesses;
      return businesses;
    }catch(e){
      console.error('loadAdminBusiness failed', e);
      return adminBusinessCache;
    }
  }

  function businessAvatarHtml(b){
    return b.avatar_url
      ? `<img src="${escapeHtml(photoSrc(b.avatar_url))}" alt="">`
      : escapeHtml((b.name || 'Б').slice(0, 1).toUpperCase());
  }

  function buildBusinessCardHtml(b){
    const statusLabel = b.status === 'pending' ? 'На рассмотрении' : b.status === 'approved' ? 'Активен' : 'Отклонён';
    const actions = b.status === 'pending' ? `
      <div class="app-card-actions">
        <button class="mini-btn approve" data-business-action="approve" data-bid="${b.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Одобрить
        </button>
        <button class="mini-btn reject" data-business-action="reject" data-bid="${b.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Отклонить
        </button>
      </div>` : `
      <div class="app-card-actions">
        <button class="mini-btn reject" data-business-action="delete" data-bid="${b.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Закрыть бизнес
        </button>
      </div>`;
    return `<div class="business-card-top">
        <div class="business-avatar">${businessAvatarHtml(b)}</div>
        <div style="flex:1; min-width:0;">
          <div class="business-name">${escapeHtml(b.name)}</div>
          <div class="business-meta">Владелец: ${escapeHtml(b.owner_name || '—')}${b.owner_username ? ` (@${escapeHtml(b.owner_username)})` : ''} · ID ${b.owner_tg_id}${b.character_name ? ` · Персонаж: ${escapeHtml(b.character_name)}` : ''}</div>
          <div class="business-meta">Сотрудников: ${b.members_count || 0}${b.status === 'approved' ? ` · Баланс: $${Number(b.balance||0).toFixed(2)}` : ''} · ${timeAgo(b.created_at)}</div>
          <span class="business-legal-chip ${b.is_legal ? '' : 'illegal'}">${b.is_legal ? 'Легальный' : 'Нелегальный'}</span>
        </div>
        <div class="app-status-chip ${b.status}">${statusLabel}</div>
      </div>
      ${b.description ? `<div class="business-desc">${escapeHtml(b.description)}</div>` : ''}
      ${b.location_text ? `<div class="business-meta" style="margin-top:10px;">Локация: ${escapeHtml(b.location_text)}</div>` : ''}
      ${b.group_url ? `<div class="business-meta" style="margin-top:4px;">Группа: <a class="business-link" href="${escapeHtml(b.group_url)}" target="_blank" rel="noopener">${escapeHtml(b.group_url)}</a></div>` : ''}
      ${b.status !== 'pending' && (b.reviewed_by_username || b.reviewed_by_name) ? `<div class="app-card-reviewed" style="margin-top:8px;">${reviewerLine(b)}</div>` : ''}
      ${b.status === 'rejected' && b.reject_reason ? `<div class="app-card-reason">${escapeHtml(b.reject_reason)}</div>` : ''}
      ${actions}`;
  }

  async function renderBusinessView(){
    const list = await loadAdminBusiness();
    const pending = list.filter(b => b.status === 'pending');
    const approved = list.filter(b => b.status === 'approved');
    const rejected = list.filter(b => b.status === 'rejected');

    document.getElementById('bStatPending').textContent = pending.length;
    document.getElementById('bStatApproved').textContent = approved.length;
    document.getElementById('bStatRejected').textContent = rejected.length;
    document.getElementById('bcPending').textContent = pending.length;
    document.getElementById('bcApproved').textContent = approved.length;
    document.getElementById('bcRejected').textContent = rejected.length;

    const badge = document.getElementById('businessPendingBadge');
    if(badge){
      badge.textContent = pending.length;
      badge.style.display = pending.length > 0 ? 'flex' : 'none';
    }

    const shown = { pending, approved, rejected }[currentBusinessTab] || [];
    const listEl = document.getElementById('businessList');
    if(shown.length === 0){
      if(listEl.dataset.emptyState !== '1'){
        listEl.innerHTML = `<div class="empty-state">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><rect x="3" y="8" width="18" height="12" rx="2" stroke="currentColor" stroke-width="1.6"/><path d="M8 8V6a2 2 0 012-2h4a2 2 0 012 2v2" stroke="currentColor" stroke-width="1.6"/></svg>
          <b>Пусто</b>
          <span>Здесь появятся бизнесы этой категории.</span>
        </div>`;
        listEl.dataset.emptyState = '1';
      }
      return;
    }
    listEl.dataset.emptyState = '0';
    const staleEmpty = listEl.querySelector('.empty-state');
    if(staleEmpty) staleEmpty.remove();

    renderBusinessDiff(listEl, shown);
  }

  function renderBusinessDiff(listEl, shown){
    const existing = new Map();
    listEl.querySelectorAll('.business-card').forEach(card => existing.set(String(card.dataset.bid), card));
    const seen = new Set();
    let prevNode = null;

    shown.forEach(b => {
      const key = String(b.id);
      seen.add(key);
      const html = buildBusinessCardHtml(b);
      let card = existing.get(key);
      if(!card){
        card = document.createElement('div');
        card.className = 'business-card';
        card.dataset.bid = b.id;
        card.innerHTML = html;
        bindBusinessCardActions(card);
      } else if(card.dataset.sig !== html){
        card.innerHTML = html;
        bindBusinessCardActions(card);
      }
      card.dataset.sig = html;

      const afterNode = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if(afterNode !== card) listEl.insertBefore(card, afterNode);
      prevNode = card;
    });

    existing.forEach((card, bid) => {
      if(!seen.has(bid)) card.remove();
    });
  }

  function bindBusinessCardActions(card){
    card.querySelectorAll('[data-business-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const bid = parseInt(btn.dataset.bid, 10);
        const action = btn.dataset.businessAction;
        if(action === 'approve' || action === 'reject'){
          setBusinessStatus(bid, action === 'approve' ? 'approved' : 'rejected');
        } else if(action === 'delete'){
          const b = adminBusinessCache.find(x => x.id === bid);
          const ok = await askConfirm(
            'Закрыть бизнес?',
            `«${b ? b.name : ''}» и весь состав сотрудников будут удалены безвозвратно. Баланс бизнеса сгорит.`
          );
          if(!ok) return;
          try{
            await apiRequest('/api/admin/business/' + bid, { method:'DELETE' });
            showToast('Бизнес закрыт');
            renderBusinessView();
          }catch(e){
            console.error(e);
            showToast('Не удалось закрыть бизнес');
          }
        }
      });
    });
  }

  async function setBusinessStatus(bid, status){
    let reason;
    if(status === 'rejected'){
      const b = adminBusinessCache.find(x => x.id === bid);
      reason = await askReason('Отказать бизнесу?', `«${b ? b.name : ''}» получит уведомление с указанной причиной.`);
      if(reason === null) return;
    }
    try{
      await apiRequest('/api/admin/business/' + bid, { method:'PATCH', body:{ status, reason } });
      showToast(status === 'approved' ? 'Бизнес одобрен' : 'Заявка отклонена');
      await renderBusinessView();
    }catch(e){
      console.error('setBusinessStatus failed', e);
      const map = {
        reason_required: 'Укажите причину отказа',
        owner_in_another_business: 'Владелец уже состоит в другом бизнесе — заявка возвращена на рассмотрение',
      };
      showToast(map[e?.data?.error] || 'Не удалось обновить статус');
      if(e?.data?.error === 'owner_in_another_business'){
        await renderBusinessView();
      }
    }
  }

  async function refreshPendingBusinessBadge(){
    try{
      const { businesses } = await apiRequest('/api/admin/business?status=pending');
      const badge = document.getElementById('businessPendingBadge');
      if(badge){
        badge.textContent = businesses.length;
        badge.style.display = businesses.length > 0 ? 'flex' : 'none';
      }
    }catch(e){  }
  }

  // ── Лицензии (оружие / броня) — заявки от игроков через USA.gov ──
  let currentLicenseTab = 'pending';
  let currentLicenseType = 'all';
  let adminLicenseCache = [];
  let loadLicensesSeq = 0;

  const LICENSE_TYPE_LABEL = { weapon: 'Лицензия на оружие', armor: 'Лицензия на броню', driver: 'Водительские права' };
  const LICENSE_STATUS_LABEL = { pending: 'На рассмотрении', approved: 'Одобрена', rejected: 'Отклонена' };

  async function loadAdminLicenses(){
    const seq = ++loadLicensesSeq;
    try{
      const { licenses } = await apiRequest('/api/admin/licenses');
      if(seq !== loadLicensesSeq) return adminLicenseCache;
      adminLicenseCache = licenses;
      return licenses;
    }catch(e){
      console.error('loadAdminLicenses failed', e);
      return adminLicenseCache;
    }
  }

  function buildLicenseCardHtml(l){
    const s = l.form_data || {};
    const extra = l.license_type === 'armor' ? s.armorClass : s.weaponType;
    const statusLabel = LICENSE_STATUS_LABEL[l.status] || l.status;
    const actions = l.status === 'approved' ? `
      <div class="app-card-actions">
        <button class="mini-btn reject" data-license-action="revoke" data-lid="${l.id}">Отозвать</button>
      </div>` : l.status === 'pending' ? `
      <div class="app-card-actions">
        <button class="mini-btn approve" data-license-action="approve" data-lid="${l.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Одобрить
        </button>
        <button class="mini-btn reject" data-license-action="reject" data-lid="${l.id}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Отклонить
        </button>
      </div>` : '';
    return `<div class="business-card-top">
        <div class="business-avatar">${escapeHtml((LICENSE_TYPE_LABEL[l.license_type] || '?').slice(0,1))}</div>
        <div style="flex:1; min-width:0;">
          <div class="business-name">${escapeHtml(LICENSE_TYPE_LABEL[l.license_type] || l.license_type)}${l.category ? ' · категория ' + escapeHtml(l.category) : ''}</div>
          <div class="business-meta">Персонаж: ${escapeHtml(l.character_name || '—')}${l.character_passport_number ? ` (паспорт #${l.character_passport_number})` : ''}</div>
          <div class="business-meta">Игрок: ${escapeHtml(l.tg_username ? '@' + l.tg_username : 'ID ' + l.tg_id)} · ${timeAgo(l.submitted_at)}</div>
        </div>
        <div class="app-status-chip ${l.status}">${statusLabel}</div>
      </div>
      ${l.license_type === 'driver' ? `<div class="business-desc" style="margin-top:10px;">
        <div><b>Номер:</b> ${escapeHtml(l.license_number || '—')}</div>
        <div><b>Тест:</b> ${escapeHtml(String(s.testScore ?? '—'))} / ${escapeHtml(String(s.testTotal ?? '—'))}</div>
      </div>` : `<div class="business-desc" style="margin-top:10px;">
        <div><b>Судимость:</b> ${escapeHtml(s.hasCriminalRecord || '—')}</div>
        <div><b>${l.license_type === 'armor' ? 'Класс бронежилета' : 'Вид оружия'}:</b> ${escapeHtml(extra || '—')}</div>
        <div style="margin-top:6px;"><b>Цель:</b> ${escapeHtml(s.purpose || '—')}</div>
      </div>`}
      ${l.status !== 'pending' && (l.reviewed_by_username || l.reviewed_by_name) ? `<div class="app-card-reviewed" style="margin-top:8px;">${reviewerLine(l)}</div>` : ''}
      ${l.status === 'rejected' && l.reject_reason ? `<div class="app-card-reason">${escapeHtml(l.reject_reason)}</div>` : ''}
      ${actions}`;
  }

  async function renderLicensesView(){
    const list = await loadAdminLicenses();
    const pending = list.filter(l => l.status === 'pending');
    const approved = list.filter(l => l.status === 'approved');
    const rejected = list.filter(l => l.status === 'rejected');

    document.getElementById('licStatPending').textContent = pending.length;
    document.getElementById('licStatApproved').textContent = approved.length;
    document.getElementById('licStatRejected').textContent = rejected.length;
    document.getElementById('licPending').textContent = pending.length;
    document.getElementById('licApproved').textContent = approved.length;
    document.getElementById('licRejected').textContent = rejected.length;

    const badge = document.getElementById('licensePendingBadge');
    if(badge){
      badge.textContent = pending.length;
      badge.style.display = pending.length > 0 ? 'flex' : 'none';
    }

    let shown = { pending, approved, rejected }[currentLicenseTab] || [];
    if(currentLicenseType !== 'all') shown = shown.filter(l => l.license_type === currentLicenseType);

    const listEl = document.getElementById('licensesList');
    if(shown.length === 0){
      listEl.innerHTML = `<div class="empty-state">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M9 12l2 2 4-4M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>
        <b>Пусто</b>
        <span>Здесь появятся заявки на лицензии этой категории.</span>
      </div>`;
      return;
    }

    renderLicensesDiff(listEl, shown);
  }

  function renderLicensesDiff(listEl, shown){
    const existing = new Map();
    listEl.querySelectorAll('.business-card').forEach(card => existing.set(String(card.dataset.lid), card));
    const seen = new Set();
    let prevNode = null;

    shown.forEach(l => {
      const key = String(l.id);
      seen.add(key);
      const html = buildLicenseCardHtml(l);
      let card = existing.get(key);
      if(!card){
        card = document.createElement('div');
        card.className = 'business-card';
        card.dataset.lid = l.id;
        card.innerHTML = html;
        bindLicenseCardActions(card);
      } else if(card.dataset.sig !== html){
        card.innerHTML = html;
        bindLicenseCardActions(card);
      }
      card.dataset.sig = html;

      const afterNode = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if(afterNode !== card) listEl.insertBefore(card, afterNode);
      prevNode = card;
    });

    existing.forEach((card, lid) => {
      if(!seen.has(lid)) card.remove();
    });
  }

  function bindLicenseCardActions(card){
    card.querySelectorAll('[data-license-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if(btn.disabled) return;
        const lid = parseInt(btn.dataset.lid, 10);
        const action = btn.dataset.licenseAction;
        const siblingBtns = card.querySelectorAll('[data-license-action]');
        siblingBtns.forEach(b => b.disabled = true);
        try{
          await setLicenseStatus(lid, action === 'approve' ? 'approved' : action === 'revoke' ? 'revoked' : 'rejected');
        } finally {
          siblingBtns.forEach(b => b.disabled = false);
        }
      });
    });
  }

  async function setLicenseStatus(lid, status){
    let reason;
    if(status === 'rejected' || status === 'revoked'){
      const l = adminLicenseCache.find(x => x.id === lid);
      reason = status === 'revoked'
        ? await askReason('Отозвать лицензию?', `Персонаж «${l ? l.character_name : ''}» лишится лицензии. Укажите причину.`)
        : await askReason('Отказать в лицензии?', `Заявка персонажа «${l ? l.character_name : ''}» получит отказ с указанной причиной.`);
      if(reason === null) return;
    }
    try{
      await apiRequest('/api/admin/licenses/' + lid, { method:'PATCH', body:{ status, reason } });
      showToast(status === 'approved' ? 'Лицензия одобрена' : status === 'revoked' ? 'Лицензия отозвана' : 'Заявка отклонена');
      await renderLicensesView();
    }catch(e){
      console.error('setLicenseStatus failed', e);
      const map = { reason_required: 'Укажите причину отказа', not_found_or_already_reviewed: 'Заявка уже рассмотрена' };
      showToast(map[e?.data?.error] || 'Не удалось обновить статус');
      if(e?.data?.error === 'not_found_or_already_reviewed') await renderLicensesView();
    }
  }

  document.querySelectorAll('[data-lictab]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-lictab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentLicenseTab = tab.dataset.lictab;
      renderLicensesView();
    });
  });
  document.querySelectorAll('[data-lictype]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-lictype]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentLicenseType = tab.dataset.lictype;
      renderLicensesView();
    });
  });

  async function refreshPendingLicenseBadge(){
    try{
      const { licenses } = await apiRequest('/api/admin/licenses?status=pending');
      const badge = document.getElementById('licensePendingBadge');
      if(badge){
        badge.textContent = licenses.length;
        badge.style.display = licenses.length > 0 ? 'flex' : 'none';
      }
    }catch(e){  }
  }

  const LOG_ACTION_LABELS = {
    grant_role:'Выдана роль', revoke_role:'Роль снята', ban:'Бан', unban:'Разбан',
    balance_add:'Начисление', balance_remove:'Списание', delete_character:'Удалён персонаж',
    approve_character:'Одобрена анкета', reject_character:'Отклонена анкета',
    approve_faction:'Одобрена фракция', reject_faction:'Отклонена заявка на фракцию',
    delete_faction:'Расформирована фракция', pending_faction:'Заявка фракции возвращена на рассмотрение',
    approve_crime_faction:'Одобрена банда', reject_crime_faction:'Отклонена заявка на банду',
    delete_crime_faction:'Расформирована банда', pending_crime_faction:'Заявка банды возвращена на рассмотрение',
    approve_business:'Одобрен бизнес', reject_business:'Отклонена заявка на бизнес',
    delete_business:'Бизнес закрыт', pending_business:'Заявка на бизнес возвращена на рассмотрение',
    flag_user:'Поставлен на контроль', unflag_user:'Снят с контроля',
    broadcast_message:'Массовая рассылка', delete_instagram_post:'Удалён пост Instagram',
    delete_darknet_listing:'Удалено объявление в даркнете',
  };

  const LOG_FILTER_GROUPS = [
    { label:'Все действия', value:'' },
    { label:'Деньги (начисления/списания)', value:'balance_add,balance_remove' },
    { label:'Анкеты (одобрено/отклонено/удалено)', value:'approve_character,reject_character,delete_character' },
    { label:'Фракции', value:'approve_faction,reject_faction,delete_faction,pending_faction' },
    { label:'Криминальные фракции', value:'approve_crime_faction,reject_crime_faction,delete_crime_faction,pending_crime_faction' },
    { label:'Бизнесы', value:'approve_business,reject_business,delete_business,pending_business' },
    { label:'Баны', value:'ban,unban' },
    { label:'Роли', value:'grant_role,revoke_role' },
    { label:'Контроль (watchlist)', value:'flag_user,unflag_user' },
    { label:'Instagram', value:'delete_instagram_post' },
    { label:'Даркнет', value:'delete_darknet_listing' },
    { label:'Рассылки', value:'broadcast_message' },
  ];

  (function initLogFilters(){
    const actionSel = document.getElementById('logActionFilter');
    actionSel.innerHTML = LOG_FILTER_GROUPS.map(g => `<option value="${escapeHtml(g.value)}">${escapeHtml(g.label)}</option>`).join('');
    actionSel.addEventListener('change', () => {
      logFilters.action = actionSel.value;
      renderLog();
    });
    document.getElementById('logActorFilter').addEventListener('change', (e) => {
      logFilters.actorId = e.target.value;
      renderLog();
    });
    document.getElementById('logTargetFilter').addEventListener('input', (e) => {
      const val = e.target.value;
      clearTimeout(logFilterDebounce);
      logFilterDebounce = setTimeout(() => { logFilters.targetQuery = val; renderLog(); }, 300);
    });
  })();

  document.querySelectorAll('[data-ftab]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-ftab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentFactionTab = tab.dataset.ftab;
      renderFactionsView();
    });
  });

  document.querySelectorAll('[data-cftab]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-cftab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentCrimeFactionTab = tab.dataset.cftab;
      renderCrimeFactionsView();
    });
  });

  document.querySelectorAll('[data-btab]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-btab]').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentBusinessTab = tab.dataset.btab;
      renderBusinessView();
    });
  });

  let instaSearchDebounce = null;

  function instaPhotoSrc(url){

    if(!url) return '';
    if(/^https?:\/\//.test(url)) return url;
    return API_BASE + url;
  }

  function buildInstaPostCardHtml(p){
    const author = p.display_name || p.tg_username || 'Игрок';
    return `<div class="insta-post-card" data-post-id="${p.id}">
      <div class="insta-post-thumb">${p.image_url ? `<img src="${escapeHtml(instaPhotoSrc(p.image_url))}" alt="">` : 'нет фото'}</div>
      <div class="insta-post-body">
        <div class="insta-post-author">${escapeHtml(author)}${p.handle ? ` · @${escapeHtml(p.handle)}` : ''}</div>
        <div class="insta-post-meta">${p.tg_username ? '@' + escapeHtml(p.tg_username) + ' · ' : ''}${timeAgo(p.created_at)}</div>
        ${p.caption ? `<div class="insta-post-caption">${escapeHtml(p.caption)}</div>` : ''}
        <div class="insta-post-stats">Лайков: ${p.likes_count||0} · комментариев: ${p.comments_count||0}</div>
      </div>
      <button class="insta-post-del" data-del-post="${p.id}" aria-label="Удалить пост">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>`;
  }

  async function renderInstaPosts(q){
    const listEl = document.getElementById('instaPostsList');
    try{
      const query = q ? ('?q=' + encodeURIComponent(q)) : '';
      const { posts } = await apiRequest('/api/admin/instagram/posts' + query);
      if(!posts || posts.length === 0){
        listEl.innerHTML = `<div class="empty-state"><b>Постов не найдено</b><span>Попробуйте другой запрос.</span></div>`;
        return;
      }
      listEl.innerHTML = posts.map(buildInstaPostCardHtml).join('');
      listEl.querySelectorAll('[data-del-post]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const postId = btn.dataset.delPost;
          const ok = await askConfirm('Удалить пост?', 'Пост, лайки и комментарии будут удалены безвозвратно.');
          if(!ok) return;
          try{
            await apiRequest('/api/admin/instagram/posts/' + postId, { method:'DELETE' });
            showToast('Пост удалён');
            renderInstaPosts(document.getElementById('instaSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось удалить пост'); }
        });
      });
    }catch(e){
      console.error('renderInstaPosts failed', e);
      listEl.innerHTML = `<div class="empty-state"><b>Не удалось загрузить</b><span>Попробуйте обновить позже.</span></div>`;
    }
  }
  document.getElementById('instaSearchInput').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(instaSearchDebounce);
    instaSearchDebounce = setTimeout(() => renderInstaPosts(val), 300);
  });

  let darknetSearchDebounce = null;

  const DARKNET_CATEGORY_LABELS = { other:'Другое', documents:'Документы', electronics:'Электроника', services:'Услуги', vehicles:'Транспорт', weapons:'Оружие', valuables:'Ценности' };

  function darknetPhotoSrc(url){
    if(!url) return '';
    if(/^https?:\/\//.test(url)) return url;
    return API_BASE + url;
  }

  function buildDarknetListingCardHtml(l){
    const author = l.author_name || l.tg_username || 'Игрок';
    return `<div class="insta-post-card" data-listing-id="${l.id}">
      <div class="insta-post-thumb">${l.image_url ? `<img src="${escapeHtml(darknetPhotoSrc(l.image_url))}" alt="">` : 'нет фото'}</div>
      <div class="insta-post-body">
        <div class="insta-post-author">${escapeHtml(l.title)}</div>
        <div class="insta-post-meta">${escapeHtml(author)}${l.handle ? ' · @' + escapeHtml(l.handle) : (l.tg_username ? ' · @' + escapeHtml(l.tg_username) : '')} · ${timeAgo(l.created_at)}</div>
        ${l.description ? `<div class="insta-post-caption">${escapeHtml(l.description)}</div>` : ''}
        <div class="insta-post-stats">$${Number(l.price).toLocaleString('ru-RU')} · ${escapeHtml(DARKNET_CATEGORY_LABELS[l.category] || l.category)} · ${escapeHtml(l.status)}</div>
      </div>
      <button class="insta-post-del" data-del-listing="${l.id}" aria-label="Удалить объявление">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>`;
  }

  async function renderDarknetListings(q){
    const listEl = document.getElementById('darknetListingsList');
    try{
      const query = q ? ('?q=' + encodeURIComponent(q)) : '';
      const { listings } = await apiRequest('/api/admin/darknet/listings' + query);
      if(!listings || listings.length === 0){
        listEl.innerHTML = `<div class="empty-state"><b>Объявлений не найдено</b><span>Попробуйте другой запрос.</span></div>`;
        return;
      }
      listEl.innerHTML = listings.map(buildDarknetListingCardHtml).join('');
      listEl.querySelectorAll('[data-del-listing]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const listingId = btn.dataset.delListing;
          const ok = await askConfirm('Удалить объявление?', 'Объявление будет удалено безвозвратно.');
          if(!ok) return;
          try{
            await apiRequest('/api/admin/darknet/listings/' + listingId, { method:'DELETE' });
            showToast('Объявление удалено');
            renderDarknetListings(document.getElementById('darknetSearchInput').value);
          }catch(e){ console.error(e); showToast('Не удалось удалить объявление'); }
        });
      });
    }catch(e){
      console.error('renderDarknetListings failed', e);
      listEl.innerHTML = `<div class="empty-state"><b>Не удалось загрузить</b><span>Попробуйте обновить позже.</span></div>`;
    }
  }
  document.getElementById('darknetSearchInput').addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(darknetSearchDebounce);
    darknetSearchDebounce = setTimeout(() => renderDarknetListings(val), 300);
  });

  function buildLogDetail(row){
    const d = row.details || {};
    if(row.action === 'balance_add' || row.action === 'balance_remove'){
      return `$${Math.abs(d.amount)}${d.note ? ' · ' + escapeHtml(d.note) : ''} → новый баланс $${d.newBalance}`;
    }
    if(row.action === 'grant_role' || row.action === 'revoke_role'){
      return `${escapeHtml(ROLE_LABELS[d.previousRole]||d.previousRole||'—')} → ${escapeHtml(ROLE_LABELS[d.newRole]||d.newRole||'—')}`;
    }
    if(row.action === 'ban'){
      return d.reason ? `Причина: ${escapeHtml(d.reason)}` : 'Без указания причины';
    }
    if(row.action === 'delete_character'){
      const idLabel = d.passport_number ? 'паспорт #' + d.passport_number : 'ID персонажа ' + escapeHtml(d.case_number||'—');
      return `«${escapeHtml(d.full_name||'—')}», слот ${d.slot}, ${idLabel}`;
    }
    if(row.action === 'approve_character' || row.action === 'reject_character'){
      const idLabel = d.passport_number ? 'паспорт #' + d.passport_number : 'ID персонажа ' + escapeHtml(d.case_number||'—');
      return `${idLabel}${d.reason ? ' · причина: ' + escapeHtml(d.reason) : ''}`;
    }
    if(row.action === 'approve_faction' || row.action === 'reject_faction' || row.action === 'delete_faction' || row.action === 'pending_faction'){
      return `«${escapeHtml(d.name||'—')}» (ID ${d.faction_id ?? '—'})${d.reason ? ' · причина: ' + escapeHtml(d.reason) : ''}`;
    }
    if(row.action === 'flag_user' || row.action === 'unflag_user'){
      return d.note ? `Заметка: ${escapeHtml(d.note)}` : '';
    }
    if(row.action === 'delete_instagram_post'){
      return `ID поста ${d.post_id ?? '—'}${d.caption ? ' · «' + escapeHtml(String(d.caption).slice(0,80)) + '»' : ''}`;
    }
    if(row.action === 'delete_darknet_listing'){
      return `ID объявления ${d.listing_id ?? '—'}${d.title ? ' · «' + escapeHtml(String(d.title).slice(0,80)) + '»' : ''}`;
    }
    if(row.action === 'broadcast_message'){
      return `${d.audience === 'all' ? 'всем' : '1 игроку'} (${d.count ?? '—'} чел.)${d.text ? ' · ' + escapeHtml(String(d.text).slice(0,80)) : ''}`;
    }
    return '';
  }

  let logFilters = { action:'', actorId:'', targetQuery:'' };
  let logFilterDebounce = null;

  function buildLogQuery(){
    const params = new URLSearchParams();
    params.set('limit', '150');
    if(logFilters.action) params.set('action', logFilters.action);
    if(logFilters.actorId) params.set('actorId', logFilters.actorId);
    if(logFilters.targetQuery) params.set('targetQuery', logFilters.targetQuery);
    return params.toString();
  }

  function populateLogActorFilter(log){
    const sel = document.getElementById('logActorFilter');
    if(!sel || sel.dataset.filled === '1') return;
    const seen = new Map();
    log.forEach(row => {
      if(row.actor_id && !seen.has(String(row.actor_id))){
        seen.set(String(row.actor_id), row.actor_username ? '@' + row.actor_username : ('ID ' + row.actor_tg_id));
      }
    });
    let html = '<option value="">Все админы</option>';
    seen.forEach((label, id) => { html += `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`; });
    sel.innerHTML = html;
    sel.dataset.filled = '1';
  }

  async function renderLog(){
    const listEl = document.getElementById('logList');
    try{
      const { log } = await apiRequest('/api/admin/log?' + buildLogQuery());
      lastLogRows = log || [];
      populateLogActorFilter(log);
      if(!log || log.length === 0){
        listEl.innerHTML = `<div class="empty-state"><b>Ничего не найдено</b><span>Попробуйте изменить фильтры.</span></div>`;
        return;
      }
      listEl.innerHTML = log.map(row => `
        <div class="log-row">
          <div class="log-row-top">
            <span class="log-action">${escapeHtml(LOG_ACTION_LABELS[row.action] || row.action)}</span>
            <span class="log-time">${timeAgo(row.created_at)}</span>
          </div>
          <div class="log-detail">${buildLogDetail(row)}</div>
          <div class="log-actor">@${escapeHtml(row.actor_username || '—')} (ID ${escapeHtml(String(row.actor_tg_id||'—'))})${row.target_username ? ` → @${escapeHtml(row.target_username)} (ID ${escapeHtml(String(row.target_tg_id||'—'))})` : ''}</div>
        </div>`).join('');
    }catch(e){
      console.error('renderLog failed', e);
      listEl.innerHTML = `<div class="empty-state"><b>Не удалось загрузить</b><span>Попробуйте обновить позже.</span></div>`;
    }
  }

  let lastLogRows = [];
  function csvEscape(v){
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportLogCsv(){
    if(!lastLogRows.length){ showToast('Нечего экспортировать'); return; }
    const header = ['Дата','Действие','Админ','Admin Telegram ID','Цель','Target Telegram ID','Детали'];
    const rows = lastLogRows.map(row => [
      new Date(row.created_at).toISOString(),
      LOG_ACTION_LABELS[row.action] || row.action,
      row.actor_username ? '@' + row.actor_username : '',
      row.actor_tg_id || '',
      row.target_username ? '@' + row.target_username : '',
      row.target_tg_id || '',
      buildLogDetail(row).replace(/<[^>]+>/g, ''),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `admin-log-${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  document.getElementById('logExportBtn').addEventListener('click', exportLogCsv);

  async function render(){
    const list = await loadApplications();
    const pending = list.filter(a => a.status === 'pending');
    const approved = list.filter(a => a.status === 'approved');
    const rejected = list.filter(a => a.status === 'rejected');

    document.getElementById('statPending').textContent = pending.length;
    document.getElementById('statApproved').textContent = approved.length;
    document.getElementById('statRejected').textContent = rejected.length;
    document.getElementById('cPending').textContent = pending.length;
    document.getElementById('cApproved').textContent = approved.length;
    document.getElementById('cRejected').textContent = rejected.length;

    const shown = { pending, approved, rejected }[currentTab] || [];
    const listEl = document.getElementById('list');

    if(shown.length === 0){
      if(listEl.dataset.emptyState !== '1'){
        listEl.innerHTML = `<div class="empty-state">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none"><path d="M9 12l2 2 4-4M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>
          <b>Пусто</b>
          <span>Здесь появятся заявки этой категории.</span>
        </div>`;
        listEl.dataset.emptyState = '1';
      }
      return;
    }
    listEl.dataset.emptyState = '0';

    const staleEmpty = listEl.querySelector('.empty-state');
    if(staleEmpty) staleEmpty.remove();

    renderCardsDiff(listEl, shown);
  }

  function buildCardHtml(a){

    const s = a.form_data_brief || a.form_data || {};
    const initials = ((s.firstName?.[0]||'') + (s.lastName?.[0]||'')).toUpperCase() || 'US';
    const statusLabel = a.status === 'pending' ? 'На рассмотрении' : a.status === 'approved' ? 'Одобрено' : 'Отклонено';
    const actions = a.status === 'pending' ? `
      <div class="app-card-actions">
        <button class="mini-btn approve" data-action="approve" data-case="${escapeHtml(a.case_number)}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Одобрить
        </button>
        <button class="mini-btn reject" data-action="reject" data-case="${escapeHtml(a.case_number)}">
          <svg viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Отклонить
        </button>
      </div>` : '';
    return `<div class="app-card-top">
        <div class="app-avatar">${s.photo ? `<img src="${escapeHtml(photoSrc(s.photo))}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;">` : escapeHtml(initials)}</div>
        <div class="app-card-info">
          <div class="app-card-name">${escapeHtml(a.full_name)}</div>
          <div class="app-card-meta">${a.passport_number ? 'Паспорт #' + a.passport_number : 'Ожидает паспорт'} · ${timeAgo(a.submitted_at)}</div>
        </div>
        <div class="app-status-chip ${a.status}">${statusLabel}</div>
      </div>
      ${s.bio ? `<div class="app-card-bio">${escapeHtml(s.bio)}</div>` : ''}
      ${a.status !== 'pending' ? `<div class="app-card-reviewed">${reviewerLine(a)}</div>` : ''}
      ${a.status === 'rejected' && a.reject_reason ? `<div class="app-card-reason">${escapeHtml(a.reject_reason)}</div>` : ''}
      ${actions}`;
  }

  function reviewerLine(row){
    const who = row.reviewed_by_username ? `@${escapeHtml(row.reviewed_by_username)}` : (row.reviewed_by_name ? escapeHtml(row.reviewed_by_name) : 'администрация');
    const verb = row.status === 'approved' ? 'Одобрил' : 'Отклонил';
    return `${verb}: <b>${who}</b>${row.reviewed_at ? ' · ' + timeAgo(row.reviewed_at) : ''}`;
  }
  function bindCard(card){
    card.addEventListener('click', e => {
      if(e.target.closest('[data-action]')) return;
      openSheet(card.dataset.case);
    });
    card.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        setStatus(btn.dataset.case, btn.dataset.action === 'approve' ? 'approved' : 'rejected');
      });
    });
  }
  function renderCardsDiff(listEl, shown){
    const existing = new Map();
    listEl.querySelectorAll('.app-card').forEach(card => existing.set(card.dataset.case, card));
    const seen = new Set();

    let prevNode = null;
    shown.forEach(a => {
      seen.add(a.case_number);
      const html = buildCardHtml(a);
      let card = existing.get(a.case_number);

      if(!card){
        card = document.createElement('div');
        card.className = 'app-card';
        card.dataset.case = a.case_number;
        card.innerHTML = html;
        bindCard(card);
      } else if(card.dataset.sig !== html){
        card.innerHTML = html;
        bindCard(card);
      }
      card.dataset.sig = html;

      const afterNode = prevNode ? prevNode.nextSibling : listEl.firstChild;
      if(afterNode !== card){
        listEl.insertBefore(card, afterNode);
      }
      prevNode = card;
    });

    existing.forEach((card, caseNumber) => {
      if(!seen.has(caseNumber)) card.remove();
    });
  }

  async function setStatus(caseNumber, status){
    let reason;
    if(status === 'rejected'){
      const a = applicationsCache.find(x => x.case_number === caseNumber);
      reason = await askReason('Отказать в анкете?', `«${a ? a.full_name : caseNumber}» получит уведомление с указанной причиной.`);
      if(reason === null) return;
    }
    try{
      await apiRequest('/api/admin/applications/' + encodeURIComponent(caseNumber), { method: 'PATCH', body: { status, reason } });
      showToast(status === 'approved' ? 'Заявка одобрена' : 'Заявка отклонена');
      await render();
      if(openCaseNumber === caseNumber) closeSheet();
    }catch(e){
      console.error('setStatus failed', e);
      showToast(e?.data?.error === 'reason_required' ? 'Укажите причину отказа' : 'Не удалось обновить статус');
    }
  }

  let openSheetSeq = 0;
  async function openSheet(caseNumber){
    const cached = applicationsCache.find(x => x.case_number === caseNumber);
    openCaseNumber = caseNumber;

    document.getElementById('playerSheetOverlay')?.classList.remove('open');
    document.getElementById('playerSheet')?.classList.remove('open');

    const seq = ++openSheetSeq;
    if(cached){
      renderSheet(cached,  true);
    } else {

      document.getElementById('sheetName').textContent = 'Загрузка…';
      document.getElementById('sheetCase').textContent = `Загрузка данных…`;
      document.getElementById('sheetAvatar').innerHTML = '…';
      document.getElementById('sheetDetails').innerHTML = '';
      document.getElementById('sheetActions').innerHTML = '';
      document.getElementById('sheetReviewZone').innerHTML = '';

      const badge = document.getElementById('sheetStatusBadge');
      badge.classList.remove('approved', 'rejected');
      badge.textContent = '···';
      document.getElementById('sheetOverlay').classList.add('open');
      document.getElementById('sheet').classList.add('open');
    }

    try{
      const { application } = await apiRequest('/api/admin/applications/' + encodeURIComponent(caseNumber));
      if(seq !== openSheetSeq || openCaseNumber !== caseNumber) return;
      renderSheet(application, false);
    }catch(e){
      console.error('failed to load full application', e);
      if(seq !== openSheetSeq || openCaseNumber !== caseNumber) return;
      if(cached){

        showToast('Не удалось загрузить полную анкету');
      } else {

        document.getElementById('sheetName').textContent = 'Не удалось загрузить';
        document.getElementById('sheetDetails').innerHTML =
          `<div class="hero-desc" style="margin-top:8px;">Проверьте соединение и попробуйте открыть карточку ещё раз.</div>`;
      }
    }
  }

  function renderSheet(a, loadingFullData){
    const s = a.form_data || a.form_data_brief || {};
    const initials = ((s.firstName?.[0]||'') + (s.lastName?.[0]||'')).toUpperCase() || 'US';

    document.getElementById('sheetAvatar').innerHTML = s.photo ? `<img src="${escapeHtml(photoSrc(s.photo))}" alt="">` : escapeHtml(initials);
    document.getElementById('sheetName').textContent = a.full_name;
    document.getElementById('sheetCase').textContent = `${a.passport_number ? 'Паспорт #' + a.passport_number : 'Ожидает паспорт'} · подано ${timeAgo(a.submitted_at)}`;

    const statusBadge = document.getElementById('sheetStatusBadge');
    statusBadge.classList.remove('approved', 'rejected');
    if(a.status === 'approved'){ statusBadge.textContent = 'ACTIVE'; statusBadge.classList.add('approved'); }
    else if(a.status === 'rejected'){ statusBadge.textContent = 'DENIED'; statusBadge.classList.add('rejected'); }
    else { statusBadge.textContent = 'PENDING'; }

    const reviewZone = document.getElementById('sheetReviewZone');
    if(a.status !== 'pending'){
      reviewZone.innerHTML = `<div class="app-card-reviewed" style="margin-top:14px;">${reviewerLine(a)}</div>` +
        (a.status === 'rejected' && a.reject_reason ? `<div class="app-card-reason" style="margin-top:8px;">${escapeHtml(a.reject_reason)}</div>` : '');
    } else { reviewZone.innerHTML = ''; }

    const grid = document.getElementById('sheetDetails');

    grid.innerHTML = FIELD_LABELS.map(([key,label]) => {
      const v = s[key];
      const placeholder = loadingFullData ? 'Загрузка…' : '—';
      return `<div class="sheet-detail-row"><span class="sheet-detail-k">${label}</span><span class="sheet-detail-v">${escapeHtml(v || placeholder)}</span></div>`;
    }).join('') + (s.bio ? `<div class="sheet-detail-row" style="flex-direction:column; align-items:flex-start; gap:6px;">
        <span class="sheet-detail-k">Биография</span>
        <span class="sheet-detail-v" style="text-align:left; font-weight:500; color:var(--text-dim);">${escapeHtml(s.bio)}</span>
      </div>` : '');

    const actionsEl = document.getElementById('sheetActions');
    if(a.status === 'pending'){
      actionsEl.innerHTML = `
        <button class="sheet-btn reject" id="sheetRejectBtn">Отклонить</button>
        <button class="sheet-btn approve" id="sheetApproveBtn">Одобрить</button>`;
      document.getElementById('sheetApproveBtn').addEventListener('click', () => setStatus(a.case_number, 'approved'));
      document.getElementById('sheetRejectBtn').addEventListener('click', () => setStatus(a.case_number, 'rejected'));
    } else {
      actionsEl.innerHTML = `<button class="sheet-btn approve" id="sheetCloseBtn2">Готово</button>`;
      document.getElementById('sheetCloseBtn2').addEventListener('click', closeSheet);
    }

    const deleteZone = document.getElementById('sheetDeleteZone');
    if(MY_PERMS.canDeleteCharacter){
      deleteZone.innerHTML = `<div class="action-grid" style="grid-template-columns:1fr; margin-top:12px;">
        <button class="action-tile danger" id="sheetDeleteBtn">
          <svg viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H7a2 2 0 01-2-2L4 6h16z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Удалить персонажа
        </button>
      </div>`;
      document.getElementById('sheetDeleteBtn').addEventListener('click', async () => {
        const ok = await askConfirm('Удалить персонажа?', `«${a.full_name}» будет удалён, слот освободится. Это нельзя отменить.`);
        if(!ok) return;
        try{
          await apiRequest('/api/admin/applications/' + encodeURIComponent(a.case_number), { method:'DELETE' });
          showToast('Персонаж удалён');
          closeSheet();
          await render();
        }catch(e){ console.error(e); showToast('Не удалось удалить персонажа'); }
      });
    } else { deleteZone.innerHTML = ''; }

    document.getElementById('sheetOverlay').classList.add('open');
    document.getElementById('sheet').classList.add('open');
  }
  function closeSheet(){
    document.getElementById('sheetOverlay').classList.remove('open');
    document.getElementById('sheet').classList.remove('open');
    openCaseNumber = null;
  }
  document.getElementById('sheetOverlay').addEventListener('click', closeSheet);
  document.getElementById('sheetCloseBtn').addEventListener('click', closeSheet);
  document.getElementById('sheetHandle').addEventListener('click', closeSheet);

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentTab = tab.dataset.tab;
      render();
    });
  });

  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function pollCurrentView(){

    if(currentView === 'applications') render();
    else if(currentView === 'factions') renderFactionsView();
    else if(currentView === 'crimeFactions') renderCrimeFactionsView();
    else if(currentView === 'business') renderBusinessView();
    else if(currentView === 'licenses') renderLicensesView();
  }
  let pollTimer = setInterval(pollCurrentView, 5000);
  document.addEventListener('visibilitychange', () => {
    if(document.hidden){
      clearInterval(pollTimer);
    } else {
      if(currentView === 'factions') renderFactionsView();
      else if(currentView === 'crimeFactions') renderCrimeFactionsView();
      else if(currentView === 'business') renderBusinessView();
      else if(currentView === 'licenses') renderLicensesView();
      else render();
      pollTimer = setInterval(pollCurrentView, 5000);
    }
  });

  const menuBtn = document.getElementById('menuBtn');
  const sideMenu = document.getElementById('sideMenu');
  const sideOverlay = document.getElementById('sideOverlay');
  function openMenu(){ sideMenu.classList.add('open'); sideOverlay.classList.add('open'); refreshPendingFactionBadge(); refreshPendingCrimeFactionBadge(); refreshPendingBusinessBadge(); refreshPendingLicenseBadge(); }
  function closeMenu(){ sideMenu.classList.remove('open'); sideOverlay.classList.remove('open'); }
  menuBtn.addEventListener('click', openMenu);
  sideOverlay.addEventListener('click', closeMenu);
  window.__adminCloseMenu = closeMenu;
  document.querySelectorAll('.side-menu-item').forEach(item => {
    if(item.dataset.extra) return; // свои обработчики в admin-extra.js
    item.addEventListener('click', () => {
      switchView(item.dataset.view);
      closeMenu();
    });
  });

  (async function initAdmin(){
    try{
      const tg0 = window.Telegram && window.Telegram.WebApp;
      if(tg0){ tg0.ready(); tg0.expand(); }
    } catch(e) { console.warn('[init] tg.ready/expand failed', e); }
    try{
      const user = await ensureAuth();

      const hasStaffRole = user && (user.is_admin || (user.role && user.role !== 'user'));
      if(!user || !hasStaffRole){
        document.body.innerHTML = '<div style="padding:60px 24px; text-align:center; color:#fff; font-family:sans-serif;">' +
          '<h2>Доступ запрещён</h2><p style="opacity:0.6; margin-top:8px;">Эта панель доступна только администрации.</p></div>';
        return;
      }
      await loadMyPermissions();
      await render();
      refreshPendingFactionBadge();
      refreshPendingCrimeFactionBadge();
      refreshPendingBusinessBadge();
      refreshPendingLicenseBadge();
    }catch(e){
      console.error('admin init failed', e);
      document.body.innerHTML = '<div style="padding:60px 24px; text-align:center; color:#fff; font-family:sans-serif;">' +
        '<h2>Не удалось подключиться</h2><p style="opacity:0.6; margin-top:8px;">Откройте приложение внутри Telegram.</p></div>';
    }
  })();
})();
