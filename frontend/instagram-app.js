(function () {

  const API_BASE = window.CotphoneApiBase;

  (function(){ fetch(API_BASE + '/health', {method:'GET', cache:'no-store'}).catch(()=>{}); })();

  let AUTH_TOKEN = null;
  let currentUser = null;
  let myProfile = null;
  let myPostsCount = 0;
  let myFollowersCount = 0;
  let myFollowingCount = 0;
  let feedPosts = [];
  let oldestFeedId = null;
  let hasMoreFeed = true;
  let feedSeq = 0;
  let viewedThisSession = new Set();
  let currentDetailPost = null;
  let currentDetailComments = [];
  let currentUserId = null;
  let currentUserProfile = null;
  let isTogglingFollow = false;
  let followListSeq = 0;
  let createImageUrl = null;
  let baseTab = 'feed';
  let overlayStack = [];
  let isPublishing = false;
  let isSavingProfile = false;

  const SVG_PERSON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.4 4.4 0 1 0-4.4-4.4A4.4 4.4 0 0 0 12 12zm0 2.2c-3.3 0-8.8 1.66-8.8 4.95V21h17.6v-1.85c0-3.29-5.5-4.95-8.8-4.95z"/></svg>';
  const SVG_HEART_OUTLINE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  const SVG_HEART_FILLED = '<svg width="26" height="26" viewBox="0 0 24 24" fill="var(--like)"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
  const SVG_COMMENT = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M21 11.5c0 4.14-4.03 7.5-9 7.5-1.01 0-1.99-.13-2.9-.38L4.5 20.5l1.2-3.2C4 15.7 3 13.7 3 11.5 3 7.36 7.03 4 12 4s9 3.36 9 7.5z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  const SVG_SHARE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M22 2L11 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M22 2l-7.4 20-3-8.6L3 10.4 22 2z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const SVG_TRASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 7h16M9 7V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2m3 0v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7h14z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const SVG_TEXT_TILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>';
  const SVG_HOME_OUTLINE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M3 10.2L12 3l9 7.2V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V10.2z"/></svg>';
  const SVG_HOME_FILLED = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M3 10.2L12 3l9 7.2V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V10.2z"/></svg>';

  function updateClock(){
    const now = new Date();
    const t = now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0');
    ['igClock','igClock2'].forEach(id => {
      const el = document.getElementById(id);
      if(el) el.textContent = t;
    });
  }
  updateClock();
  setInterval(updateClock, 15000);
  window.addEventListener('message', e => {
    if(e.data && e.data.type === 'sync-clock'){
      ['igClock','igClock2'].forEach(id => {
        const el = document.getElementById(id);
        if(el) el.textContent = e.data.time;
      });
    }

    if(e.data && e.data.type === 'app-opened'){
      const onboardOpen = document.getElementById('screenOnboard').classList.contains('show');
      if(!onboardOpen) loadMyProfile();
    }
  });

  function applyDarkMode(on){
    document.documentElement.classList.toggle('dark', on);
    try{ localStorage.setItem('ig-dark-mode', on ? '1' : '0'); }catch(e){}
  }
  (function initDarkMode(){
    let saved = '0';
    try{ saved = localStorage.getItem('ig-dark-mode') || localStorage.getItem('tg-dark-mode') || '0'; }catch(e){}
    document.documentElement.classList.toggle('dark', saved === '1');
  })();

  function n2(v){ const n = Number(v); return Number.isFinite(n) ? n : 0; }

  function escapeAttrUrl(url){
    const s = String(url == null ? '' : url);
    if(/^(https?:)?\/\//i.test(s)) return escapeHtml(s);
    return escapeHtml(API_BASE + s);
  }
  function fmtCount(v){ return n2(v).toLocaleString('ru-RU'); }
  function plural(n, one, few, many){
    const m10 = n % 10, m100 = n % 100;
    if(m10 === 1 && m100 !== 11) return one;
    if(m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
    return many;
  }
  function fmtViews(v){
    const n = n2(v);
    return fmtCount(n) + ' ' + plural(n, 'просмотр', 'просмотра', 'просмотров');
  }
  function fmtAgo(iso){
    if(!iso) return '';
    const d = new Date(iso);
    const diff = Math.floor((Date.now() - d.getTime()) / 1000);
    if(diff < 60) return 'только что';
    if(diff < 3600) { const m = Math.floor(diff/60); return m + ' ' + plural(m,'минуту','минуты','минут') + ' назад'; }
    if(diff < 86400) { const h = Math.floor(diff/3600); return h + ' ' + plural(h,'час','часа','часов') + ' назад'; }
    if(diff < 604800) { const dd = Math.floor(diff/86400); return dd + ' ' + plural(dd,'день','дня','дней') + ' назад'; }
    const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
    return d.getDate() + ' ' + months[d.getMonth()];
  }

  function fmtAgoShort(iso){
    if(!iso) return '';
    const d = new Date(iso);
    const diff = Math.floor((Date.now() - d.getTime()) / 1000);
    if(diff < 60) return 'только что';
    if(diff < 3600) return Math.floor(diff / 60) + ' мин';
    if(diff < 86400) return Math.floor(diff / 3600) + ' ч';
    if(diff < 604800) return Math.floor(diff / 86400) + ' д';
    const months = ['янв','фев','мар','апр','мая','июн','июл','авг','сен','окт','ноя','дек'];
    return d.getDate() + ' ' + months[d.getMonth()];
  }

  let toastTimer = null;
  function toast(msg){
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    if(toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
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

  async function apiRequest(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if(AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token') headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;

    const method = options.method || 'GET';
    let url = API_BASE + path;
    if(method === 'GET') url += (path.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
    const res = await fetch(url, {
      method,
      headers,
      cache: 'no-store',
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if(!res.ok){
      if (res.status === 403 && data && data.error === 'banned') {
        showBannedOverlay(data.reason);
      }

      if (res.status === 401 && (!AUTH_TOKEN || AUTH_TOKEN === 'dev-no-token') && window.Telegram && window.Telegram.WebApp) {
        document.getElementById('authErrOverlay').classList.remove('hidden');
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

  async function uploadImage(file) {
    const compressed = await compressImage(file);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + '/api/upload/image');
      if(AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token') xhr.setRequestHeader('Authorization', 'Bearer ' + AUTH_TOKEN);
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
      localStorage.setItem('ig-token', AUTH_TOKEN);
      localStorage.setItem('ig-token-owner', data.user.tg_id != null ? String(data.user.tg_id) : '');
    }catch(e){}
    return data.user;
  }
  async function restoreSession() {
    try{
      const saved = localStorage.getItem('ig-token');
      if(!saved) return null;

      const initData = await getInitData();
      const currentTgId = peekTgIdFromInitData(initData);
      const savedOwnerTgId = localStorage.getItem('ig-token-owner');
      if (currentTgId && savedOwnerTgId && currentTgId !== savedOwnerTgId) {
        try{
          localStorage.removeItem('ig-token');
          localStorage.removeItem('ig-token-owner');
        }catch(ex){}
        return null;
      }

      AUTH_TOKEN = saved;
      const data = await apiRequest('/api/auth/me');

      if (savedOwnerTgId && data.user && data.user.tg_id != null && String(data.user.tg_id) !== savedOwnerTgId) {
        AUTH_TOKEN = null;
        try{
          localStorage.removeItem('ig-token');
          localStorage.removeItem('ig-token-owner');
        }catch(ex){}
        return null;
      }

      return data.user;
    } catch(e) {

      if (e && e.status && (e.status === 401 || e.status === 403)) {
        AUTH_TOKEN = null;
        try{
          localStorage.removeItem('ig-token');
          localStorage.removeItem('ig-token-owner');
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
        if (window.Telegram && window.Telegram.WebApp) {

          throw e;
        }
        console.warn('[instagram] no Telegram WebApp context – dev mode');
        AUTH_TOKEN = 'dev-no-token';
        user = { id: 0, first_name: 'Demo', is_admin: false };
      }
    }
    return user;
  }

  const feedScreen = document.getElementById('screenFeed');
  const profileScreen = document.getElementById('screenProfile');

  function setTab(tab){
    baseTab = tab;
    overlayStack.forEach(id => document.getElementById(id).classList.remove('open'));
    overlayStack = [];
    if(tab === 'feed'){
      feedScreen.classList.remove('off');
      profileScreen.classList.add('off');
    } else {
      profileScreen.classList.remove('off');
      feedScreen.classList.add('off');
      loadMyProfile();
    }
    document.getElementById('tabHome').innerHTML = (tab === 'feed') ? SVG_HOME_FILLED : SVG_HOME_OUTLINE;
    const ta = document.getElementById('tabAvatar');
    if(ta) ta.classList.toggle('active', tab === 'profile');
  }
  function openOverlay(id){
    const el = document.getElementById(id);
    if(overlayStack[overlayStack.length - 1] === id) return;
    el.classList.add('open');
    overlayStack.push(id);
    (baseTab === 'feed' ? feedScreen : profileScreen).classList.add('base-squished');
  }
  function closeTopOverlay(){
    const id = overlayStack.pop();
    if(!id) return;
    document.getElementById(id).classList.remove('open');
    if(overlayStack.length === 0){
      (baseTab === 'feed' ? feedScreen : profileScreen).classList.remove('base-squished');
    }
    if(id === 'screenPost'){ currentDetailPost = null; currentDetailComments = []; }
  }

  function syncOverlayStack(){
    while(overlayStack.length > 0){
      const topId = overlayStack[overlayStack.length - 1];
      const el = document.getElementById(topId);
      if(el && el.classList.contains('open')) break;
      overlayStack.pop();
    }
    if(overlayStack.length === 0){
      feedScreen.classList.remove('base-squished');
      profileScreen.classList.remove('base-squished');
    }
  }
  document.querySelectorAll('[data-nav-back]').forEach(btn => {
    btn.addEventListener('click', closeTopOverlay);
  });

  function avatarImgHtml(url){

    return (url ? '<img src="' + escapeAttrUrl(url) + '" alt="" onerror="this.remove()">' : '') + SVG_PERSON;
  }
  function refreshTabAvatar(){
    document.getElementById('tabAvatar').innerHTML = avatarImgHtml(myProfile && myProfile.avatar_url);
  }

  const feedContainer = document.getElementById('feedContainer');
  const feedScrollEl = document.getElementById('feedScroll');

  function postCardHtml(p){
    const isMine = myProfile && Number(p.user_id) === Number(myProfile.user_id);
    const media = p.image_url
      ? '<img src="' + escapeAttrUrl(p.image_url) + '" alt="" loading="lazy">'
      : '<div class="post-textonly">' + escapeHtml(p.caption || '') + '</div>';
    let captionHtml = '';
    if(p.image_url && p.caption){
      const cap = p.caption;
      if(cap.length > 125){
        captionHtml = '<div class="post-caption"><span class="cap-user" data-action="author" data-uid="' + p.user_id + '">' + escapeHtml(p.handle) + '</span>'
          + '<span class="cap-text">' + escapeHtml(cap.slice(0, 125)) + '… </span><span class="cap-more" data-action="cap-more">ещё</span></div>';
      } else {
        captionHtml = '<div class="post-caption"><span class="cap-user" data-action="author" data-uid="' + p.user_id + '">' + escapeHtml(p.handle) + '</span><span class="cap-text">' + escapeHtml(cap) + '</span></div>';
      }
    }
    const cc = n2(p.comment_count);
    return '' +
    '<article class="post-card" data-post-id="' + p.id + '">' +
      '<div class="post-header">' +
        '<div class="post-avatar" data-action="author" data-uid="' + p.user_id + '">' + avatarImgHtml(p.avatar_url) + '</div>' +
        '<div class="post-user" data-action="author" data-uid="' + p.user_id + '">' +
          '<div class="post-username">' + escapeHtml(p.handle) + '</div>' +
        '</div>' +
        (isMine ? '<div class="post-more" data-action="more" data-pid="' + p.id + '"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></div>' : '') +
      '</div>' +
      '<div class="post-media" data-action="media" data-pid="' + p.id + '">' + media + '</div>' +
      '<div class="post-actions">' +
        '<div class="pa-btn' + (p.liked_by_me ? ' liked' : '') + '" data-action="like" data-pid="' + p.id + '">' + (p.liked_by_me ? SVG_HEART_FILLED : SVG_HEART_OUTLINE) + '</div>' +
        '<div class="pa-btn" data-action="comment" data-pid="' + p.id + '">' + SVG_COMMENT + '</div>' +
        '<div class="pa-btn" data-action="share" data-pid="' + p.id + '">' + SVG_SHARE + '</div>' +
      '</div>' +
      '<div class="post-likes" data-role="likes">Нравится: ' + fmtCount(p.like_count) + '</div>' +
      '<div class="post-views" data-role="views">' + fmtViews(p.view_count) + '</div>' +
      captionHtml +
      (cc > 0 ? '<div class="post-comments-link" data-action="comment" data-pid="' + p.id + '">Посмотреть все комментарии (' + fmtCount(cc) + ')</div>' : '<div class="post-comments-link" data-action="comment" data-pid="' + p.id + '" style="display:none;"></div>') +
      '<div class="post-time">' + fmtAgo(p.created_at) + '</div>' +
    '</article>';
  }

  function appendFeedPosts(posts){
    const html = posts.map(postCardHtml).join('');
    feedContainer.insertAdjacentHTML('beforeend', html);
    observeCards();
  }

  let feedLoading = false;
  async function loadFeed(reset){

    if(feedLoading && !reset) return;
    const seq = ++feedSeq;
    feedLoading = true;

    const hadContent = feedPosts.length > 0;
    document.getElementById('feedError').classList.remove('show');
    document.getElementById('feedEmpty').classList.remove('show');
    document.getElementById('feedEnd').style.display = 'none';
    if(!hadContent) document.getElementById('feedLoader').style.display = 'flex';
    try {
      let path = '/api/instagram/feed?limit=10';
      if(!reset && oldestFeedId) path += '&before=' + oldestFeedId;
      const data = await apiRequest(path);
      if(seq !== feedSeq) return;
      const posts = data.posts || [];
      if(reset){
        feedPosts = posts;
        viewedThisSession.clear();
        feedContainer.innerHTML = '';
        if(posts.length > 0) appendFeedPosts(posts);
      } else if(posts.length > 0){
        feedPosts = feedPosts.concat(posts);
        appendFeedPosts(posts);
      }
      if(posts.length > 0) oldestFeedId = posts[posts.length - 1].id;
      hasMoreFeed = posts.length >= 10;
      if(feedPosts.length === 0){
        document.getElementById('feedEmpty').classList.add('show');
      } else if(!hasMoreFeed){
        document.getElementById('feedEnd').style.display = 'block';
      }
    } catch(e) {
      console.error('[loadFeed]', e);
      if(seq !== feedSeq) return;
      if(feedPosts.length === 0) document.getElementById('feedError').classList.add('show');
      else toast('Не удалось обновить ленту');
    } finally {
      feedLoading = false;
      if(seq === feedSeq) document.getElementById('feedLoader').style.display = 'none';
    }
  }

  feedScrollEl.addEventListener('scroll', () => {
    if(baseTab !== 'feed') return;
    if(overlayStack.length > 0){
      syncOverlayStack();
      if(overlayStack.length > 0) return;
    }
    if(!hasMoreFeed) return;
    if(document.getElementById('feedLoader').style.display === 'flex') return;
    if(feedScrollEl.scrollTop + feedScrollEl.clientHeight >= feedScrollEl.scrollHeight - 400){
      loadFeed(false);
    }
  });

  const viewObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if(!entry.isIntersecting) return;
      const pid = Number(entry.target.getAttribute('data-post-id'));
      viewObserver.unobserve(entry.target);
      if(!pid || viewedThisSession.has(pid)) return;
      viewedThisSession.add(pid);
      recordView(pid);
    });
  }, { root: feedScrollEl, threshold: 0.5 });

  function observeCards(){
    feedContainer.querySelectorAll('.post-card:not([data-observed])').forEach(card => {
      card.setAttribute('data-observed', '1');
      viewObserver.observe(card);
    });
  }

  async function recordView(pid){
    try {
      const data = await apiRequest('/api/instagram/posts/' + pid + '/view', { method: 'POST' });
      const p = feedPosts.find(x => Number(x.id) === Number(pid));
      if(p) p.view_count = data.viewCount;
      const vEl = feedContainer.querySelector('.post-card[data-post-id="' + pid + '"] [data-role="views"]');
      if(vEl) vEl.textContent = fmtViews(data.viewCount);
      if(currentDetailPost && Number(currentDetailPost.id) === Number(pid)){
        currentDetailPost.view_count = data.viewCount;
        const dv = document.getElementById('detailViews');
        if(dv) dv.textContent = fmtViews(data.viewCount);
      }
    } catch(e) {  }
  }

  let lastTap = { t: 0, id: 0 };

  function findPost(pid){
    pid = Number(pid);
    return feedPosts.find(x => Number(x.id) === pid) ||
      (currentDetailPost && Number(currentDetailPost.id) === pid ? currentDetailPost : null) ||
      myGridPosts.find(x => Number(x.id) === pid) ||
      userGridPosts.find(x => Number(x.id) === pid);
  }

  function updatePostInCard(p){
    const card = feedContainer.querySelector('.post-card[data-post-id="' + p.id + '"]');
    if(!card) return;
    const likeBtn = card.querySelector('[data-action="like"]');
    if(likeBtn){
      likeBtn.classList.toggle('liked', !!p.liked_by_me);
      likeBtn.innerHTML = p.liked_by_me ? SVG_HEART_FILLED : SVG_HEART_OUTLINE;
    }
    const likes = card.querySelector('[data-role="likes"]');
    if(likes) likes.textContent = 'Нравится: ' + fmtCount(p.like_count);
    const views = card.querySelector('[data-role="views"]');
    if(views) views.textContent = fmtViews(p.view_count);
    const cc = card.querySelector('.post-comments-link');
    if(cc){
      if(n2(p.comment_count) > 0){
        cc.style.display = '';
        cc.textContent = 'Посмотреть все комментарии (' + fmtCount(p.comment_count) + ')';
      } else { cc.style.display = 'none'; }
    }
  }

  function applyPostUpdate(pid, patch){
    const id = Number(pid);
    [feedPosts, myGridPosts, userGridPosts].forEach(arr => {
      const item = arr.find(x => Number(x.id) === id);
      if(item) Object.assign(item, patch);
    });
    if(currentDetailPost && Number(currentDetailPost.id) === id) Object.assign(currentDetailPost, patch);
  }

  async function toggleLike(p, forceLike){
    const target = forceLike ? true : !p.liked_by_me;
    if(p.liked_by_me === target) { updatePostInCard(p); renderDetailMeta(); return; }
    const prev = { liked: !!p.liked_by_me, count: n2(p.like_count) };
    applyPostUpdate(p.id, {
      liked_by_me: target,
      like_count: n2(p.like_count) + (target ? 1 : -1),
    });
    updatePostInCard(p);
    renderDetailMeta();
    try {
      const data = await apiRequest('/api/instagram/posts/' + p.id + '/like', { method: 'POST' });
      applyPostUpdate(p.id, { liked_by_me: data.liked, like_count: data.likeCount });
    } catch(e) {
      applyPostUpdate(p.id, { liked_by_me: prev.liked, like_count: prev.count });
      toast('Не получилось');
    }
    updatePostInCard(p);
    renderDetailMeta();
  }

  function showBigHeart(container){
    const el = document.createElement('div');
    el.className = 'big-heart';
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="#fff"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
    container.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  feedContainer.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if(!el) return;
    const action = el.getAttribute('data-action');
    const pid = el.getAttribute('data-pid');
    const post = pid ? findPost(pid) : null;

    if(action === 'media' && post){
      const now = Date.now();
      if(now - lastTap.t < 320 && lastTap.id === Number(post.id)){
        lastTap = { t: 0, id: 0 };
        showBigHeart(el);
        toggleLike(post, true);
      } else {
        lastTap = { t: now, id: Number(post.id) };
      }
      return;
    }
    if(action === 'like' && post){ toggleLike(post, false); return; }
    if(action === 'comment' && post){ openPostDetail(post); return; }
    if(action === 'share'){ if(window.IGX_share && post){ window.IGX_share(post); } return; }
    if(action === 'cap-more'){
      const capEl = el.closest('.post-caption');
      const card = el.closest('.post-card');
      if(capEl && card){
        const p = findPost(card.getAttribute('data-post-id'));
        if(p){
          capEl.innerHTML = '<span class="cap-user" data-action="author" data-uid="' + p.user_id + '">' + escapeHtml(p.handle) + '</span><span class="cap-text">' + escapeHtml(p.caption || '') + '</span>';
        }
      }
      return;
    }
    if(action === 'author'){
      openUserProfile(Number(el.getAttribute('data-uid')));
      return;
    }
    if(action === 'more' && post){
      showSheet([
        { label: 'Удалить публикацию', destructive: true, action: () => deletePost(post) },
        { label: 'Отмена' },
      ]);
      return;
    }
  });

  async function deletePost(p){
    try {
      await apiRequest('/api/instagram/posts/' + p.id, { method: 'DELETE' });
      feedPosts = feedPosts.filter(x => Number(x.id) !== Number(p.id));
      myGridPosts = myGridPosts.filter(x => Number(x.id) !== Number(p.id));
      const card = feedContainer.querySelector('.post-card[data-post-id="' + p.id + '"]');
      if(card) card.remove();
      if(feedPosts.length === 0) document.getElementById('feedEmpty').classList.add('show');
      if(currentDetailPost && Number(currentDetailPost.id) === Number(p.id)) closeTopOverlay();
      if(myProfile){
        loadMyPosts(true);
      }
      toast('Публикация удалена');
    } catch(e) {
      toast('Не удалось удалить');
    }
  }

  let myGridPosts = [];
  let userGridPosts = [];

  function bindGridClicks(wrapId, postsGetter){
    const wrap = document.getElementById(wrapId);
    wrap.addEventListener('click', (e) => {
      const tile = e.target.closest('.grid-tile');
      if(!tile) return;
      const pid = Number(tile.getAttribute('data-pid'));
      const p = postsGetter().find(x => Number(x.id) === pid);
      if(p) openPostDetail(p);
    });
  }
  bindGridClicks('myGridWrap', () => myGridPosts);
  bindGridClicks('userGridWrap', () => userGridPosts);

  async function loadMyProfile(){
    try {
      const data = await apiRequest('/api/instagram/profile');
      myProfile = data.profile;
      myPostsCount = n2(data.postsCount);
      myFollowersCount = n2(data.followersCount);
      myFollowingCount = n2(data.followingCount);
      renderMyProfile();
      loadMyPosts(true);
      if(!myProfile.onboarded) showOnboard();
    } catch(e) {
      console.error('[loadMyProfile]', e);
    }
  }

  function renderMyProfile(){
    if(!myProfile) return;
    document.getElementById('myProfileHandle').textContent = myProfile.handle || '';
    document.getElementById('myProfileAvatar').innerHTML = avatarImgHtml(myProfile.avatar_url);
    document.getElementById('myPostsCount').textContent = fmtCount(myPostsCount);
    document.getElementById('myFollowersCount').textContent = fmtCount(myFollowersCount);
    document.getElementById('myFollowingCount').textContent = fmtCount(myFollowingCount);
    document.getElementById('myProfileName').textContent = myProfile.display_name || '';
    document.getElementById('myProfileBio').textContent = myProfile.bio || '';
    refreshTabAvatar();
    document.getElementById('commentInputAvatar').innerHTML = avatarImgHtml(myProfile.avatar_url);
  }

  function gridHtml(posts){
    if(!posts || posts.length === 0) return '';
    return '<div class="posts-grid">' + posts.map(p =>
      '<div class="grid-tile" data-pid="' + p.id + '">' +
      (p.image_url
        ? '<img src="' + escapeAttrUrl(p.image_url) + '" alt="" loading="lazy">'
        : '<div class="tile-text">' + SVG_TEXT_TILE + '</div>') +
      '</div>'
    ).join('') + '</div>';
  }

  async function loadMyPosts(silent){
    if(!myProfile) return;
    try {
      const data = await apiRequest('/api/instagram/users/' + myProfile.user_id + '/posts');
      myGridPosts = data.posts || [];
      const wrap = document.getElementById('myGridWrap');
      if(myGridPosts.length === 0){
        wrap.innerHTML = '<div class="profile-empty"><h3>Пока нет публикаций</h3><p>Когда вы опубликуете фото, они появятся здесь.</p></div>';
      } else {
        wrap.innerHTML = gridHtml(myGridPosts);
      }
      myPostsCount = myGridPosts.length;
      document.getElementById('myPostsCount').textContent = fmtCount(myPostsCount);
    } catch(e) {
      console.error('[loadMyPosts]', e);
      if(!silent) toast('Не удалось загрузить');
    }
  }

  async function openUserProfile(uid){
    if(!uid) return;
    if(myProfile && uid === Number(myProfile.user_id)){
      setTab('profile');
      return;
    }
    currentUserId = uid;
    currentUserProfile = null;
    document.getElementById('userHandleTitle').textContent = '';
    document.getElementById('userAvatar').innerHTML = SVG_PERSON;
    document.getElementById('userPostsCount').textContent = '0';
    document.getElementById('userFollowersCount').textContent = '0';
    document.getElementById('userFollowingCount').textContent = '0';
    document.getElementById('userName').textContent = '';
    document.getElementById('userBio').textContent = '';
    document.getElementById('userGridWrap').innerHTML = '';
    renderFollowBtn(false);
    document.getElementById('btnFollow').disabled = true;
    openOverlay('screenUser');
    try {
      const [pd, postsD] = await Promise.all([
        apiRequest('/api/instagram/users/' + uid),
        apiRequest('/api/instagram/users/' + uid + '/posts'),
      ]);
      if(currentUserId !== uid) return;
      const p = pd.profile;
      currentUserProfile = p;
      document.getElementById('userHandleTitle').textContent = p.handle || '';
      document.getElementById('userAvatar').innerHTML = avatarImgHtml(p.avatar_url);
      document.getElementById('userPostsCount').textContent = fmtCount(p.posts_count);
      document.getElementById('userFollowersCount').textContent = fmtCount(p.followers_count);
      document.getElementById('userFollowingCount').textContent = fmtCount(p.following_count);
      document.getElementById('userName').textContent = p.display_name || '';
      document.getElementById('userBio').textContent = p.bio || '';
      document.getElementById('btnFollow').disabled = false;
      renderFollowBtn(!!p.followed_by_me);
      userGridPosts = postsD.posts || [];
      document.getElementById('userGridWrap').innerHTML = userGridPosts.length
        ? gridHtml(userGridPosts)
        : '<div class="profile-empty"><h3>Пока нет публикаций</h3><p>У этого пользователя ещё нет публикаций.</p></div>';
    } catch(e) {
      console.error('[openUserProfile]', e);
      toast('Профиль не найден');
      closeTopOverlay();
    }
  }

  function renderFollowBtn(following){
    const btn = document.getElementById('btnFollow');
    btn.classList.toggle('following', following);
    btn.textContent = following ? 'Вы подписаны' : 'Подписаться';
  }

  async function toggleFollow(){
    if(!currentUserId || isTogglingFollow) return;
    if(!myProfile || !myProfile.onboarded){ showOnboard(); return; }
    const targetId = currentUserId;
    const wasFollowing = !!(currentUserProfile && currentUserProfile.followed_by_me);
    isTogglingFollow = true;

    renderFollowBtn(!wasFollowing);
    try {
      const method = wasFollowing ? 'DELETE' : 'POST';
      const data = await apiRequest('/api/instagram/users/' + targetId + '/follow', { method });
      if(currentUserId !== targetId) return;
      if(currentUserProfile) currentUserProfile.followed_by_me = data.following;
      document.getElementById('userFollowersCount').textContent = fmtCount(data.followersCount);
      if(currentUserProfile) currentUserProfile.followers_count = data.followersCount;
      renderFollowBtn(data.following);
      myFollowingCount = n2(myFollowingCount) + (data.following ? 1 : -1);
      if(myFollowingCount < 0) myFollowingCount = 0;
      document.getElementById('myFollowingCount').textContent = fmtCount(myFollowingCount);
    } catch(e) {
      console.error('[toggleFollow]', e);
      if(currentUserId === targetId) renderFollowBtn(wasFollowing);
      toast('Не удалось выполнить действие');
    } finally {
      isTogglingFollow = false;
    }
  }
  document.getElementById('btnFollow').addEventListener('click', toggleFollow);

  function followRowHtml(u){
    const isMe = myProfile && Number(u.user_id) === Number(myProfile.user_id);
    return '<div class="follow-row" data-uid="' + u.user_id + '">' +
      '<div class="follow-avatar" data-action="open">' + avatarImgHtml(u.avatar_url) + '</div>' +
      '<div class="follow-main" data-action="open">' +
        '<div class="follow-handle">' + escapeHtml(u.handle) + '</div>' +
        '<div class="follow-name">' + escapeHtml(u.display_name || '') + '</div>' +
      '</div>' +
      (isMe ? '' :
        '<div class="follow-action">' +
          '<button class="follow-btn ' + (u.followed_by_me ? 'following' : '') + '" data-action="toggle">' +
            (u.followed_by_me ? 'Отписаться' : 'Подписаться') +
          '</button>' +
        '</div>') +
      '</div>';
  }

  async function openFollowList(uid, kind){

    const mySeq = ++followListSeq;
    document.getElementById('followListTitle').textContent = kind === 'followers' ? 'Подписчики' : 'Подписки';
    document.getElementById('followListContainer').innerHTML = '';
    document.getElementById('followListEmpty').style.display = 'none';
    document.getElementById('followListLoader').style.display = 'flex';
    openOverlay('screenFollowList');
    try {
      const data = await apiRequest('/api/instagram/users/' + uid + '/' + kind + '?limit=100');
      if(mySeq !== followListSeq) return;
      const users = data.users || [];
      document.getElementById('followListLoader').style.display = 'none';
      if(users.length === 0){
        document.getElementById('followListEmpty').textContent = kind === 'followers'
          ? 'Пока нет подписчиков'
          : 'Пока ни на кого не подписан(а)';
        document.getElementById('followListEmpty').style.display = 'block';
        return;
      }
      document.getElementById('followListContainer').innerHTML = users.map(followRowHtml).join('');
    } catch(e) {
      console.error('[openFollowList]', e);
      if(mySeq !== followListSeq) return;
      document.getElementById('followListLoader').style.display = 'none';
      document.getElementById('followListEmpty').textContent = 'Не удалось загрузить список';
      document.getElementById('followListEmpty').style.display = 'block';
    }
  }

  document.getElementById('followListContainer').addEventListener('click', async (e) => {
    const row = e.target.closest('.follow-row');
    if(!row) return;
    const uid = Number(row.getAttribute('data-uid'));
    const action = e.target.closest('[data-action]');
    if(action && action.getAttribute('data-action') === 'toggle'){
      const btn = action;
      if(btn.disabled) return;
      const wasFollowing = btn.classList.contains('following');
      btn.disabled = true;
      try {
        const method = wasFollowing ? 'DELETE' : 'POST';
        const data = await apiRequest('/api/instagram/users/' + uid + '/follow', { method });
        btn.classList.toggle('following', data.following);
        btn.textContent = data.following ? 'Отписаться' : 'Подписаться';
        myFollowingCount = n2(myFollowingCount) + (data.following ? 1 : -1);
        if(myFollowingCount < 0) myFollowingCount = 0;
        document.getElementById('myFollowingCount').textContent = fmtCount(myFollowingCount);

        if(currentUserId === uid && currentUserProfile){
          currentUserProfile.followed_by_me = data.following;
          renderFollowBtn(data.following);
          document.getElementById('userFollowersCount').textContent = fmtCount(data.followersCount);
        }
      } catch(err) {
        console.error('[followList toggle]', err);
        toast('Не удалось выполнить действие');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    closeTopOverlay();
    openUserProfile(uid);
  });

  document.getElementById('myFollowersStat').addEventListener('click', () => {
    if(myProfile) openFollowList(myProfile.user_id, 'followers');
  });
  document.getElementById('myFollowingStat').addEventListener('click', () => {
    if(myProfile) openFollowList(myProfile.user_id, 'following');
  });
  document.getElementById('userFollowersStat').addEventListener('click', () => {
    if(currentUserId) openFollowList(currentUserId, 'followers');
  });
  document.getElementById('userFollowingStat').addEventListener('click', () => {
    if(currentUserId) openFollowList(currentUserId, 'following');
  });

  function renderDetailMeta(){
    const p = currentDetailPost;
    if(!p) return;
    const likesEl = document.getElementById('detailLikes');
    if(!likesEl) return;
    likesEl.textContent = 'Нравится: ' + fmtCount(p.like_count);
    const viewsEl = document.getElementById('detailViews');
    if(viewsEl) viewsEl.textContent = fmtViews(p.view_count);
    const likeBtn = document.getElementById('detailContent').querySelector('[data-action="like"]');
    if(likeBtn){
      likeBtn.classList.toggle('liked', !!p.liked_by_me);
      likeBtn.innerHTML = p.liked_by_me ? SVG_HEART_FILLED : SVG_HEART_OUTLINE;
    }
  }

  function commentItemHtml(c){
    const isMine = myProfile && Number(c.user_id) === Number(myProfile.user_id);
    return '<div class="comment-item" data-cid="' + c.id + '">' +
      '<div class="comment-avatar" data-action="c-author" data-uid="' + c.user_id + '">' + avatarImgHtml(c.avatar_url) + '</div>' +
      '<div class="comment-main">' +
        '<div class="comment-bubble"><span class="c-user" data-action="c-author" data-uid="' + c.user_id + '">' + escapeHtml(c.handle) + '</span>' + escapeHtml(c.text) + '</div>' +
        '<div class="comment-meta">' +
          '<span class="c-time">' + fmtAgoShort(c.created_at) + '</span>' +
          '<span class="c-reply" data-action="c-reply" data-handle="' + escapeHtml(c.handle) + '">Ответить</span>' +
        '</div>' +
      '</div>' +
      (isMine ? '<div class="comment-del" data-action="c-del" data-cid="' + c.id + '">' + SVG_TRASH + '</div>' : '') +
    '</div>';
  }

  async function openPostDetail(post){
    currentDetailPost = Object.assign({}, post);
    const p = currentDetailPost;
    const media = p.image_url
      ? '<div class="detail-media" data-action="media" data-pid="' + p.id + '"><img src="' + escapeAttrUrl(p.image_url) + '" alt=""></div>'
      : (p.caption ? '<div class="post-textonly">' + escapeHtml(p.caption) + '</div>' : '');
    const header =
      '<div class="post-header">' +
        '<div class="post-avatar" data-action="author" data-uid="' + p.user_id + '">' + avatarImgHtml(p.avatar_url) + '</div>' +
        '<div class="post-user" data-action="author" data-uid="' + p.user_id + '">' +
          '<div class="post-username">' + escapeHtml(p.handle) + '</div>' +
          '<div class="post-meta">' + fmtAgo(p.created_at) + '</div>' +
        '</div>' +
      '</div>';
    const caption = (p.image_url && p.caption)
      ? '<div class="detail-caption"><span class="cap-user">' + escapeHtml(p.handle) + '</span>' + escapeHtml(p.caption) + '</div>'
      : '';
    document.getElementById('detailContent').innerHTML =
      header +
      media +
      '<div class="detail-body">' +
        '<div class="post-actions detail-actions">' +
          '<div class="pa-btn' + (p.liked_by_me ? ' liked' : '') + '" data-action="like" data-pid="' + p.id + '">' + (p.liked_by_me ? SVG_HEART_FILLED : SVG_HEART_OUTLINE) + '</div>' +
          '<div class="pa-btn" data-action="comment-focus">' + SVG_COMMENT + '</div>' +
        '</div>' +
        '<div class="detail-likes" id="detailLikes">Нравится: ' + fmtCount(p.like_count) + '</div>' +
        '<div class="detail-views" id="detailViews">' + fmtViews(p.view_count) + '</div>' +
        caption +
      '</div>';
    document.getElementById('commentsList').innerHTML = '<div class="feed-loader"><div class="spinner"></div></div>';
    document.getElementById('commentInput').value = '';
    updateSendBtn();
    document.getElementById('detailScroll').scrollTop = 0;
    openOverlay('screenPost');

    recordView(p.id);

    try {
      const data = await apiRequest('/api/instagram/posts/' + p.id + '/comments');
      if(currentDetailPost !== p) return;
      currentDetailComments = data.comments || [];
      renderComments();
    } catch(e) {
      document.getElementById('commentsList').innerHTML = '<div class="comments-empty">Не удалось загрузить комментарии</div>';
    }
  }

  document.getElementById('detailContent').addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if(!el) return;
    const action = el.getAttribute('data-action');
    const pid = el.getAttribute('data-pid');
    const post = pid ? findPost(pid) : null;
    if(action === 'media' && post){
      const now = Date.now();
      if(now - lastTap.t < 320 && lastTap.id === Number(post.id)){
        lastTap = { t: 0, id: 0 };
        showBigHeart(el);
        toggleLike(post, true);
      } else {
        lastTap = { t: now, id: Number(post.id) };
      }
      return;
    }
    if(action === 'like' && post){ toggleLike(post, false); return; }
    if(action === 'author'){ openUserProfile(Number(el.getAttribute('data-uid'))); return; }
    if(action === 'comment-focus'){ commentInput.focus(); return; }
  });

  function renderComments(){
    const list = document.getElementById('commentsList');
    if(currentDetailComments.length === 0){
      list.innerHTML = '<div class="comments-empty">Пока нет комментариев.<br>Будьте первым!</div>';
      return;
    }
    list.innerHTML = currentDetailComments.map(commentItemHtml).join('');
  }

  document.getElementById('commentsList').addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if(!el) return;
    if(el.getAttribute('data-action') === 'c-author'){
      openUserProfile(Number(el.getAttribute('data-uid')));
      return;
    }
    if(el.getAttribute('data-action') === 'c-reply'){
      const h = (el.getAttribute('data-handle') || '').replace(/^@/, '');
      commentInput.value = '@' + h + ' ';
      commentInput.focus();
      updateSendBtn();
      return;
    }
    if(el.getAttribute('data-action') === 'c-del'){
      deleteComment(Number(el.getAttribute('data-cid')));
    }
  });

  async function deleteComment(cid){
    try {
      const data = await apiRequest('/api/instagram/comments/' + cid, { method: 'DELETE' });
      currentDetailComments = currentDetailComments.filter(c => Number(c.id) !== cid);
      renderComments();
      const pid = Number(data.postId);
      const p = feedPosts.find(x => Number(x.id) === pid);
      if(p){
        p.comment_count = n2(p.comment_count) - 1;
        updatePostInCard(p);
      }
      if(currentDetailPost && Number(currentDetailPost.id) === pid){
        currentDetailPost.comment_count = n2(currentDetailPost.comment_count) - 1;
      }
      toast('Комментарий удалён');
    } catch(e) {
      toast('Не удалось удалить');
    }
  }

  const commentInput = document.getElementById('commentInput');
  const btnSendComment = document.getElementById('btnSendComment');
  function updateSendBtn(){
    btnSendComment.disabled = commentInput.value.trim().length === 0;
  }
  commentInput.addEventListener('input', updateSendBtn);

  async function sendComment(){
    const text = commentInput.value.trim();
    if(!text || !currentDetailPost) return;
    btnSendComment.disabled = true;
    try {
      const data = await apiRequest('/api/instagram/posts/' + currentDetailPost.id + '/comments', {
        method: 'POST',
        body: { text },
      });
      currentDetailComments.push(data.comment);
      renderComments();
      commentInput.value = '';
      const pid = Number(currentDetailPost.id);
      const p = feedPosts.find(x => Number(x.id) === pid);
      if(p){
        p.comment_count = n2(p.comment_count) + 1;
        updatePostInCard(p);
      }
      currentDetailPost.comment_count = n2(currentDetailPost.comment_count) + 1;
      setTimeout(() => {
        const ds = document.getElementById('detailScroll');
        if(ds) ds.scrollTop = ds.scrollHeight;
      }, 50);
    } catch(e) {
      toast(e.message === 'not_onboarded' ? 'Сначала создайте аккаунт' : 'Не удалось отправить');
    }
    updateSendBtn();
  }
  btnSendComment.addEventListener('click', sendComment);
  commentInput.addEventListener('keydown', (e) => {
    if(e.key === 'Enter'){ e.preventDefault(); sendComment(); }
  });

  const filePostImage = document.getElementById('filePostImage');
  const createPhotoBox = document.getElementById('createPhotoBox');
  const createCaptionEl = document.getElementById('createCaption');
  let pendingAvatarUrl = undefined;

  function resetCreateForm(){
    createImageUrl = null;
    createCaptionEl.value = '';
    createPhotoBox.querySelectorAll('img').forEach(i => i.remove());
    document.getElementById('createPhotoEmpty').style.display = 'flex';
    updatePublishBtn();
  }

  function updatePublishBtn(){
    document.getElementById('btnPublish').disabled = isPublishing ||
      (!createImageUrl && createCaptionEl.value.trim().length === 0);
  }
  createCaptionEl.addEventListener('input', updatePublishBtn);

  function pickPostImage(){
    filePostImage.value = '';
    filePostImage.click();
  }
  document.getElementById('createPhotoEmpty').addEventListener('click', pickPostImage);

  filePostImage.addEventListener('change', async () => {
    const file = filePostImage.files && filePostImage.files[0];
    if(!file) return;
    toast('Загрузка фото…');
    try {
      const url = await uploadImage(file);
      createImageUrl = url;

      createPhotoBox.querySelectorAll('img').forEach(el => el.remove());
      const img = document.createElement('img');
      img.src = API_BASE + url;
      createPhotoBox.appendChild(img);
      document.getElementById('createPhotoEmpty').style.display = 'none';
      updatePublishBtn();
    } catch(e) {
      toast('Не удалось загрузить фото');
    }
  });

  async function publishPost(){
    if(isPublishing) return;
    const caption = createCaptionEl.value.trim();
    if(!createImageUrl && !caption) return;
    isPublishing = true;
    const btn = document.getElementById('btnPublish');
    btn.disabled = true;
    btn.textContent = 'Публикация…';
    try {
      const data = await apiRequest('/api/instagram/posts', {
        method: 'POST',
        body: { imageUrl: createImageUrl, caption },
      });
      resetCreateForm();
      closeTopOverlay();
      toast('Публикация добавлена');

      const np = data.post;
      if(np){
        feedPosts = [np].concat(feedPosts.filter(x => Number(x.id) !== Number(np.id)));
        feedContainer.insertAdjacentHTML('afterbegin', postCardHtml(np));
        observeCards();
        document.getElementById('feedEmpty').classList.remove('show');
        if(baseTab === 'feed') feedScrollEl.scrollTop = 0;
      }

      loadFeed(true);
      if(myProfile){
        myPostsCount = n2(myPostsCount) + 1;
        loadMyPosts(true);
      }
    } catch(e) {
      if(e.message === 'not_onboarded'){ closeTopOverlay(); showOnboard(); }
      else toast('Не удалось опубликовать');
    } finally {
      isPublishing = false;
      btn.textContent = 'Поделиться';
      updatePublishBtn();
    }
  }
  document.getElementById('btnPublish').addEventListener('click', publishPost);

  const fileAvatar = document.getElementById('fileAvatar');
  const editName = document.getElementById('editName');
  const editHandle = document.getElementById('editHandle');
  const editBio = document.getElementById('editBio');
  let onboardAvatarUrl = null;

  function openEditProfile(){
    if(!myProfile) return;
    pendingAvatarUrl = undefined;
    editName.value = myProfile.display_name || '';
    editHandle.value = myProfile.handle || '';
    editBio.value = myProfile.bio || '';
    updateBioCount();
    renderEditAvatar();
    clearFieldErrors();
    openOverlay('screenEdit');
  }
  function renderEditAvatar(){
    const url = pendingAvatarUrl === undefined ? (myProfile && myProfile.avatar_url) : pendingAvatarUrl;
    document.getElementById('editAvatarImg').innerHTML = avatarImgHtml(url);
  }
  function updateBioCount(){
    document.getElementById('bioCount').textContent = String(editBio.value.length);
  }
  editBio.addEventListener('input', updateBioCount);
  function clearFieldErrors(){
    document.getElementById('fieldName').classList.remove('error');
    document.getElementById('fieldHandle').classList.remove('error');
    document.getElementById('handleErr').textContent = 'Некорректное имя пользователя';
  }
  function pickAvatar(){
    fileAvatar.value = '';
    fileAvatar.click();
  }
  document.getElementById('editAvatarPick').addEventListener('click', pickAvatar);
  document.getElementById('btnChangePhoto').addEventListener('click', pickAvatar);

  fileAvatar.addEventListener('change', async () => {
    const file = fileAvatar.files && fileAvatar.files[0];
    if(!file) return;
    const isOnboard = document.getElementById('screenOnboard').classList.contains('show');
    toast('Загрузка фото…');
    try {
      const url = await uploadImage(file);
      if(isOnboard){
        onboardAvatarUrl = url;
        renderOnboardAvatar();
      } else {
        pendingAvatarUrl = url;
        renderEditAvatar();
      }
    } catch(e) {
      toast('Не удалось загрузить фото');
    }
  });

  async function saveProfile(){
    if(isSavingProfile || !myProfile) return;
    clearFieldErrors();
    const displayName = editName.value.trim();
    const handle = editHandle.value.trim().replace(/^@/, '');
    const bio = editBio.value;

    if(!displayName){
      document.getElementById('fieldName').classList.add('error');
      return;
    }

    const body = {};
    if(displayName !== (myProfile.display_name || '')) body.displayName = displayName;
    if(handle !== (myProfile.handle || '')) body.handle = handle;
    if(bio !== (myProfile.bio || '')) body.bio = bio;
    if(pendingAvatarUrl !== undefined) body.avatarUrl = pendingAvatarUrl;
    if(Object.keys(body).length === 0){ closeTopOverlay(); return; }

    isSavingProfile = true;
    const btn = document.getElementById('btnSaveProfile');
    btn.disabled = true;
    try {
      const data = await apiRequest('/api/instagram/profile', { method: 'PATCH', body });
      myProfile = data.profile;
      pendingAvatarUrl = undefined;
      renderMyProfile();
      loadMyPosts(true);
      closeTopOverlay();
      toast('Профиль обновлён');
    } catch(e) {
      if(e.message === 'handle_taken'){
        document.getElementById('fieldHandle').classList.add('error');
        document.getElementById('handleErr').textContent = 'Это имя пользователя уже занято';
      } else if(e.message === 'invalid_handle'){
        document.getElementById('fieldHandle').classList.add('error');
      } else {
        toast('Не удалось сохранить');
      }
    } finally {
      isSavingProfile = false;
      btn.disabled = false;
    }
  }
  document.getElementById('btnSaveProfile').addEventListener('click', saveProfile);
  document.getElementById('btnEditProfile').addEventListener('click', openEditProfile);

  const onboardName = document.getElementById('onboardName');
  const onboardHandle = document.getElementById('onboardHandle');
  const onboardBtn = document.getElementById('onboardBtn');

  function showOnboard(){
    document.getElementById('screenOnboard').classList.add('show');
    renderOnboardAvatar();
  }
  function hideOnboard(){
    document.getElementById('screenOnboard').classList.remove('show');
  }
  function renderOnboardAvatar(){
    document.getElementById('onboardAvatarImg').innerHTML = avatarImgHtml(onboardAvatarUrl);
  }
  document.getElementById('onboardAvatarPick').addEventListener('click', () => {
    fileAvatar.value = '';
    fileAvatar.click();
  });

  function onboardErr(msg){
    const el = document.getElementById('onboardErr');
    if(!msg){ el.classList.remove('show'); return; }
    el.textContent = msg;
    el.classList.add('show');
  }
  function updateOnboardBtn(){
    onboardBtn.disabled = onboardName.value.trim().length === 0 || onboardHandle.value.trim().length === 0;
  }
  onboardName.addEventListener('input', updateOnboardBtn);
  onboardHandle.addEventListener('input', updateOnboardBtn);

  async function submitOnboard(){
    if(onboardBtn.disabled) return;
    onboardErr(null);
    document.getElementById('onboardLoading').classList.add('show');
    try {

      const body = { displayName: onboardName.value.trim(), handle: onboardHandle.value.trim().replace(/^@/, '') };
      if(onboardAvatarUrl) body.avatarUrl = onboardAvatarUrl;
      const data = await apiRequest('/api/instagram/onboard', { method: 'POST', body });
      myProfile = data.profile;
      hideOnboard();
      renderMyProfile();
      refreshTabAvatar();
      toast('Добро пожаловать в Instagram!');
    } catch(e) {
      if(e.message === 'handle_taken') onboardErr('Это имя пользователя уже занято');
      else if(e.message === 'invalid_handle') onboardErr('Имя пользователя: 3-20 символов, буквы, цифры, точки и _');
      else if(e.message === 'no_approved_character') onboardErr('Нужен хотя бы один одобренный персонаж (анкета в USA.gov), чтобы зарегистрироваться здесь');
      else onboardErr('Ошибка. Попробуйте ещё раз');
    } finally {
      document.getElementById('onboardLoading').classList.remove('show');
    }
  }
  onboardBtn.addEventListener('click', submitOnboard);

  document.getElementById('tabHome').addEventListener('click', () => setTab('feed'));
  document.getElementById('tabProfile').addEventListener('click', () => setTab('profile'));
  document.getElementById('tabCreate').addEventListener('click', () => {
    if(!myProfile || !myProfile.onboarded){ showOnboard(); return; }
    resetCreateForm();
    openOverlay('screenCreate');
  });
  document.getElementById('btnCreateFromProfile').addEventListener('click', () => {
    resetCreateForm();
    openOverlay('screenCreate');
  });
  document.getElementById('feedEmptyCreateBtn').addEventListener('click', () => {
    resetCreateForm();
    openOverlay('screenCreate');
  });
  document.getElementById('btnActivity').addEventListener('click', () => toast('Уведомлений пока нет'));
  document.getElementById('feedRetryBtn').addEventListener('click', () => loadFeed(true));

  const sheetMask = document.getElementById('sheetMask');
  const sheet = document.getElementById('sheet');
  function showSheet(items){
    sheet.innerHTML = items.map((it, i) =>
      '<div class="sheet-row ' + (it.destructive ? 'destructive' : '') + '" data-i="' + i + '">' +
      (it.toggle !== undefined
        ? '<div class="sheet-row-toggle"><span>' + it.label + '</span><div class="toggle-sw ' + (it.toggle ? 'on' : '') + '"></div></div>'
        : it.label) +
      '</div>'
    ).join('');
    sheet.querySelectorAll('.sheet-row').forEach(row => {
      row.addEventListener('click', () => {
        const it = items[Number(row.getAttribute('data-i'))];
        hideSheet();
        if(it && it.action) setTimeout(it.action, 120);
      });
    });
    sheetMask.classList.add('show');
    sheet.classList.add('show');
  }
  function hideSheet(){
    sheetMask.classList.remove('show');
    sheet.classList.remove('show');
  }
  sheetMask.addEventListener('click', hideSheet);

  document.getElementById('btnProfileMenu').addEventListener('click', () => {
    const dark = document.documentElement.classList.contains('dark');
    showSheet([
      { label: 'Тёмная тема', toggle: dark, action: () => applyDarkMode(!dark) },
      { label: 'Обновить', action: () => { loadFeed(true); loadMyProfile(); } },
      { label: 'Отмена' },
    ]);
  });

  (async function init(){
    try {
      const tg0 = window.Telegram && window.Telegram.WebApp;
      if(tg0){ tg0.ready(); tg0.expand(); }
    } catch(e) { console.warn('[instagram boot] tg.ready/expand failed', e); }

    try {
      currentUser = await ensureAuth();
    } catch(e) {

      document.getElementById('authErrOverlay').classList.remove('hidden');
      return;
    }

    try {
      if(AUTH_TOKEN && AUTH_TOKEN !== 'dev-no-token'){
        const data = await apiRequest('/api/instagram/profile');
        myProfile = data.profile;
        myPostsCount = n2(data.postsCount);
        myFollowersCount = n2(data.followersCount);
        myFollowingCount = n2(data.followingCount);
        renderMyProfile();
      }
    } catch(e) {
      myProfile = null;
    }

    if(!myProfile || !myProfile.onboarded){
      showOnboard();
    } else {
      loadMyPosts(true);
    }
    await loadFeed(true);
  })();
  const authErrRetryBtnEl = document.getElementById('authErrRetryBtn');
  if(authErrRetryBtnEl) authErrRetryBtnEl.addEventListener('click', () => {
    location.reload();
  });

  document.addEventListener('visibilitychange', () => {
    if(!document.hidden && myProfile && myProfile.onboarded){
      syncOverlayStack();
      if(baseTab === 'feed' && overlayStack.length === 0) loadFeed(true);
      else if(baseTab === 'profile' && overlayStack.length === 0) loadMyPosts(true);
    }
  });
  // Мост для instagram-plus.js (Direct, «поделиться»)
  window.IGX = {
    api: apiRequest, toast, openUserProfile, findPost, escapeHtml,
    get me(){ return myProfile; }, get currentUserId(){ return currentUserId; },
  };
  window.dispatchEvent(new Event('igx-ready'));
})();
