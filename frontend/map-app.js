(function () {

  const MAP_X_MAX  =  1526;
  const MAP_X_MIN  = -1542;
  const MAP_Z_MIN  = -1542;
  const MAP_Z_MAX  =  1526;
  const MAP_W_PX   = 700;
  const MAP_H_PX   = 700;

  const MAP_DX = MAP_X_MAX - MAP_X_MIN;
  const MAP_DZ = MAP_Z_MAX - MAP_Z_MIN;

  function worldToPixel(x, z) {

    const px = ((MAP_X_MAX - x) / MAP_DX) * MAP_W_PX;

    const py = ((z - MAP_Z_MIN) / MAP_DZ) * MAP_H_PX;
    return { px: Math.round(px), py: Math.round(py) };
  }

  const API_BASE = window.CotphoneApiBase;
  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;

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
      startPolling();
    }
    if (m && m.type === 'app-closed') {
      stopPolling();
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

  async function ensureAuth() {
    if (AUTH_TOKEN) {
      try {
        const r = await fetch(API_BASE + '/api/auth/me', {
          headers:{ 'Authorization':'Bearer '+AUTH_TOKEN }
        });
        if (r.ok) return true;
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
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ initData })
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
      return true;
    } catch(e){ return false; }
  }

  const wrap = document.getElementById('mapWrap');
  const inner = document.getElementById('mapInner');
  let scale = 1, offX = 0, offY = 0;

  function clampOffset(s, ox, oy) {
    const vw = wrap.clientWidth, vh = wrap.clientHeight;
    const mw = MAP_W_PX * s, mh = MAP_H_PX * s;
    const minX = Math.min(0, vw - mw), minY = Math.min(0, vh - mh);
    return {
      ox: Math.max(minX, Math.min(0, ox)),
      oy: Math.max(minY, Math.min(0, oy))
    };
  }

  function applyTransform(s, ox, oy, animate) {
    const c = clampOffset(s, ox, oy);
    scale = s; offX = c.ox; offY = c.oy;
    inner.style.transition = animate ? 'transform .25s ease' : 'none';
    inner.style.transform = `translate(${offX}px,${offY}px) scale(${scale})`;
  }

  function centerMap() {
    const vw = wrap.clientWidth, vh = wrap.clientHeight;
    const s = Math.max(vw / MAP_W_PX, vh / MAP_H_PX) * 1.05;
    const ox = (vw - MAP_W_PX * s) / 2;
    const oy = (vh - MAP_H_PX * s) / 2;
    applyTransform(s, ox, oy, false);
  }
  window.addEventListener('resize', centerMap);
  centerMap();

  document.getElementById('resetBtn').addEventListener('click', () => centerMap());

  function zoomStep(dir) {
    const rect = wrap.getBoundingClientRect();
    const mx = rect.width / 2, my = rect.height / 2;
    const delta = dir > 0 ? 1.35 : 0.74;
    const ns = Math.max(0.3, Math.min(6, scale * delta));
    const ratio = ns / scale;
    applyTransform(ns, mx - ratio*(mx - offX), my - ratio*(my - offY), true);
  }
  document.getElementById('zoomInBtn').addEventListener('click', () => zoomStep(1));
  document.getElementById('zoomOutBtn').addEventListener('click', () => zoomStep(-1));

  let dragging = false, dragStartX = 0, dragStartY = 0, dragOffX = 0, dragOffY = 0;
  wrap.addEventListener('mousedown', e => {
    dragging = true; wrap.classList.add('grabbing');
    dragStartX = e.clientX; dragStartY = e.clientY;
    dragOffX = offX; dragOffY = offY;
  });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    applyTransform(scale, dragOffX + e.clientX - dragStartX, dragOffY + e.clientY - dragStartY, false);
  });
  window.addEventListener('mouseup', () => { dragging = false; wrap.classList.remove('grabbing'); });

  wrap.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = wrap.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const delta = e.deltaY < 0 ? 1.15 : 0.87;
    const ns = Math.max(0.3, Math.min(6, scale * delta));
    const ratio = ns / scale;
    applyTransform(ns, mx - ratio*(mx - offX), my - ratio*(my - offY), false);
  }, { passive: false });

  let touches = [], pinchDist0 = 0, pinchScale0 = 1, pinchMidX = 0, pinchMidY = 0, pinchOffX0 = 0, pinchOffY0 = 0;
  function touchDist(t) {
    return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  }
  wrap.addEventListener('touchstart', e => {
    e.preventDefault();
    touches = [...e.touches];
    if (touches.length === 2) {
      pinchDist0 = touchDist(touches); pinchScale0 = scale;
      pinchMidX = (touches[0].clientX + touches[1].clientX) / 2;
      pinchMidY = (touches[0].clientY + touches[1].clientY) / 2;
      pinchOffX0 = offX; pinchOffY0 = offY;
    } else {
      dragStartX = touches[0].clientX; dragStartY = touches[0].clientY;
      dragOffX = offX; dragOffY = offY;
    }
  }, { passive: false });
  wrap.addEventListener('touchmove', e => {
    e.preventDefault();
    const t = [...e.touches];
    if (t.length === 2) {
      const d = touchDist(t);
      const ns = Math.max(0.3, Math.min(6, pinchScale0 * (d / pinchDist0)));
      const ratio = ns / pinchScale0;
      const rect = wrap.getBoundingClientRect();
      const mx = pinchMidX - rect.left, my = pinchMidY - rect.top;
      applyTransform(ns, mx - ratio*(mx - pinchOffX0), my - ratio*(my - pinchOffY0), false);
    } else if (t.length === 1) {
      applyTransform(scale, dragOffX + t[0].clientX - dragStartX, dragOffY + t[0].clientY - dragStartY, false);
    }
  }, { passive: false });

  const pinsEl   = document.getElementById('pins');
  const countEl  = document.getElementById('playerCount');
  const emptyEl  = document.getElementById('emptyHint');
  const dotEl    = document.getElementById('refreshDot');
  const nextEl   = document.getElementById('nextUpdate');
  const cardEl   = document.getElementById('playerCard');
  const cardAvatarEl = document.getElementById('playerCardAvatar');
  const cardNameEl   = document.getElementById('playerCardName');
  const cardNickEl   = document.getElementById('playerCardNick');


  let openCardNick = null;

  function showPlayerCard(p, px, py) {
    openCardNick = (p.nick || '').toLowerCase();
    const hasPhoto = p.photo && p.photo.trim() !== '';
    const initials = (p.rpName || p.nick || '?').slice(0,2).toUpperCase();
    const photoSrc = hasPhoto
      ? (/^https?:\/\//.test(p.photo) ? p.photo : API_BASE + p.photo)
      : '';

    cardAvatarEl.innerHTML = '';
    cardAvatarEl.textContent = initials;
    if (photoSrc) {
      const cardNickAtRequest = openCardNick;
      const preload = new Image();
      preload.onload = () => {
        if (openCardNick !== cardNickAtRequest) return;
        const img = document.createElement('img');
        img.alt = '';
        img.src = photoSrc;
        cardAvatarEl.innerHTML = '';
        cardAvatarEl.appendChild(img);
      };

      preload.src = photoSrc;
    }
    cardNameEl.textContent = p.rpName || p.nick;
    cardNickEl.textContent = p.rpName ? p.nick : '';
    cardEl.style.left = px + 'px';
    cardEl.style.top  = py + 'px';
    cardEl.classList.add('visible');
  }
  function hidePlayerCard() { openCardNick = null; cardEl.classList.remove('visible'); }

  const pinsByNick = new Map();

  function renderPlayers(players) {
    const n = players.length;
    countEl.textContent = n === 0 ? 'Нет онлайн' : n + ' онлайн';
    emptyEl.classList.toggle('visible', n === 0);

    const seen = new Set();
    let cardStillOpen = false;

    for (const p of players) {
      const nick = (p.nick || '').toLowerCase();
      seen.add(nick);
      const { px, py } = worldToPixel(p.x, p.z);

      let entry = pinsByNick.get(nick);
      if (!entry) {
        const pin = document.createElement('div');
        pin.className = 'player-pin';
        pin.addEventListener('click', (e) => {
          e.stopPropagation();
          showPlayerCard(p, parseFloat(pin.style.left), parseFloat(pin.style.top));
        });
        pinsEl.appendChild(pin);
        entry = { el: pin, lastRpName: null, lastHasPhoto: null };
        pinsByNick.set(nick, entry);
      }

      entry.el.style.left = px + 'px';
      entry.el.style.top  = py + 'px';
      entry.p = p;

      const hasPhoto = !!(p.photo && p.photo.trim() !== '');
      const rpName = p.rpName || p.nick;

      if (entry.lastRpName !== rpName || entry.lastHasPhoto !== hasPhoto) {
        const initials = (p.rpName || p.nick || '?').slice(0,2).toUpperCase();
        const photoSrc = hasPhoto
          ? (/^https?:\/\//.test(p.photo) ? p.photo : API_BASE + p.photo)
          : '';

        entry.el.innerHTML = `
          <div class="player-avatar">
            <div class="initials">${initials}</div>
          </div>
          <div class="player-label">${escapeHtml((p.rpName || p.nick).slice(0,18))}</div>
        `;
        if (photoSrc) {
          const preload = new Image();
          preload.onload = () => {

            if (pinsByNick.get(nick) !== entry) return;
            const av = entry.el.querySelector('.player-avatar');
            if (!av) return;
            const img = document.createElement('img');
            img.alt = '';
            img.src = photoSrc;
            av.innerHTML = '';
            av.appendChild(img);
          };

          preload.src = photoSrc;
        }
        entry.lastRpName = rpName;
        entry.lastHasPhoto = hasPhoto;
      }

      if (openCardNick === nick) {
        cardStillOpen = true;
        cardEl.style.left = px + 'px';
        cardEl.style.top  = py + 'px';
        cardNameEl.textContent = p.rpName || p.nick;
        cardNickEl.textContent = p.rpName ? p.nick : '';
      }
    }

    for (const [nick, entry] of pinsByNick) {
      if (!seen.has(nick)) {
        entry.el.remove();
        pinsByNick.delete(nick);
      }
    }

    if (openCardNick && !cardStillOpen) hidePlayerCard();
  }

  wrap.addEventListener('mousedown', hidePlayerCard);
  wrap.addEventListener('touchstart', hidePlayerCard, { passive: true });

  const POLL_INTERVAL = 5000;
  let countdown = POLL_INTERVAL / 1000;
  let countdownTimer = null;

  function startCountdown() {
    clearInterval(countdownTimer);
    countdown = POLL_INTERVAL / 1000;
    countdownTimer = setInterval(() => {
      countdown--;
      nextEl.textContent = countdown > 0 ? `·${countdown}с` : '';
      if (countdown <= 0) clearInterval(countdownTimer);
    }, 1000);
  }

  async function fetchLocations() {
    if (!AUTH_TOKEN) {
      const ok = await ensureAuth();
      if (!ok) return;
    }
    try {
      dotEl.style.background = '#f59e0b';
      const r = await fetch(API_BASE + '/api/server/locations', {
        headers:{ 'Authorization':'Bearer '+AUTH_TOKEN }
      });
      if (r.status === 401) {
        AUTH_TOKEN = null;
        sessionStorage.removeItem('authToken');
        await ensureAuth();
        return;
      }
      if (!r.ok) return;
      const d = await r.json();
      renderPlayers(d.players || []);
      dotEl.style.background = d.connected ? '#34d399' : '#ef4444';
      const status = document.getElementById('rpMapStatus');
      if (status) status.textContent = d.connected ? 'Связь с Roblox есть' : 'Нет свежих данных Roblox';
      if (status && d.lastUpdatedAt) {
        status.textContent += ' · ' + new Date(d.lastUpdatedAt).toLocaleTimeString();
      }
      startCountdown();
    } catch(e) {
      dotEl.style.background = '#ef4444';
      const status = document.getElementById('rpMapStatus');
      if (status) status.textContent = 'Нет связи с API';
    }
  }

  let pollTimer = null;
  function startPolling() {
    clearInterval(pollTimer);
    fetchLocations();
    pollTimer = setInterval(fetchLocations, POLL_INTERVAL);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
    clearInterval(countdownTimer);
    countdownTimer = null;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && pollTimer) fetchLocations();
  });
  window.addEventListener('focus', () => { if (pollTimer) fetchLocations(); });
  window.addEventListener('pageshow', () => { if (pollTimer) fetchLocations(); });

  (async () => {
    await ensureAuth();
    startPolling();
  })();
})();
