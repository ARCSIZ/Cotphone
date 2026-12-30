(function () {

  const API_BASE = window.CotphoneApiBase;

  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;
  let CURRENT_USER = null;

  let AUTH_TOKEN_OWNER = sessionStorage.getItem('authTokenOwner') || null;

  function resolveAvatarUrl(url){
    if(!url) return url;
    if(/^https?:\/\//i.test(url)) return url;
    return API_BASE + url;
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

  async function apiRequest(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (AUTH_TOKEN) headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;

    const res = await fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    let data = null;
    try { data = await res.json(); } catch (e) {  }

    if (!res.ok) {
      if (res.status === 403 && data && data.error === 'banned') {
        showBannedOverlay(data.reason);
      }
      if (res.status === 403 && data && data.error === 'no_approved_character') {
        showNoCharacterOverlay();
      }
      const err = new Error((data && data.error) || ('http_' + res.status));
      err.status = res.status;
      err.data = data;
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

  function peekTgIdFromInitData(initData) {
    if (!initData) return null;
    try {
      const parsed = new URLSearchParams(initData);
      const user = JSON.parse(parsed.get('user') || '{}');
      return user && user.id != null ? String(user.id) : null;
    } catch (e) {
      return null;
    }
  }
  async function loginWithTelegram() {
    const initData = await getInitData();
    if (!initData) throw new Error('not_in_telegram');
    const data = await apiRequest('/api/auth/telegram', { method: 'POST', body: { initData } });
    AUTH_TOKEN = data.token;
    CURRENT_USER = data.user;
    AUTH_TOKEN_OWNER = data.user.tg_id != null ? String(data.user.tg_id) : '';
    sessionStorage.setItem('authToken', AUTH_TOKEN);
    sessionStorage.setItem('authTokenOwner', AUTH_TOKEN_OWNER);
    return data;
  }

  function clearSession() {
    AUTH_TOKEN = null;
    AUTH_TOKEN_OWNER = null;
    CURRENT_USER = null;
    sessionStorage.removeItem('authToken');
    sessionStorage.removeItem('authTokenOwner');
  }

  async function restoreSession() {
    if (!AUTH_TOKEN) return null;
    try {

      const initData = await getInitData();
      const currentTgId = peekTgIdFromInitData(initData);
      if (currentTgId && AUTH_TOKEN_OWNER && currentTgId !== AUTH_TOKEN_OWNER) {
        clearSession();
        return null;
      }

      const data = await apiRequest('/api/auth/me');

      if (AUTH_TOKEN_OWNER && data.user && data.user.tg_id != null && String(data.user.tg_id) !== AUTH_TOKEN_OWNER) {
        clearSession();
        return null;
      }

      CURRENT_USER = data.user;
      return data.user;
    } catch (e) {

      if (e && (e.status === 401 || e.status === 403)) {
        clearSession();
      }
      return null;
    }
  }

  async function ensureAuth() {
    let user = await restoreSession();
    if (!user) {
      await loginWithTelegram();
      user = await restoreSession();
    }
    return user;
  }

  const TOKEN_ICON = {
    BTC: 'https://cryptologos.cc/logos/bitcoin-btc-logo.png',
    ETH: 'https://cryptologos.cc/logos/ethereum-eth-logo.png',
    USDT: 'https://cryptologos.cc/logos/tether-usdt-logo.png',
    USDC: 'https://cryptologos.cc/logos/usd-coin-usdc-logo.png',
    XRP: 'https://cryptologos.cc/logos/xrp-xrp-logo.png',
    SOL: 'https://cryptologos.cc/logos/solana-sol-logo.png',
    BNB: 'https://cryptologos.cc/logos/bnb-bnb-logo.png',
    DOGE: 'https://cryptologos.cc/logos/dogecoin-doge-logo.png',
    ADA: 'https://cryptologos.cc/logos/cardano-ada-logo.png',
    TON: 'https://cryptologos.cc/logos/toncoin-ton-logo.png',
  };

  const TOKEN_ICON_FALLBACK = {
    BTC: 'https://assets.coincap.io/assets/icons/btc@2x.png',
    ETH: 'https://assets.coincap.io/assets/icons/eth@2x.png',
    USDT: 'https://assets.coincap.io/assets/icons/usdt@2x.png',
    USDC: 'https://assets.coincap.io/assets/icons/usdc@2x.png',
    XRP: 'https://assets.coincap.io/assets/icons/xrp@2x.png',
    SOL: 'https://assets.coincap.io/assets/icons/sol@2x.png',
    BNB: 'https://assets.coincap.io/assets/icons/bnb@2x.png',
    DOGE: 'https://assets.coincap.io/assets/icons/doge@2x.png',
    ADA: 'https://assets.coincap.io/assets/icons/ada@2x.png',
    TON: 'https://assets.coincap.io/assets/icons/ton@2x.png',
  };
  const TOKEN_NAME = {
    BTC: 'Bitcoin', ETH: 'Ethereum', USDT: 'Tether', USDC: 'USD Coin',
    XRP: 'XRP', SOL: 'Solana', BNB: 'BNB', DOGE: 'Dogecoin', ADA: 'Cardano', TON: 'Toncoin',
  };

  function tokenIconFallback(img, symbol){
    const fallback = TOKEN_ICON_FALLBACK[symbol];
    if(fallback && img.src !== fallback){
      img.onerror = () => { img.style.opacity = 0; };
      img.src = fallback;
    } else {
      img.style.opacity = 0;
    }
  }
  // Вызывается из onerror="…" в разметке — такие обработчики видят только
  // глобальные функции, поэтому без этого запасная иконка монеты не ставилась.
  window.tokenIconFallback = tokenIconFallback;

  let walletSummary = null;
  let livePricesCache = null;
  let sendLookupTimer = null;
  let sendResolvedUser = null;
  let sendLookupSeq = 0;
  let bsMode = 'buy';

  function fmtUsd(n){
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtCrypto(n){
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: 8 });
  }
  function fmtTime(iso){
    if(!iso) return '';
    const d = new Date(iso);
    return d.getHours() + ':' + String(d.getMinutes()).padStart(2,'0');
  }

  let loadWalletSummarySeq = 0;
  async function loadWalletSummary(){
    const seq = ++loadWalletSummarySeq;
    try{
      const data = await apiRequest('/api/wallet/summary');
      if(seq !== loadWalletSummarySeq) return;
      walletSummary = data;
      renderBalance();
      renderTokenList();
    }catch(e){
      console.error('loadWalletSummary failed', e);
    }
  }

  function renderBalance(){
    if(!walletSummary) return;
    const balanceEl = document.getElementById('balanceAmount');
    balanceEl.style.opacity = '';

    const newBalanceText = getSetting('hideBalance') ? '•••••' : fmtUsd(walletSummary.totalValueUsd);
    if(balanceEl.textContent !== newBalanceText) balanceEl.textContent = newBalanceText;

    const changeEl = document.getElementById('balanceChange');
    if(getSetting('hideBalance')){
      if(changeEl.textContent !== '') changeEl.textContent = '';
      return;
    }
    const cryptoValue = walletSummary.cryptoValueUsd || 0;
    if(cryptoValue <= 0){
      if(changeEl.textContent !== '') changeEl.textContent = '';
      return;
    }
    let weightedChange = 0;
    walletSummary.holdings.forEach(h => {
      if(h.valueUsd > 0) weightedChange += (h.change24h || 0) * (h.valueUsd / cryptoValue);
    });
    const sign = weightedChange >= 0 ? '+' : '';
    const newChangeText = `${sign}${weightedChange.toFixed(2)}% за 24ч`;
    if(changeEl.textContent !== newChangeText) changeEl.textContent = newChangeText;
    changeEl.style.color = weightedChange >= 0 ? 'var(--accent)' : '#8A8A8D';
  }

  function renderTokenList(){
    const list = document.getElementById('tokenList');
    if(!walletSummary){ list.innerHTML = ''; return; }

    const existing = new Map();
    Array.from(list.querySelectorAll('.token-row')).forEach(el => existing.set(el.dataset.symbol, el));

    const frag = document.createDocumentFragment();
    walletSummary.holdings.forEach(h => {
      const changeCls = h.change24h >= 0 ? 'up' : 'down';
      const changeSign = h.change24h >= 0 ? '+' : '';
      const hidden = getSetting('hideBalance');
      const priceText = fmtUsd(h.price);
      const changeText = `${changeSign}${h.change24h.toFixed(2)}%`;
      const amountText = hidden ? '••••' : fmtCrypto(h.amount);
      const fiatText = hidden ? '••••' : fmtUsd(h.valueUsd);

      let row = existing.get(h.symbol);
      if(row){
        const priceEl = row.querySelector('.token-price');
        if(priceEl && priceEl.textContent !== priceText){
          priceEl.textContent = priceText;
          priceEl.classList.remove('price-flash'); void priceEl.offsetWidth; priceEl.classList.add('price-flash');
        }
        const changeEl = row.querySelector('.token-sub > span:last-child');
        if(changeEl){
          if(changeEl.textContent !== changeText) changeEl.textContent = changeText;
          changeEl.className = changeCls;
        }
        const amountEl = row.querySelector('.token-amount');
        if(amountEl && amountEl.textContent !== amountText) amountEl.textContent = amountText;
        const fiatEl = row.querySelector('.token-fiat');
        if(fiatEl && fiatEl.textContent !== fiatText) fiatEl.textContent = fiatText;
        existing.delete(h.symbol);
      } else {
        row = document.createElement('div');
        row.className = 'token-row token-row-enter';
        row.dataset.symbol = h.symbol;
        row.onclick = () => goTo('history');
        row.innerHTML = `
          <div class="token-icon"><img src="${TOKEN_ICON[h.symbol]}" alt="${h.symbol}" onerror="tokenIconFallback(this,${jsAttrStr(h.symbol)})"></div>
          <div class="token-info">
            <div class="token-name">${TOKEN_NAME[h.symbol]} (${h.symbol})</div>
            <div class="token-sub"><span class="token-price">${priceText}</span> <span class="${changeCls}">${changeText}</span></div>
          </div>
          <div class="token-values">
            <div class="token-amount">${amountText}</div>
            <div class="token-fiat">${fiatText}</div>
          </div>`;
      }
      frag.appendChild(row);
    });

    existing.forEach(el => el.remove());

    const desiredOrder = Array.from(frag.childNodes);
    const currentOrder = Array.from(list.querySelectorAll('.token-row'));
    const orderChanged = desiredOrder.length !== currentOrder.length ||
      desiredOrder.some((el, i) => el !== currentOrder[i]);
    if(orderChanged){
      list.appendChild(frag);
    }
  }

  let priceRefreshTimer = null;
  function startPriceAutoRefresh(){
    if(priceRefreshTimer) return;

    priceRefreshTimer = setInterval(() => {
      if(document.hidden) return;
      loadWalletSummary();
    }, 5000);
  }
  document.addEventListener('visibilitychange', () => {
    if(!document.hidden) loadWalletSummary();
  });

  async function loadMyHandle(){
    try{
      const data = await apiRequest('/api/wallet/my-transfer-id');
      const shown = data.username ? ('@' + data.username) : (data.fullName || 'Не указан');
      const box = document.getElementById('myHandleBox');
      if(box) box.textContent = shown;
      const label = document.getElementById('accountLabel');
      if(label) label.textContent = shown;
      const settingsHandle = document.getElementById('settingsHandle');
      if(settingsHandle) settingsHandle.textContent = shown;
    }catch(e){  }
  }

  function renderSendResults(results){
    const listEl = document.getElementById('sendResultsList');
    const statusEl = document.getElementById('sendHandleStatus');
    if(!results || results.length === 0){
      listEl.innerHTML = '';
      return;
    }
    statusEl.textContent = '';
    listEl.innerHTML = results.map(u => {
      const initials = (u.displayName || '?').slice(0,2).toUpperCase();
      const avatar = u.avatarUrl
        ? `<img src="${escapeHtml(resolveAvatarUrl(u.avatarUrl))}" alt="" onerror="this.parentElement.textContent=${jsAttrStr(initials)};">`
        : initials;
      const subParts = [];
      if(u.username) subParts.push('@' + u.username);
      if(u.passportNumber) subParts.push('Паспорт #' + u.passportNumber);
      const sub = subParts.join(' · ') || 'Персонаж не зарегистрирован';
      return `
        <div class="send-result-item" data-user-id="${u.userId}">
          <div class="send-result-avatar">${avatar}</div>
          <div class="send-result-info">
            <div class="send-result-name">${escapeHtml(u.displayName)}</div>
            <div class="send-result-sub">${escapeHtml(sub)}</div>
          </div>
        </div>`;
    }).join('');
    listEl.querySelectorAll('.send-result-item').forEach((el, i) => {
      el.addEventListener('click', () => selectSendRecipient(results[i]));
    });
  }

  function selectSendRecipient(u){
    sendResolvedUser = u;
    clearTimeout(sendLookupTimer);
    sendLookupSeq++;
    const input = document.getElementById('sendHandleInput');
    const listEl = document.getElementById('sendResultsList');
    const statusEl = document.getElementById('sendHandleStatus');
    input.value = '';
    listEl.innerHTML = '';
    const initials = (u.displayName || '?').slice(0,2).toUpperCase();
    const avatar = u.avatarUrl
      ? `<img src="${escapeHtml(resolveAvatarUrl(u.avatarUrl))}" alt="" onerror="this.parentElement.textContent=${jsAttrStr(initials)};">`
      : initials;
    const subParts = [];
    if(u.username) subParts.push('@' + u.username);
    if(u.passportNumber) subParts.push('Паспорт #' + u.passportNumber);
    statusEl.innerHTML = `
      <div class="send-selected-chip">
        <div class="send-result-avatar">${avatar}</div>
        <div class="send-result-info">
          <div class="send-result-name">${escapeHtml(u.displayName)}</div>
          <div class="send-result-sub">${escapeHtml(subParts.join(' · '))}</div>
        </div>
        <div class="clear-btn" onclick="clearSendRecipient()"></div>
      </div>`;

    input.style.display = 'none';
  }

  function clearSendRecipient(){
    sendResolvedUser = null;
    sendLookupSeq++;
    document.getElementById('sendHandleStatus').innerHTML = '';
    document.getElementById('sendResultsList').innerHTML = '';
    const input = document.getElementById('sendHandleInput');
    input.style.display = '';
    input.focus();
  }

  function onSendHandleInput(){
    const raw = document.getElementById('sendHandleInput').value;
    const listEl = document.getElementById('sendResultsList');
    const statusEl = document.getElementById('sendHandleStatus');
    clearTimeout(sendLookupTimer);
    const q = raw.trim();

    if(sendResolvedUser){ listEl.innerHTML = ''; return; }

    if(!q){ listEl.innerHTML = ''; statusEl.textContent = ''; return; }
    if(q.length < 2){ listEl.innerHTML = ''; statusEl.textContent = 'Введите ещё хотя бы один символ'; statusEl.style.color = ''; return; }
    statusEl.textContent = 'Поиск...';
    statusEl.style.color = '';
    const seq = ++sendLookupSeq;
    sendLookupTimer = setTimeout(async () => {
      try{
        const data = await apiRequest('/api/wallet/search?q=' + encodeURIComponent(q));

        if(seq !== sendLookupSeq || sendResolvedUser) return;
        if(data.results.length === 0){
          listEl.innerHTML = '<div class="send-result-empty">Никого не найдено</div>';
          statusEl.textContent = '';
        } else {
          renderSendResults(data.results);
        }
      }catch(e){
        if(seq !== sendLookupSeq || sendResolvedUser) return;
        statusEl.style.color = '#E5484D';
        statusEl.textContent = 'Ошибка поиска';
      }
    }, 300);
  }

  const SETTINGS_KEY = 'walletSettings_v1';
  function loadSettings(){
    try{ return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; }catch(e){ return {}; }
  }
  function saveSettings(s){
    try{ localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }catch(e){  }
  }
  let SETTINGS = loadSettings();
  function getSetting(key){ return !!SETTINGS[key]; }
  function setSetting(key, val){ SETTINGS[key] = val; saveSettings(SETTINGS); }

  let notifSettings = { notifyTransferIn: true, notifyPriceAlert: false, notifyTelegramDm: true };

  async function loadNotifSettings(){
    try{
      const res = await apiRequest('/api/wallet/notification-settings');
      if(res && typeof res.notifyTransferIn === 'boolean'){
        notifSettings = res;
        applySettingsUI();
      }
    }catch(e){ console.warn('[settings] failed to load notif settings:', e); }
  }

  async function saveNotifSetting(key, val){
    try{
      await apiRequest('/api/wallet/notification-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { [key]: val },
      });
    }catch(e){ console.warn('[settings] failed to save notif setting:', e); }
  }

  function toggleSetting(key, el){

    if(key === 'notifyIn' || key === 'notifyPrice' || key === 'notifyTelegramDm'){
      const serverKey = key === 'notifyIn' ? 'notifyTransferIn' : key === 'notifyPrice' ? 'notifyPriceAlert' : 'notifyTelegramDm';
      const next = !notifSettings[serverKey];
      notifSettings[serverKey] = next;
      el.classList.toggle('on', next);
      saveNotifSetting(serverKey, next);
      if(next){
        const msg = key === 'notifyIn'
          ? 'Уведомления о переводах включены — вы получите их в Telegram'
          : key === 'notifyPrice'
            ? 'Оповещения о курсе включены — вы получите их в Telegram'
            : 'Уведомления о сообщениях включены — вы получите их в Telegram';
        showToastMsg(msg);
      }
      return;
    }

    const next = !getSetting(key);
    setSetting(key, next);
    el.classList.toggle('on', next);
    if(key === 'hideBalance'){ renderBalance(); renderTokenList(); }
  }

  function applySettingsUI(){

    const localMap = { hideBalance: 'toggleHideBalance' };
    Object.entries(localMap).forEach(([key, id]) => {
      const el = document.getElementById(id);
      if(el) el.classList.toggle('on', getSetting(key));
    });

    const notifyInEl = document.getElementById('toggleNotifyIn');
    const notifyPriceEl = document.getElementById('toggleNotifyPrice');
    const notifyTelegramDmEl = document.getElementById('toggleNotifyTelegramDm');
    if(notifyInEl) notifyInEl.classList.toggle('on', !!notifSettings.notifyTransferIn);
    if(notifyPriceEl) notifyPriceEl.classList.toggle('on', !!notifSettings.notifyPriceAlert);
    if(notifyTelegramDmEl) notifyTelegramDmEl.classList.toggle('on', !!notifSettings.notifyTelegramDm);

    const pinToggle = document.getElementById('togglePin');
    const pinSub = document.getElementById('pinStatusSub');
    const hasPin = !!SETTINGS.pinHash;
    if(pinToggle) pinToggle.classList.toggle('on', hasPin);
    if(pinSub) pinSub.textContent = hasPin ? 'Установлен' : 'Не установлен';
  }

  function copySettingsHandle(){
    const el = document.getElementById('settingsHandle');
    const handle = el ? el.textContent : '';
    if(!handle || handle === '@...') return;
    const btn = document.getElementById('copyHandleBtn');
    const finish = () => {
      if(!btn) return;
      btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      setTimeout(() => {
        if(btn) btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" stroke="currentColor" stroke-width="1.8"/></svg>';
      }, 1200);
    };
    if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(handle).then(finish).catch(finish);
    else finish();
  }

  async function hashPin(pin){
    const enc = new TextEncoder().encode('wallet-pin-salt:' + pin);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
  }

  let pinBuffer = '';
  let pinMode = null;
  let pinFirstEntry = null;
  let pinSuccessCallback = null;

  function renderPinDots(){
    const dots = document.querySelectorAll('#pinDots .pin-dot');
    dots.forEach((d, i) => d.classList.toggle('filled', i < pinBuffer.length));
  }

  function pinPress(digit){
    if(pinBuffer.length >= 4) return;
    pinBuffer += digit;
    renderPinDots();
    if(pinBuffer.length === 4) setTimeout(handlePinComplete, 150);
  }
  function pinBackspace(){
    pinBuffer = pinBuffer.slice(0, -1);
    renderPinDots();
  }

  async function handlePinComplete(){
    const entered = pinBuffer;
    if(pinMode === 'setup_new'){
      pinFirstEntry = entered;
      pinMode = 'setup_confirm';
      pinBuffer = '';
      renderPinDots();
      document.getElementById('pinModalTitle').textContent = 'Повторите PIN';
      document.getElementById('pinModalSub').textContent = 'Введите те же 4 цифры ещё раз';
      return;
    }
    if(pinMode === 'setup_confirm'){
      if(entered !== pinFirstEntry){
        showPinError('PIN не совпадает, попробуйте снова');
        pinMode = 'setup_new';
        pinFirstEntry = null;
        pinBuffer = '';
        renderPinDots();
        document.getElementById('pinModalTitle').textContent = 'Придумайте PIN';
        document.getElementById('pinModalSub').textContent = '4 цифры для подтверждения переводов';
        return;
      }
      SETTINGS.pinHash = await hashPin(entered);
      saveSettings(SETTINGS);
      closePinModal();
      applySettingsUI();
      showToastMsg('PIN установлен');
      return;
    }
    if(pinMode === 'verify' || pinMode === 'disable'){
      const hash = await hashPin(entered);
      if(hash !== SETTINGS.pinHash){
        showPinError('Неверный PIN');
        pinBuffer = '';
        renderPinDots();
        return;
      }
      if(pinMode === 'disable'){
        delete SETTINGS.pinHash;
        saveSettings(SETTINGS);
        applySettingsUI();
        showToastMsg('PIN отключён');
      }

      const cb = pinSuccessCallback;
      pinSuccessCallback = null;
      closePinModal();
      if(cb) cb();
      return;
    }
  }

  function showPinError(text){
    const sub = document.getElementById('pinModalSub');
    const dots = document.getElementById('pinDots');
    if(sub){ sub.textContent = text; sub.style.color = '#E5484D'; }
    if(dots){ dots.style.animation = 'none'; void dots.offsetWidth; dots.style.animation = 'pinShake 0.35s'; }
    setTimeout(() => { if(sub) sub.style.color = ''; }, 1200);
  }

  function openPinModal(mode){
    pinMode = mode;
    pinBuffer = '';
    pinFirstEntry = null;
    renderPinDots();
    const title = document.getElementById('pinModalTitle');
    const sub = document.getElementById('pinModalSub');
    if(mode === 'setup_new'){ title.textContent = 'Придумайте PIN'; sub.textContent = '4 цифры для подтверждения переводов'; }
    else if(mode === 'verify'){ title.textContent = 'Введите PIN'; sub.textContent = 'Подтвердите перевод'; }
    else if(mode === 'disable'){ title.textContent = 'Введите PIN'; sub.textContent = 'Чтобы отключить защиту'; }
    sub.style.color = '';
    document.getElementById('pinModalBackdrop').classList.add('show');
  }
  function closePinModal(){
    document.getElementById('pinModalBackdrop').classList.remove('show');
    pinBuffer = '';

    pinSuccessCallback = null;
  }

  function togglePinLock(el){
    if(SETTINGS.pinHash){

      openPinModal('disable');
    } else {
      openPinModal('setup_new');
    }
  }

  function requirePinThen(callback){
    if(!SETTINGS.pinHash){ callback(); return; }
    pinSuccessCallback = callback;
    openPinModal('verify');
  }

  function showToastMsg(text){
    let el = document.getElementById('settingsToast');
    if(!el){
      el = document.createElement('div');
      el.id = 'settingsToast';
      el.style.cssText = 'position:fixed; left:50%; bottom:100px; transform:translateX(-50%); background:#4A4A4D; color:#fff; font-size:13px; font-weight:600; padding:10px 18px; border-radius:100px; z-index:999; opacity:0; transition:opacity 0.2s ease; pointer-events:none;';
      document.body.appendChild(el);
    }
    el.textContent = text;
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.opacity = '0'; }, 1800);
  }

  async function submitSend(){
    const errBox = document.getElementById('sendErrorBox');
    errBox.textContent = '';
    const rawAmount = parseFloat(document.getElementById('sendAmountInput').value);
    if(!sendResolvedUser){ errBox.textContent = 'Укажите корректного получателя'; return; }
    if(!rawAmount || rawAmount <= 0){ errBox.textContent = 'Введите сумму'; return; }

    const amount = Math.round(rawAmount * 100) / 100;
    if(Math.abs(rawAmount - amount) > 1e-9){
      errBox.textContent = 'Сумма может содержать не более 2 знаков после запятой';
      return;
    }

    requirePinThen(async () => {
      const btn = document.getElementById('sendSubmitBtn');
      btn.disabled = true; btn.textContent = 'Отправка...';
      try{
        const { transaction } = await apiRequest('/api/wallet/send', { method: 'POST', body: { recipientUserId: sendResolvedUser.userId, amount } });
        const sendInputEl = document.getElementById('sendHandleInput');
        sendInputEl.value = '';
        sendInputEl.style.display = '';
        document.getElementById('sendAmountInput').value = '';
        document.getElementById('sendHandleStatus').innerHTML = '';
        document.getElementById('sendResultsList').innerHTML = '';
        sendResolvedUser = null;
        await loadWalletSummary();
        goTo('home');
        showSendSuccess(transaction);
      }catch(e){
        errBox.textContent = e.data && e.data.error === 'insufficient_funds' ? 'Недостаточно средств' : 'Ошибка перевода';
      }finally{
        btn.disabled = false; btn.textContent = 'Send';
      }
    });
  }

  function showSendSuccess(tx){
    document.getElementById('txModalTitle').textContent = 'Отправлено';
    const date = new Date(tx.createdAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const hash = tx.txHash || '';
    document.getElementById('txModalBody').innerHTML = `
      <div class="tx-modal-center">
        <div class="tx-modal-circle out">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M5 12h14M13 6l6 6-6 6" stroke="#8A8A8E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <div class="tx-modal-big-amount">≈ −${escapeHtml(fmtUsd(tx.amount))}</div>
        <div class="tx-modal-sub-amount">−${escapeHtml(String(Math.round(tx.amount * 100) / 100))} USD</div>
        <div class="tx-status-pill completed"><span class="dot"></span>Completed</div>
      </div>
      <div class="tx-card">
        <div class="tx-detail-row">
          <div class="tx-detail-label">Дата</div>
          <div class="tx-detail-value">${escapeHtml(date)}</div>
        </div>
        <div class="tx-detail-row">
          <div class="tx-detail-label">Статус</div>
          <div class="tx-detail-value green">Completed</div>
        </div>
        <div class="tx-detail-row">
          <div class="tx-detail-label">Получатель</div>
          <div class="tx-detail-value">${escapeHtml(tx.counterparty.display_name || '')}${tx.counterparty.handle ? ' @' + escapeHtml(tx.counterparty.handle) : ''}</div>
        </div>
      </div>
      ${hash ? `<div class="tx-card">
        <div class="tx-detail-row">
          <div class="tx-detail-label">Хэш транзакции</div>
          <div class="tx-detail-value tx-hash-value tx-copy-btn" id="txHashCopyBtn" onclick="copyTxHash('${escapeHtml(hash)}')">
            <span id="txHashText">${escapeHtml(shortHash(hash))}</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" stroke="currentColor" stroke-width="1.8"/></svg>
          </div>
        </div>
      </div>` : ''}
    `;
    document.getElementById('txModalBackdrop').classList.add('show');
  }

  function setBsTab(mode){
    bsMode = mode;
    document.getElementById('bsTabBuy').className = mode === 'buy' ? 'tab-pill' : 'tab-plain';
    document.getElementById('bsTabSell').className = mode === 'sell' ? 'tab-pill' : 'tab-plain';
    document.getElementById('bsAmountLabel').textContent = mode === 'buy' ? 'Amount (USD)' : 'Amount (' + document.getElementById('bsAssetSelect').value + ')';
    document.getElementById('bsSubmitBtn').textContent = mode === 'buy' ? 'Buy' : 'Sell';

    document.getElementById('bsMaxBtn').style.display = mode === 'sell' ? '' : 'none';
    updateBsPreview();
    requestAnimationFrame(() => requestAnimationFrame(moveBsTabPillBg));
  }

  function getHoldingAmount(symbol){
    if(!walletSummary || !walletSummary.holdings) return 0;
    const h = walletSummary.holdings.find(x => x.symbol === symbol);
    return h ? Number(h.amount) || 0 : 0;
  }
  async function fillBsMaxAmount(){
    const symbol = document.getElementById('bsAssetSelect').value;

    if(!walletSummary){
      try{ await loadWalletSummary(); }catch(e){  }
    }
    const max = getHoldingAmount(symbol);
    const input = document.getElementById('bsAmountInput');

    input.value = max > 0 ? String(Number(max.toFixed(8))) : '0';
    updateBsPreview();
  }
  function moveBsTabPillBg(){
    const active = document.querySelector('#bsTabsRow .tab-pill');
    const bg = document.getElementById('bsTabPillBg');
    const row = document.getElementById('bsTabsRow');
    if(!active || !bg || !row) return;
    bg.style.width = active.offsetWidth + 'px';
    bg.style.height = active.offsetHeight + 'px';
    bg.style.top = active.offsetTop + 'px';
    bg.style.transform = 'translateX(' + active.offsetLeft + 'px)';
  }
  async function updateBsPreview(){
    const symbol = document.getElementById('bsAssetSelect').value;
    document.getElementById('bsAmountLabel').textContent = bsMode === 'buy' ? 'Amount (USD)' : 'Amount (' + symbol + ')';
    const amount = parseFloat(document.getElementById('bsAmountInput').value);
    const preview = document.getElementById('bsPreview');
    if(!amount || amount <= 0){ preview.textContent = ''; return; }
    try{
      if(!livePricesCache) livePricesCache = (await apiRequest('/api/wallet/prices')).prices;
      const priceInfo = livePricesCache.find(p => p.symbol === symbol);
      if(!priceInfo) return;
      if(bsMode === 'buy'){
        preview.textContent = `≈ ${fmtCrypto(amount / priceInfo.price)} ${symbol} @ ${fmtUsd(priceInfo.price)}`;
      }else{
        preview.textContent = `≈ ${fmtUsd(amount * priceInfo.price)} @ ${fmtUsd(priceInfo.price)}`;
      }
    }catch(e){  }
  }
  async function submitBuySell(){
    const errBox = document.getElementById('bsErrorBox');
    errBox.textContent = '';
    const symbol = document.getElementById('bsAssetSelect').value;
    const amount = parseFloat(document.getElementById('bsAmountInput').value);
    if(!amount || amount <= 0){ errBox.textContent = 'Введите сумму'; return; }

    const btn = document.getElementById('bsSubmitBtn');
    btn.disabled = true;
    try{
      if(bsMode === 'buy'){
        await apiRequest('/api/wallet/buy', { method: 'POST', body: { symbol, usdAmount: amount } });
      }else{
        await apiRequest('/api/wallet/sell', { method: 'POST', body: { symbol, cryptoAmount: amount } });
      }
      document.getElementById('bsAmountInput').value = '';
      document.getElementById('bsPreview').textContent = '';
      await loadWalletSummary();
      goTo('home');
    }catch(e){
      const code = e.data && e.data.error;
      errBox.textContent = code === 'insufficient_funds' ? 'Недостаточно USD'
        : code === 'insufficient_crypto' ? 'Недостаточно монет'
        : code === 'amount_too_small' ? 'Слишком маленькая сумма (минимум $0.01)'
        : 'Ошибка операции';
    }finally{
      btn.disabled = false;
      btn.textContent = bsMode === 'buy' ? 'Buy' : 'Sell';
    }
  }

  async function updateSwapPreview(){
    const from = document.getElementById('swapFromAsset').value;
    const to = document.getElementById('swapToAsset').value;
    const amount = parseFloat(document.getElementById('swapFromAmount').value);
    const toInput = document.getElementById('swapToAmount');
    if(!amount || amount <= 0 || from === to){ toInput.value = ''; return; }
    try{
      if(!livePricesCache) livePricesCache = (await apiRequest('/api/wallet/prices')).prices;
      const fromP = livePricesCache.find(p => p.symbol === from);
      const toP = livePricesCache.find(p => p.symbol === to);
      if(!fromP || !toP) return;
      toInput.value = fmtCrypto((amount * fromP.price) / toP.price);
    }catch(e){  }
  }
  async function submitSwap(){
    const errBox = document.getElementById('swapErrorBox');
    errBox.textContent = '';
    const fromSymbol = document.getElementById('swapFromAsset').value;
    const toSymbol = document.getElementById('swapToAsset').value;
    const fromAmount = parseFloat(document.getElementById('swapFromAmount').value);
    if(fromSymbol === toSymbol){ errBox.textContent = 'Выберите разные активы'; return; }
    if(!fromAmount || fromAmount <= 0){ errBox.textContent = 'Введите сумму'; return; }

    const btn = document.getElementById('swapSubmitBtn');
    btn.disabled = true; btn.textContent = 'Обмен...';
    try{
      await apiRequest('/api/wallet/swap', { method: 'POST', body: { fromSymbol, toSymbol, fromAmount } });
      document.getElementById('swapFromAmount').value = '';
      document.getElementById('swapToAmount').value = '';
      await loadWalletSummary();
      goTo('home');
    }catch(e){
      const code = e.data && e.data.error;
      errBox.textContent = code === 'insufficient_crypto' ? 'Недостаточно монет'
        : code === 'amount_too_small' ? 'Слишком маленькая сумма для обмена'
        : 'Ошибка обмена';
    }finally{
      btn.disabled = false; btn.textContent = 'Swap';
    }
  }

  let _pepeLottieSeq = 0;
  let _pepeLottieDataPromise = null;

  const _pepeLottieRegistry = new Map();
  let _pepeLottieObserver = null;

  function getPlushPepeLottieData(){
    if(!_pepeLottieDataPromise){
      _pepeLottieDataPromise = fetch('assets/plush-pepe.json')
        .then(r => r.json())
        .catch(e => { console.error('plush-pepe.json load failed', e); _pepeLottieDataPromise = null; throw e; });
    }
    return _pepeLottieDataPromise;
  }

  function getPepeLottieObserver(){
    if(_pepeLottieObserver) return _pepeLottieObserver;
    if(typeof IntersectionObserver === 'undefined') return null;

    _pepeLottieObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const anim = _pepeLottieRegistry.get(entry.target.id);
        if(!anim) return;
        if(entry.isIntersecting) anim.play(); else anim.pause();
      });
    }, { threshold: 0.01 });
    return _pepeLottieObserver;
  }

  function destroyPepeLottie(containerId){
    const anim = _pepeLottieRegistry.get(containerId);
    if(anim){
      try{ anim.destroy(); }catch(e){}
      _pepeLottieRegistry.delete(containerId);
    }
  }

  function plushPepeSvg(){
    const uid = 'pepeLottie_' + (++_pepeLottieSeq);

    const html = `<div id="${uid}" class="pepe-lottie">
      <img class="pepe-lottie-static" src="assets/plush-pepe-static.svg" alt="">
      <div class="pepe-lottie-anim" id="${uid}_anim"></div>
    </div>`;
    requestAnimationFrame(() => mountPlushPepeLottie(uid));
    return html;
  }

  function mountPlushPepeLottie(containerId){
    const wrap = document.getElementById(containerId);
    const animEl = document.getElementById(containerId + '_anim');
    if(!wrap || !animEl || typeof lottie === 'undefined') return;
    getPlushPepeLottieData().then(animationData => {

      if(!document.body.contains(animEl)) return;

      destroyPepeLottie(containerId);
      try{
        const anim = lottie.loadAnimation({
          container: animEl,
          renderer: 'svg',
          loop: true,
          autoplay: true,
          animationData
        });
        anim.addEventListener('DOMLoaded', () => { wrap.classList.add('pepe-lottie-ready'); });
        _pepeLottieRegistry.set(containerId, anim);
        const observer = getPepeLottieObserver();
        if(observer) observer.observe(wrap);
      }catch(e){ console.error('plush-pepe lottie failed', e); }
    }).catch(() => {});
  }

  function cleanupDetachedPepeLottie(){
    _pepeLottieRegistry.forEach((anim, containerId) => {
      const el = document.getElementById(containerId);
      if(!el || !document.body.contains(el)) destroyPepeLottie(containerId);
    });
  }

  const NFT_CATALOG_ICONS = { plush_pepe: plushPepeSvg };

  let nftCatalogCache = [];
  let myNftsCache = [];
  let pendingBuyNftId = null;
  let activeNftDetail = null;

  async function loadNftCatalog(){
    try{
      const { items } = await apiRequest('/api/wallet/nft/catalog');
      nftCatalogCache = items;
    }catch(e){ console.error('loadNftCatalog failed', e); }
  }

  async function loadMyNfts(){
    try{
      const { items } = await apiRequest('/api/wallet/nft/list');
      myNftsCache = items;
      renderNftGrid();
    }catch(e){ console.error('loadMyNfts failed', e); }
  }

  function renderNftGrid(){
    const grid = document.getElementById('nftGrid');
    if(!grid) return;

    const ownedHtml = myNftsCache.map(nft => {
      const iconFn = NFT_CATALOG_ICONS[nft.nftId] || plushPepeSvg;
      return `<div class="nft-card">
        <div class="pepe-stage nft-card-stage">${iconFn()}</div>
        <div class="nft-card-name">${escapeHtml(nft.name)}</div>
        <div class="nft-card-sub">#${nft.editionNumber}</div>
        ${nft.isWorn ? '<div class="nft-worn-badge">В профиле</div>' : ''}
      </div>`;
    }).join('');

    Array.from(grid.querySelectorAll('.pepe-lottie')).forEach(el => destroyPepeLottie(el.id));
    if(!ownedHtml){
      grid.className = 'empty-state';
      grid.innerHTML = `
        <div class="empty-state-ico"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="18" height="18" rx="4" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="9" r="2" stroke="currentColor" stroke-width="1.6"/><path d="M21 15l-5-5-9 9" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
        <div class="empty-state-title">Пока нет NFT</div>
        <div class="empty-state-sub">Подарки можно купить за Stars в Telegram</div>
      `;
    } else {
      grid.className = 'nft-grid';
      grid.innerHTML = ownedHtml;
    }
  }

  let historyTxCache = [];

  const TX_ICONS = {
    out: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 19V5M12 5L6 11M12 5l6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    in: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M12 19l-6-6M12 19l6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    swap: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M7 8l-4 4 4 4M17 8l4 4-4 4M3 12h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  function txDisplayKind(tx){
    if(tx.kind === 'transfer_out') return 'out';
    if(tx.kind === 'transfer_in') return 'in';

    if(tx.kind === 'admin_adjust') return Number(tx.amount) < 0 ? 'out' : 'in';
    if(tx.kind === 'nft_buy') return 'out';
    if(tx.kind === 'salary') return 'in';
    return 'swap';
  }

  function fmtDayLabel(dateStr){
    const d = new Date(dateStr);
    const today = new Date();
    const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
    const sameDay = (a,b) => a.toDateString() === b.toDateString();
    if(sameDay(d, today)) return 'Сегодня';
    if(sameDay(d, yesterday)) return 'Вчера';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }

  async function loadHistory(){
    try{
      const { transactions } = await apiRequest('/api/wallet/history');
      historyTxCache = transactions;
      const emptyEl = document.getElementById('historyEmpty');
      const listEl = document.getElementById('historyList');
      if(!transactions.length){ emptyEl.style.display = 'flex'; listEl.innerHTML = ''; return; }
      emptyEl.style.display = 'none';

      const groups = [];
      let lastLabel = null;
      for(const tx of transactions){
        const label = fmtDayLabel(tx.created_at);
        if(label !== lastLabel){ groups.push({ label, items: [] }); lastLabel = label; }
        groups[groups.length - 1].items.push(tx);
      }

      listEl.innerHTML = groups.map(g => `
        <div class="tx-group-label">${escapeHtml(g.label)}</div>
        ${g.items.map(tx => {
          const kind = txDisplayKind(tx);
          const isOut = kind === 'out';
          const isIn = kind === 'in';
          let title, sub;
          if(tx.kind === 'admin_adjust'){ title = tx.note || 'Корректировка'; sub = 'Администратор'; }
          else if(tx.kind === 'nft_buy'){ title = tx.note || 'Покупка NFT'; sub = 'NFT'; }
          else if(tx.kind === 'salary'){ title = tx.note || 'Зарплата'; sub = 'Фракция'; }
          else if(isOut){ title = 'Отправлено'; sub = tx.counterparty_handle ? '@' + tx.counterparty_handle : (tx.counterparty_name || '—'); }
          else if(isIn){ title = 'Получено'; sub = tx.counterparty_handle ? '@' + tx.counterparty_handle : (tx.counterparty_name || '—'); }
          else { title = tx.note || 'Обмен'; sub = tx.asset; }
          const sign = isOut ? '−' : (isIn ? '+' : '');

          const absAmount = Math.abs(Number(tx.amount));
          const amountStr = tx.asset === 'USD' ? fmtUsd(absAmount) : fmtCrypto(absAmount) + ' ' + tx.asset;
          return `<div class="tx-row" onclick="openTxModal(${tx.id})">
            <div class="tx-icon ${kind}">${TX_ICONS[kind]}</div>
            <div class="tx-info">
              <div class="tx-title">${escapeHtml(title)}</div>
              <div class="tx-meta">${escapeHtml(sub)}</div>
            </div>
            <div class="tx-values">
              <div class="tx-amount ${isIn ? 'in' : 'out'}">${sign}${escapeHtml(amountStr)}</div>
              <div class="tx-time">${fmtTime(tx.created_at)}</div>
            </div>
            <div class="tx-chevron"><svg width="8" height="14" viewBox="0 0 8 14" fill="none"><path d="M1 1l6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
          </div>`;
        }).join('')}
      `).join('');
    }catch(e){ console.error('loadHistory failed', e); }
  }

  function shortHash(hash){
    if(!hash) return '—';
    return hash.slice(0, 10) + '…' + hash.slice(-8);
  }

  function openTxModal(txId){
    const tx = historyTxCache.find(t => t.id === txId);
    if(!tx) return;

    const kind = txDisplayKind(tx);
    const isOut = kind === 'out';
    const isIn = kind === 'in';
    const isSwap = kind === 'swap';
    const isAdminAdjust = tx.kind === 'admin_adjust';
    const isNftBuy = tx.kind === 'nft_buy';
    const isSalary = tx.kind === 'salary';

    const absAmount = Math.abs(Number(tx.amount));
    const amountStr = tx.asset === 'USD' ? fmtUsd(absAmount) : fmtCrypto(absAmount) + ' ' + tx.asset;
    const sign = isOut ? '−' : (isIn ? '+' : '');
    const completed = tx.status !== 'pending';

    const titles = { out: isAdminAdjust ? 'Корректировка' : (isNftBuy ? 'Покупка NFT' : 'Отправлено'), in: isAdminAdjust ? 'Корректировка' : (isSalary ? 'Зарплата' : 'Получено'), swap: 'Обмен' };
    document.getElementById('txModalTitle').textContent = titles[kind] || 'Операция';

    const date = new Date(tx.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const hash = tx.tx_hash || '';

    const circleIcons = {
      out: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M5 12h14M13 6l6 6-6 6" stroke="#8A8A8E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      in: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M19 12H5M11 18l-6-6 6-6" stroke="#34C759" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      swap: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4" stroke="#8A8A8E" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    };

    const subAmount = isSwap && tx.note
      ? tx.note
      : (tx.asset === 'USD' ? `${sign}${absAmount.toFixed(2)} USD` : `${sign}${fmtCrypto(absAmount)} ${tx.asset}`);

    const rows = [];
    rows.push(['Дата', date]);
    rows.push(['Статус', completed ? '<span class="green">Completed</span>' : '<span style="color:#FF9F0A">Pending</span>']);
    if(isAdminAdjust){
      rows.push(['Детали', escapeHtml(tx.note || 'Корректировка администратором')]);
    } else if(isNftBuy){
      rows.push(['Детали', escapeHtml(tx.note || 'Покупка NFT')]);
    } else if(isSalary){
      rows.push(['Детали', escapeHtml(tx.note || 'Выплата зарплаты фракцией')]);
    } else if(isOut || isIn){
      const label = isIn ? 'Отправитель' : 'Получатель';
      rows.push([label, `@${escapeHtml(tx.counterparty_handle || '—')}`]);
    }
    if(isSwap && tx.note) rows.push(['Детали', escapeHtml(tx.note)]);

    document.getElementById('txModalBody').innerHTML = `
      <div class="tx-modal-center">
        <div class="tx-modal-circle ${kind}">${circleIcons[kind] || ''}</div>
        <div class="tx-modal-big-amount${isIn ? ' in' : ''}">≈ ${sign}${escapeHtml(amountStr)}</div>
        <div class="tx-modal-sub-amount">${escapeHtml(subAmount)}</div>
        <div class="tx-status-pill ${completed ? 'completed' : 'pending'}">
          <span class="dot"></span>${completed ? 'Completed' : 'Pending'}
        </div>
      </div>
      <div class="tx-card">
        ${rows.map(([label, value]) => `
          <div class="tx-detail-row">
            <div class="tx-detail-label">${escapeHtml(label)}</div>
            <div class="tx-detail-value">${value}</div>
          </div>`).join('')}
      </div>
      ${hash ? `<div class="tx-card">
        <div class="tx-detail-row">
          <div class="tx-detail-label">Хэш транзакции</div>
          <div class="tx-detail-value tx-hash-value tx-copy-btn" id="txHashCopyBtn" onclick="copyTxHash('${escapeHtml(hash)}')">
            <span id="txHashText">${escapeHtml(shortHash(hash))}</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" stroke="currentColor" stroke-width="1.8"/></svg>
          </div>
        </div>
      </div>` : ''}
    `;

    document.getElementById('txModalBackdrop').classList.add('show');
  }

  function shareTxModal(){

    const body = document.getElementById('txModalBody');
    const title = document.getElementById('txModalTitle').textContent;
    const amount = body.querySelector('.tx-modal-big-amount');
    const text = title + (amount ? ': ' + amount.textContent : '');
    if(navigator.share){ navigator.share({ title: 'Wallet', text }); }
    else { showToastMsg('Скопировано'); navigator.clipboard && navigator.clipboard.writeText(text).catch(()=>{}); }
  }

  function closeTxModal(){
    document.getElementById('txModalBackdrop').classList.remove('show');
  }

  function copyTxHash(hash){
    if(!hash) return;
    const btn = document.getElementById('txHashCopyBtn');
    const finish = () => {
      if(!btn) return;
      document.getElementById('txHashText').textContent = 'Скопировано';
      btn.classList.add('copied');
      setTimeout(() => {
        if(document.getElementById('txHashText')) document.getElementById('txHashText').textContent = shortHash(hash);
        if(btn) btn.classList.remove('copied');
      }, 1200);
    };
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(hash).then(finish).catch(finish);
    } else {
      finish();
    }
  }

  (function wakeUpServer(){
    fetch(API_BASE + '/health', { method: 'GET', cache: 'no-store' }).catch(() => {});
  })();

  (async function initWallet(){
    try{
      const tg0 = window.Telegram && window.Telegram.WebApp;
      if(tg0){ tg0.ready(); tg0.expand(); }
    } catch(e) { console.warn('[init] tg.ready/expand failed', e); }
    try{
      await ensureAuth();
      await Promise.all([loadWalletSummary(), loadMyHandle(), loadNotifSettings(), loadNftCatalog(), loadMyNfts()]);
      startPriceAutoRefresh();
      applySettingsUI();
    }catch(e){
      console.error('wallet init failed', e);
    }
  })();

  function goTo(name){
    const current = document.querySelector('.screen.active');
    const next = document.getElementById('screen-' + name);
    if(current === next) return;

    const goingHome = name === 'home';
    if(name === 'settings') applySettingsUI();

    if(current){
      current.classList.remove('active', 'enter-forward', 'enter-back');
    }

    next.classList.add('active');

    next.classList.remove('enter-forward', 'enter-back');
    void next.offsetWidth;
    next.classList.add(goingHome ? 'enter-back' : 'enter-forward');

    next.querySelectorAll('.token-row, .field-card').forEach(el => {
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    });

    document.querySelectorAll('.nav-item').forEach((n,i)=> {
      const idx = navIndexForScreen(name);
      if(idx === null) return;
      n.classList.toggle('active', i === idx);
    });
    updateNavPill();

    if(name === 'history') loadHistory();
    if(name === 'buysell'){ livePricesCache = null; setBsTab('buy'); }
    if(name === 'swap'){ livePricesCache = null; document.getElementById('swapToAmount').value = ''; }
  }

  function navIndexForScreen(name){

    const map = { home: 0, history: 1, buysell: 2, receive: 3, settings: 4 };
    return name in map ? map[name] : null;
  }

  function updateNavPill(){
    const pill = document.getElementById('navPillBg');
    const activeIndex = Array.from(document.querySelectorAll('.nav-item')).findIndex(n => n.classList.contains('active'));
    if(activeIndex === -1){
      pill.style.opacity = '0';
      return;
    }
    pill.style.opacity = '1';
    pill.style.transform = 'translateX(' + (activeIndex * 100) + '%)';
  }

  function setTab(name){
    document.getElementById('tabCrypto').className = name==='crypto' ? 'tab-pill' : 'tab-plain';
    document.getElementById('tabNFTs').className = name==='nfts' ? 'tab-pill' : 'tab-plain';
    document.getElementById('tabTokens').className = name==='tokens' ? 'tab-pill' : 'tab-plain';

    ['crypto','nfts','tokens'].forEach(n => {
      const panel = document.getElementById('panel-' + n);
      if(!panel) return;
      if(n === name){ panel.classList.add('active'); }
      else{ panel.classList.remove('active'); }
    });

    moveTabPillBg();
  }

  function moveTabPillBg(){
    const active = document.querySelector('#tabsRow .tab-pill');
    const bg = document.getElementById('tabPillBg');
    const row = document.getElementById('tabsRow');
    if(!active || !bg || !row) return;
    bg.style.width = active.offsetWidth + 'px';
    bg.style.height = active.offsetHeight + 'px';
    bg.style.top = active.offsetTop + 'px';
    bg.style.transform = 'translateX(' + active.offsetLeft + 'px)';
  }
  window.addEventListener('resize', moveTabPillBg);
  function updateClock(){
    const now = new Date();
    document.getElementById('clock').textContent = now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0');
  }
  updateClock();

  window.addEventListener('message', function(e){
    if(e.data && e.data.type === 'sync-clock'){
      document.getElementById('clock').textContent = e.data.time;
    }

    if(e.data && e.data.type === 'app-opened'){
      loadMyHandle();
      loadWalletSummary();
    }
  });

  updateNavPill();
  requestAnimationFrame(() => requestAnimationFrame(moveTabPillBg));
  setTimeout(moveTabPillBg, 300);
  document.addEventListener('visibilitychange', () => {
    if(!document.hidden){
      moveTabPillBg();

      const active = document.querySelector('.screen.active');
      if(active){
        active.style.animation = 'none';
        void active.offsetWidth;
        active.style.animation = '';
      }
    }
  });

  document.addEventListener('selectstart', function(e){
    const tag = e.target && e.target.tagName;
    if(tag === 'INPUT' || tag === 'TEXTAREA') return;
    e.preventDefault();
  });
  document.addEventListener('contextmenu', function(e){
    const tag = e.target && e.target.tagName;
    if(tag === 'INPUT' || tag === 'TEXTAREA') return;
    e.preventDefault();
  });

  window.clearSendRecipient = clearSendRecipient;
  window.closePinModal = closePinModal;
  window.closeTxModal = closeTxModal;
  window.copySettingsHandle = copySettingsHandle;
  window.copyTxHash = copyTxHash;
  window.fillBsMaxAmount = fillBsMaxAmount;
  window.goTo = goTo;
  window.onSendHandleInput = onSendHandleInput;
  window.openTxModal = openTxModal;
  window.pinBackspace = pinBackspace;
  window.pinPress = pinPress;
  window.setBsTab = setBsTab;
  window.setTab = setTab;
  window.shareTxModal = shareTxModal;
  window.submitBuySell = submitBuySell;
  window.submitSend = submitSend;
  window.submitSwap = submitSwap;
  window.togglePinLock = togglePinLock;
  window.toggleSetting = toggleSetting;
  window.updateBsPreview = updateBsPreview;
  window.updateSwapPreview = updateSwapPreview;
})();
