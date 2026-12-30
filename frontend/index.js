(function () {

  try{
    const tgRoot = window.Telegram && window.Telegram.WebApp;
    if(tgRoot){ tgRoot.ready(); tgRoot.expand(); }
  } catch(e){ console.warn('[init] tg.ready/expand failed', e); }

  const API_BASE = window.CotphoneApiBase;
  (function(){ fetch(API_BASE + '/health',{method:'GET',cache:'no-store'}).catch(()=>{}); })();

  // ── Тех. работы: гейт запускается СРАЗУ, отдельно от логина/gateAdminIcon
  // ниже, чтобы не ждать Telegram initData и запрос /api/auth/telegram —
  // это первый же fetch на странице. precheckOverlay (сплошной чёрный экран,
  // ставится в разметке синхронно, ещё до этого скрипта) держит интерфейс
  // скрытым, пока не придёт ответ, поэтому пользователь никогда не видит
  // "мигание" рабочего стола перед оверлеем тех. работ.
  let maintenanceModeActive = false;
  let maintenanceKnownRole = null; // роль, если уже известна из логина (см. gateAdminIcon) — приходит позже
  const precheckOverlay = document.getElementById('precheckOverlay');
  function hidePrecheckOverlay(){
    if(precheckOverlay) precheckOverlay.classList.add('hidden');
  }
  (async function checkMaintenanceModeOnLoad(){
    try{
      const res = await fetch(API_BASE + '/api/maintenance-status', { method: 'GET', cache: 'no-store' });
      if(!res.ok){ hidePrecheckOverlay(); return; }
      const data = await res.json();
      if(data && data.enabled){
        // На этот момент роль ещё может быть неизвестна (логин идёт параллельно
        // ниже, в gateAdminIcon) — но precheckOverlay уже скрывает интерфейс, так
        // что показывать maintenance-оверлей прямо сейчас безопасно: если чуть
        // позже выяснится, что это tech_admin/owner, оверлей снимется (см. ниже).
        showMaintenanceOverlay(data.message);
      }
    }catch(e){
      console.warn('[checkMaintenanceModeOnLoad] failed', e);
    }finally{
      hidePrecheckOverlay();
    }
  })();

  (async function gateAdminIcon(){
    const adminSlot = document.getElementById('adminSlot');
    try{
      const tg = window.Telegram && window.Telegram.WebApp;
      const initData = tg ? tg.initData : '';
      if(!initData){ return; }
      const res = await fetch(API_BASE + '/api/auth/telegram', {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ initData })
      });
      if(!res.ok) return;
      const data = await res.json();
      // Токен входа нужен системе телефона (уведомления, Cotphone ID в «Настройках»)
      if(data && data.token){
        window.PhoneAuth = { token: data.token, user: data.user || null };
        window.dispatchEvent(new CustomEvent('phone-auth', { detail: window.PhoneAuth }));
      }
      // Иконка админки — для любой роли администрации, а не только по is_admin.
      const u0 = data && data.user;
      if(u0 && (u0.is_admin || ['tech_admin','owner','supervisor','curator','economy','admin','reviewer'].includes(u0.role))){
        adminSlot.style.display = '';
        // Раскладку по сетке пересчитывает phone-grid.js (следит за display слотов)
        if(window.PhoneGrid) window.PhoneGrid.relayout();
        if(typeof onTourGridChanged === 'function') onTourGridChanged();
      }

      // Режим "Тех. работы": tech_admin/owner видят сайт как обычно. Роль
      // приходит из логина (параллельно с checkMaintenanceModeOnLoad выше),
      // поэтому здесь может понадобиться СНЯТЬ уже показанный maintenance-
      // оверлей, если выяснилось, что это как раз tech_admin/owner.
      const role = data && data.user && data.user.role;
      maintenanceKnownRole = role || null;
      if((['tech_admin','owner','supervisor'].includes(role)) && maintenanceModeActive){
        hideMaintenanceOverlay();
      }
    }catch(e){
      console.warn('[gateAdminIcon] failed, keeping admin icon hidden', e);
    }
  })();

  function showMaintenanceOverlay(message){
    // Если роль уже успела прийти из логина и это tech_admin/owner — не
    // показываем оверлей вообще (редкий случай гонки, когда логин успел
    // раньше проверки тех. работ).
    if(['tech_admin','owner','supervisor'].includes(maintenanceKnownRole)) return;
    maintenanceModeActive = true;
    const overlay = document.getElementById('phoneMaintOverlay');
    if(!overlay) return;
    if(message){
      const msgEl = document.getElementById('phoneMaintMsg');
      msgEl.textContent = message;
      msgEl.style.display = '';
    }
    overlay.classList.remove('hidden');
    // Закрываем любое уже открытое приложение и блокируем повторное открытие —
    // без этого можно было бы успеть открыть приложение до показа оверлея.
    document.querySelectorAll('.app-container').forEach(el => el.classList.remove('open'));
  }
  function hideMaintenanceOverlay(){
    maintenanceModeActive = false;
    const overlay = document.getElementById('phoneMaintOverlay');
    if(overlay) overlay.classList.add('hidden');
  }

  function readVpnConnectedFromStorage(){
    try{
      const raw = localStorage.getItem('vpn_demo_state_v1');
      if(!raw) return false;
      const s = JSON.parse(raw);
      return !!(s && s.connected);
    }catch(e){ return false; }
  }
  const darknetSlot = document.getElementById('darknetSlot');
  function setDarknetVisible(visible){
    if(!darknetSlot) return;
    const wasHidden = darknetSlot.style.display === 'none' || !darknetSlot.style.display;
    darknetSlot.style.display = visible ? '' : 'none';

    if(!visible){
      const cont = document.getElementById('darknetContainer');
      if(cont && cont.classList.contains('open')) cont.classList.remove('open');
    }
    if(visible && wasHidden && typeof onTourGridChanged === 'function') onTourGridChanged();
  }

  if(darknetSlot && readVpnConnectedFromStorage()){
    darknetSlot.style.display = '';
  }
  window.addEventListener('message', (e) => {
    if(e.origin !== location.origin) return;
    const rpChat = e.data?.type === 'rp-open-chat' && ['adsFrame','eventsFrame'].some(id => document.getElementById(id)?.contentWindow === e.source);
    if(e.data && e.data.type === 'vpn-status'){
      setDarknetVisible(!!e.data.connected);
    }

    if((rpChat || e.data?.type === 'open-telegram-chat') && /^[a-zA-Z0-9_]{3,20}$/.test(e.data.handle || '')){

      document.querySelectorAll('.app-container').forEach(el => el.classList.remove('open'));
      openApp('telegram');
      const tgFrame = document.getElementById('telegramFrame');
      if(tgFrame && tgFrame.contentWindow){
        const openChat = () => tgFrame.contentWindow.postMessage({ type: 'open-chat-by-handle', handle: e.data.handle }, location.origin);
        if (tgFrame.contentDocument?.body?.dataset.page === 'telegram') openChat();
        else tgFrame.addEventListener('load', openChat, { once: true });
      }
    }

    if(e.data && e.data.type === 'open-app' && e.data.app){
      document.querySelectorAll('.app-container').forEach(el => el.classList.remove('open'));
      openApp(e.data.app);
    }
  });

  function getTimeStr(){
    const now = new Date();
    return now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0');
  }
  function updateClock(){
    const t = getTimeStr();
    document.getElementById('clockStatus').textContent = t;
    document.getElementById('clockHome').textContent = t;
    document.getElementById('lockTime').textContent = t;
    const frame = document.getElementById('walletFrame');
    if(frame && frame.contentWindow){
      frame.contentWindow.postMessage({type:'sync-clock', time:t}, '*');
    }
    const tgFrame = document.getElementById('telegramFrame');
    if(tgFrame && tgFrame.contentWindow){
      tgFrame.contentWindow.postMessage({type:'sync-clock', time:t}, '*');
    }
    const govFrame = document.getElementById('govFrame');
    if(govFrame && govFrame.contentWindow){
      govFrame.contentWindow.postMessage({type:'sync-clock', time:t}, '*');
    }
    const adminFrame = document.getElementById('adminFrame');
    if(adminFrame && adminFrame.contentWindow){
      adminFrame.contentWindow.postMessage({type:'sync-clock', time:t}, '*');
    }
    const instagramFrame = document.getElementById('instagramFrame');
    if(instagramFrame && instagramFrame.contentWindow){
      instagramFrame.contentWindow.postMessage({type:'sync-clock', time:t}, '*');
    }
  }
  updateClock();
  setInterval(updateClock, 15000);
  document.getElementById('walletFrame').addEventListener('load', updateClock);
  document.getElementById('telegramFrame').addEventListener('load', updateClock);
  document.getElementById('govFrame').addEventListener('load', updateClock);
  document.getElementById('adminFrame').addEventListener('load', updateClock);
  document.getElementById('instagramFrame').addEventListener('load', updateClock);

  function sendInitData(frameEl){
    if(!frameEl || !frameEl.contentWindow) return;
    const tg = window.Telegram && window.Telegram.WebApp;
    const initData = tg ? tg.initData : '';

    frameEl.contentWindow.postMessage({ type: 'tg-init-data', initData: initData }, window.location.origin);
  }
  function sendInitDataToAll(){
    sendInitData(document.getElementById('walletFrame'));
    sendInitData(document.getElementById('telegramFrame'));
    sendInitData(document.getElementById('govFrame'));
    sendInitData(document.getElementById('adminFrame'));
    sendInitData(document.getElementById('instagramFrame'));
    sendInitData(document.getElementById('mapFrame'));
    sendInitData(document.getElementById('forbesFrame'));
    sendInitData(document.getElementById('darknetFrame'));
    sendInitData(document.getElementById('businessFrame'));
  }
  document.getElementById('walletFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('telegramFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('govFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('adminFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('instagramFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('mapFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('forbesFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('darknetFrame').addEventListener('load', function(){ sendInitData(this); });
  document.getElementById('businessFrame').addEventListener('load', function(){ sendInitData(this); });

  sendInitDataToAll();

  function showPhoneBannedOverlay(reason){
    const overlay = document.getElementById('phoneBannedOverlay');
    if(!overlay.classList.contains('hidden')) return;
    if(reason){
      document.getElementById('phoneBannedReasonLabel').style.display = '';
      document.getElementById('phoneBannedReasonText').style.display = '';
      document.getElementById('phoneBannedReasonText').textContent = reason;
    } else {
      document.getElementById('phoneBannedNoReason').style.display = '';
    }
    overlay.classList.remove('hidden');
  }
  window.addEventListener('message', function(event){
    const msg = event.data;
    if(event.origin === location.origin && msg && msg.type === 'user-banned'){
      showPhoneBannedOverlay(msg.reason);
    }
  });

  const days = ['Воскресенье','Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
  const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  function updateDate(){
    const now = new Date();
    document.getElementById('lockDate').textContent = days[now.getDay()] + ', ' + now.getDate() + ' ' + months[now.getMonth()];
  }
  updateDate();

  function fitDevice(){
    const wrap = document.getElementById('phoneWrap');
    // Запас под рамку корпуса (14px) и боковые кнопки (ещё ~4px) с каждой стороны,
    // иначе на телефоне кнопки громкости/питания уходили бы за край экрана.
    const availW = window.innerWidth - 44;
    const availH = window.innerHeight - 36;
    const scale = Math.min(availW / 390, availH / 844, 1);
    wrap.style.transform = 'scale(' + scale + ')';
  }
  fitDevice();
  window.addEventListener('resize', fitDevice);

  const FIRST_VISIT_DONE_KEY = 'usaGovUserPin_v1';
  function isFirstVisit(){
    try{ return !localStorage.getItem(FIRST_VISIT_DONE_KEY); }catch(e){ return true; }
  }
  function markVisited(){
    try{ localStorage.setItem(FIRST_VISIT_DONE_KEY, '1'); }catch(e){}
  }

  const lockscreen = document.getElementById('lockscreen');
  let startY = 0, currentY = 0, dragging = false, unlocked = false;
  let rafPending = false;

  function applyDrag(){
    rafPending = false;
    lockscreen.style.transform = 'translateY(' + currentY + 'px) translateZ(0)';
    const progress = Math.min(1, Math.abs(currentY) / 300);
    lockscreen.style.opacity = String(1 - progress * 0.6);
  }

  function onStart(y){
    if(unlocked) return;
    dragging = true;
    startY = y;
    lockscreen.style.transition = 'none';
  }
  function onMove(y){
    if(!dragging || unlocked) return;
    currentY = Math.min(0, y - startY);
    if(!rafPending){
      rafPending = true;
      requestAnimationFrame(applyDrag);
    }
  }
  function onEnd(){
    if(!dragging || unlocked) return;
    dragging = false;
    lockscreen.style.transition = 'transform 0.45s cubic-bezier(.22,1,.36,1), opacity 0.45s ease';
    if(Math.abs(currentY) > 130){
      unlockPhone();
    } else {
      lockscreen.style.transform = 'translateY(0) translateZ(0)';
      lockscreen.style.opacity = '1';
    }
    currentY = 0;
  }
  function unlockPhone(){
    if(unlocked) return;
    unlocked = true;
    const freshSetup = isFirstVisit();
    markVisited();
    lockscreen.style.transform = 'translateY(-844px) translateZ(0)';
    lockscreen.style.opacity = '0';

    preloadAllApps();
    window.dispatchEvent(new CustomEvent('phone-lock-change', { detail: { locked: false } }));
    setTimeout(()=>{
      if(!unlocked) return; // успели снова заблокировать за время анимации
      lockscreen.style.display = 'none';
      if(freshSetup){
        startOnboardingTour();
      }
    }, 460);
  }
  lockscreen.addEventListener('touchstart', e => onStart(e.touches[0].clientY), {passive:true});
  lockscreen.addEventListener('touchmove', e => onMove(e.touches[0].clientY), {passive:true});
  lockscreen.addEventListener('touchend', onEnd);
  lockscreen.addEventListener('touchcancel', onEnd);

  if(!('ontouchstart' in window)){
    lockscreen.addEventListener('mousedown', e => { onStart(e.clientY);
      const mm = ev => onMove(ev.clientY);
      const mu = ev => { onEnd(); document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); };
      document.addEventListener('mousemove', mm);
      document.addEventListener('mouseup', mu);
    });
  }
  lockscreen.addEventListener('click', () => { if(!dragging) unlockPhone(); });

  // Повторная блокировка (кнопка питания, см. phone-ui.js). Открытые
  // приложения остаются открытыми под экраном блокировки — как на iPhone.
  function lockPhone(){
    if(!unlocked) return;
    unlocked = false;
    dragging = false;
    currentY = 0;
    lockscreen.style.transition = 'none';
    lockscreen.style.display = '';
    lockscreen.style.transform = 'translateY(0) translateZ(0)';
    lockscreen.style.opacity = '1';
    void lockscreen.offsetHeight;
    lockscreen.style.transition = 'transform 0.45s cubic-bezier(.22,1,.36,1), opacity 0.45s ease';
    updateClock();
    updateDate();
    window.dispatchEvent(new CustomEvent('phone-lock-change', { detail: { locked: true } }));
  }
  window.PhoneLock = {
    lock: lockPhone,
    unlock: unlockPhone,
    isLocked: () => !unlocked,
  };

  // Перетаскивание иконок по сетке — в phone-grid.js (раньше иконки двигались
  // свободно и не сохраняли позицию после перезахода).

  const appContainer = document.getElementById('appContainer');
  const closeHint = document.getElementById('closeHint');
  const telegramContainer = document.getElementById('telegramContainer');
  const telegramCloseHint = document.getElementById('telegramCloseHint');
  const govContainer = document.getElementById('govContainer');
  const govCloseHint = document.getElementById('govCloseHint');
  const adminContainer = document.getElementById('adminContainer');
  const adminCloseHint = document.getElementById('adminCloseHint');
  const instagramContainer = document.getElementById('instagramContainer');
  const instagramCloseHint = document.getElementById('instagramCloseHint');

  let appTransitioning = false;
  // Если внутри открытия/закрытия что-то бросит исключение, флаг раньше оставался true
  // навсегда — и ни одно приложение больше не открывалось («телефон завис»).
  // Сторож снимает блокировку сам, независимо от того, дошёл ли код до своего сброса.
  let transitionGuard = null;
  function lockTransition(){
    appTransitioning = true;
    clearTimeout(transitionGuard);
    transitionGuard = setTimeout(() => { appTransitioning = false; }, 650);
  }

  function ensureFrameLoaded(frameEl){
    if(!frameEl) return;
    if(frameEl.src) return;
    const src = frameEl.getAttribute('data-src');
    if(src) frameEl.src = src;
  }

  const PRELOAD_STAGGER_MS = 250;
  function preloadAllApps(){
    const frameIds = ['vpnFrame', 'walletFrame', 'telegramFrame', 'govFrame', 'mapFrame', 'adminFrame', 'instagramFrame', 'forbesFrame', 'darknetFrame', 'businessFrame', 'settingsFrame', 'mailFrame', 'inventoryFrame'];
    frameIds.forEach((id, i) => {
      setTimeout(() => {
        ensureFrameLoaded(document.getElementById(id));
      }, i * PRELOAD_STAGGER_MS);
    });
  }

  function notifyAppOpened(frameEl){
    if(!frameEl || !frameEl.contentWindow) return;
    frameEl.contentWindow.postMessage({ type: 'app-opened' }, '*');
  }

  function openApp(which){
    if(appTransitioning) return;
    if(maintenanceModeActive) return; // тех. работы: обычным юзерам приложения недоступны
    // Анкета активного персонажа не одобрена — телефон заблокирован (кроме USA.gov и Настроек)
    if(window.PhoneCharacters && window.PhoneCharacters.isLocked() && !window.PhoneCharacters.isAllowedWhenLocked(which)){
      window.PhoneCharacters.flashLock();
      return;
    }
    lockTransition();
    if(which === 'telegram'){
      const frameEl = document.getElementById('telegramFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      telegramContainer.classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'gov'){
      const frameEl = document.getElementById('govFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      govContainer.classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'map'){
      const frameEl = document.getElementById('mapFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('mapContainer').classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'admin'){
      const frameEl = document.getElementById('adminFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      adminContainer.classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'instagram'){
      const frameEl = document.getElementById('instagramFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      instagramContainer.classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'forbes'){
      const frameEl = document.getElementById('forbesFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('forbesContainer').classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'vpn'){
      const frameEl = document.getElementById('vpnFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('vpnContainer').classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'darknet'){
      const frameEl = document.getElementById('darknetFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('darknetContainer').classList.add('open');
      setTimeout(updateClock, 60);
    } else if(which === 'business'){
      const frameEl = document.getElementById('businessFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('businessContainer').classList.add('open');
      setTimeout(updateClock, 60);
    } else if(GENERIC_APPS.includes(which)){
      // Новые приложения (Почта, Инвентарь): контейнер <id>Container, фрейм <id>Frame
      const frameEl = document.getElementById(which + 'Frame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById(which + 'Container').classList.add('open');
    } else if(which === 'settings'){
      const frameEl = document.getElementById('settingsFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      document.getElementById('settingsContainer').classList.add('open');
    } else {
      const frameEl = document.getElementById('walletFrame');
      ensureFrameLoaded(frameEl);
      notifyAppOpened(frameEl);
      appContainer.classList.add('open');
      setTimeout(updateClock, 60);
    }
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeApp(){
    if(appTransitioning) return;
    lockTransition();
    appContainer.classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeTelegram(){
    if(appTransitioning) return;
    lockTransition();
    telegramContainer.classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeGov(){
    if(appTransitioning) return;
    lockTransition();
    govContainer.classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeAdmin(){
    if(appTransitioning) return;
    lockTransition();
    adminContainer.classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeMap(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('mapContainer').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeInstagram(){
    if(appTransitioning) return;
    lockTransition();
    instagramContainer.classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeForbes(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('forbesContainer').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeVpn(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('vpnContainer').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeDarknet(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('darknetContainer').classList.remove('open');
    const frameEl = document.getElementById('darknetFrame');
    if(frameEl && frameEl.contentWindow){
      frameEl.contentWindow.postMessage({ type: 'app-closed' }, '*');
    }
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  function closeBusiness(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('businessContainer').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  const GENERIC_APPS = ['mail', 'inventory', 'ads', 'events'];
  function closeGenericApp(which){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById(which + 'Container').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  document.querySelectorAll('[data-generic-close]').forEach((hint) => {
    const which = hint.getAttribute('data-generic-close');
    hint.addEventListener('click', () => closeGenericApp(which));
    let sy = 0, drag = false;
    hint.addEventListener('touchstart', e => { drag = true; sy = e.touches[0].clientY; }, {passive:true});
    hint.addEventListener('touchmove', e => { if(drag && sy - e.touches[0].clientY > 60){ closeGenericApp(which); drag = false; } }, {passive:true});
    hint.addEventListener('touchend', () => { drag = false; });
  });
  function closeSettings(){
    if(appTransitioning) return;
    lockTransition();
    document.getElementById('settingsContainer').classList.remove('open');
    setTimeout(() => { appTransitioning = false; }, 500);
  }
  const settingsCloseHint = document.getElementById('settingsCloseHint');
  settingsCloseHint.addEventListener('click', closeSettings);
  let settingsCloseStartY = 0, settingsCloseDragging = false;
  settingsCloseHint.addEventListener('touchstart', e => { settingsCloseDragging = true; settingsCloseStartY = e.touches[0].clientY; }, {passive:true});
  settingsCloseHint.addEventListener('touchmove', e => {
    if(!settingsCloseDragging) return;
    if(settingsCloseStartY - e.touches[0].clientY > 60){ closeSettings(); settingsCloseDragging = false; }
  }, {passive:true});
  settingsCloseHint.addEventListener('touchend', () => settingsCloseDragging = false);
  settingsCloseHint.addEventListener('touchcancel', () => settingsCloseDragging = false);

  closeHint.addEventListener('click', closeApp);
  telegramCloseHint.addEventListener('click', closeTelegram);
  govCloseHint.addEventListener('click', closeGov);
  document.getElementById('mapCloseHint').addEventListener('click', closeMap);
  adminCloseHint.addEventListener('click', closeAdmin);
  instagramCloseHint.addEventListener('click', closeInstagram);
  document.getElementById('forbesCloseHint').addEventListener('click', closeForbes);
  document.getElementById('vpnCloseHint').addEventListener('click', closeVpn);
  document.getElementById('darknetCloseHint').addEventListener('click', closeDarknet);
  document.getElementById('businessCloseHint').addEventListener('click', closeBusiness);

  let closeStartY = 0, closeDragging = false;
  closeHint.addEventListener('touchstart', e => { closeDragging = true; closeStartY = e.touches[0].clientY; }, {passive:true});
  closeHint.addEventListener('touchmove', e => {
    if(!closeDragging) return;
    const delta = closeStartY - e.touches[0].clientY;
    if(delta > 60){ closeApp(); closeDragging = false; }
  }, {passive:true});
  closeHint.addEventListener('touchend', () => closeDragging = false);
  closeHint.addEventListener('touchcancel', () => closeDragging = false);

  let tgCloseStartY = 0, tgCloseDragging = false;
  telegramCloseHint.addEventListener('touchstart', e => { tgCloseDragging = true; tgCloseStartY = e.touches[0].clientY; }, {passive:true});
  telegramCloseHint.addEventListener('touchmove', e => {
    if(!tgCloseDragging) return;
    const delta = tgCloseStartY - e.touches[0].clientY;
    if(delta > 60){ closeTelegram(); tgCloseDragging = false; }
  }, {passive:true});
  telegramCloseHint.addEventListener('touchend', () => tgCloseDragging = false);
  telegramCloseHint.addEventListener('touchcancel', () => tgCloseDragging = false);

  let govCloseStartY = 0, govCloseDragging = false;
  govCloseHint.addEventListener('touchstart', e => { govCloseDragging = true; govCloseStartY = e.touches[0].clientY; }, {passive:true});
  govCloseHint.addEventListener('touchmove', e => {
    if(!govCloseDragging) return;
    const delta = govCloseStartY - e.touches[0].clientY;
    if(delta > 60){ closeGov(); govCloseDragging = false; }
  }, {passive:true});
  govCloseHint.addEventListener('touchend', () => govCloseDragging = false);
  govCloseHint.addEventListener('touchcancel', () => govCloseDragging = false);

  let adminCloseStartY = 0, adminCloseDragging = false;
  adminCloseHint.addEventListener('touchstart', e => { adminCloseDragging = true; adminCloseStartY = e.touches[0].clientY; }, {passive:true});
  adminCloseHint.addEventListener('touchmove', e => {
    if(!adminCloseDragging) return;
    const delta = adminCloseStartY - e.touches[0].clientY;
    if(delta > 60){ closeAdmin(); adminCloseDragging = false; }
  }, {passive:true});
  adminCloseHint.addEventListener('touchend', () => adminCloseDragging = false);
  adminCloseHint.addEventListener('touchcancel', () => adminCloseDragging = false);

  const mapCloseHint = document.getElementById('mapCloseHint');
  let mapCloseStartY = 0, mapCloseDragging = false;
  mapCloseHint.addEventListener('touchstart', e => { mapCloseDragging = true; mapCloseStartY = e.touches[0].clientY; }, {passive:true});
  mapCloseHint.addEventListener('touchmove', e => {
    if(!mapCloseDragging) return;
    const delta = mapCloseStartY - e.touches[0].clientY;
    if(delta > 60){ closeMap(); mapCloseDragging = false; }
  }, {passive:true});
  mapCloseHint.addEventListener('touchend', () => mapCloseDragging = false);
  mapCloseHint.addEventListener('touchcancel', () => mapCloseDragging = false);

  let instaCloseStartY = 0, instaCloseDragging = false;
  instagramCloseHint.addEventListener('touchstart', e => { instaCloseDragging = true; instaCloseStartY = e.touches[0].clientY; }, {passive:true});
  instagramCloseHint.addEventListener('touchmove', e => {
    if(!instaCloseDragging) return;
    const delta = instaCloseStartY - e.touches[0].clientY;
    if(delta > 60){ closeInstagram(); instaCloseDragging = false; }
  }, {passive:true});
  instagramCloseHint.addEventListener('touchend', () => instaCloseDragging = false);
  instagramCloseHint.addEventListener('touchcancel', () => instaCloseDragging = false);

  function resetAllGestureState(){

    document.querySelectorAll('.app-slot').forEach(s => {
      s.classList.remove('dragging');
      if(typeof s._forceEndDrag === 'function') s._forceEndDrag();
    });

    dragging = false;
    currentY = 0;
    if(!unlocked){
      lockscreen.style.transition = 'none';
      lockscreen.style.transform = 'translateY(0) translateZ(0)';
      lockscreen.style.opacity = '1';

      void lockscreen.offsetHeight;
      lockscreen.style.transition = 'transform 0.45s cubic-bezier(.22,1,.36,1), opacity 0.45s ease';
    }

    closeDragging = false;
    tgCloseDragging = false;
    govCloseDragging = false;
    adminCloseDragging = false;
    instaCloseDragging = false;
  }

  document.addEventListener('visibilitychange', () => {
    if(document.hidden){
      resetAllGestureState();
    } else {

      resetAllGestureState();
      updateClock();
      updateDate();
      fitDevice();
    }
  });

  window.addEventListener('pageshow', () => {
    resetAllGestureState();
    updateClock();
    updateDate();
    fitDevice();
  });
  window.addEventListener('pagehide', resetAllGestureState);
  window.addEventListener('blur', resetAllGestureState);

  const ONB_STEPS = [
    {
      title: 'Добро пожаловать',
      desc: 'Это рабочий стол вашего телефона в игре. Отсюда открываются все приложения — как на настоящем iPhone.',
      target: null,
    },
    {
      title: 'Wallet — ваши деньги',
      desc: 'Здесь виден баланс персонажа и история переводов. У каждого одобренного персонажа свой кошелёк.',
      target: 'walletSlot',
    },
    {
      title: 'Telegram — общение',
      desc: 'Переписывайтесь с другими игроками от лица своего персонажа.',
      target: 'telegramSlot',
    },
    {
      title: 'USA.gov — ваши персонажи',
      desc: 'Здесь вы создаёте анкету персонажа и следите за её статусом. Можно завести до 3 персонажей на аккаунт — переключение между ними прямо в этом приложении, через меню слева сверху.',
      target: 'govSlot',
    },
    {
      title: 'Объявления — найдите работу',
      desc: 'После одобрения анкеты откройте вакансии, а ближайшие RP посмотрите в Афише.',
      target: 'adsSlot',
    },
  ];
  let onbStepIndex = 0;
  const onbOverlay = document.getElementById('onbOverlay');
  const onbSpotlight = document.getElementById('onbSpotlight');
  const onbArrow = document.getElementById('onbArrow');
  const onbCard = document.getElementById('onbCard');

  function positionOnboardingStep(step){
    const cardH = onbCard.offsetHeight || 150;
    if(!step.target){
      onbSpotlight.style.opacity = '0';
      onbArrow.style.opacity = '0';

      onbCard.style.top = '';
      onbCard.style.bottom = '120px';
      return;
    }
    const slot = document.getElementById(step.target);
    if(!slot){ onbSpotlight.style.opacity = '0'; onbArrow.style.opacity = '0'; return; }
    const rect = slot.getBoundingClientRect();
    const phoneRect = document.getElementById('phone').getBoundingClientRect();

    const phoneEl = document.getElementById('phone');
    const scale = phoneEl.offsetWidth ? (phoneRect.width / phoneEl.offsetWidth) : 1;
    const top = (rect.top - phoneRect.top) / scale;
    const left = (rect.left - phoneRect.left) / scale;
    const w = rect.width / scale;
    const h = rect.height / scale;

    onbSpotlight.style.opacity = '1';
    onbSpotlight.style.top = (top - 8) + 'px';
    onbSpotlight.style.left = (left - 8) + 'px';
    onbSpotlight.style.width = (w + 16) + 'px';
    onbSpotlight.style.height = (h + 16) + 'px';

    onbArrow.style.opacity = '1';
    onbArrow.style.top = (top - 48) + 'px';
    onbArrow.style.left = (left + w/2 - 17) + 'px';

    const cardBottomY = top + h + 16 + cardH;
    if(cardBottomY < 780){
      onbCard.style.bottom = '';
      onbCard.style.top = (top + h + 24) + 'px';
    } else {
      onbCard.style.top = '';
      onbCard.style.bottom = '120px';
    }
  }

  function onTourGridChanged(){
    if(onbOverlay.classList.contains('open')) positionOnboardingStep(ONB_STEPS[onbStepIndex]);
  }

  function renderOnboardingStep(){
    const step = ONB_STEPS[onbStepIndex];
    document.getElementById('onbStepLabel').textContent = `ШАГ ${onbStepIndex+1} ИЗ ${ONB_STEPS.length}`;
    document.getElementById('onbTitle').textContent = step.title;
    document.getElementById('onbDesc').textContent = step.desc;
    document.getElementById('onbNextBtn').textContent = onbStepIndex === ONB_STEPS.length - 1 ? 'Начать' : 'Далее';

    const dotsEl = document.getElementById('onbDots');
    dotsEl.innerHTML = ONB_STEPS.map((_, i) => `<span class="${i===onbStepIndex?'active':''}"></span>`).join('');

    positionOnboardingStep(step);
  }

  function startOnboardingTour(){
    onbStepIndex = 0;
    onbOverlay.classList.add('open');
    renderOnboardingStep();
  }
  function endOnboardingTour(){
    onbOverlay.classList.remove('open');
  }
  document.getElementById('onbNextBtn').addEventListener('click', () => {
    if(onbStepIndex === ONB_STEPS.length - 1){ endOnboardingTour(); return; }
    onbStepIndex++;
    renderOnboardingStep();
  });
  document.getElementById('onbSkipBtn').addEventListener('click', endOnboardingTour);
  window.addEventListener('resize', () => {
    if(onbOverlay.classList.contains('open')) positionOnboardingStep(ONB_STEPS[onbStepIndex]);
  });

  window.openApp = openApp;
})();
