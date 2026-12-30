(function () {

  const API_BASE = window.CotphoneApiBase;

  (function(){ fetch(API_BASE + '/health', {method:'GET', cache:'no-store'}).catch(()=>{}); })();

  let AUTH_TOKEN = null;
  let currentUser = null;
  let myProfile = null;
  let activeChatId = null;
  let activeChatOther = null;
  let chatsCache = [];
  let oldestMsgId = null;
  let hasOlderMessages = false;
  let ws = null;
  let wsReconnectTimer = null;
  let typingTimer = null;
  let typingShownFor = {};

  function updateClock(){
    const now = new Date();
    const t = now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0');
    document.querySelectorAll('.status-bar .time').forEach(el => { el.textContent = t; });
  }
  updateClock();
  setInterval(updateClock, 15000);
  window.addEventListener('message', e => {
    if(e.data && e.data.type === 'sync-clock'){
      const t = e.data.time;
      document.querySelectorAll('.status-bar .time').forEach(el => { el.textContent = t; });
    }

    if(e.data && e.data.type === 'app-opened'){
      refreshProfileOnAppOpen();
    }

    if(e.data && e.data.type === 'open-chat-by-handle' && e.data.handle){
      const handle = e.data.handle;
      const tryOpen = (attemptsLeft) => {
        if(AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token'){
          openChatByHandle(handle);
        } else if(attemptsLeft > 0){
          setTimeout(() => tryOpen(attemptsLeft - 1), 200);
        } else {
          showToast('Не удалось открыть чат, попробуйте ещё раз');
        }
      };
      tryOpen(15);
    }
  });

  async function refreshProfileOnAppOpen(){
    if(!AUTH_TOKEN || AUTH_TOKEN === 'dev-no-token') return;
    try{
      const data = await apiRequest('/api/telegram/profile');
      myProfile = data.profile;
    }catch(e){
      return;
    }
    const onOnboardScreen = !document.getElementById('screenOnboard').classList.contains('hidden');
    if(onOnboardScreen && myProfile && myProfile.onboarded){
      renderProfileScreen();
      showScreen('screenChats');
      loadChats();
      connectWS();
    } else if(!onOnboardScreen && myProfile && myProfile.onboarded){
      renderProfileScreen();
    }
  }

  function applyDarkMode(on){
    document.documentElement.classList.toggle('dark', on);
    const toggle = document.getElementById('darkToggle');
    if(toggle) toggle.classList.toggle('on', on);
    try{ localStorage.setItem('tg-dark-mode', on ? '1' : '0'); }catch(e){}
  }
  function toggleDarkMode(){
    applyDarkMode(!document.documentElement.classList.contains('dark'));
  }
  (function initDarkMode(){
    let saved = '0';
    try{ saved = localStorage.getItem('tg-dark-mode') || '0'; }catch(e){}
    applyDarkMode(saved === '1');
  })();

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

  async function apiRequest(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if(AUTH_TOKEN) headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;
    const res = await fetch(API_BASE + path, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if(!res.ok){
      if (res.status === 403 && data && data.error === 'banned') {
        showBannedOverlay(data.reason);
      }
      const err = new Error((data && data.error) || ('http_' + res.status));
      err.status = res.status;
      err.data = data;
      throw err;
    }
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

  async function uploadImage(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + '/api/upload/image');
      if(AUTH_TOKEN) xhr.setRequestHeader('Authorization', 'Bearer ' + AUTH_TOKEN);
      xhr.upload.onprogress = (e) => {
        if(e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        let data = {};
        try{ data = JSON.parse(xhr.responseText); }catch(e){}
        if(xhr.status >= 200 && xhr.status < 300) resolve(data.url);
        else reject(new Error(data.error || 'upload_failed'));
      };
      xhr.onerror = () => reject(new Error('network_error'));
      const fd = new FormData();
      fd.append('image', file);
      xhr.send(fd);
    });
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
    const data = await apiRequest('/api/auth/telegram', { method: 'POST', body: { initData } });
    AUTH_TOKEN = data.token;
    try{
      localStorage.setItem('tg-token', AUTH_TOKEN);

      localStorage.setItem('tg-token-owner', data.user.tg_id != null ? String(data.user.tg_id) : '');
    }catch(e){}
    return data.user;
  }

  async function restoreSession() {
    try{
      const saved = localStorage.getItem('tg-token');
      if(!saved) return null;

      const initData = await getInitData();
      const currentTgId = peekTgIdFromInitData(initData);
      const savedOwnerTgId = localStorage.getItem('tg-token-owner');
      if (currentTgId && savedOwnerTgId && currentTgId !== savedOwnerTgId) {
        try{
          localStorage.removeItem('tg-token');
          localStorage.removeItem('tg-token-owner');
        }catch(ex){}
        return null;
      }

      AUTH_TOKEN = saved;
      const data = await apiRequest('/api/auth/me');

      if (savedOwnerTgId && data.user && data.user.tg_id != null && String(data.user.tg_id) !== savedOwnerTgId) {
        AUTH_TOKEN = null;
        try{
          localStorage.removeItem('tg-token');
          localStorage.removeItem('tg-token-owner');
        }catch(ex){}
        return null;
      }

      return data.user;
    } catch(e) {

      if (!e || !e.status || e.status === 401 || e.status === 403) {
        AUTH_TOKEN = null;
        try{
          localStorage.removeItem('tg-token');
          localStorage.removeItem('tg-token-owner');
        }catch(ex){}
      }
      return null;
    }
  }

  async function ensureAuth() {
    let user = await restoreSession();
    if(!user) {
      try {
        user = await loginWithTelegram();
      } catch(e) {

        console.warn('[auth] no Telegram WebApp context – dev mode');
        AUTH_TOKEN = 'dev-no-token';
        user = { id: 0, first_name: 'Demo', is_admin: false };
      }
    }
    return user;
  }

  function connectWS() {
    if(!AUTH_TOKEN || AUTH_TOKEN === 'dev-no-token') return;

    if(ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    if(wsReconnectTimer){ clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }

    const wsUrl = API_BASE.replace(/^http/, 'ws') + '/ws';
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token: AUTH_TOKEN }));

      if(activeChatId) syncActiveChatMessages(activeChatId);
    };

    ws.onmessage = (e) => {
      let msg;
      try{ msg = JSON.parse(e.data); }catch(ex){ return; }
      if(window.TGX_onWS && window.TGX_onWS(msg)) return;

      if(msg.type === 'auth_ok') {
        console.log('[ws] authenticated as', msg.userId);
      }

      if(msg.type === 'message') {

        const chat = chatsCache.find(c => Number(c.chat_id) === Number(msg.chatId));
        if(chat){
          chat.last_text = msg.message.text;
          chat.last_photo = msg.message.photo_url;
          chat.last_sent_at = msg.message.sent_at;
          chat.last_sender_id = msg.message.sender_id;
          chat.last_sender_name = msg.message.sender_name;
          chat.last_voice = !!msg.message.voice_url;
          chat.last_system = !!msg.message.system;

          if(msg.message.sender_id !== (myProfile && myProfile.user_id) && Number(activeChatId) !== Number(msg.chatId)){
            chat.unread_count = (parseInt(chat.unread_count) || 0) + 1;
          }
          renderChats();
        } else {

          loadChats();
        }

        if(Number(activeChatId) === Number(msg.chatId)) {

          if(msg.message.sender_id !== (myProfile && myProfile.user_id)) {
            appendIncomingMessage(msg.message);
          }

          syncActiveChatMessages(activeChatId);

          if(ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'read', chatId: activeChatId }));
          }

          removeTyping(msg.chatId);
        }
      }

      if(msg.type === 'typing' && Number(msg.chatId) === Number(activeChatId) && msg.userId !== (myProfile && myProfile.user_id)) {
        showTyping(msg.chatId);
      }
      if(msg.type === 'stop_typing' && Number(msg.chatId) === Number(activeChatId)) {
        removeTyping(msg.chatId);
      }

      if(msg.type === 'read' && activeChatId !== null && Number(activeChatId) === Number(msg.chatId)) {

        document.querySelectorAll('#messagesArea .msg-check:not(.read)').forEach(el => {
          el.classList.add('read', 'check-pop');
        });
      }

      if(msg.type === 'presence') {
        const chat = chatsCache.find(c => c.other_user_id === msg.userId);
        if(chat){ chat.other_online = msg.online; renderChats(); }
        if(activeChatOther && activeChatOther.other_user_id === msg.userId) {
          activeChatOther.other_online = msg.online;
          updateChatHeaderStatus();
        }
      }
    };

    ws.onclose = () => {
      ws = null;

      if(wsReconnectTimer) clearTimeout(wsReconnectTimer);
      wsReconnectTimer = setTimeout(() => { if(AUTH_TOKEN) connectWS(); }, 3000);
    };

    ws.onerror = () => { ws.close(); };
  }

  function showTyping(chatId) {
    if(typingShownFor[chatId]) {
      clearTimeout(typingShownFor[chatId]);
      typingShownFor[chatId] = setTimeout(() => removeTyping(chatId), 4500);
      return;
    }
    const area = document.getElementById('messagesArea');
    let t = document.getElementById('typingIndicator');
    if(!t){
      t = document.createElement('div');
      t.className = 'typing-indicator';
      t.id = 'typingIndicator';
      t.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
      area.appendChild(t);
      area.scrollTop = area.scrollHeight;
    }
    typingShownFor[chatId] = setTimeout(() => removeTyping(chatId), 4500);
  }

  function removeTyping(chatId) {
    const t = document.getElementById('typingIndicator');
    if(t){ t.classList.add('leaving'); setTimeout(() => t.remove(), 180); }
    if(typingShownFor[chatId]){ clearTimeout(typingShownFor[chatId]); delete typingShownFor[chatId]; }
  }

  let lastTypingSentAt = 0;
  function notifyTyping(){
    if(!ws || ws.readyState !== WebSocket.OPEN || !activeChatId) return;

    const now = Date.now();
    if(now - lastTypingSentAt < 2000) return;
    lastTypingSentAt = now;
    ws.send(JSON.stringify({ type: 'typing', chatId: activeChatId }));
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if(ws && ws.readyState === WebSocket.OPEN && activeChatId)
        ws.send(JSON.stringify({ type: 'stop_typing', chatId: activeChatId }));
    }, 3000);
  }

  const AVATAR_COLORS = ['#2AABEE','#E91E63','#4CAF50','#FF9500','#9C27B0','#00BCD4','#FF6B35','#607D8B','#673AB7','#F44336'];
  function colorForId(id){ return AVATAR_COLORS[(id || 0) % AVATAR_COLORS.length]; }
  function initialsFor(name){ return (name || '?').split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase(); }
  function avatarHtml(url, name, userId, size=54, cls=''){
    if(url) return `<img src="${API_BASE}${url}" alt="" onerror="this.style.display='none'">`;
    const bg = colorForId(userId);
    return `<span style="font-size:${size*0.37}px;">${escapeHtml(initialsFor(name))}</span>`;
  }
  function avatarStyle(url, name, userId){
    if(url) return '';
    return `background:${colorForId(userId)};`;
  }

  let loadChatsSeq = 0;
  async function loadChats(){
    const seq = ++loadChatsSeq;
    try {
      const data = await apiRequest('/api/telegram/chats');
      if(seq !== loadChatsSeq) return;
      chatsCache = data.chats || [];

      if(chatsCache.some(c => c.other_has_nft && c.other_nft_model_slug) && !nftUpgradeManifestCache){
        try{ await getNftUpgradeManifest(); }catch(e){  }
        if(seq !== loadChatsSeq) return;
      }
      renderChats();
    } catch(e) {
      console.error('[loadChats]', e);
    }
  }

  function modelDataUrlFromCache(modelSlug){
    if(!modelSlug || !nftUpgradeManifestCache) return null;
    const model = findManifestItem(nftUpgradeManifestCache.models, modelSlug);
    return model ? model.dataUrl : null;
  }

  function fmtTime(iso){
    if(!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const diffDays = Math.floor((now - d) / 86400000);
    if(diffDays === 0) return d.getHours() + ':' + String(d.getMinutes()).padStart(2,'0');
    if(diffDays < 7) return ['вс','пн','вт','ср','чт','пт','сб'][d.getDay()];
    return d.getDate() + '.' + String(d.getMonth()+1).padStart(2,'0');
  }

  function buildChatItemContent(div, c, isNew){
    const isOnline = c.other_online;
    const unread = parseInt(c.unread_count) || 0;

    let previewText = '';
    const bodyText = c.last_text || (c.last_photo ? 'Фото' : (c.last_voice ? 'Голосовое сообщение' : ''));
    if(c.last_system) previewText = c.last_text || '';
    else if(c.last_sender_id === (myProfile && myProfile.user_id)) previewText = 'Вы: ' + bodyText;
    else if(c.kind === 'group' && c.last_sender_name) previewText = c.last_sender_name + ': ' + bodyText;
    else previewText = bodyText;
    if(!c.last_sent_at && c.kind === 'group') previewText = (c.members_count || 0) + ' участников';

    const avStyle = avatarStyle(c.other_avatar, c.other_name, c.other_user_id ?? c.chat_id);
    const timeText = fmtTime(c.last_sent_at);

    if(isNew){
      const badgeHtml = unread > 0 ? `<div class="badge">${unread > 99 ? '99+' : unread}</div>` : '';
      const nftBadgeHtml = c.other_has_nft ? `<span class="chat-nft-badge">${nftBadgeIconSvg(c.other_nft_model_slug, modelDataUrlFromCache(c.other_nft_model_slug))}</span>` : '';
      div.innerHTML = `
        <div class="tg-check"></div>
        <div class="avatar${isOnline?' avatar-online':''}${c.kind === 'group' ? ' avatar-group' : ''}" style="${avStyle}">${avatarHtml(c.other_avatar, c.other_name, c.other_user_id ?? c.chat_id)}</div>
        <div class="chat-main">
          <div class="chat-row1">
            <div class="chat-name-wrap"><div class="chat-name">${escapeHtml(c.other_name)}</div>${nftBadgeHtml}</div>
            <div class="chat-time">${timeText}</div>
          </div>
          <div class="chat-row2">
            <div class="chat-preview">${escapeHtml(previewText)}</div>
            ${badgeHtml}
          </div>
        </div>`;
      return;
    }

    const avatarEl = div.querySelector('.avatar');
    if(avatarEl){
      avatarEl.classList.toggle('avatar-online', !!isOnline);
      avatarEl.setAttribute('style', avStyle);

      const wantHtml = avatarHtml(c.other_avatar, c.other_name, c.other_user_id ?? c.chat_id);
      if(avatarEl._lastAvatarHtml !== wantHtml){
        avatarEl.innerHTML = wantHtml;
        avatarEl._lastAvatarHtml = wantHtml;
      }
    }
    const nameEl = div.querySelector('.chat-name');
    if(nameEl){ const t = escapeHtml(c.other_name); if(nameEl.innerHTML !== t) nameEl.innerHTML = t; }
    const nameWrapEl = div.querySelector('.chat-name-wrap');
    if(nameWrapEl){
      let nftBadgeEl = nameWrapEl.querySelector('.chat-nft-badge');
      if(c.other_has_nft && !nftBadgeEl){
        nftBadgeEl = document.createElement('span');
        nftBadgeEl.className = 'chat-nft-badge';
        nftBadgeEl.innerHTML = nftBadgeIconSvg(c.other_nft_model_slug, modelDataUrlFromCache(c.other_nft_model_slug));
        nameWrapEl.appendChild(nftBadgeEl);
      } else if(!c.other_has_nft && nftBadgeEl){
        nftBadgeEl.remove();
      }
    }
    const timeEl = div.querySelector('.chat-time');
    if(timeEl && timeEl.textContent !== timeText) timeEl.textContent = timeText;
    const previewEl = div.querySelector('.chat-preview');
    if(previewEl){ const t = escapeHtml(previewText); if(previewEl.innerHTML !== t) previewEl.innerHTML = t; }
    const row2 = div.querySelector('.chat-row2');
    let badgeEl = div.querySelector('.badge');
    if(unread > 0){
      const badgeText = unread > 99 ? '99+' : String(unread);
      if(!badgeEl){
        badgeEl = document.createElement('div');
        badgeEl.className = 'badge';
        row2.appendChild(badgeEl);
      }
      if(badgeEl.textContent !== badgeText) badgeEl.textContent = badgeText;
    } else if(badgeEl){
      badgeEl.remove();
    }
  }

  function renderChats(){
    const list = document.getElementById('chatsList');
    const empty = document.getElementById('chatsEmpty');
    // Архив и прочие режимы списка задаёт telegram-plus.js (TGX_filter)
    const visibleChats = chatsCache.filter(c => window.TGX_filter ? window.TGX_filter(c) : !c.archived);

    if(!visibleChats.length){
      Array.from(list.querySelectorAll('.chat-item')).forEach(el => el.remove());
      empty.style.display = 'block';
      if(window.TGX_afterRenderChats) window.TGX_afterRenderChats();
      return;
    }
    empty.style.display = 'none';

    const existingEls = new Map();
    Array.from(list.querySelectorAll('.chat-item')).forEach(el => existingEls.set(String(el.dataset.chatId), el));

    const frag = document.createDocumentFragment();
    let newRowIndex = 0;

    const onChatClick = (c, div) => () => (window.TGX_onChatClick ? window.TGX_onChatClick(c, div) : openChat(c));
    visibleChats.forEach((c) => {
      let div = existingEls.get(String(c.chat_id));
      if(div){
        buildChatItemContent(div, c, false);
        div.onclick = onChatClick(c, div);
        existingEls.delete(String(c.chat_id));
      } else {

        div = document.createElement('div');
        div.className = 'chat-item';
        div.dataset.chatId = c.chat_id;
        div.style.animationDelay = (newRowIndex * 0.025) + 's';
        newRowIndex++;
        div.onclick = onChatClick(c, div);
        buildChatItemContent(div, c, true);
      }
      frag.appendChild(div);
    });

    existingEls.forEach(el => el.remove());

    const desiredOrder = Array.from(frag.childNodes);
    const currentOrder = Array.from(list.querySelectorAll('.chat-item'));
    const orderChanged = desiredOrder.length !== currentOrder.length ||
      desiredOrder.some((el, i) => el !== currentOrder[i]);
    if(orderChanged){
      list.appendChild(frag);
    }
    if(window.TGX_afterRenderChats) window.TGX_afterRenderChats();
  }

  async function openChat(chatOrData) {

    let chatId, other;
    if(chatOrData.chat_id !== undefined){
      chatId = chatOrData.chat_id;
      other = chatOrData;
    } else {
      chatId = chatOrData.chatId;
      other = chatOrData.other;
    }

    activeChatId = chatId;
    try { window.parent.postMessage({ type: 'tg-active-chat', chatId }, window.location.origin); } catch (e) { /* noop */ }
    activeChatOther = other;
    oldestMsgId = null;
    hasOlderMessages = false;

    const avEl = document.getElementById('chatHeaderAvatar');
    avEl.style.cssText = 'background:' + (other.other_avatar ? '' : colorForId(other.other_user_id ?? chatId)) + ';';
    avEl.innerHTML = avatarHtml(other.other_avatar, other.other_name, other.other_user_id ?? chatId, 36);
    if(window.TGX_onOpenChat) window.TGX_onOpenChat(chatId, other);
    document.getElementById('chatHeaderName').textContent = other.other_name || other.other_handle || '—';
    const headerNftBadge = document.getElementById('chatHeaderNftBadge');
    if(headerNftBadge){
      if(other.other_has_nft){
        headerNftBadge.style.display = 'inline-flex';
        headerNftBadge.innerHTML = nftBadgeIconSvg(other.other_nft_model_slug, modelDataUrlFromCache(other.other_nft_model_slug));
      } else {
        headerNftBadge.style.display = 'none';
        headerNftBadge.innerHTML = '';
      }
    }
    updateChatHeaderStatus();

    const area = document.getElementById('messagesArea');
    area.innerHTML = '';
    renderedMsgIds.clear();

    navigate('screenChats', 'screenChat');
    setTimeout(() => document.getElementById('msgInput').focus({preventScroll:true}), 350);

    await loadMessages(chatId, null);

    if(ws && ws.readyState === WebSocket.OPEN){
      ws.send(JSON.stringify({ type: 'read', chatId }));
    }

    const cached = chatsCache.find(c => c.chat_id === chatId);
    if(cached){ cached.unread_count = 0; renderChats(); }
  }

  function updateChatHeaderStatus(){
    const st = document.getElementById('chatHeaderStatus');
    if(activeChatOther && activeChatOther.kind === 'group'){
      const n = parseInt(activeChatOther.members_count, 10) || 0;
      st.textContent = n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'участник' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'участника' : 'участников'));
      st.className = 'chat-header-status offline';
      return;
    }
    if(activeChatOther && activeChatOther.other_online){
      st.textContent = 'в сети'; st.className = 'chat-header-status';
    } else {
      st.textContent = 'был(а) недавно'; st.className = 'chat-header-status offline';
    }
  }

  async function syncActiveChatMessages(chatId){
    try {
      const data = await apiRequest('/api/telegram/chats/' + chatId + '/messages?limit=40');
      const msgs = data.messages || [];
      const area = document.getElementById('messagesArea');
      if(!area) return;
      const wasAtBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 100;
      let addedAny = false;
      msgs.forEach(m => {
        if(renderedMsgIds.has(m.id)) return;

        if(m.sender_id === (myProfile && myProfile.user_id) && (pendingSendCount[chatId] || 0) > 0) return;
        addedAny = true;
        const typing = document.getElementById('typingIndicator');
        const el = buildMessageEl(m, true);
        renderedMsgIds.add(m.id);
        if(typing) area.insertBefore(el, typing);
        else area.appendChild(el);
      });
      if(addedAny && wasAtBottom){
        requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
      }
    } catch(e) {
      console.error('[syncActiveChatMessages]', e);
    }
  }

  async function loadMessages(chatId, beforeId){
    const url = '/api/telegram/chats/' + chatId + '/messages?limit=40' + (beforeId ? '&before=' + beforeId : '');
    try {
      const data = await apiRequest(url);
      const msgs = data.messages || [];

      if(!beforeId){

        const area = document.getElementById('messagesArea');
        area.innerHTML = '';
        renderedMsgIds.clear();
        if(msgs.length >= 40){
          hasOlderMessages = true;
          const loadBtn = document.createElement('div');
          loadBtn.className = 'load-more-btn';
          loadBtn.textContent = '↑ Загрузить ещё';
          loadBtn.onclick = () => loadOlderMessages();
          area.appendChild(loadBtn);
        }
        const dayDiv = document.createElement('div');
        dayDiv.className = 'msg-day';
        dayDiv.innerHTML = '<span>Сегодня</span>';
        area.appendChild(dayDiv);

        msgs.forEach(m => appendMessage(m, false));
        if(msgs.length) oldestMsgId = msgs[0].id;
        area.scrollTop = area.scrollHeight;
      } else {

        const area = document.getElementById('messagesArea');
        const oldScrollHeight = area.scrollHeight;
        const frag = document.createDocumentFragment();
        msgs.forEach(m => {
          const wrap = buildMessageEl(m, false);
          frag.appendChild(wrap);
        });

        const loadBtn = area.querySelector('.load-more-btn');
        if(loadBtn) area.insertBefore(frag, loadBtn.nextSibling);
        else area.insertBefore(frag, area.firstChild);

        area.scrollTop += area.scrollHeight - oldScrollHeight;
        if(msgs.length < 40) {
          hasOlderMessages = false;
          const btn = area.querySelector('.load-more-btn');
          if(btn) btn.remove();
        }
        if(msgs.length) oldestMsgId = msgs[0].id;
      }
    } catch(e) {
      console.error('[loadMessages]', e);
    }
  }

  async function loadOlderMessages(){
    if(!activeChatId || !oldestMsgId) return;
    await loadMessages(activeChatId, oldestMsgId);
  }

  // Цвета имён участников в группах (как в Telegram)
  const NAME_COLORS = ['#e17076','#7bc862','#e5ca77','#65aadd','#a695e7','#ee7aae','#6ec9cb','#faa774'];
  function voiceBars(seed, n){
    let x = Number(seed) || 7, out = '';
    for(let i = 0; i < n; i++){ x = (x * 9301 + 49297) % 233280; out += `<i style="height:${22 + Math.round((x / 233280) * 78)}%"></i>`; }
    return out;
  }
  function fmtDur(sec){ sec = Math.max(0, Math.round(sec || 0)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
  function buildMessageEl(m, isNew){
    const isMine = m.sender_id === (myProfile && myProfile.user_id);
    const wrap = document.createElement('div');
    wrap.dataset.msgId = m.id;
    wrap._msg = m;

    if(m.system){
      wrap.className = 'msg-wrap sys' + (isNew ? ' new-msg' : '');
      wrap.innerHTML = `<div class="msg-system"><span>${escapeHtml(m.text || '')}</span></div>`;
      return wrap;
    }
    wrap.className = 'msg-wrap ' + (isMine ? 'out' : 'in') + (isNew ? ' new-msg' : '');

    const timeStr = m.sent_at ? fmtTime(m.sent_at) : nowTime();
    const checkmarks = isMine ? checkmarkSvg(!!m.read_at) : '';
    const isGroup = activeChatOther && activeChatOther.kind === 'group';
    const sender = (!isMine && isGroup && m.sender_name)
      ? `<div class="msg-sender" style="color:${NAME_COLORS[(Number(m.sender_id) || 0) % NAME_COLORS.length]}">${escapeHtml(m.sender_name)}</div>` : '';
    const fwd = m.fwd_name ? `<div class="msg-fwd">Переслано от <b>${escapeHtml(m.fwd_name)}</b></div>` : '';
    let reply = '';
    if(m.reply_to_id){
      const rt = m.reply_deleted ? 'Удалённое сообщение' : (m.reply_text || (m.reply_photo ? 'Фото' : (m.reply_voice ? 'Голосовое сообщение' : '')));
      reply = `<div class="msg-reply" data-reply-to="${m.reply_to_id}"><b>${escapeHtml(m.reply_sender_name || 'Сообщение')}</b><span>${escapeHtml(rt)}</span></div>`;
    }
    const meta = `<div class="msg-meta">${m.edited_at ? '<span class="msg-edited">изм.</span>' : ''}<span class="msg-time">${timeStr}</span>${checkmarks}</div>`;

    if(m.voice_url){
      const src = m.voice_url.startsWith('/') ? API_BASE + m.voice_url : m.voice_url;
      wrap.innerHTML = `<div class="bubble bubble-voice">${sender}${fwd}${reply}
        <div class="voice" data-voice-src="${escapeHtml(src)}" data-voice-dur="${m.voice_duration || 0}">
          <button type="button" class="voice-play" aria-label="Воспроизвести"><svg class="i-play" width="16" height="18" viewBox="0 0 16 18"><path d="M2 1.5v15l13-7.5z" fill="currentColor"/></svg><svg class="i-pause" width="14" height="16" viewBox="0 0 14 16"><rect x="1" y="1" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="9" y="1" width="4" height="14" rx="1.2" fill="currentColor"/></svg></button>
          <div class="voice-body"><div class="voice-wave">${voiceBars(m.id, 28)}<div class="voice-prog"></div></div><span class="voice-dur">${fmtDur(m.voice_duration)}</span></div>
        </div>${meta}</div>`;
    } else if(m.photo_url){
      const photoSrc = m.photo_url.startsWith('/') ? API_BASE + m.photo_url : m.photo_url;
      if(m.text || sender || fwd || reply){
        wrap.innerHTML = `<div class="bubble bubble-media">${sender}${fwd}${reply}<div class="bubble-photo inner"><img src="${photoSrc}" alt="Фото" loading="lazy"></div>${m.text ? `<span class="bubble-text">${escapeHtml(m.text)}</span>` : ''}${meta}</div>`;
      } else {
        wrap.innerHTML = `<div class="bubble-photo"><img src="${photoSrc}" alt="Фото" loading="lazy"><div class="photo-meta">${m.edited_at ? 'изм. ' : ''}${timeStr}${checkmarks}</div></div>`;
      }
    } else {
      const text = escapeHtml(m.text || '');
      wrap.innerHTML = `<div class="bubble">${sender}${fwd}${reply}<span class="bubble-text">${text}</span>${meta}</div>`;
    }
    return wrap;
  }

  const renderedMsgIds = new Set();

  const pendingSendCount = {};

  function appendMessage(m, isNew){
    if(m && m.id != null){
      if(renderedMsgIds.has(m.id)) return;
      renderedMsgIds.add(m.id);
    }
    const area = document.getElementById('messagesArea');
    const el = buildMessageEl(m, isNew);
    area.appendChild(el);
  }

  function appendIncomingMessage(m){
    if(m && m.id != null){
      if(renderedMsgIds.has(m.id)) return;
      renderedMsgIds.add(m.id);
    }
    const area = document.getElementById('messagesArea');
    const wasAtBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 100;
    const el = buildMessageEl(m, true);

    const typing = document.getElementById('typingIndicator');
    if(typing) area.insertBefore(el, typing);
    else area.appendChild(el);
    if(wasAtBottom) requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
  }

  async function sendMessage(){
    const input = document.getElementById('msgInput');
    const text = input.value.trim();
    if(!text || !activeChatId) return;
    // Режим редактирования / ответа — telegram-plus.js
    if(window.TGX_beforeSend && window.TGX_beforeSend(text)) return;
    const replyToId = window.TGX_replyTo || null;
    if(window.TGX_afterSend) window.TGX_afterSend();

    const sendBtn = document.querySelector('.msg-circle-btn');
    if(sendBtn){ sendBtn.classList.remove('pulse'); void sendBtn.offsetWidth; sendBtn.classList.add('pulse'); }

    input.value = '';
    autoGrowInput(input);

    const tempEl = document.createElement('div');
    tempEl.className = 'msg-wrap out new-msg sending';
    const timeStr = nowTime();
    tempEl.innerHTML = `<div class="bubble"><span class="bubble-text">${escapeHtml(text)}</span><div class="msg-meta"><span class="msg-time">${timeStr}</span></div></div>`;
    const area = document.getElementById('messagesArea');
    area.appendChild(tempEl);
    requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });

    const chatIdAtSend = activeChatId;

    async function attemptSend(){
      tempEl.classList.remove('failed');
      tempEl.classList.add('sending');
      const failBadge = tempEl.querySelector('.send-fail-badge');
      if(failBadge) failBadge.remove();
      pendingSendCount[chatIdAtSend] = (pendingSendCount[chatIdAtSend] || 0) + 1;
      try {
        const data = await apiRequest('/api/telegram/chats/' + chatIdAtSend + '/messages', {
          method: 'POST',
          body: { text, replyToId: replyToId || undefined },
        });
        if(data.message.id != null) renderedMsgIds.add(data.message.id);

        if(activeChatId === chatIdAtSend && tempEl.parentNode){
          const realEl = buildMessageEl(data.message, false);
          area.replaceChild(realEl, tempEl);
        }

        const cached = chatsCache.find(c => c.chat_id === chatIdAtSend);
        if(cached){
          cached.last_text = text;
          cached.last_sent_at = data.message.sent_at;
          cached.last_sender_id = myProfile && myProfile.user_id;
          renderChats();
        }
      } catch(e) {

        tempEl.classList.remove('sending');
        tempEl.classList.add('failed');
        const bubble = tempEl.querySelector('.bubble');
        if(bubble && !bubble.querySelector('.send-fail-badge')){
          const badge = document.createElement('div');
          badge.className = 'send-fail-badge';
          badge.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="#E5484D" stroke-width="2"/><path d="M12 7v6M12 16.5v.01" stroke="#E5484D" stroke-width="2" stroke-linecap="round"/></svg>';
          badge.onclick = () => attemptSend();
          bubble.appendChild(badge);
        }
        showToast('Не удалось отправить. Нажмите на !, чтобы повторить');
      } finally {
        pendingSendCount[chatIdAtSend] = Math.max(0, (pendingSendCount[chatIdAtSend] || 1) - 1);
      }
    }

    attemptSend();
  }

  async function handlePhotoSelect(event){
    const file = event.target.files[0];
    if(!file || !activeChatId) return;
    event.target.value = '';
    sendPhotoWithOptimisticPreview(file, activeChatId);
  }

  function sendPhotoWithOptimisticPreview(file, chatId){
    const localUrl = URL.createObjectURL(file);
    const area = document.getElementById('messagesArea');

    const wrap = document.createElement('div');
    wrap.className = 'msg-wrap out new-msg';
    wrap.innerHTML = `<div class="bubble-photo uploading"><img src="${localUrl}" alt="Фото"><div class="bubble-photo-overlay"><div class="photo-spinner"></div></div></div>`;
    const typing = document.getElementById('typingIndicator');
    if(typing) area.insertBefore(wrap, typing); else area.appendChild(wrap);
    requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });

    const photoBox = wrap.querySelector('.bubble-photo');

    async function attempt(){
      photoBox.classList.remove('failed');
      photoBox.classList.add('uploading');
      photoBox.querySelector('.bubble-photo-overlay').innerHTML = '<div class="photo-spinner"></div>';
      pendingSendCount[chatId] = (pendingSendCount[chatId] || 0) + 1;
      try {
        const compressed = await compressImage(file);
        const url = await uploadImage(compressed);
        const data = await apiRequest('/api/telegram/chats/' + chatId + '/messages', {
          method: 'POST',
          body: { photoUrl: url },
        });

        if(data.message.id != null) renderedMsgIds.add(data.message.id);
        wrap.dataset.msgId = data.message.id;
        photoBox.classList.remove('uploading');
        URL.revokeObjectURL(localUrl);

        const cached = chatsCache.find(c => c.chat_id === chatId);
        if(cached){ cached.last_photo = url; cached.last_sent_at = data.message.sent_at; renderChats(); }
      } catch(e) {
        photoBox.classList.remove('uploading');
        photoBox.classList.add('failed');
        photoBox.querySelector('.bubble-photo-overlay').innerHTML =
          '<div class="photo-retry"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 12a8 8 0 0114-5.3M20 12a8 8 0 01-14 5.3" stroke="#fff" stroke-width="2" stroke-linecap="round"/><path d="M18 4v4h-4M6 20v-4h4" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Повторить</span></div>';
        photoBox.onclick = () => attempt();
        showToast('Не удалось отправить фото');
      } finally {
        pendingSendCount[chatId] = Math.max(0, (pendingSendCount[chatId] || 1) - 1);
      }
    }

    attempt();
  }

  function autoGrowInput(el){
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 84) + 'px';
  }
  function handleInputKeydown(e){
    if(e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); sendMessage(); }
  }
  function nowTime(){
    const now = new Date();
    return now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0');
  }
  function checkmarkSvg(read){
    const cls = read ? 'msg-check read' : 'msg-check';
    return `<span class="${cls}"><svg width="15" height="11" viewBox="0 0 15 11" fill="none"><path class="tick tick-1" d="M1 5.2l3.3 3.3L9.8 3" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path class="tick tick-2" d="M4.8 5.2l3.3 3.3L13.8 3" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
  }

  let searchTimer = null;
  function onSearchInput(){
    clearTimeout(searchTimer);
    const q = document.getElementById('searchInput').value.trim();
    if(!q){ hideSearchResults(); return; }
    searchTimer = setTimeout(() => doSearch(q), 300);
  }
  function onSearchFocus(){
    const q = document.getElementById('searchInput').value.trim();
    if(q) onSearchInput();
  }
  function onSearchBlur(){
    setTimeout(hideSearchResults, 200);
  }
  function hideSearchResults(){
    document.getElementById('searchResults').classList.remove('show');
  }
  async function doSearch(q){
    try {
      const data = await apiRequest('/api/telegram/search?q=' + encodeURIComponent(q));
      const results = data.results || [];
      const el = document.getElementById('searchResults');
      el.innerHTML = '';
      if(!results.length){
        el.innerHTML = '<div class="search-empty">Не найдено</div>';
      } else {
        results.forEach(u => {
          const item = document.createElement('div');
          item.className = 'search-result-item';
          const avStyle = avatarStyle(u.avatar_url, u.display_name, u.user_id);
          const avHtml = avatarHtml(u.avatar_url, u.display_name, u.user_id, 40);
          item.innerHTML = `
            <div class="avatar" style="${avStyle}width:40px;height:40px;font-size:15px;">${avHtml}</div>
            <div>
              <div class="search-result-name">${escapeHtml(u.display_name)}</div>
              <div class="search-result-handle">@${escapeHtml(u.handle)}</div>
            </div>`;
          item.onclick = () => openChatByHandle(u.handle);
          el.appendChild(item);
        });
      }
      el.classList.add('show');
    } catch(e) {
      console.error('[search]', e);
    }
  }

  async function openChatByHandle(handle){
    hideSearchResults();
    document.getElementById('searchInput').value = '';
    try {
      const data = await apiRequest('/api/telegram/chats/open', { method: 'POST', body: { handle } });

      await loadChats();
      const chat = chatsCache.find(c => c.chat_id === data.chatId);
      if(chat) openChat(chat);
    } catch(e) {
      showToast('Пользователь не найден');
    }
  }

  function showNewChat(){
    navigate('screenChats', 'screenNewChat');
    setTimeout(() => document.getElementById('newChatHandle').focus(), 350);
    document.getElementById('newChatHandle').oninput = async (e) => {
      const h = e.target.value.trim();
      const errEl = document.getElementById('newChatError');
      const resEl = document.getElementById('newChatResults');
      errEl.textContent = '';
      resEl.innerHTML = '';
      if(h.length < 1) return;
      try {
        const data = await apiRequest('/api/telegram/search?q=' + encodeURIComponent(h));
        if(!data.results.length){ resEl.innerHTML = '<div style="padding:12px;color:var(--text-secondary);font-size:14px;">Не найдено</div>'; return; }
        data.results.forEach(u => {
          const item = document.createElement('div');
          item.className = 'chat-item';
          const avStyle = avatarStyle(u.avatar_url, u.display_name, u.user_id);
          const avHtml = avatarHtml(u.avatar_url, u.display_name, u.user_id);
          item.innerHTML = `
            <div class="avatar" style="${avStyle}">${avHtml}</div>
            <div class="chat-main">
              <div class="chat-row1"><div class="chat-name">${escapeHtml(u.display_name)}</div></div>
              <div class="chat-row2"><div class="chat-preview">@${escapeHtml(u.handle)}</div></div>
            </div>`;
          item.onclick = async () => {
            try {
              const openData = await apiRequest('/api/telegram/chats/open', { method: 'POST', body: { handle: u.handle } });
              await loadChats();
              const chat = chatsCache.find(c => c.chat_id === openData.chatId);
              goBack('screenChats');
              if(chat) setTimeout(() => openChat(chat), 350);
            } catch(ex) { showToast('Ошибка'); }
          };
          resEl.appendChild(item);
        });
      } catch(ex) {}
    };
  }

  function renderProfileScreen(){
    if(!myProfile) return;
    const avEl = document.getElementById('profileAvatarBig');
    if(myProfile.avatar_url){
      avEl.innerHTML = `<img src="${API_BASE}${myProfile.avatar_url}" alt="" onerror="this.style.display='none'">`;
      avEl.style.background = 'linear-gradient(135deg,#2AABEE,#1565C0)';
    } else {
      avEl.innerHTML = `<span>${escapeHtml(initialsFor(myProfile.display_name))}</span>`;
      avEl.style.background = colorForId(myProfile.user_id) || 'linear-gradient(135deg,#2AABEE,#1565C0)';
    }
    document.getElementById('profileName').firstChild.textContent = (myProfile.display_name || '—') + ' ';
    document.getElementById('profileHandle').textContent = '@' + (myProfile.handle || '—');

    const bioEl = document.getElementById('profileBio');
    const bioCard = document.getElementById('pBioCard');
    bioEl.textContent = myProfile.bio || '';
    bioCard.style.display = myProfile.bio ? 'flex' : 'none';

    const tabAv = document.getElementById('tabProfileAvatar');
    if(myProfile.avatar_url){
      tabAv.style.background = 'transparent';
      tabAv.textContent = '';
      tabAv.innerHTML = `<img src="${API_BASE}${myProfile.avatar_url}" alt="" onerror="this.style.display='none'">`;
    } else {
      tabAv.innerHTML = '';
      tabAv.style.background = colorForId(myProfile.user_id);
      tabAv.textContent = initialsFor(myProfile.display_name);
    }

    document.getElementById('editName').value = myProfile.display_name || '';
    document.getElementById('editHandle').value = myProfile.handle || '';
    document.getElementById('editBio').value = myProfile.bio || '';
    const editAv = document.getElementById('editAvatarPreview');
    editAv.style.cssText = avatarStyle(myProfile.avatar_url, myProfile.display_name, myProfile.user_id) + 'width:80px;height:80px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:#fff;overflow:hidden;cursor:pointer;';
    editAv.innerHTML = avatarHtml(myProfile.avatar_url, myProfile.display_name, myProfile.user_id, 80);

    resetProfileHero('p');
    loadMyNftGifts();
    refreshStarsBalance();
  }

  let _pepeLottieDataPromise = null;

  function getPlushPepeLottieData(){
    if(!_pepeLottieDataPromise){
      _pepeLottieDataPromise = fetch('assets/plush-pepe.json')
        .then(r => r.json())
        .catch(e => { console.error('plush-pepe.json load failed', e); _pepeLottieDataPromise = null; throw e; });
    }
    return _pepeLottieDataPromise;
  }

  let _pepeModelAnimsPromise = null;
  function getPepeModelAnimsMap(){
    if(!_pepeModelAnimsPromise){
      _pepeModelAnimsPromise = fetch('assets/plush-pepe-models.json')
        .then(r => r.json())
        .catch(e => { console.error('plush-pepe-models.json load failed', e); _pepeModelAnimsPromise = null; throw e; });
    }
    return _pepeModelAnimsPromise;
  }

  function decodeBase64Utf8Json(b64){
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for(let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  }

  async function getModelAnimationData(modelSlug){
    if(!modelSlug) return null;
    try{
      const map = await getPepeModelAnimsMap();
      const b64 = map[modelSlug];
      return b64 ? decodeBase64Utf8Json(b64) : null;
    }catch(e){ return null; }
  }

  let _nftPlushLottieSeq = 0;

  function plushPepeSvgSmall(modelSlug, modelDataUrl){
    const uid = 'nftPlushLottie_' + (++_nftPlushLottieSeq);
    const staticSrc = modelDataUrl || 'assets/plush-pepe-static.svg';
    const html = `<div id="${uid}" class="nft-plush-lottie">
      <img class="pepe-lottie-static" src="${staticSrc}" alt="">
      <div class="pepe-lottie-anim" id="${uid}_anim"></div>
    </div>`;
    requestAnimationFrame(() => mountPlushPepeLottieInto(uid, modelSlug));
    return html;
  }

  let _nftBadgeLottieSeq = 0;

  function nftBadgeIconSvg(modelSlug, modelDataUrl){
    const uid = 'nftBadgeLottie_' + (++_nftBadgeLottieSeq);
    const staticSrc = modelDataUrl || 'assets/plush-pepe-static.svg';
    const html = `<div id="${uid}" class="profile-nft-badge-lottie">
      <img class="pepe-lottie-static" src="${staticSrc}" alt="">
      <div class="pepe-lottie-anim" id="${uid}_anim"></div>
    </div>`;
    requestAnimationFrame(() => mountPlushPepeLottieInto(uid, modelSlug));
    return html;
  }

  const _pepeLottieRegistrySmall = new Map();

  function destroyPepeLottieSmall(containerId){
    const anim = _pepeLottieRegistrySmall.get(containerId);
    if(anim){
      try{ anim.destroy(); }catch(e){}
      _pepeLottieRegistrySmall.delete(containerId);
    }
  }

  function mountPlushPepeLottieInto(containerId, modelSlug){

    return;
    const wrap = document.getElementById(containerId);
    const animEl = document.getElementById(containerId + '_anim');
    if(!wrap || !animEl || typeof lottie === 'undefined') return;

    getModelAnimationData(modelSlug).then(modelAnimData => {
      const load = animationData => {
        if(!document.body.contains(animEl)) return;
        destroyPepeLottieSmall(containerId);
        try{
          const anim = lottie.loadAnimation({
            container: animEl,
            renderer: 'svg',
            loop: false,
            autoplay: true,
            animationData
          });
          _pepeLottieRegistrySmall.set(containerId, anim);
          anim.addEventListener('DOMLoaded', () => { wrap.classList.add('pepe-lottie-ready'); });
          anim.addEventListener('complete', () => {

            wrap.classList.remove('pepe-lottie-ready');
            destroyPepeLottieSmall(containerId);
          });
        }catch(e){ console.error('plush-pepe lottie failed', e); }
      };
      if(modelAnimData) load(modelAnimData);
      else getPlushPepeLottieData().then(load).catch(() => {});
    });
  }

  function cleanupDetachedPepeLottieSmall(container){
    Array.from(container.querySelectorAll('.nft-plush-lottie, .profile-nft-badge-lottie')).forEach(el => {
      destroyPepeLottieSmall(el.id);
    });
  }

  let myNftGiftsCache = [];
  let giftDetailReturnScreen = 'screenProfile';

  async function loadMyNftGifts(){
    try{
      const { items } = await apiRequest('/api/wallet/nft/list');
      myNftGiftsCache = items;
      const countEl = document.getElementById('profileNftCount');
      if(countEl) countEl.textContent = items.length ? String(items.length) : '';

      renderNftGiftsScreen();

      const worn = items.find(n => n.isWorn);
      const badge = document.getElementById('profileNftBadge');
      if(badge){
        badge.style.display = worn ? 'inline-flex' : 'none';
        if(worn){
          if(worn.isUpgraded){
            badge.innerHTML = nftBadgeIconSvg(null, null);
            getNftUpgradeManifest().then(manifest => {
              const model = findManifestItem(manifest.models, worn.modelSlug);
              const modelDataUrl = model ? model.dataUrl : null;

              const stillWorn = myNftGiftsCache.find(n => n.isWorn && n.id === worn.id);
              if(stillWorn) badge.innerHTML = nftBadgeIconSvg(worn.modelSlug, modelDataUrl);
            }).catch(()=>{  });
          } else {
            badge.innerHTML = nftBadgeIconSvg(null, null);
          }
        } else {
          badge.innerHTML = '';
        }
      }
    }catch(e){ console.error('loadMyNftGifts failed', e); }
  }

  function nftGiftStageStyle(nft){
    if(!nft.isUpgraded || !nftUpgradeManifestCache) return '';
    const bg = findManifestItem(nftUpgradeManifestCache.backgrounds, nft.backgroundSlug);
    if(!bg) return '';
    return `background: radial-gradient(circle, ${bg.color1} 0%, ${bg.color2} 100%);`;
  }

  function nftGiftStageOverlay(nft){
    if(!nft.isUpgraded || !nftUpgradeManifestCache) return '';
    const pattern = findManifestItem(nftUpgradeManifestCache.patterns, nft.patternSlug);
    if(!pattern) return '';
    return `<div class="nft-gift-pattern-layer">${buildFixedPatternGrid(pattern.dataUrl, 22)}</div>`;
  }

  function buildFixedPatternGrid(dataUrl, count){

    const cellW = 18.3;
    const cols = Math.round(100 / cellW);
    const rows = Math.ceil(count / cols);
    const cellH = 100 / rows;
    let icons = '';
    let placed = 0;
    outer:
    for(let r = 0; r < rows; r++){
      const rowOffset = (r % 2 === 1) ? cellW / 2 : 0;
      for(let c = 0; c < cols; c++){
        if(placed >= count) break outer;
        const cx = rowOffset + cellW * (c + 0.5);
        const cy = cellH * (r + 0.5);
        if(cx > 100 || cy > 100) continue;

        const seed = (placed * 47 + 13) % 97;
        const opacity = (0.14 + (seed % 17) / 100).toFixed(2);
        const scale = (0.82 + (seed % 11) / 40).toFixed(2);
        icons += `<img src="${dataUrl}" class="nft-pattern-icon" style="left:${cx}%;top:${cy}%;opacity:${opacity};transform:translate(-50%,-50%) scale(${scale});" alt="">`;
        placed++;
      }
    }
    return icons;
  }

  function nftGiftStageContent(nft){
    if(nft.isUpgraded && nftUpgradeManifestCache){
      const model = findManifestItem(nftUpgradeManifestCache.models, nft.modelSlug);
      if(model && model.dataUrl){
        return plushPepeSvgSmall(model.slug, model.dataUrl);
      }
    }
    return plushPepeSvgSmall();
  }

  function renderNftGiftsScreen(){
    const grid = document.getElementById('pMyGiftsGrid');
    const section = document.getElementById('pMyGiftsSection');
    if(!grid || !section) return;
    cleanupDetachedPepeLottieSmall(grid);
    if(!myNftGiftsCache.length){
      grid.innerHTML = '';
      section.style.display = 'none';
      return;
    }
    section.style.display = 'block';
    const renderGrid = () => {
      grid.innerHTML = myNftGiftsCache.map(nft => `
        <div class="nft-gift-card" onclick="openGiftDetail(${nft.id}, 'screenProfile')">
          <div class="nft-gift-stage" style="${nftGiftStageStyle(nft)}">${nftGiftStageOverlay(nft)}${nftGiftStageContent(nft)}</div>
          <div class="nft-gift-name">${escapeHtml(nft.name)}</div>
          <div class="nft-gift-sub">#${nft.editionNumber}${nft.isWorn ? ' · в профиле' : ''}</div>
          ${nft.isWorn ? '<div class="nft-gift-worn-tag">В профиле</div>' : ''}
        </div>
      `).join('');
    };

    renderGrid();
    if(myNftGiftsCache.some(n => n.isUpgraded) && !nftUpgradeManifestCache){
      getNftUpgradeManifest().then(() => {
        if(!document.getElementById('pMyGiftsGrid')) return;
        renderGrid();
      }).catch(()=>{  });
    }
  }

  let activeGiftDetail = null;

  function openGiftDetail(userNftId, fromScreen){

    const nft = myNftGiftsCache.find(n => String(n.id) === String(userNftId));
    if(!nft) return;
    giftDetailReturnScreen = fromScreen || 'screenProfile';
    activeGiftDetail = nft;
    document.getElementById('giftDetailName').textContent = nft.name;
    document.getElementById('giftDetailEdition').textContent = '#' + nft.editionNumber;
    document.getElementById('giftDetailErrorBox').textContent = '';
    document.getElementById('giftDetailStage').innerHTML = nftGiftStageContent(nft);
    setGiftWearButtonState(nft.isWorn);
    const supplyEl = document.getElementById('giftDetailSupply');

    if(supplyEl) supplyEl.textContent = nft.editionNumber + '/' + (nft.maxSupply != null ? nft.maxSupply : '20');

    const ownerAvEl = document.getElementById('giftDetailOwnerAvatar');
    const ownerNameEl = document.getElementById('giftDetailOwnerName');
    if(myProfile && ownerAvEl && ownerNameEl){
      if(myProfile.avatar_url){
        ownerAvEl.innerHTML = `<img src="${API_BASE}${myProfile.avatar_url}" alt="" onerror="this.style.display='none'">`;
        ownerAvEl.style.background = '';
      } else {
        ownerAvEl.innerHTML = `<span>${escapeHtml(initialsFor(myProfile.display_name))}</span>`;
        ownerAvEl.style.background = colorForId(myProfile.user_id) || 'linear-gradient(135deg,#2AABEE,#1565C0)';
      }
      ownerNameEl.textContent = myProfile.display_name || ('@' + (myProfile.handle || '—'));
    }

    applyGiftAttributesToDetailScreen(nft);

    navigate(giftDetailReturnScreen, 'screenGiftDetail');
  }

  function closeGiftDetail(){
    goBack(giftDetailReturnScreen);
  }

  let nftUpgradeManifestCache = null;

  async function getNftUpgradeManifest(){
    if(nftUpgradeManifestCache) return nftUpgradeManifestCache;
    nftUpgradeManifestCache = await apiRequest('/api/wallet/nft/upgrade-manifest');
    return nftUpgradeManifestCache;
  }

  function findManifestItem(list, slug){
    return (list || []).find(it => it.slug === slug) || null;
  }

  function formatRarityPct(p){

    if(p >= 1) return p.toFixed(2).replace(/\.?0+$/, '') + '%';
    return (p < 0.001 ? p.toFixed(5) : p.toFixed(3)).replace(/0+$/, '').replace(/\.$/, '') + '%';
  }

  async function applyGiftAttributesToDetailScreen(nft){
    const modelEl = document.getElementById('giftDetailModel');
    const patternEl = document.getElementById('giftDetailPattern');
    const bgEl = document.getElementById('giftDetailBackground');
    const upgradeBtn = document.getElementById('giftUpgradeBtn');
    const header = document.querySelector('#screenGiftDetail .nft-detail-header');

    if(!nft.isUpgraded){
      if(modelEl) modelEl.textContent = 'None';
      if(patternEl) patternEl.textContent = 'None';
      if(bgEl) bgEl.textContent = 'None';
      if(upgradeBtn) upgradeBtn.style.display = 'flex';
      removeGiftHeaderCustomization(header);
      return;
    }

    if(upgradeBtn) upgradeBtn.style.display = 'none';

    try{
      const manifest = await getNftUpgradeManifest();
      const model = findManifestItem(manifest.models, nft.modelSlug);
      const background = findManifestItem(manifest.backgrounds, nft.backgroundSlug);
      const pattern = findManifestItem(manifest.patterns, nft.patternSlug);
      if(modelEl) modelEl.textContent = model ? `${model.name} · ${formatRarityPct(model.rarityPercent)}` : 'None';
      if(patternEl) patternEl.textContent = pattern ? `${pattern.name} · ${formatRarityPct(pattern.rarityPercent)}` : 'None';
      if(bgEl) bgEl.textContent = background ? `${background.name} · ${formatRarityPct(background.rarityPercent)}` : 'None';
      applyGiftHeaderCustomization(header, background, pattern);

      const stageEl = document.getElementById('giftDetailStage');
      if(stageEl && model && model.dataUrl && activeGiftDetail === nft){
        stageEl.innerHTML = plushPepeSvgSmall(model.slug, model.dataUrl);
      }
    }catch(e){
      console.error('applyGiftAttributesToDetailScreen failed', e);
    }
  }

  function applyGiftHeaderCustomization(header, background, pattern){
    if(!header) return;
    if(background){
      header.style.background =
        `radial-gradient(ellipse 140% 90% at 50% 0%, rgba(255,255,255,0.10), transparent 60%), ` +
        `radial-gradient(circle, ${background.color1} 0%, ${background.color2} 100%)`;
    }

    let patternLayer = header.querySelector('.nft-pattern-layer');
    if(pattern){
      if(!patternLayer){
        patternLayer = document.createElement('div');
        patternLayer.className = 'nft-pattern-layer';
        header.insertBefore(patternLayer, header.firstChild);
      }
      patternLayer.innerHTML = buildFixedPatternGrid(pattern.dataUrl, 22);
    } else if(patternLayer){
      patternLayer.remove();
    }
  }

  function removeGiftHeaderCustomization(header){
    if(!header) return;
    header.style.background = '';
    const patternLayer = header.querySelector('.nft-pattern-layer');
    if(patternLayer) patternLayer.remove();
  }

  function buildRouletteStrip(containerId, manifestList, finalItem, imgKind){
    const strip = document.getElementById(containerId);
    if(!strip) return;
    const REEL_LENGTH = 16;

    const decoys = [];
    for(let i = 0; i < REEL_LENGTH; i++){
      decoys.push(manifestList[Math.floor(Math.random() * manifestList.length)]);
    }
    decoys.push(finalItem);
    strip.innerHTML = decoys.map(it => rouletteItemHtml(it, imgKind)).join('');

    strip.style.transition = 'none';
    strip.style.transform = 'translateY(0px)';
    void strip.offsetHeight;
  }

  function rouletteItemHtml(item, imgKind){
    if(imgKind === 'background'){
      return `<div class="upgrade-roulette-item">
        <div class="upgrade-roulette-item-swatch" style="background:radial-gradient(circle, ${item.color1} 0%, ${item.color2} 100%);"></div>
        <div class="upgrade-roulette-item-name">${escapeHtml(item.name)}</div>
        <div class="upgrade-roulette-item-pct">${formatRarityPct(item.rarityPercent)}</div>
      </div>`;
    }
    const src = item.dataUrl;
    return `<div class="upgrade-roulette-item">
      <div class="upgrade-roulette-item-swatch" style="background:rgba(255,255,255,0.08);"><img src="${src}" alt="" loading="lazy"></div>
      <div class="upgrade-roulette-item-name">${escapeHtml(item.name)}</div>
      <div class="upgrade-roulette-item-pct">${formatRarityPct(item.rarityPercent)}</div>
    </div>`;
  }

  function spinRouletteStrip(containerId, durationMs){
    return new Promise(resolve => {
      const strip = document.getElementById(containerId);
      if(!strip){ resolve(); return; }
      const itemH = 132;
      const totalItems = strip.children.length;
      const targetY = -(itemH * (totalItems - 1));

      strip.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 0.61, 0.18, 1)`;

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          strip.style.transform = `translateY(${targetY}px)`;
        });
      });
      setTimeout(resolve, durationMs + 30);
    });
  }

  let giftUpgradeInProgress = false;

  async function startGiftUpgrade(){
    if(giftUpgradeInProgress || !activeGiftDetail) return;
    const errBox = document.getElementById('giftDetailErrorBox');
    if(errBox) errBox.textContent = '';

    giftUpgradeInProgress = true;
    const upgradeBtn = document.getElementById('giftUpgradeBtn');
    if(upgradeBtn) upgradeBtn.setAttribute('disabled', 'disabled');

    try{
      const manifest = await getNftUpgradeManifest();

      const { result } = await apiRequest('/api/wallet/nft/upgrade', {
        method: 'POST',
        body: { userNftId: activeGiftDetail.id },
      });

      const overlay = document.getElementById('upgradeRouletteOverlay');
      const resultBox = document.getElementById('upgradeRouletteResult');
      const colsBox = document.getElementById('upgradeRouletteCols');
      if(resultBox) resultBox.classList.add('hidden');
      if(colsBox) colsBox.style.display = 'flex';
      if(overlay) overlay.classList.remove('hidden');

      buildRouletteStrip('rouletteStripModel', manifest.models, result.model, 'model');
      buildRouletteStrip('rouletteStripBackground', manifest.backgrounds, result.background, 'background');
      buildRouletteStrip('rouletteStripPattern', manifest.patterns, result.pattern, 'pattern');

      await new Promise(r => setTimeout(r, 120));

      await Promise.all([
        spinRouletteStrip('rouletteStripModel', 2200),
        spinRouletteStrip('rouletteStripBackground', 2800),
        spinRouletteStrip('rouletteStripPattern', 3400),
      ]);

      activeGiftDetail.isUpgraded = true;
      activeGiftDetail.modelSlug = result.model.slug;
      activeGiftDetail.backgroundSlug = result.background.slug;
      activeGiftDetail.patternSlug = result.pattern.slug;
      const cacheIdx = myNftGiftsCache.findIndex(n => String(n.id) === String(activeGiftDetail.id));
      if(cacheIdx !== -1) myNftGiftsCache[cacheIdx] = activeGiftDetail;

      document.getElementById('rouletteResultModel').innerHTML =
        `<span>Модель</span><b>${escapeHtml(result.model.name)}</b> <span class="pct-tag">${formatRarityPct(result.model.rarityPercent)}</span>`;
      document.getElementById('rouletteResultBackground').innerHTML =
        `<span>Фон</span><b>${escapeHtml(result.background.name)}</b> <span class="pct-tag">${formatRarityPct(result.background.rarityPercent)}</span>`;
      document.getElementById('rouletteResultPattern').innerHTML =
        `<span>Узор</span><b>${escapeHtml(result.pattern.name)}</b> <span class="pct-tag">${formatRarityPct(result.pattern.rarityPercent)}</span>`;

      if(colsBox) colsBox.style.display = 'none';
      if(resultBox) resultBox.classList.remove('hidden');
    }catch(e){
      console.error('startGiftUpgrade failed', e);
      if(errBox) errBox.textContent = e.message === 'already_upgraded' ? 'Этот подарок уже улучшен' : 'Не удалось улучшить подарок';
      const overlay = document.getElementById('upgradeRouletteOverlay');
      if(overlay) overlay.classList.add('hidden');
    }finally{
      giftUpgradeInProgress = false;
      if(upgradeBtn) upgradeBtn.removeAttribute('disabled');
    }
  }

  function closeUpgradeRoulette(){
    const overlay = document.getElementById('upgradeRouletteOverlay');
    if(overlay) overlay.classList.add('hidden');
    if(activeGiftDetail) applyGiftAttributesToDetailScreen(activeGiftDetail);
    renderNftGiftsScreen();
  }

  function setGiftWearButtonState(isWorn){
    const label = document.getElementById('giftWearBtnLabel');
    const iconWear = document.getElementById('giftWearBtnIconWear');
    const iconUnwear = document.getElementById('giftWearBtnIconUnwear');
    if(label) label.textContent = isWorn ? 'Убрать' : 'Носить';
    if(iconWear) iconWear.style.display = isWorn ? 'none' : '';
    if(iconUnwear) iconUnwear.style.display = isWorn ? '' : 'none';
  }

  async function toggleWearCurrentGift(){
    if(!activeGiftDetail) return;
    const errBox = document.getElementById('giftDetailErrorBox');
    errBox.textContent = '';
    const wearBtn = document.getElementById('giftWearBtn');
    const wasWorn = activeGiftDetail.isWorn;

    setGiftWearButtonState(!wasWorn);
    if(wearBtn) wearBtn.setAttribute('disabled', 'disabled');
    try{
      if(wasWorn){
        await apiRequest('/api/wallet/nft/unwear', { method: 'POST' });
      }else{
        await apiRequest('/api/wallet/nft/wear', { method: 'POST', body: { userNftId: activeGiftDetail.id } });
      }
      activeGiftDetail.isWorn = !wasWorn;
      const cacheIdx = myNftGiftsCache.findIndex(n => String(n.id) === String(activeGiftDetail.id));
      if(cacheIdx !== -1) myNftGiftsCache[cacheIdx].isWorn = !wasWorn;

      if(!wasWorn){
        myNftGiftsCache.forEach(n => { if(String(n.id) !== String(activeGiftDetail.id)) n.isWorn = false; });
      }
      loadMyNftGifts();
    }catch(e){

      setGiftWearButtonState(wasWorn);
      errBox.textContent = 'Не удалось выполнить действие';
    }finally{
      if(wearBtn) wearBtn.removeAttribute('disabled');
    }
  }

  function openGiftTransferPrompt(){
    if(!activeGiftDetail) return;
    document.getElementById('giftTransferHandleInput').value = '';
    document.getElementById('giftTransferErrorBox').textContent = '';
    renderGiftTransferChatsList();
    navigate('screenGiftDetail', 'screenGiftTransfer');
  }

  function renderGiftTransferChatsList(){
    const list = document.getElementById('giftTransferChatsList');
    const empty = document.getElementById('giftTransferChatsEmpty');
    if(!list) return;
    if(!chatsCache.length){
      list.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';
    list.innerHTML = chatsCache.map(c => `
      <div class="chat-item" onclick="submitGiftTransferTo(${jsAttrStr(c.other_handle||'')})">
        <div class="avatar" style="${avatarStyle(c.other_avatar, c.other_name, c.other_user_id)}">${avatarHtml(c.other_avatar, c.other_name, c.other_user_id)}</div>
        <div class="chat-name-wrap"><div class="chat-name">${escapeHtml(c.other_name)}</div></div>
      </div>
    `).join('');
  }

  function submitGiftTransferByHandle(){
    const input = document.getElementById('giftTransferHandleInput');
    const handle = (input.value || '').trim().replace(/^@/, '');
    if(!handle){
      document.getElementById('giftTransferErrorBox').textContent = 'Введите username получателя';
      return;
    }
    submitGiftTransferTo(handle);
  }

  function submitGiftTransferTo(handle){
    if(!activeGiftDetail) return;
    handle = (handle || '').trim().replace(/^@/, '');
    const errBox = document.getElementById('giftTransferErrorBox');
    if(!handle){
      errBox.textContent = 'У этого пользователя нет username, передать через список пока нельзя';
      return;
    }
    errBox.textContent = '';
    const transferredId = activeGiftDetail.id;
    apiRequest('/api/wallet/nft/transfer', { method: 'POST', body: { userNftId: transferredId, handle } })
      .then(() => {
        showToast('Подарок передан');

        myNftGiftsCache = myNftGiftsCache.filter(n => String(n.id) !== String(transferredId));
        const badge = document.getElementById('profileNftBadge');
        if(badge && activeGiftDetail.isWorn) badge.innerHTML = '';
        renderNftGiftsScreen();
        goBack(giftDetailReturnScreen);
        loadMyNftGifts();
      })
      .catch((e) => {
        const code = e && e.message;
        errBox.textContent = code === 'user_not_found' ? 'Пользователь не найден'
          : code === 'cannot_transfer_to_self' ? 'Нельзя передать подарок самому себе'
          : 'Не удалось передать подарок';
      });
  }

  const STAR_PACKS_UI = [
    { id: '100', stars: 100, usd: 50 },
    { id: '500', stars: 500, usd: 250 },
    { id: '1000', stars: 1000, usd: 500 },
    { id: '5000', stars: 5000, usd: 2000 },
  ];

  function openStarsScreen(){
    navigate('screenProfile', 'screenStars');
    closeStarsBuySheet(true);
    renderStarsSheetList();
    refreshStarsBalance();
  }

  function renderStarsSheetList(){
    const list = document.getElementById('starsSheetList');
    if(!list) return;
    list.innerHTML = STAR_PACKS_UI.map(p => `
      <div class="stars-sheet-row" onclick="buyStarPack('${p.id}')">
        <svg class="stars-sheet-icon" viewBox="0 0 18 18" fill="none"><path d="M9 1.5l2.2 4.6 5 0.7-3.6 3.5 0.9 5-4.5-2.4-4.5 2.4 0.9-5-3.6-3.5 5-0.7L9 1.5z" fill="#F0A93B"/></svg>
        <div class="stars-sheet-count">${p.stars.toLocaleString('ru-RU')} звёзд</div>
        <div class="stars-sheet-price">$${p.usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      </div>
    `).join('');
  }

  function openStarsBuySheet(){
    const overlay = document.getElementById('starsSheetOverlay');
    const sheet = document.getElementById('starsBuySheet');
    if(overlay) overlay.classList.add('open');
    if(sheet) sheet.classList.add('open');
  }

  function closeStarsBuySheet(instant){
    const overlay = document.getElementById('starsSheetOverlay');
    const sheet = document.getElementById('starsBuySheet');
    if(overlay) overlay.classList.remove('open');
    if(sheet) sheet.classList.remove('open');
  }

  async function refreshStarsBalance(){
    try{
      const data = await apiRequest('/api/wallet/summary');
      const stars = data.starsBalance || 0;
      ['starsBalanceNum', 'starsBalanceNum2'].forEach(id => {
        const el = document.getElementById(id);
        if(el) el.textContent = stars.toLocaleString('ru-RU');
      });
      const settingsCount = document.getElementById('profileStarsCount');
      if(settingsCount) settingsCount.textContent = stars ? String(stars) : '';
    }catch(e){ console.error('refreshStarsBalance failed', e); }
  }

  async function buyStarPack(packId){
    try{
      await apiRequest('/api/wallet/stars/buy', { method: 'POST', body: { packId } });
      await refreshStarsBalance();
      closeStarsBuySheet();
      showToast('Звёзды зачислены');
    }catch(e){
      const code = e && e.message;
      showToast(code === 'insufficient_funds' ? 'Недостаточно средств на балансе' : 'Не удалось купить звёзды');
    }
  }

  let buyGiftReturnScreen = 'screenStars';

  let buyGiftRecipient = null;

  function openBuyGiftScreen(){
    const fromScreen = document.getElementById('screenProfile').classList.contains('hidden') ? 'screenStars' : 'screenProfile';
    buyGiftReturnScreen = fromScreen;
    buyGiftRecipient = null;
    document.getElementById('buyGiftNavTitle').textContent = 'Купить подарок';
    navigate(fromScreen, 'screenBuyGift');
    refreshStarsBalance();
    renderBuyGiftList();
  }

  function closeBuyGift(){
    goBack(buyGiftReturnScreen);
  }

  function openSendGiftToOtherUser(){
    if(!activeChatOther) return;
    if(!activeChatOther.other_handle){
      showToast('У этого пользователя нет username, подарить пока нельзя');
      return;
    }
    buyGiftReturnScreen = 'screenOtherProfile';
    buyGiftRecipient = { handle: activeChatOther.other_handle, name: activeChatOther.other_name };
    document.getElementById('buyGiftNavTitle').textContent = 'Подарок для ' + (activeChatOther.other_name || '@' + activeChatOther.other_handle);
    navigate('screenOtherProfile', 'screenBuyGift');
    refreshStarsBalance();
    renderBuyGiftList();
  }

  async function renderBuyGiftList(){
    const list = document.getElementById('buyGiftList');
    if(!list) return;
    list.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-secondary);">Загрузка…</div>';
    try{
      const { items } = await apiRequest('/api/wallet/nft/catalog');
      list.innerHTML = items.map(item => {
        const soldOut = item.soldOut;
        const subText = item.maxSupply != null
          ? (soldOut ? 'Все проданы' : `Осталось ${item.remaining} из ${item.maxSupply}`)
          : '';
        return `
          <div class="buy-gift-card">
            <div class="pepe-stage buy-gift-stage">${plushPepeSvgSmall()}</div>
            <div class="buy-gift-info">
              <div class="buy-gift-name">${escapeHtml(item.name)}</div>
              <div class="buy-gift-sub">${subText}</div>
            </div>
            <button class="buy-gift-btn" ${soldOut ? 'disabled' : ''} onclick="confirmBuyGift('${item.id}')">
              ${soldOut ? 'Продано' : `<svg width="12" height="12" viewBox="0 0 24 24" style="vertical-align:-1px;margin-right:3px" fill="#FFC53D"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z"/></svg>${item.priceStars.toLocaleString('ru-RU')}`}
            </button>
          </div>`;
      }).join('') || '<div style="padding:20px;text-align:center;color:var(--text-secondary);">Пока нет доступных подарков</div>';
    }catch(e){
      list.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-secondary);">Не удалось загрузить</div>';
    }
  }

  async function confirmBuyGift(nftId){
    try{
      const body = buyGiftRecipient ? { nftId, recipientHandle: buyGiftRecipient.handle } : { nftId };
      await apiRequest('/api/wallet/nft/buy', { method: 'POST', body });
      await Promise.all([loadMyNftGifts(), refreshStarsBalance(), renderBuyGiftList()]);
      if(buyGiftRecipient){
        showToast('Подарок отправлен');
        if(activeChatOther && activeChatOther.other_handle === buyGiftRecipient.handle){
          loadOtherProfileGifts(activeChatOther.other_user_id);
        }
      } else {
        showToast('Подарок куплен');
      }
    }catch(e){
      const code = e && e.message;
      const msg = code === 'insufficient_funds' ? 'Недостаточно звёзд'
        : code === 'sold_out' ? 'Весь тираж распродан'
        : code === 'user_not_found' ? 'Получатель не найден'
        : 'Не удалось купить подарок';
      showToast(msg);
    }
  }

  function openOtherProfile(){
    if(!activeChatOther) return;
    if(activeChatOther.kind === 'group'){ if(window.TGX_openGroupInfo) window.TGX_openGroupInfo(); return; }
    const o = activeChatOther;

    const heroPhoto = document.getElementById('opHeroPhoto');
    if(o.other_avatar){
      heroPhoto.innerHTML = `<img src="${API_BASE}${o.other_avatar}" alt="" onerror="this.style.display='none'">`;
      heroPhoto.style.background = 'linear-gradient(135deg,#2AABEE,#1565C0)';
    } else {
      heroPhoto.innerHTML = `<span>${escapeHtml(initialsFor(o.other_name))}</span>`;
      heroPhoto.style.background = colorForId(o.other_user_id) || 'linear-gradient(135deg,#2AABEE,#1565C0)';
    }

    document.getElementById('opHeroName').firstChild.textContent = (o.other_name || '—') + ' ';
    document.getElementById('opHeroSub').textContent = o.other_online ? 'в сети' : ('@' + (o.other_handle || '—'));
    document.getElementById('otherProfileNavTitle').textContent = o.other_name || 'Профиль';

    const bioEl = document.getElementById('otherProfileBio');
    const bioCard = document.getElementById('opBioCard');
    bioEl.textContent = '';
    bioCard.style.display = 'none';
    apiRequest('/api/telegram/users/' + o.other_user_id).then(data => {
      if(data && data.profile && data.profile.bio){
        bioEl.textContent = data.profile.bio;
        bioCard.style.display = 'flex';
      }
    }).catch(() => {});

    const nftBadge = document.getElementById('otherProfileNftBadge');
    if(nftBadge){ nftBadge.style.display = 'none'; nftBadge.innerHTML = ''; }
    apiRequest('/api/wallet/nft/worn/' + o.other_user_id).then(async data => {
      if(nftBadge && data && data.nft){
        nftBadge.style.display = 'inline-flex';
        let modelDataUrl = null;
        if(data.nft.modelSlug){
          try{
            const manifest = await getNftUpgradeManifest();
            const model = findManifestItem(manifest.models, data.nft.modelSlug);
            modelDataUrl = model ? model.dataUrl : null;
          }catch(e){  }
        }
        nftBadge.innerHTML = nftBadgeIconSvg(data.nft.modelSlug, modelDataUrl);
      }
    }).catch(() => {});

    const sendBar = document.getElementById('opSendGiftBar');
    const sendBtn = document.getElementById('opSendGiftBtn');
    if(sendBar){
      sendBar.style.display = o.other_handle ? 'block' : 'none';
      if(sendBtn) sendBtn.textContent = 'Отправить подарок ' + (o.other_name || '');
    }

    loadOtherProfileGifts(o.other_user_id);

    resetProfileHero('op');
    navigate('screenChat', 'screenOtherProfile');
  }

  async function loadOtherProfileGifts(userId){
    const section = document.getElementById('opGiftsSection');
    const grid = document.getElementById('opGiftsGrid');
    if(!section || !grid) return;
    try{
      const { items } = await apiRequest('/api/wallet/nft/list/' + userId);
      cleanupDetachedPepeLottieSmall(grid);
      if(!items.length){
        section.style.display = 'none';
        grid.innerHTML = '';
        return;
      }
      section.style.display = 'block';

      if(items.some(n => n.isUpgraded) && !nftUpgradeManifestCache){
        try{ await getNftUpgradeManifest(); }catch(e){}
      }
      grid.innerHTML = items.map(nft => `
        <div class="nft-gift-card">
          <div class="nft-gift-stage" style="${nftGiftStageStyle(nft)}">${nftGiftStageOverlay(nft)}${nftGiftStageContent(nft)}</div>
          <div class="nft-gift-name">${escapeHtml(nft.name)}</div>
          <div class="nft-gift-sub">#${nft.editionNumber}${nft.isWorn ? ' · в профиле' : ''}</div>
          ${nft.isWorn ? '<div class="nft-gift-worn-tag">В профиле</div>' : ''}
        </div>
      `).join('');
    }catch(e){
      section.style.display = 'none';
      grid.innerHTML = '';
    }
  }

  const PROFILE_HERO_BASE_HEIGHT = 340;
  const PROFILE_HERO_MIN_HEIGHT = 96;
  const _profileHeroBound = {};
  const _profileHeroPull = {};
  const _profileHeroRaf = {};

  const _profileHeroLastHeight = {};

  function resetProfileHero(prefix){
    const scroll = document.getElementById(prefix + 'Scroll');
    if(!scroll) return;
    scroll.scrollTop = 0;
    delete _profileHeroLastHeight[prefix];
    updateProfileHero(prefix);
    if(!_profileHeroBound[prefix]){

      scroll.addEventListener('scroll', () => {
        if(_profileHeroRaf[prefix]) return;
        _profileHeroRaf[prefix] = requestAnimationFrame(() => {
          _profileHeroRaf[prefix] = null;
          updateProfileHero(prefix);
        });
      }, { passive:true });
      bindProfilePullDown(prefix, scroll);
      _profileHeroBound[prefix] = true;
    }
  }

  function bindProfilePullDown(prefix, scroll){
    const state = _profileHeroPull[prefix] = { startY:0, active:false, distance:0, tracking:false };
    const hero = document.getElementById(prefix + 'Hero');
    const PULL_THRESHOLD = 8;

    scroll.addEventListener('touchstart', (e) => {

      const startedOnHero = hero && hero.contains(e.target);
      if(startedOnHero && scroll.scrollTop <= 0){
        state.startY = e.touches[0].clientY;
        state.tracking = true;
        state.active = false;
      } else {
        state.tracking = false;
        state.active = false;
      }
    }, { passive:true });

    scroll.addEventListener('touchmove', (e) => {
      if(!state.tracking) return;
      const dy = e.touches[0].clientY - state.startY;
      if(dy > PULL_THRESHOLD && scroll.scrollTop <= 0){
        state.active = true;
        state.distance = Math.min((dy - PULL_THRESHOLD) * 0.5, 160);
        applyProfileHeroStretch(prefix, state.distance);
      } else if(dy <= 0 || scroll.scrollTop > 0){
        state.tracking = false;
        state.active = false;
        state.distance = 0;
      }
    }, { passive:true });

    const endPull = () => {
      state.tracking = false;
      if(!state.active && state.distance === 0) return;
      state.active = false;
      state.distance = 0;
      updateProfileHero(prefix);
    };
    scroll.addEventListener('touchend', endPull, { passive:true });
    scroll.addEventListener('touchcancel', endPull, { passive:true });
  }

  function applyProfileHeroStretch(prefix, stretch){
    const hero = document.getElementById(prefix + 'Hero');
    const photo = hero.querySelector('.op-hero-photo');
    const info = hero.querySelector('.op-hero-info');
    const navBar = document.getElementById(prefix + 'NavBar');
    const roundedHeight = Math.round(PROFILE_HERO_BASE_HEIGHT + stretch);
    hero.style.height = roundedHeight + 'px';
    _profileHeroLastHeight[prefix] = roundedHeight;
    photo.style.transform = `scale(${1 + stretch / PROFILE_HERO_BASE_HEIGHT})`;
    info.style.opacity = '1';
    navBar.classList.remove('op-navbar-solid');
  }

  function updateProfileHero(prefix){
    const state = _profileHeroPull[prefix];
    if(state && state.active) return;
    const scroll = document.getElementById(prefix + 'Scroll');
    const hero = document.getElementById(prefix + 'Hero');
    if(!scroll || !hero) return;
    const photo = hero.querySelector('.op-hero-photo');
    const info = hero.querySelector('.op-hero-info');
    const navBar = document.getElementById(prefix + 'NavBar');

    const y = scroll.scrollTop;

    let newHeight, newScale, newOpacity, solid;
    if(y < 0){
      const stretch = Math.min(-y, 160);
      newHeight = PROFILE_HERO_BASE_HEIGHT + stretch;
      newScale = 1 + stretch / PROFILE_HERO_BASE_HEIGHT;
      newOpacity = 1;
      solid = false;
    } else if(y < PROFILE_HERO_BASE_HEIGHT - PROFILE_HERO_MIN_HEIGHT){

      newHeight = PROFILE_HERO_BASE_HEIGHT - y;
      newScale = 1;
      newOpacity = Math.max(0, 1 - y / (PROFILE_HERO_BASE_HEIGHT - PROFILE_HERO_MIN_HEIGHT - 20));
      solid = false;
    } else {

      newHeight = PROFILE_HERO_MIN_HEIGHT;
      newScale = 1;
      newOpacity = 0;
      solid = true;
    }

    const roundedHeight = Math.round(newHeight);
    if(_profileHeroLastHeight[prefix] !== roundedHeight){
      hero.style.height = roundedHeight + 'px';
      _profileHeroLastHeight[prefix] = roundedHeight;
    }
    photo.style.transform = `scale(${newScale})`;
    info.style.opacity = String(newOpacity);
    navBar.classList.toggle('op-navbar-solid', solid);
  }

  function showProfile(){
    renderProfileScreen();
    navigate('screenChats', 'screenProfile');
  }

  async function handleAvatarSelect(event){
    const file = event.target.files[0];
    if(!file) return;
    event.target.value = '';
    showToast('Загружаю фото…');
    try {
      const url = await uploadImage(file);

      const editAv = document.getElementById('editAvatarPreview');
      editAv.innerHTML = `<img src="${API_BASE}${url}" alt="" style="width:100%;height:100%;object-fit:cover;">`;
      editAv.dataset.pendingUrl = url;
      showToast('Фото готово — нажмите «Сохранить»');
    } catch(e) {
      showToast('Ошибка загрузки фото');
    }
  }

  async function saveProfile(){
    const btn = document.getElementById('editSaveBtn');
    btn.disabled = true;
    const name = document.getElementById('editName').value.trim();
    const handle = document.getElementById('editHandle').value.trim().replace(/^@/, '');
    const bio = document.getElementById('editBio').value.trim();
    const pendingAvatar = document.getElementById('editAvatarPreview').dataset.pendingUrl || undefined;

    const body = {};
    if(name) body.displayName = name;
    if(handle){
      if(!/^[a-zA-Z_][a-zA-Z0-9_]{3,9}$/.test(handle)){
        showToast('Username: 4–10 символов, должен начинаться с буквы или _');
        btn.disabled = false;
        return;
      }
      body.handle = handle;
    }
    if(bio !== undefined) body.bio = bio;
    if(pendingAvatar) body.avatarUrl = pendingAvatar;

    try {
      const data = await apiRequest('/api/telegram/profile', { method: 'PATCH', body });
      myProfile = data.profile;
      renderProfileScreen();
      goBack('screenProfile');
      showToast('Профиль обновлён');
    } catch(e) {
      if(e.status === 409) showToast('Имя пользователя уже занято');
      else showToast('Ошибка сохранения');
    } finally {
      btn.disabled = false;
    }
  }

  async function submitOnboard(){
    const btn = document.getElementById('onboardBtn');
    const errEl = document.getElementById('onboardError');
    const name = document.getElementById('onboardName').value.trim();
    const handle = document.getElementById('onboardHandle').value.trim().replace(/^@/, '');

    errEl.textContent = '';
    if(!name){ errEl.textContent = 'Введите имя'; return; }
    if(!/^[a-zA-Z_][a-zA-Z0-9_]{3,9}$/.test(handle)){ errEl.textContent = 'Username: 4–10 символов, должен начинаться с буквы или _'; return; }

    btn.disabled = true;
    try {
      const data = await apiRequest('/api/telegram/onboard', {
        method: 'POST',
        body: { displayName: name, handle },
      });
      myProfile = data.profile;
      renderProfileScreen();
      showScreen('screenChats');
      loadChats();
      connectWS();
    } catch(e) {
      if(e.status === 409) errEl.textContent = 'Имя пользователя уже занято — выберите другое';
      else if(e.data && e.data.error === 'no_approved_character') errEl.textContent = 'Нужен хотя бы один одобренный персонаж (анкета в USA.gov), чтобы зарегистрироваться здесь';
      else errEl.textContent = 'Ошибка — попробуйте ещё раз';
    } finally {
      btn.disabled = false;
    }
  }

  function showScreen(id){
    document.querySelectorAll('.screen').forEach(s => {
      s.classList.add('hidden');
      s.classList.remove('back','settled');
    });
    const el = document.getElementById(id);
    if(el){ el.classList.remove('hidden'); }
  }

  function navigate(fromId, toId){
    const from = document.getElementById(fromId);
    const to = document.getElementById(toId);
    from.classList.remove('settled');
    from.classList.add('back');
    to.classList.remove('hidden','back','settled');
    clearTimeout(from._settleTimer);
    from._settleTimer = setTimeout(() => {
      if(from.classList.contains('back')) from.classList.add('settled');
    }, 340);
  }

  function goBack(targetId){
    const all = document.querySelectorAll('.screen');
    all.forEach(s => {
      clearTimeout(s._settleTimer);
      s.classList.remove('settled');
      if(s.id !== targetId){ s.classList.add('hidden'); s.classList.remove('back'); }
      else { s.classList.remove('back','hidden'); }
    });
    if(targetId === 'screenChats'){

      const closingChatId = activeChatId;
      activeChatId = null;
      try { window.parent.postMessage({ type: 'tg-active-chat', chatId: null }, window.location.origin); } catch (e) { /* noop */ }
      activeChatOther = null;
      removeTyping(closingChatId);
      removeTyping(-1);
      const chatScreen = document.getElementById('screenChat');
      if(chatScreen) chatScreen.style.transform = '';
      const input = document.getElementById('msgInput');
      if(input) input.blur();
    }
  }

  (function setupKeyboardAwareness(){
    const vv = window.visualViewport;
    if(!vv) return;
    const chatScreen = document.getElementById('screenChat');
    function applyInset(){
      if(chatScreen.classList.contains('hidden') || chatScreen.classList.contains('back')) return;
      const keyboardInset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      chatScreen.style.transform = keyboardInset > 40 ? `translateY(-${keyboardInset}px)` : '';
    }
    vv.addEventListener('resize', applyInset);
    vv.addEventListener('scroll', applyInset);
    const input = document.getElementById('msgInput');
    input.addEventListener('focus', () => {
      requestAnimationFrame(applyInset);
      setTimeout(applyInset, 60);
      setTimeout(applyInset, 250);
      setTimeout(applyInset, 500);
    });
    input.addEventListener('blur', () => {
      setTimeout(() => { chatScreen.style.transform = ''; }, 80);
    });
  })();

  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2500);
  }

  function settleAllScreens(){
    document.querySelectorAll('.screen').forEach(s => {
      clearTimeout(s._settleTimer);
      if(s.classList.contains('back')) s.classList.add('settled');
    });
  }
  document.addEventListener('visibilitychange', () => { if(document.hidden) settleAllScreens(); });
  window.addEventListener('pagehide', settleAllScreens);
  window.addEventListener('pageshow', settleAllScreens);

  document.addEventListener('visibilitychange', () => {
    if(!document.hidden && AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token'){
      if(!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING){
        connectWS();
      }
      if(activeChatId) syncActiveChatMessages(activeChatId);
    }
  });

  (async function boot(){
    try {
      const tg0 = window.Telegram && window.Telegram.WebApp;
      if(tg0){ tg0.ready(); tg0.expand(); }
    } catch(e) { console.warn('[boot] tg.ready/expand failed', e); }
    try {
      currentUser = await ensureAuth();
    } catch(e) {
      console.error('[boot] auth failed', e);
      showScreen('screenOnboard');
      return;
    }

    try {
      if(AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token'){
        const data = await apiRequest('/api/telegram/profile');
        myProfile = data.profile;
      }
    } catch(e) {
      myProfile = null;
    }

    if(!myProfile || !myProfile.onboarded){
      showScreen('screenOnboard');
      return;
    }

    renderProfileScreen();
    showScreen('screenChats');
    loadChats();
    connectWS();

    setInterval(() => {
      if(document.hidden) return;
      if(ws && ws.readyState === WebSocket.OPEN) return;
      loadChats();
      if(activeChatId) syncActiveChatMessages(activeChatId);
    }, 15000);
  })();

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

  window.buyStarPack = buyStarPack;
  window.autoGrowInput = autoGrowInput;
  window.closeStarsBuySheet = closeStarsBuySheet;
  window.closeUpgradeRoulette = closeUpgradeRoulette;
  window.closeGiftDetail = closeGiftDetail;
  window.closeBuyGift = closeBuyGift;
  window.handleInputKeydown = handleInputKeydown;
  window.confirmBuyGift = confirmBuyGift;
  window.goBack = goBack;
  window.handleAvatarSelect = handleAvatarSelect;
  window.handlePhotoSelect = handlePhotoSelect;
  window.navigate = navigate;
  window.notifyTyping = notifyTyping;
  window.onSearchBlur = onSearchBlur;
  window.onSearchFocus = onSearchFocus;
  window.onSearchInput = onSearchInput;
  window.openBuyGiftScreen = openBuyGiftScreen;
  window.openGiftDetail = openGiftDetail;
  window.openGiftTransferPrompt = openGiftTransferPrompt;
  window.openOtherProfile = openOtherProfile;
  window.openSendGiftToOtherUser = openSendGiftToOtherUser;
  window.openStarsBuySheet = openStarsBuySheet;
  window.openStarsScreen = openStarsScreen;
  window.saveProfile = saveProfile;
  window.sendMessage = sendMessage;
  window.showNewChat = showNewChat;
  window.showProfile = showProfile;
  window.startGiftUpgrade = startGiftUpgrade;
  window.submitGiftTransferByHandle = submitGiftTransferByHandle;
  window.submitGiftTransferTo = submitGiftTransferTo;
  window.submitOnboard = submitOnboard;
  window.toggleDarkMode = toggleDarkMode;
  window.toggleWearCurrentGift = toggleWearCurrentGift;

  // Мост для telegram-plus.js (редизайн списка чатов, меню сообщений, группы, голосовые)
  window.TGX = {
    get chats(){ return chatsCache; }, set chats(v){ chatsCache = v; },
    get me(){ return myProfile; }, get activeChatId(){ return activeChatId; }, get activeChat(){ return activeChatOther; },
    get token(){ return AUTH_TOKEN; }, API_BASE,
    api: apiRequest, renderChats, loadChats, openChat, showToast, navigate, goBack, fmtTime, fmtDur,
    avatarHtml, avatarStyle, colorForId, initialsFor, buildMessageEl, appendIncomingMessage, renderedMsgIds,
    sendWS: (o) => { if(ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); },
    autoGrowInput, compressImage, uploadImage, updateChatHeaderStatus, syncActiveChatMessages, showProfile, showNewChat,
    openChatByHandle,
  };
  window.dispatchEvent(new Event('tgx-ready'));
})();
