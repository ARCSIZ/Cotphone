

'use strict';

const App = {};

// Единая безопасная реализация экранирования HTML — раньше было 8 разных
// локальных копий внутри App.*App модулей с чуть разным поведением (не все
// экранировали кавычки), что делало легко случайно вызвать «не ту» копию и
// получить XSS в атрибуте. Экранирует &<>"' и безопасно обрабатывает
// null/undefined — эта версия покрывает и текстовые узлы, и HTML-атрибуты.
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Значение для подстановки как JS-строки ВНУТРИ HTML-атрибута-обработчика
// (onerror="...=${jsAttrStr(x)}"). Одного escapeHtml тут мало: браузер сначала
// раскодирует &#39; обратно в ' и только потом выполнит JS — кавычка в имени
// ломала строку и позволяла внедрить код. JSON.stringify даёт корректный
// JS-литерал (с кавычками), escapeHtml — безопасный атрибут.
function jsAttrStr(str) {
  return escapeHtml(JSON.stringify(String(str == null ? '' : str)));
}

App.index = function() {

  try{
    const tgRoot = window.Telegram && window.Telegram.WebApp;
    if(tgRoot){ tgRoot.ready(); tgRoot.expand(); }
  } catch(e){ console.warn('[init] tg.ready/expand failed', e); }

  const API_BASE = 'https://cotphone.fly.dev';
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
      if(u0 && (u0.is_admin || ['tech_admin','owner','admin'].includes(u0.role))){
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
      if((role === 'tech_admin' || role === 'owner') && maintenanceModeActive){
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
    if(maintenanceKnownRole === 'tech_admin' || maintenanceKnownRole === 'owner') return;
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
    if(e.data && e.data.type === 'vpn-status'){
      setDarknetVisible(!!e.data.connected);
    }

    if(e.data && e.data.type === 'open-telegram-chat' && e.data.handle){

      document.querySelectorAll('.app-container').forEach(el => el.classList.remove('open'));
      openApp('telegram');
      const tgFrame = document.getElementById('telegramFrame');
      if(tgFrame && tgFrame.contentWindow){
        tgFrame.contentWindow.postMessage({ type: 'open-chat-by-handle', handle: e.data.handle }, window.location.origin);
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
    if(msg && msg.type === 'user-banned'){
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
  const GENERIC_APPS = ['mail', 'inventory'];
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
      desc: 'Здесь виден баланс персонажа и история переводов. Один кошелёк общий на все ваши персонажи.',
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
};

App.walletApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';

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
};

App.telegramApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';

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
};

App.instagramApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';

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
};

App.darknetApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';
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
};

App.adminPanelApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';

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

  let MY_ROLE = 'admin';
  let MY_PERMS = { canManageMoney:false, canDeleteCharacter:false, canBan:false, canManageRoles:false, canManagePresident:false, assignableRoles:[] };

  const ROLE_LABELS = { tech_admin:'Тех. админ', owner:'Владелец', admin:'Админ', user:'Игрок' };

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
  }

  let currentView = 'applications';
  const VIEW_TITLES = { applications:'Анкеты', players:'Игроки', factions:'Фракции', crimeFactions:'Криминальные фракции', business:'Бизнесы', licenses:'Лицензии', instagram:'Instagram', darknet:'Даркнет', log:'Журнал', maintenance:'Тех. работы' };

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

  function roleRank(role){ return { user:0, admin:1, owner:2, tech_admin:3 }[role] ?? 0; }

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
    if(MY_PERMS.canManageRoles && p.role !== 'tech_admin' && userId !== CURRENT_USER?.id){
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
};

App.usaGovCharacterApp = function() {
  const FIELDS = [
    { id:'photo', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'01', type:'photo', label:'Фотография персонажа', hint:'Загрузите портретное фото для удостоверения личности.', required:true },
    { id:'lastName', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'02', type:'text', label:'Фамилия персонажа', placeholder:'Например: Волков', required:true },
    { id:'firstName', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'03', type:'text', label:'Имя персонажа', placeholder:'Например: Артём', required:true },
    { id:'middleName', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'04', type:'text', label:'Второе имя персонажа', hint:'Если у персонажа нет второго имени — напишите «нет».', placeholder:'Например: нет', required:true },
    { id:'gender', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'05', type:'choice', label:'Пол персонажа', required:true, cols:1,
      options:[
        {v:'Мужской', sub:'М', icon:'m'}, {v:'Женский', sub:'Ж', icon:'f'}
      ]},
    { id:'birthDate', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'06', type:'date', label:'Дата рождения персонажа', required:true },
    { id:'birthPlace', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'07', type:'text', label:'Место рождения', hint:'Формат: <b>Город, Страна</b>', placeholder:'Например: Нью-Йорк, США', required:true },
    { id:'citizenship', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'08', type:'text', label:'Гражданство персонажа', placeholder:'Например: США', required:true },
    { id:'bio', section:'РАЗДЕЛ I — ЛИЧНЫЕ ДАННЫЕ', num:'09', type:'textarea', label:'Краткая биография персонажа', hint:'Минимум <b>50 слов</b>. Опишите историю персонажа и его планы.', placeholder:'Расскажите, кто ваш персонаж, откуда он, что с ним произошло и к чему он стремится...', required:true, minWords:50 },
    { id:'psyche', section:'РАЗДЕЛ II — МЕДИЦИНСКАЯ КАРТА', num:'10', type:'choice', label:'Психика персонажа', required:true, cols:2,
      options:[ {v:'Стабильная', sub:'Устойчива к стрессу', icon:'check'}, {v:'Нестабильная', sub:'Подвержена срывам', icon:'bolt'} ] },
    { id:'health', section:'РАЗДЕЛ II — МЕДИЦИНСКАЯ КАРТА', num:'11', type:'textarea', label:'Проблемы со здоровьем', hint:'Укажите диагнозы, инвалидность, синдромы и т.д. Если их нет — напишите «нет».', placeholder:'Например: нет', required:true, small:true },
    { id:'painTolerance', section:'РАЗДЕЛ II — МЕДИЦИНСКАЯ КАРТА', num:'12', type:'choice', label:'Болевой порог', required:true, cols:2,
      options:[ {v:'Низкий', sub:'Чувствителен к боли', icon:'low'}, {v:'Высокий', sub:'Хорошо переносит боль', icon:'high'} ] },
    { id:'height', section:'РАЗДЕЛ II — МЕДИЦИНСКАЯ КАРТА', num:'13', type:'number', label:'Рост персонажа', placeholder:'см', required:true },
    { id:'weight', section:'РАЗДЕЛ II — МЕДИЦИНСКАЯ КАРТА', num:'14', type:'number', label:'Вес персонажа', placeholder:'кг', required:true },
    { id:'robloxNick', section:'ООС ЧАСТЬ', num:'15', type:'text', label:'Ваш ник в Roblox (основной)', placeholder:'Например: xX_Player_Xx', required:true },
  ];

  const ICONS = {
    m: '<path d="M9 15a5 5 0 100-10 5 5 0 000 10zM16 3l-3.5 3.5M15 3h4v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    f: '<circle cx="12" cy="9" r="5" stroke="currentColor" stroke-width="1.8"/><path d="M12 14v7M9 18h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    o: '<circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.8"/><path d="M12 8v4M12 16h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    check: '<path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    bolt: '<path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>',
    low: '<path d="M4 14h16M4 14l4-4M4 14l4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    high: '<path d="M4 12h16M16 6l4 6-4 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  };

  const API_BASE = 'https://cotphone.fly.dev';

  let AUTH_TOKEN = sessionStorage.getItem('authToken') || null;
  let CURRENT_USER = null;

  let resolveAuthReady;
  const authReadyPromise = new Promise(resolve => { resolveAuthReady = resolve; });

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

  // ── Полноэкранный гейт приглашения во фракцию ───────────────────
  let inviteGateBusy = false;
  let inviteGateQueue = [];
  async function checkInviteGate(){
    if(inviteGateBusy) return;
    if(bannedOverlayShown) return;
    try{
      if (!AUTH_TOKEN) { await authReadyPromise; }
      if (!AUTH_TOKEN) return;
      const d = await apiRequest('/api/factions/invites').catch(() => null);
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
    avatarEl.innerHTML = inv.avatar_url ? `<img src="${escapeHtml(fxAvatarSrc(inv.avatar_url))}" alt="">` : escapeHtml((inv.name||'Ф')[0].toUpperCase());
    document.getElementById('gateTitle').textContent = inv.name;
    document.getElementById('gateSub').textContent = inv.description
      ? inv.description
      : 'Вас зовут вступить в эту фракцию.';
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
      await apiRequest(`/api/factions/invites/${inviteId}/${action}`, { method:'POST' });
      showToast(action === 'accept' ? 'Вы вступили во фракцию' : 'Приглашение отклонено');
      inviteGateQueue = inviteGateQueue.filter(i => i.id !== inviteId);
      inviteGateBusy = false;
      if(inviteGateQueue.length){
        renderInviteGate();
      } else {
        document.getElementById('inviteGateOverlay').classList.add('hidden');
      }
      if(typeof renderFactions === 'function') renderFactions({ silent:true });
    }catch(e){
      console.error(e);
      inviteGateBusy = false;
      if(action === 'accept' && (e?.data?.error === 'already_in_another_faction' || e?.data?.error === 'faction_member_limit')){
        showToast('Персонаж уже состоит в 3 фракциях — это максимум');
      } else {
        showToast(action === 'accept' ? 'Не удалось принять приглашение' : 'Не удалось отклонить');
      }
      document.getElementById('gateAcceptBtn').disabled = false;
      document.getElementById('gateDeclineBtn').disabled = false;
    }
  }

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
      if (res.status === 403 && data && data.error === 'banned') {
        showBannedOverlay(data.reason);
      }
      const err = new Error((data && data.error) || ('http_' + res.status));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }
  async function apiUpload(file) {
    const form = new FormData();
    form.append('image', file);
    const res = await fetch(API_BASE + '/api/upload/image', {
      method: 'POST',
      headers: AUTH_TOKEN ? { 'Authorization': 'Bearer ' + AUTH_TOKEN } : {},
      body: form,
    });

    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error((data && data.error) || 'upload_failed');

    return data.url;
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
    if (msg && msg.type === 'app-opened') {
      checkInviteGate();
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

  const state = {};
  let current = -1;
  const TOTAL = FIELDS.length;
  let uploadingPhoto = false;

  function sanitizeNickValue(v){
    return String(v || '')
      .replace(/[\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function wordCount(str){ return (str.trim().match(/\S+/g) || []).length; }
  const MONTHS_RU = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  function formatDateDisplay(iso){
    const [y,m,d] = iso.split('-').map(Number);
    if(!y||!m||!d) return iso;
    return `${d} ${MONTHS_RU[m-1]} ${y}`;
  }
  function calcAge(iso){

    const [by, bm, bd] = String(iso).split('-').map(Number);
    if(!by || !bm || !bd) return '';
    const t = new Date();
    let age = t.getFullYear() - by;
    const mDiff = t.getMonth() + 1 - bm;
    if(mDiff < 0 || (mDiff === 0 && t.getDate() < bd)) age--;
    if(age < 0 || isNaN(age)) return '';
    return `${age} ${ageWord(age)}`;
  }
  function ageWord(n){
    const n10 = n % 10, n100 = n % 100;
    if(n100 >= 11 && n100 <= 14) return 'лет';
    if(n10 === 1) return 'год';
    if(n10 >= 2 && n10 <= 4) return 'года';
    return 'лет';
  }
  function genCaseNumber(){
    const letter = String.fromCharCode(65 + Math.floor(Math.random()*26));
    const p1 = Math.floor(100 + Math.random()*900);
    const p2 = Math.floor(100 + Math.random()*900);
    const p3 = Math.floor(100 + Math.random()*900);
    return `${letter}${p1}-${p2}-${p3}`;
  }
  const caseNumber = genCaseNumber();

  function showToast(msg){
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(()=> t.classList.remove('show'), 1800);
  }
  function updateProgress(){
    const pct = current < 0 ? 0 : (current / TOTAL) * 100;
    document.getElementById('progressFill').style.width = pct + '%';
  }

  function renderStep(idx){
    const f = FIELDS[idx];
    const card = document.getElementById('stepCard');
    let html = `<div class="step-eyebrow">${parseInt(f.num,10)} / ${TOTAL}</div>`;
    html += `<div class="step-title">${f.label}</div>`;
    html += f.hint ? `<div class="step-hint">${f.hint}</div>` : `<div class="step-hint" style="opacity:0;height:0;margin:0;">&nbsp;</div>`;

    if(f.type === 'text' || f.type === 'number'){
      html += `<div class="search-input-wrap">
        <input id="fieldInput" type="${f.type==='number'?'number':'text'}" inputmode="${f.type==='number'?'numeric':'text'}" placeholder="${f.placeholder||''}" autocomplete="off" value="${escapeHtml(state[f.id]||'')}">
        <button class="search-go" id="fieldGo" aria-label="Далее"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>`;
    } else if(f.type === 'textarea'){
      html += `<textarea class="field-box ${f.small?'small':''}" id="fieldInput" placeholder="${f.placeholder||''}">${escapeHtml(state[f.id]||'')}</textarea>`;
      if(f.minWords) html += `<div class="word-count" id="wordCount">0 / ${f.minWords} слов</div>`;
    } else if(f.type === 'date'){
      const val = state[f.id]||'';
      html += `<div class="date-picker-wrap">
        <button type="button" class="date-display" id="dateDisplay">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="18" height="16" rx="3" stroke="currentColor" stroke-width="1.8"/><path d="M8 3v4M16 3v4M3 10h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          <span id="dateDisplayText">${val ? formatDateDisplay(val) : 'Выбрать дату'}</span>
        </button>
        <input type="date" id="fieldInput" value="${escapeHtml(val)}" max="${new Date().toISOString().slice(0,10)}">
        <div class="date-age" id="dateAge"></div>
      </div>`;
    } else if(f.type === 'choice'){
      html += `<div class="tile-grid ${f.cols===1?'stack':''}">`;
      f.options.forEach(opt => {
        const sel = state[f.id] === opt.v ? 'selected' : '';
        html += `<button type="button" class="choice-tile ${sel}" data-v="${escapeHtml(opt.v)}">
          <span class="tile-icon"><svg viewBox="0 0 24 24" fill="none">${ICONS[opt.icon]||''}</svg></span>
          <span><span class="tile-label">${opt.v}</span><br><span class="tile-sub">${opt.sub||''}</span></span>
        </button>`;
      });
      html += `</div>`;
    } else if(f.type === 'photo'){
      const val = state[f.id]||'';
      html += `<div class="photo-upload-wrap">
        <div class="photo-preview ${val?'filled':''}" id="photoPreview">
          ${val ? `<img src="${escapeHtml(/^https?:\/\//.test(val) ? val : API_BASE + val)}" alt="">` : `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><path d="M4 7h3l2-3h6l2 3h3v13H4V7z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.5" stroke="currentColor" stroke-width="1.7"/></svg>`}
        </div>
        <div class="photo-upload-actions">
          <label class="btn-pill outline photo-upload-btn" for="photoInput">${val ? 'Заменить фото' : 'Загрузить фото'}</label>
          <input type="file" id="photoInput" accept="image/*" style="display:none;">
          ${val ? `<button type="button" class="photo-remove-btn" id="photoRemoveBtn">Удалить</button>` : ''}
        </div>
        <div class="photo-hint-note">JPG или PNG, портрет по плечи, без фильтров.</div>
      </div>`;
    }
    card.innerHTML = html;

    if(f.type === 'date'){
      const el = document.getElementById('fieldInput');
      const disp = document.getElementById('dateDisplay');
      const dispText = document.getElementById('dateDisplayText');
      const ageEl = document.getElementById('dateAge');
      function syncDate(){
        state[f.id] = el.value;
        dispText.textContent = el.value ? formatDateDisplay(el.value) : 'Выбрать дату';
        disp.classList.toggle('filled', !!el.value);
        ageEl.textContent = el.value ? calcAge(el.value) : '';
        validateStep();
      }
      el.addEventListener('input', syncDate);
      el.addEventListener('change', syncDate);
      disp.addEventListener('click', () => {

        el.focus({ preventScroll: true });
        if (typeof el.showPicker === 'function') {
          try { el.showPicker(); } catch (e) { legacyOpen(); }
        } else {
          legacyOpen();
        }
        function legacyOpen(){
          el.style.pointerEvents = 'auto';
          el.click();
          setTimeout(() => { el.style.pointerEvents = 'none'; }, 0);
        }
      });
      syncDate();
    } else if(f.type === 'text' || f.type === 'number' || f.type === 'textarea'){
      const el = document.getElementById('fieldInput');
      el.addEventListener('input', () => {

        state[f.id] = f.id === 'robloxNick' ? sanitizeNickValue(el.value) : el.value;
        if(f.type === 'textarea' && f.minWords){
          const wc = wordCount(el.value);
          const wcEl = document.getElementById('wordCount');
          wcEl.textContent = `${wc} / ${f.minWords} слов`;
          wcEl.classList.toggle('ok', wc >= f.minWords);
        }
        validateStep();
      });
      if(f.type === 'textarea' && f.minWords){
        const wc = wordCount(el.value);
        const wcEl = document.getElementById('wordCount');
        wcEl.textContent = `${wc} / ${f.minWords} слов`;
        wcEl.classList.toggle('ok', wc >= f.minWords);
      }
      const go = document.getElementById('fieldGo');
      if(go) go.addEventListener('click', () => { if(isStepValid(f)) goNext(); });
      setTimeout(()=> el.focus({preventScroll:true}), 260);
    } else if(f.type === 'choice'){
      card.querySelectorAll('.choice-tile').forEach(btn => {
        btn.addEventListener('click', () => {
          state[f.id] = btn.getAttribute('data-v');
          card.querySelectorAll('.choice-tile').forEach(b => b.classList.remove('selected'));
          btn.classList.add('selected');
          validateStep();
          setTimeout(() => { if(isStepValid(f)) goNext(); }, 220);
        });
      });
    } else if(f.type === 'photo'){
      const input = document.getElementById('photoInput');
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if(!file) return;
        if(file.size > 6 * 1024 * 1024){ showToast('Файл слишком большой (макс. 6 МБ)'); return; }
        uploadingPhoto = true;
        showToast('Загрузка фото...');
        try{
          const url = await apiUpload(file);
          state[f.id] = url;
        }catch(e){
          showToast('Не удалось загрузить фото');
        }finally{
          uploadingPhoto = false;
          renderStep(current);
        }
      });
      const removeBtn = document.getElementById('photoRemoveBtn');
      if(removeBtn){
        removeBtn.addEventListener('click', () => {
          state[f.id] = '';
          renderStep(current);
        });
      }
    }
    validateStep();
  }

  function isStepValid(f){
    const v = state[f.id];
    if(!f.required) return true;
    if(f.type === 'choice') return !!v;
    if(f.type === 'date') return !!v;
    if(f.type === 'photo') return !!v;
    if(!v || !v.trim()) return false;
    if(f.type === 'textarea' && f.minWords) return wordCount(v) >= f.minWords;
    return true;
  }
  function validateStep(){
    const f = FIELDS[current];
    document.getElementById('nextBtn').disabled = !isStepValid(f);
  }

  function showScreen(name){
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById('screen-' + name).classList.add('active');
    document.getElementById('navBar').style.display = (name === 'form' || name === 'review') ? 'flex' : 'none';
    window.scrollTo({top:0, behavior:'instant'});
  }

  function goNext(){
    const f = FIELDS[current];
    if(f && !isStepValid(f)){ showToast('Заполните поле, прежде чем продолжить'); return; }
    if(current === TOTAL - 1){ enterReview(); return; }
    current++;
    showScreen('form');
    renderStep(current);
    updateProgress();
  }
  function goBack(){
    if(current <= 0){ current = -1; showScreen('intro'); updateProgress(); return; }
    current--;
    showScreen('form');
    renderStep(current);
    updateProgress();
  }

  function restoreFormNavButtons(){
    const nextBtn = document.getElementById('nextBtn');
    nextBtn.textContent = 'Далее';
    nextBtn.onclick = goNext;
    document.getElementById('backBtn').onclick = goBack;
  }

  document.getElementById('startBtn').addEventListener('click', async () => {

    await refreshMyCharacters();
    const occupied = new Set(myCharacters.map(c => c.slot));
    let freeSlot = null;
    for(let s = 1; s <= MAX_SLOTS; s++){ if(!occupied.has(s)){ freeSlot = s; break; } }
    if(freeSlot === null){
      showToast('Лимит 3 персонажа на аккаунт исчерпан');
      openCharMenu();
      return;
    }
    startNewCharacterInSlot(freeSlot);
  });
  document.getElementById('nextBtn').addEventListener('click', goNext);
  document.getElementById('backBtn').addEventListener('click', goBack);

  document.addEventListener('keydown', e => {
    if(e.key === 'Enter' && document.getElementById('screen-form').classList.contains('active')){
      const f = FIELDS[current];
      if(f.type !== 'textarea' && isStepValid(f)) goNext();
    }
  });

  function enterReview(){
    const list = document.getElementById('reviewList');
    let html = '';
    FIELDS.forEach((f, i) => {
      const v = state[f.id];
      if(f.type === 'photo'){
        html += `<div class="review-card" data-i="${i}">
          <div class="review-k"><span>${f.num} · ${f.label}</span><span class="review-edit">Изменить</span></div>
          <div class="review-v ${v?'':'empty'}" style="display:flex;align-items:center;gap:10px;">
            ${v ? `<img src="${escapeHtml(API_BASE + v)}" alt="" style="width:34px;height:34px;border-radius:50%;object-fit:cover;flex-shrink:0;">Фото загружено` : 'Не заполнено'}
          </div>
        </div>`;
        return;
      }
      const display = v && v.trim() ? v : '';
      html += `<div class="review-card" data-i="${i}">
        <div class="review-k"><span>${f.num} · ${f.label}</span><span class="review-edit">Изменить</span></div>
        <div class="review-v ${display?'':'empty'}">${display ? escapeHtml(display) : 'Не заполнено'}</div>
      </div>`;
    });
    list.innerHTML = html;
    list.querySelectorAll('.review-card').forEach(row => {
      row.addEventListener('click', () => {
        current = parseInt(row.getAttribute('data-i'), 10);
        showScreen('form'); renderStep(current); updateProgress();
      });
    });
    showScreen('review');
    updateProgress();
    const nextBtn = document.getElementById('nextBtn');
    nextBtn.textContent = 'Подать заявку';
    nextBtn.disabled = false;
    nextBtn.onclick = submitCase;
    document.getElementById('backBtn').onclick = () => {
      restoreFormNavButtons();
      current = TOTAL - 1;
      showScreen('form'); renderStep(current); updateProgress();
    };
  }

  let lastSubmittedApplication = null;

  const MAX_SLOTS = 3;
  let myCharacters = [];
  let activeSlot = null;
  let pendingNewSlot = null;

  function slotStatusLabel(status){
    if(status === 'approved') return 'Активен';
    if(status === 'rejected') return 'Отклонён';
    return 'На рассмотрении';
  }

  function renderCharMenu(){
    const list = document.getElementById('charSlotList');
    const bySlot = {};
    myCharacters.forEach(c => { bySlot[c.slot] = c; });

    let html = '';
    for(let slot = 1; slot <= MAX_SLOTS; slot++){
      const c = bySlot[slot];
      if(c){
        const s = c.form_data || {};
        const initials = ((s.firstName?.[0]||'') + (s.lastName?.[0]||'')).toUpperCase() || 'US';
        const photoSrc = s.photo ? (/^https?:\/\//.test(s.photo) ? s.photo : API_BASE + s.photo) : '';
        const isActive = activeSlot === slot;

        html += `<div class="char-slot-row" style="display:flex; align-items:stretch; gap:8px;">
          <button type="button" class="char-slot-card ${isActive?'active':''}" data-slot="${slot}" style="flex:1; min-width:0;">
            <div class="char-slot-photo">${photoSrc ? `<img src="${escapeHtml(photoSrc)}" alt="">` : escapeHtml(initials)}</div>
            <div class="char-slot-info">
              <div class="char-slot-name">${escapeHtml(c.full_name || 'Без имени')}</div>
              <div class="char-slot-status ${c.status}">${slotStatusLabel(c.status)}</div>
            </div>
            <svg class="char-slot-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          ${c.status === 'rejected' ? `<button type="button" class="char-slot-delete-btn" data-delete-case="${escapeHtml(c.case_number)}" title="Удалить и освободить слот" style="flex-shrink:0; width:44px; border-radius:14px; border:1.5px solid rgba(255,75,75,0.3); background:rgba(255,75,75,0.1); color:#FF6B6B; display:flex; align-items:center; justify-content:center;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>` : ''}
        </div>`;
      } else {
        html += `<button type="button" class="char-slot-empty" data-newslot="${slot}">
          <div class="char-slot-photo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
          <div class="char-slot-empty-text">Новый персонаж</div>
        </button>`;
      }
    }
    list.innerHTML = html;

    list.querySelectorAll('.char-slot-card').forEach(btn => {
      btn.addEventListener('click', () => {
        const slot = parseInt(btn.getAttribute('data-slot'), 10);
        closeCharMenu();
        switchToSlot(slot);
      });
    });
    list.querySelectorAll('.char-slot-empty').forEach(btn => {
      btn.addEventListener('click', () => {
        const slot = parseInt(btn.getAttribute('data-newslot'), 10);
        closeCharMenu();
        startNewCharacterInSlot(slot);
      });
    });
    list.querySelectorAll('.char-slot-delete-btn').forEach(btn => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const caseNumber = btn.getAttribute('data-delete-case');
        if(!confirm('Удалить отклонённого персонажа и освободить слот? Это действие нельзя отменить.')) return;
        btn.disabled = true;
        try{
          await apiRequest('/api/gov/applications/' + encodeURIComponent(caseNumber), { method: 'DELETE' });
          await refreshMyCharacters();
          renderCharMenu();
          showToast('Персонаж удалён, слот свободен');
        }catch(e){
          console.error('deleteMyCharacter failed', e);
          showToast('Не удалось удалить персонажа');
          btn.disabled = false;
        }
      });
    });
  }

  function openCharMenu(){
    document.getElementById('charMenuOverlay').classList.add('open');
    document.getElementById('charMenuPanel').classList.add('open');
    document.getElementById('charMenuBtn').classList.add('open');
    renderCharMenu();
    refreshInviteBadge();
  }
  function closeCharMenu(){
    document.getElementById('charMenuOverlay').classList.remove('open');
    document.getElementById('charMenuPanel').classList.remove('open');
    document.getElementById('charMenuBtn').classList.remove('open');
  }
  document.getElementById('charMenuBtn').addEventListener('click', () => {
    const isOpen = document.getElementById('charMenuPanel').classList.contains('open');
    if(isOpen) closeCharMenu(); else openCharMenu();
  });
  document.getElementById('charMenuOverlay').addEventListener('click', closeCharMenu);
  document.getElementById('charMenuCloseBtn').addEventListener('click', closeCharMenu);

  function switchToSlot(slot){
    const c = myCharacters.find(x => x.slot === slot);
    if(!c) return;
    activeSlot = slot;
    Object.assign(state, {});
    Object.keys(state).forEach(k => delete state[k]);
    Object.assign(state, c.form_data);
    lastSubmittedApplication = c;
    saveCaseLocalMirror(c.case_number);
    renderProfile(c);
  }

  function startNewCharacterInSlot(slot){
    pendingNewSlot = slot;
    Object.keys(state).forEach(k => delete state[k]);
    restoreFormNavButtons();
    current = 0; showScreen('form'); renderStep(current); updateProgress();
  }

  async function refreshMyCharacters(){
    try{
      const data = await apiRequest('/api/gov/applications/mine');
      myCharacters = data.characters || data.applications || [];
      return myCharacters;
    }catch(e){
      console.error('refreshMyCharacters failed', e);
      return myCharacters;
    }
  }

  async function submitCase(){
    const nextBtnBefore = document.getElementById('nextBtn');
    if(nextBtnBefore.disabled) return;
    nextBtnBefore.disabled = true;
    showScreen('stamp');
    document.getElementById('progressFill').style.width = '100%';
    try{

      const cleanState = {};
      for(const k of Object.keys(state)){
        if(k === 'robloxNick'){
          cleanState[k] = sanitizeNickValue(state[k]);
        } else if(typeof state[k] === 'string'){
          cleanState[k] = state[k].trim();
        } else {
          cleanState[k] = state[k];
        }
      }
      const body = { formData: cleanState };
      if(pendingNewSlot) body.slot = pendingNewSlot;
      const { application } = await apiRequest('/api/gov/applications', { method: 'POST', body });
      lastSubmittedApplication = application;
      activeSlot = application.slot || pendingNewSlot || activeSlot;
      pendingNewSlot = null;
      saveCaseLocalMirror(application.case_number);
      await refreshMyCharacters();

      const nextBtn = document.getElementById('nextBtn');
      nextBtn.textContent = 'Далее'; nextBtn.onclick = goNext; nextBtn.disabled = false;
      document.getElementById('backBtn').onclick = goBack;
    }catch(e){
      console.error('submitCase failed', e);
      if(e && e.status === 409 && e.data && e.data.error === 'slot_limit_reached'){
        showToast('Достигнут лимит: максимум 3 персонажа на аккаунт');
      } else if(e && e.status === 409 && e.data && e.data.error === 'slot_occupied'){
        showToast('Этот слот уже занят другим персонажем');
      } else {
        showToast('Не удалось подать заявку. Попробуйте ещё раз.');
      }

      enterReview();
    }
  }

  function saveCaseLocalMirror(caseNumber){
    try{ localStorage.setItem('usaGovLastCase', caseNumber); }catch(e){}
  }
  function loadCaseLocalMirror(){
    try{ return localStorage.getItem('usaGovLastCase'); }catch(e){ return null; }
  }

  async function renderIntroStats(){
    try{
      const stats = await apiRequest('/api/gov/stats');
      const elA = document.getElementById('statApproved');
      const elP = document.getElementById('statPending');
      const elR = document.getElementById('statRejected');
      if(elA) elA.textContent = stats.approved;
      if(elP) elP.textContent = stats.pending;
      if(elR) elR.textContent = stats.rejected;
    }catch(e){  }
  }

  function applyStatusToProfile(status){
    const badge = document.getElementById('idCardBadge');
    const note = document.getElementById('idCardStatusNote');
    badge.classList.remove('pending', 'rejected');
    note.classList.remove('approved', 'rejected');
    if(status === 'approved'){
      badge.textContent = 'ACTIVE';
      note.textContent = 'Зарегистрирован в реестре';
      note.classList.add('approved');
    } else if(status === 'rejected'){
      badge.classList.add('rejected');
      badge.textContent = 'DENIED';
      note.textContent = 'Заявка отклонена';
      note.classList.add('rejected');
    } else {
      badge.classList.add('pending');
      badge.textContent = 'PENDING';
      note.textContent = 'На рассмотрении';
    }
  }

  function renderProfile(application){
    const s = application.form_data;
    const fullName = application.full_name || 'Без имени';
    const initials = ((s.firstName?.[0]||'') + (s.lastName?.[0]||'')).toUpperCase() || 'US';

    document.getElementById('idCardName').textContent = fullName;
    document.getElementById('idCardDob').textContent = s.birthDate ? formatDateDisplay(s.birthDate) : '—';
    document.getElementById('idCardGender').textContent = s.gender || '—';
    document.getElementById('idCardCitizenship').textContent = s.citizenship || '—';
    document.getElementById('idCardBirthplace').textContent = s.birthPlace || '—';
    document.getElementById('idCardCase').textContent = application.passport_number ? ('#' + application.passport_number) : '—';

    const photoEl = document.getElementById('idCardPhoto');
    if(s.photo){

      const photoSrc = /^https?:\/\//.test(s.photo) ? s.photo : API_BASE + s.photo;
      photoEl.innerHTML = `<img src="${escapeHtml(photoSrc)}" alt="">`;
    } else {
      photoEl.innerHTML = `<span id="idCardInitials">${escapeHtml(initials)}</span>`;
    }

    document.getElementById('profileAge').textContent = s.birthDate ? calcAge(s.birthDate).split(' ')[0] : '—';
    document.getElementById('profileHeight').textContent = s.height ? `${s.height} см` : '—';
    document.getElementById('profileWeight').textContent = s.weight ? `${s.weight} кг` : '—';
    document.getElementById('profileBio').textContent = s.bio || 'Биография не указана.';
    applyStatusToProfile(application.status);

    const detailFields = FIELDS.filter(f => !['bio','photo'].includes(f.id));
    const details = document.getElementById('profileDetails');
    details.innerHTML = detailFields.map(f => {
      const v = s[f.id];
      const display = f.type === 'date' && v ? formatDateDisplay(v) : (v || '—');
      return `<div class="profile-detail-row"><span class="profile-detail-k">${f.label}</span><span class="profile-detail-v">${escapeHtml(String(display))}</span></div>`;
    }).join('');

    showScreen('profile');
    if(document.getElementById('charMenuPanel').classList.contains('open')) renderCharMenu();

    const deleteSection = document.getElementById('profileDeleteSection');
    if(deleteSection){
      deleteSection.style.display = (application.status === 'approved' || application.status === 'rejected') ? '' : 'none';
    }
  }

  const profileDeleteBtnEl = document.getElementById('profileDeleteBtn');
  if(profileDeleteBtnEl) profileDeleteBtnEl.addEventListener('click', async () => {
    const cn = (lastSubmittedApplication && lastSubmittedApplication.case_number) || loadCaseLocalMirror();
    if(!cn){ showToast('ID персонажа не найден'); return; }
    if(!confirm('Удалить этого персонажа и освободить слот? Это действие нельзя отменить.')) return;
    if(profileDeleteBtnEl.disabled) return;
    profileDeleteBtnEl.disabled = true;
    try{
      await apiRequest('/api/gov/applications/' + encodeURIComponent(cn), { method: 'DELETE' });
      showToast('Персонаж удалён, слот свободен');
      restoreFormNavButtons();
      const loaded = await tryLoadMyApplication();
      if(!loaded){ current = -1; showScreen('intro'); updateProgress(); }
    }catch(e){
      console.error('deleteMyCharacterFromProfile failed', e);
      showToast('Не удалось удалить персонажа');
    }finally{
      profileDeleteBtnEl.disabled = false;
    }
  });

  document.getElementById('copyBtn').addEventListener('click', () => {

    const cn = (lastSubmittedApplication && lastSubmittedApplication.case_number) || loadCaseLocalMirror();
    if(!cn){ showToast('ID персонажа ещё не выдан'); return; }
    let text = `USA.GOV — ID ПЕРСОНАЖА ${cn}\n\n`;
    FIELDS.forEach(f => { text += `${f.label}: ${state[f.id] || '—'}\n`; });
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(()=> showToast('Данные скопированы')).catch(()=> showToast('Не удалось скопировать'));
    } else { showToast('Копирование недоступно'); }
  });
  document.getElementById('restartBtn').addEventListener('click', async () => {
    restoreFormNavButtons();
    const loaded = await tryLoadMyApplication();
    if(!loaded){ current = -1; showScreen('intro'); updateProgress(); }
  });

  async function tryLoadMyApplication(){
    try{
      await refreshMyCharacters();
      if(myCharacters.length === 0) return false;

      const remembered = myCharacters.find(c => c.slot === activeSlot);
      const toShow = remembered || myCharacters.slice().sort((a,b)=>a.slot-b.slot)[0];
      activeSlot = toShow.slot;
      Object.keys(state).forEach(k => delete state[k]);
      Object.assign(state, toShow.form_data);
      lastSubmittedApplication = toShow;
      saveCaseLocalMirror(toShow.case_number);
      renderProfile(toShow);
      return true;
    }catch(e){
      console.error('tryLoadMyApplication failed', e);
      return false;
    }
  }

  (async function init(){
    try{
      const tg0 = window.Telegram && window.Telegram.WebApp;
      if(tg0){
        tg0.ready(); tg0.expand();
        // Без этого Telegram WebView на долю секунды показывает свой
        // дефолтный (чёрный) фон при открытии/смене экрана и при появлении
        // клавиатуры во время заполнения анкеты — фиксируем тот же тёмный
        // фон, что и у самого приложения, чтобы стыка не было видно.
        try{ tg0.setBackgroundColor('#0B0B0C'); }catch(bgErr){}
        try{ tg0.setHeaderColor('#0B0B0C'); }catch(hdrErr){}
      }
    } catch(e) { console.warn('[init] tg.ready/expand failed', e); }
    try{
      await ensureAuth();
      resolveAuthReady();
      const loaded = await tryLoadMyApplication();
      if(!loaded){ showScreen('intro'); }
    }catch(e){
      console.error('gov app init failed', e);
      resolveAuthReady();
      showScreen('intro');
    }
    renderIntroStats();
    updateProgress();
    startStatusAutoRefresh();
    checkInviteGate();
  })();

  let statusRefreshTimer = null;
  let statusRefreshSeq = 0;

  function isOnStatusVisibleScreen(){
    const active = document.querySelector('.screen.active');
    if(!active) return false;
    return active.id === 'screen-profile' || active.id === 'screen-intro' || active.id === 'screen-factions' || active.id === 'screen-licenses';
  }

  async function refreshMyStatusQuietly(){
    if(document.hidden) return;
    if(!AUTH_TOKEN) return;
    if(!isOnStatusVisibleScreen()) return;
    const seq = ++statusRefreshSeq;
    try{
      await refreshMyCharacters();
      if(seq !== statusRefreshSeq) return;

      const current = myCharacters.find(c => c.slot === activeSlot);
      if(current){
        const prevStatus = lastSubmittedApplication ? lastSubmittedApplication.status : null;
        lastSubmittedApplication = current;
        if(document.getElementById('screen-profile').classList.contains('active')){
          renderProfile(current);
          if(prevStatus && prevStatus !== current.status){
            const label = current.status === 'approved' ? 'Анкета одобрена!' :
                          current.status === 'rejected' ? 'Анкета отклонена' : 'Статус анкеты обновлён';
            showToast(label);
          }
        }
      }

      renderIntroStats();
      if(document.getElementById('charMenuPanel').classList.contains('open')) renderCharMenu();

      if(document.getElementById('screen-factions').classList.contains('active') &&
         !document.getElementById('fxCreateSection')){
        renderFactions({ silent: true });
      }

      // Лицензии: тихо обновляем только список (не форму подачи, чтобы не
      // сбрасывать введённые пользователем данные посреди заполнения).
      if(document.getElementById('screen-licenses').classList.contains('active') && !licActiveType){
        const prevLicStatuses = new Map(licCache.map(l => [l.id, l.status]));
        await loadMyLicenses();
        const changed = licCache.some(l => prevLicStatuses.has(l.id) && prevLicStatuses.get(l.id) !== l.status);
        renderLicenses();
        if(changed) showToast('Статус заявки на лицензию обновлён');
      }
    }catch(e){
      console.error('refreshMyStatusQuietly failed', e);
    }
  }

  function startStatusAutoRefresh(){
    if(statusRefreshTimer) return;
    statusRefreshTimer = setInterval(refreshMyStatusQuietly, 5000);
  }
  document.addEventListener('visibilitychange', () => {
    if(!document.hidden) refreshMyStatusQuietly();
  });

  document.getElementById('navBrand').addEventListener('click', () => {
    restoreFormNavButtons();
    current = -1;
    showScreen('intro');
    renderIntroStats();
    updateProgress();
  });

  function fxAvatarSrc(v){
    if(!v) return '';
    return /^https?:\/\//.test(v) ? v : API_BASE + v;
  }
  function fmtMoney(n){
    return '$' + Number(n || 0).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtDateShort(iso){
    if(!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + ' ' +
           d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }

  async function refreshInviteBadge(){
    let count = 0;
    try{
      const { invites } = await apiRequest('/api/factions/invites');
      count = (invites || []).length;
    }catch(e){  }
    const badge = document.getElementById('factionInviteBadge');
    if(badge){
      badge.textContent = count;
      badge.style.display = count > 0 ? 'flex' : 'none';
    }
    return count;
  }

  function hasApprovedCharacterLocal(){
    return myCharacters.some(c => c.status === 'approved' && !c.deleted_at);
  }

  let fxPrevScreen = 'intro';

  async function openFactions(){
    const active = document.querySelector('.screen.active');
    fxPrevScreen = active ? active.id.replace('screen-', '') : 'intro';
    showScreen('factions');
    await refreshInviteBadge();
    await renderFactions();
  }
  document.getElementById('factionsBackBtn').addEventListener('click', () => {
    restoreFormNavButtons();
    if(fxPrevScreen === 'profile'){
      const c = myCharacters.find(x => x.slot === activeSlot);
      if(c){ renderProfile(c); return; }
    }

    if(fxPrevScreen === 'form' && current >= 0){
      showScreen('form'); renderStep(current); updateProgress(); return;
    }
    current = -1; showScreen('intro'); updateProgress();
  });
  document.getElementById('factionsMenuBtn').addEventListener('click', async () => {
    closeCharMenu();
    await openFactions();
  });

  let trPrevScreen = 'intro';
  const TREASURY_TX_LABELS = {
    deposit:  ['Пополнение казны', 'plus'],
    withdraw: ['Снятие президентом', 'minus'],
  };

  async function openTreasury(){
    const active = document.querySelector('.screen.active');
    trPrevScreen = active ? active.id.replace('screen-', '') : 'intro';
    showScreen('treasury');
    await renderTreasury();
  }

  document.getElementById('treasuryMenuBtn').addEventListener('click', async () => {
    closeCharMenu();
    await openTreasury();
  });

  document.getElementById('treasuryBackBtn').addEventListener('click', () => {
    restoreFormNavButtons();
    if(trPrevScreen === 'profile'){
      const c = myCharacters.find(x => x.slot === activeSlot);
      if(c){ renderProfile(c); return; }
    }
    if(trPrevScreen === 'form' && current >= 0){
      showScreen('form'); renderStep(current); updateProgress(); return;
    }
    current = -1; showScreen('intro'); updateProgress();
  });

  async function renderTreasury(){
    const body = document.getElementById('treasuryBody');
    body.innerHTML = '<div class="fx-loading">Загрузка…</div>';
    try{
      const [state, txData] = await Promise.all([
        apiRequest('/api/treasury'),
        apiRequest('/api/treasury/transactions').catch(() => ({ transactions: [] })),
      ]);
      renderTreasuryBody(state, txData.transactions || []);

      const menuBalance = document.getElementById('treasuryMenuBalance');
      if(menuBalance) menuBalance.textContent = fmtMoney(state.balance);
    }catch(e){
      console.error('renderTreasury failed', e);
      body.innerHTML = '<div class="fx-loading">Не удалось загрузить данные казны.</div>';
    }
  }

  function renderTreasuryBody(state, txs){
    const body = document.getElementById('treasuryBody');
    let html = `<div class="fx-section">
      <div class="fx-balance-card">
        <div class="fx-balance-label">Баланс казны страны</div>
        <div class="fx-balance-num" id="trTreasuryNum">${fmtMoney(state.balance)}</div>
        <div class="fx-money-form">
          <input type="number" id="trDepositInput" placeholder="Внести сумму…" inputmode="decimal" min="0">
          <button class="fx-btn solid" id="trDepositBtn" style="flex:0 0 auto;">Внести</button>
        </div>`;

    if(state.isPresident){
      html += `
        <div class="fx-money-form">
          <input type="number" id="trWithdrawInput" placeholder="Снять сумму…" inputmode="decimal" min="0">
          <button class="fx-btn outline" id="trWithdrawBtn" style="flex:0 0 auto;">Снять</button>
        </div>
        <div class="fx-hint">Вы президент — можете снимать средства из казны в свой кошелёк.</div>`;
    } else {
      html += `<div class="fx-hint">Внести деньги в казну может любой игрок. Снимать средства может только президент.</div>`;
    }
    html += '</div></div>';

    html += `<div class="fx-section"><div class="fx-section-title">История операций</div><div class="fx-balance-card">`;
    if(!txs || txs.length === 0){
      html += `<div class="fx-hint" style="margin-top:0;">Операций пока нет.</div>`;
    } else {
      txs.forEach(t => {
        const [label, dir] = TREASURY_TX_LABELS[t.kind] || [t.kind, ''];
        const sign = dir === 'plus' ? '+' : '−';
        const who = t.display_name || t.tg_username || t.tg_first_name || 'Игрок';
        html += `<div class="fx-tx-row">
          <div>
            <div class="fx-tx-kind ${dir}">${label}</div>
            <div class="fx-tx-meta">${escapeHtml(who)} · ${fmtDateShort(t.created_at)}</div>
          </div>
          <div class="fx-tx-amount ${dir}">${sign}${fmtMoney(Math.abs(Number(t.amount)))}</div>
        </div>`;
      });
    }
    html += '</div></div>';

    body.innerHTML = html;
    bindTreasuryActions();
  }

  function bindTreasuryActions(){
    function updateTreasuryNum(v){
      const el = document.getElementById('trTreasuryNum');
      if(el) el.textContent = fmtMoney(v);
      const menuBalance = document.getElementById('treasuryMenuBalance');
      if(menuBalance) menuBalance.textContent = fmtMoney(v);
    }

    const depBtn = document.getElementById('trDepositBtn');
    if(depBtn) depBtn.addEventListener('click', async () => {
      const input = document.getElementById('trDepositInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму пополнения'); return; }
      if(depBtn.disabled) return;
      depBtn.disabled = true;
      try{
        const res = await apiRequest('/api/treasury/deposit', { method:'POST', body:{ amount } });
        input.value = '';
        updateTreasuryNum(res.treasuryBalance);
        showToast('Казна страны пополнена');
        setTimeout(renderTreasury, 400);
      }catch(e){
        console.error(e);
        const map = {
          insufficient_personal_funds: 'Недостаточно средств в кошельке',
          wallet_not_found: 'Кошелёк не найден',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось пополнить казну');
      }finally{
        depBtn.disabled = false;
      }
    });

    const wdBtn = document.getElementById('trWithdrawBtn');
    if(wdBtn) wdBtn.addEventListener('click', async () => {
      const input = document.getElementById('trWithdrawInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму снятия'); return; }
      if(wdBtn.disabled) return;
      wdBtn.disabled = true;
      try{
        const res = await apiRequest('/api/treasury/withdraw', { method:'POST', body:{ amount } });
        input.value = '';
        updateTreasuryNum(res.treasuryBalance);
        showToast('Средства сняты в ваш кошелёк');
        setTimeout(renderTreasury, 400);
      }catch(e){
        console.error(e);
        const map = {
          president_only: 'Снимать может только президент',
          insufficient_treasury: 'В казне недостаточно средств',
          wallet_not_found: 'Кошелёк не найден',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось снять средства');
      }finally{
        wdBtn.disabled = false;
      }
    });
  }

  authReadyPromise.then(async () => {
    try{
      const state = await apiRequest('/api/treasury');
      const menuBalance = document.getElementById('treasuryMenuBalance');
      if(menuBalance) menuBalance.textContent = fmtMoney(state.balance);
    }catch(e){  }
  });

  // ── Лицензии (оружие / броня) ──────────────────────────────────
  let licPrevScreen = 'intro';
  let licSelectedCharCase = null;
  let licActiveType = null; // 'weapon' | 'armor' при открытой форме подачи
  let licCache = [];

  const LICENSE_TYPE_LABEL = { weapon: 'Лицензия на оружие', armor: 'Лицензия на броню', driver: 'Водительские права' };
  const LICENSE_STATUS_LABEL = { pending: 'На рассмотрении', approved: 'Одобрена', rejected: 'Отклонена' };

  async function openLicenses(){
    const active = document.querySelector('.screen.active');
    licPrevScreen = active ? active.id.replace('screen-', '') : 'intro';
    showScreen('licenses');
    await renderLicenses();
  }
  document.getElementById('licensesMenuBtn').addEventListener('click', async () => {
    closeCharMenu();
    await openLicenses();
  });
  document.getElementById('licensesBackBtn').addEventListener('click', () => {
    restoreFormNavButtons();
    if(driverTest){
      if(!confirm('Прервать тест? Попытка не засчитается, но начать можно будет заново.')) return;
      clearInterval(driverTest.timer); driverTest = null; renderLicenses(); return;
    }
    if(licActiveType){ licActiveType = null; renderLicenses(); return; }
    if(licPrevScreen === 'profile'){
      const c = myCharacters.find(x => x.slot === activeSlot);
      if(c){ renderProfile(c); return; }
    }
    if(licPrevScreen === 'form' && current >= 0){
      showScreen('form'); renderStep(current); updateProgress(); return;
    }
    current = -1; showScreen('intro'); updateProgress();
  });

  async function loadMyLicenses(){
    try{
      const { licenses } = await apiRequest('/api/gov/licenses/mine');
      licCache = licenses || [];
      return licCache;
    }catch(e){
      console.error('loadMyLicenses failed', e);
      return licCache;
    }
  }

  async function renderLicenses(){
    await refreshMyCharacters();
    const approvedChars = myCharacters.filter(c => c.status === 'approved' && !c.deleted_at);

    if(licActiveType === 'driver'){
      renderDriverFlow(approvedChars);
      return;
    }
    if(licActiveType){
      renderLicenseForm(approvedChars);
      return;
    }

    document.getElementById('licensesBackBtn').parentElement.querySelector('.fx-title').textContent = 'Лицензии';
    const body = document.getElementById('licensesBody');
    body.innerHTML = '<div class="fx-loading">Загрузка…</div>';

    if(approvedChars.length === 0){
      body.innerHTML = `<div class="fx-section"><div class="fx-hint" style="margin-top:0;">
        Чтобы подать заявку на лицензию, нужен хотя бы один одобренный персонаж.
      </div></div>`;
      return;
    }

    await loadMyLicenses();

    let html = `<div class="fx-section">
      <div class="fx-section-title">Подать новую заявку</div>
      <div class="fx-balance-card" style="display:flex; flex-direction:column; gap:10px;">
        <button type="button" class="btn-pill outline" data-new-license="weapon" style="width:100%; justify-content:center;">
          Лицензия на оружие
        </button>
        <button type="button" class="btn-pill outline" data-new-license="armor" style="width:100%; justify-content:center;">
          Лицензия на броню
        </button>
        <button type="button" class="btn-pill" data-new-license="driver" style="width:100%; justify-content:center;">
          Водительские права — сдать тест
        </button>
      </div>
    </div>`;

    html += `<div class="fx-section"><div class="fx-section-title">Мои заявки</div>`;
    if(licCache.length === 0){
      html += `<div class="fx-balance-card"><div class="fx-hint" style="margin-top:0;">Заявок пока нет.</div></div>`;
    } else {
      licCache.forEach(l => {
        const s = l.form_data || {};
        const extra = l.license_type === 'driver'
          ? ('категория ' + (l.category || '?') + (l.license_number ? ' · ' + l.license_number : ''))
          : (l.license_type === 'armor' ? s.armorClass : s.weaponType);
        html += `<div class="fx-balance-card" style="margin-bottom:10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
            <div>
              <div style="font-weight:800; font-size:14px;">${escapeHtml(LICENSE_TYPE_LABEL[l.license_type] || l.license_type)}</div>
              <div class="fx-tx-meta" style="margin-top:3px;">${escapeHtml(l.character_name || '—')}${extra ? ' · ' + escapeHtml(extra) : ''}</div>
            </div>
            <span class="app-status-chip ${l.status}">${LICENSE_STATUS_LABEL[l.status] || l.status}</span>
          </div>
          ${l.status === 'rejected' && l.reject_reason ? `<div class="app-card-reason" style="margin-top:8px;">${escapeHtml(l.reject_reason)}</div>` : ''}
          ${l.status === 'rejected' ? `<button type="button" class="fx-btn outline" data-delete-license="${l.id}" style="margin-top:10px; width:100%; justify-content:center;">Удалить заявку</button>` : ''}
        </div>`;
      });
    }
    html += '</div>';

    body.innerHTML = html;

    body.querySelectorAll('[data-new-license]').forEach(btn => {
      btn.addEventListener('click', () => {
        const type = btn.getAttribute('data-new-license');
        if(type === 'driver'){
          licActiveType = 'driver';
          if(!approvedChars.some(c => c.case_number === licSelectedCharCase)) licSelectedCharCase = approvedChars[0].case_number;
          renderLicenses();
          return;
        }
        const activeSet = licCache.filter(l => l.status === 'pending' || l.status === 'approved');
        const eligible = approvedChars.filter(c => !activeSet.some(l => l.character_id === c.id && l.license_type === type));
        if(eligible.length === 0){
          showToast('У всех ваших персонажей уже есть активная заявка этого типа');
          return;
        }
        licActiveType = type;
        licSelectedCharCase = eligible[0].case_number;
        renderLicenses();
      });
    });
    body.querySelectorAll('[data-delete-license]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-delete-license');
        if(!confirm('Удалить отклонённую заявку?')) return;
        btn.disabled = true;
        try{
          await apiRequest('/api/gov/licenses/' + id, { method: 'DELETE' });
          showToast('Заявка удалена');
          renderLicenses();
        }catch(e){
          console.error('deleteLicense failed', e);
          showToast('Не удалось удалить заявку');
          btn.disabled = false;
        }
      });
    });
  }

  // ── Водительские права: категории → тест → результат ─────────
  let driverTest = null; // { testId, category, questions, answers:{}, index, expiresAt, timer }
  const DRIVER_STATE_LABEL = { owned: 'Есть', available: 'Сдать тест', locked: 'Нужна ', cooldown: 'Пересдача через ' };
  function driverSetTitle(t){ document.getElementById('licensesBackBtn').parentElement.querySelector('.fx-title').textContent = t; }

  async function renderDriverFlow(approvedChars){
    if(driverTest){ renderDriverQuestion(); return; }
    driverSetTitle('Водительские права');
    const body = document.getElementById('licensesBody');
    body.innerHTML = '<div class="fx-loading">Загрузка…</div>';
    let data;
    try{ data = await apiRequest('/api/gov/driver?character=' + encodeURIComponent(licSelectedCharCase)); }
    catch(e){ body.innerHTML = '<div class="fx-section"><div class="fx-hint">Не удалось загрузить категории.</div></div>'; return; }
    let html = '';
    if(approvedChars.length > 1){
      html += `<div class="fx-section"><div class="fx-section-title">Персонаж</div><div class="multi-switch">` +
        approvedChars.map(c => `<button class="multi-chip${c.case_number === licSelectedCharCase ? ' active' : ''}" data-drv-char="${escapeHtml(c.case_number)}">${escapeHtml(c.full_name)}</button>`).join('') +
        `</div></div>`;
    }
    html += `<div class="fx-section"><div class="fx-hint" style="margin-top:0;">Теория: ${data.testSize} вопросов, нужно ${data.passScore}+ правильных, ${Math.round(data.timeLimitSec/60)} минут. Сдали — права выдаются сразу и бессрочно.</div></div>`;
    html += `<div class="fx-section"><div class="fx-section-title">Категории</div>`;
    data.categories.forEach(c => {
      let right = '';
      if(c.state === 'owned') right = `<span class="app-status-chip approved">Есть</span>`;
      else if(c.state === 'locked') right = `<span class="app-status-chip pending">Нужна ${escapeHtml(c.requires)}</span>`;
      else if(c.state === 'cooldown'){
        const mins = Math.max(1, Math.ceil((new Date(c.retryAt) - Date.now()) / 60000));
        right = `<span class="app-status-chip rejected">через ${mins} мин</span>`;
      } else right = `<button type="button" class="fx-btn" data-drv-start="${c.id}">Сдать тест</button>`;
      html += `<div class="fx-balance-card drv-cat" style="margin-bottom:10px;display:flex;align-items:center;gap:12px;">
        <div class="drv-badge">${escapeHtml(c.id)}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:800;font-size:14px;">${escapeHtml(c.title)}</div>
          <div class="fx-tx-meta" style="margin-top:3px;">${c.state === 'owned' ? escapeHtml(c.licenseNumber || '') : (c.lastScore != null ? 'Последний тест: ' + c.lastScore + '/' + data.testSize : (c.requires ? 'Сначала категория ' + escapeHtml(c.requires) : 'Без условий'))}</div>
        </div>${right}</div>`;
    });
    html += '</div>';
    body.innerHTML = html;
    body.querySelectorAll('[data-drv-char]').forEach(b => b.addEventListener('click', () => { licSelectedCharCase = b.getAttribute('data-drv-char'); renderDriverFlow(approvedChars); }));
    body.querySelectorAll('[data-drv-start]').forEach(b => b.addEventListener('click', async () => {
      if(b.disabled) return;
      b.disabled = true;
      try{
        const t = await apiRequest('/api/gov/driver/test', { method:'POST', body:{ characterCaseNumber: licSelectedCharCase, category: b.getAttribute('data-drv-start') } });
        driverTest = Object.assign(t, { answers: {}, index: 0 });
        driverTest.timer = setInterval(updateDriverTimer, 1000);
        renderDriverQuestion();
      }catch(e){
        const m = { retry_cooldown: 'Пересдача пока недоступна', requires_category: 'Сначала получите нужную категорию', already_owned: 'Эта категория уже есть' };
        showToast(m[e?.data?.error] || 'Не удалось начать тест');
        b.disabled = false;
      }
    }));
  }
  function updateDriverTimer(){
    const el = document.getElementById('drvTimer');
    if(!driverTest) return;
    const left = Math.max(0, new Date(driverTest.expiresAt) - Date.now());
    if(el) el.textContent = Math.floor(left/60000) + ':' + String(Math.floor(left/1000)%60).padStart(2,'0');
    if(left <= 0) submitDriverTest();
  }
  function renderDriverQuestion(){
    const t = driverTest;
    driverSetTitle('Тест · категория ' + t.category);
    const q = t.questions[t.index];
    const body = document.getElementById('licensesBody');
    const chosen = t.answers[q.id];
    const last = t.index === t.questions.length - 1;
    body.innerHTML = `<div class="fx-section">
      <div class="drv-top"><span>Вопрос ${t.index + 1} из ${t.questions.length}</span><span id="drvTimer"></span></div>
      <div class="drv-progress"><i style="width:${(t.index) / t.questions.length * 100}%"></i></div>
      <div class="drv-q">${escapeHtml(q.q)}</div>
      ${q.options.map((o, i) => `<button type="button" class="drv-opt${chosen === i ? ' sel' : ''}" data-drv-opt="${i}"><span>${String.fromCharCode(65 + i)}</span>${escapeHtml(o)}</button>`).join('')}
      <div class="drv-nav">
        <button type="button" class="fx-btn outline" data-drv-prev ${t.index === 0 ? 'disabled' : ''}>Назад</button>
        <button type="button" class="fx-btn" data-drv-next ${chosen == null ? 'disabled' : ''}>${last ? 'Завершить' : 'Далее'}</button>
      </div>
    </div>`;
    updateDriverTimer();
    body.querySelectorAll('[data-drv-opt]').forEach(b => b.addEventListener('click', () => {
      t.answers[q.id] = parseInt(b.getAttribute('data-drv-opt'), 10);
      renderDriverQuestion();
    }));
    body.querySelector('[data-drv-prev]').addEventListener('click', () => { if(t.index > 0){ t.index--; renderDriverQuestion(); } });
    body.querySelector('[data-drv-next]').addEventListener('click', () => {
      if(t.answers[q.id] == null) return;
      if(last) submitDriverTest(); else { t.index++; renderDriverQuestion(); }
    });
  }
  async function submitDriverTest(){
    const t = driverTest;
    if(!t || t.submitting) return;
    t.submitting = true;
    clearInterval(t.timer);
    const body = document.getElementById('licensesBody');
    body.innerHTML = '<div class="fx-loading">Проверяем ответы…</div>';
    let r;
    try{ r = await apiRequest('/api/gov/driver/test/' + t.testId + '/submit', { method:'POST', body:{ answers: t.answers } }); }
    catch(e){ driverTest = null; showToast('Не удалось отправить тест'); renderLicenses(); return; }
    driverTest = null;
    driverSetTitle(r.passed ? 'Тест сдан' : 'Тест не сдан');
    body.innerHTML = `<div class="fx-section">
      <div class="drv-result ${r.passed ? 'ok' : 'bad'}">
        <div class="drv-score">${r.score}<small>/${r.total}</small></div>
        <div class="drv-res-title">${r.passed ? 'Права категории ' + escapeHtml(t.category) + ' выданы' : (r.expired ? 'Время вышло' : 'Недостаточно правильных ответов')}</div>
        <div class="fx-hint" style="margin-top:6px;">${r.passed ? 'Номер: ' + escapeHtml(r.license ? r.license.license_number : '') + '. Права бессрочные.' : 'Пересдать можно через ' + Math.round(r.retryAfterSec/60) + ' мин.'}</div>
      </div>
      ${(r.mistakes || []).length ? '<div class="fx-section-title" style="margin-top:16px;">Ошибки</div>' + r.mistakes.map(m => `<div class="fx-balance-card" style="margin-bottom:8px;"><div style="font-weight:700;font-size:13.5px;">${escapeHtml(m.q)}</div><div class="fx-tx-meta" style="margin-top:4px;">Ваш ответ: ${escapeHtml(m.your || 'нет ответа')}</div><div class="fx-tx-meta" style="color:#30d158;">Правильно: ${escapeHtml(m.correct)}</div></div>`).join('') : ''}
      <button type="button" class="fx-btn" data-drv-back style="width:100%;justify-content:center;margin-top:12px;">К категориям</button>
    </div>`;
    body.querySelector('[data-drv-back]').addEventListener('click', () => renderLicenses());
  }

  function renderLicenseForm(approvedChars){
    document.getElementById('licensesBackBtn').parentElement.querySelector('.fx-title').textContent =
      licActiveType === 'armor' ? 'Лицензия на броню' : 'Лицензия на оружие';
    const body = document.getElementById('licensesBody');

    const activeSet = licCache.filter(l => l.status === 'pending' || l.status === 'approved');
    const eligible = approvedChars.filter(c => !activeSet.some(l => l.character_id === c.id && l.license_type === licActiveType));
    if(eligible.length === 0){
      body.innerHTML = `<div class="fx-section"><div class="fx-hint" style="margin-top:0;">У всех ваших персонажей уже есть активная заявка этого типа.</div></div>`;
      return;
    }
    if(!eligible.some(c => c.case_number === licSelectedCharCase)) licSelectedCharCase = eligible[0].case_number;

    const isArmor = licActiveType === 'armor';
    const thirdLabel = isArmor ? 'На какой класс бронежилета вам требуется лицензия?' : 'На какой вид/модель оружия требуется лицензия?';
    const thirdPlaceholder = isArmor ? 'Например: 3 класс' : 'Например: Glock 17';

    let html = `<div class="fx-section">`;

    if(eligible.length > 1){
      html += `<div class="fx-section-title">Персонаж</div>
        <div class="search-input-wrap" style="border-radius:14px; margin-bottom:14px;">
          <select id="licCharSelect" style="width:100%; background:transparent; border:none; color:var(--white); font-size:14px; padding:12px 0;">
            ${eligible.map(c => `<option value="${escapeHtml(c.case_number)}" ${c.case_number === licSelectedCharCase ? 'selected' : ''}>${escapeHtml(c.full_name)}</option>`).join('')}
          </select>
        </div>`;
    } else {
      html += `<div class="fx-hint" style="margin-top:0; margin-bottom:14px;">Персонаж: <b>${escapeHtml(eligible[0].full_name)}</b></div>`;
    }

    html += `
      <div class="fx-section-title">Имеется ли у вас судимость?</div>
      <div style="display:flex; gap:10px; margin-bottom:16px;">
        <button type="button" class="btn-pill outline lic-choice" data-field="hasCriminalRecord" data-value="Нет" style="flex:1; justify-content:center;">Нет</button>
        <button type="button" class="btn-pill outline lic-choice" data-field="hasCriminalRecord" data-value="Да" style="flex:1; justify-content:center;">Да</button>
      </div>

      <div class="fx-section-title">${thirdLabel}</div>
      <div class="search-input-wrap" style="border-radius:14px; margin-bottom:16px;">
        <input type="text" id="licThirdInput" maxlength="100" placeholder="${thirdPlaceholder}" autocomplete="off">
      </div>

      <div class="fx-section-title">Для каких целей вам требуется ${isArmor ? 'броня' : 'оружие'}?</div>
      <div style="position:relative; margin-bottom:6px;">
        <textarea class="field-box small" id="licPurposeInput" maxlength="500" placeholder="Опишите цель получения лицензии…"></textarea>
        <div id="licPurposeCounter" style="font-size:11.5px; color:var(--text-dim); text-align:right; margin-top:2px;">0 / 500</div>
      </div>

      <button class="btn-pill solid" id="licSubmitBtn" style="margin-top:12px; width:100%; justify-content:center;">
        Отправить заявку админам
      </button>
      <div class="fx-hint">Заявку рассматривает администрация. Вы получите уведомление об одобрении или отказе с указанием причины.</div>
    </div>`;

    body.innerHTML = html;

    let chosenCriminal = null;
    body.querySelectorAll('.lic-choice').forEach(btn => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('.lic-choice').forEach(b => b.classList.remove('solid'));
        body.querySelectorAll('.lic-choice').forEach(b => b.classList.add('outline'));
        btn.classList.remove('outline');
        btn.classList.add('solid');
        chosenCriminal = btn.getAttribute('data-value');
      });
    });

    const charSelect = body.querySelector('#licCharSelect');
    if(charSelect) charSelect.addEventListener('change', () => { licSelectedCharCase = charSelect.value; });

    const purposeInput = body.querySelector('#licPurposeInput');
    const purposeCounter = body.querySelector('#licPurposeCounter');
    purposeInput.addEventListener('input', () => {
      purposeCounter.textContent = `${purposeInput.value.length} / 500`;
    });

    const submitBtn = body.querySelector('#licSubmitBtn');
    submitBtn.addEventListener('click', async () => {
      const thirdInput = body.querySelector('#licThirdInput');
      const thirdValue = thirdInput.value.trim();
      const purpose = purposeInput.value.trim();

      if(!chosenCriminal){ showToast('Ответьте, имеется ли у вас судимость'); return; }
      if(!thirdValue){ showToast(isArmor ? 'Укажите класс бронежилета' : 'Укажите вид/модель оружия'); return; }
      if(purpose.length < 5){ showToast('Опишите цель получения лицензии подробнее'); return; }

      const formData = { hasCriminalRecord: chosenCriminal, purpose };
      if(isArmor) formData.armorClass = thirdValue; else formData.weaponType = thirdValue;

      if(submitBtn.disabled) return;
      submitBtn.disabled = true;
      try{
        await apiRequest('/api/gov/licenses', {
          method: 'POST',
          body: { characterCaseNumber: licSelectedCharCase, licenseType: licActiveType, formData }
        });
        showToast('Заявка отправлена на рассмотрение');
        licActiveType = null;
        await renderLicenses();
      }catch(e){
        console.error('submitLicense failed', e);
        const map = {
          license_already_active: 'У этого персонажа уже есть активная заявка такого типа',
          character_not_approved: 'Персонаж должен быть одобрен',
          character_not_found: 'Персонаж не найден',
        };
        showToast(map[e?.data?.error] || 'Не удалось отправить заявку');
      }finally{
        submitBtn.disabled = false;
      }
    });
  }

  const FX_TX_LABELS = {
    deposit:   ['Пополнение казны', 'plus'],
    withdraw:  ['Вывод из казны', 'minus'],
    salary:    ['Зарплата', 'minus'],
    salary_debt:['Долг по зп', 'minus'],
  };

  let factionCreateUploading = false;
  let factionCreateAvatar = '';

  async function renderFactions(opts){
    const silent = opts && opts.silent;
    const body = document.getElementById('factionsBody');
    if(!silent) body.innerHTML = '<div class="fx-loading">Загрузка…</div>';

    let mine = null, catalog = [];
    try{
      const results = await Promise.all([
        apiRequest('/api/factions/mine' + (window.__fxSelected ? '?id=' + window.__fxSelected : '')),
        apiRequest('/api/factions').then(d => d.factions || []).catch(() => []),
      ]);
      mine = results[0];
      catalog = results[1];
    }catch(e){
      console.error('renderFactions failed', e);
      if(!silent) body.innerHTML = '<div class="fx-loading">Не удалось загрузить данные фракций.</div>';
      return;
    }

    let html = '';

    if(mine && mine.memberships && mine.memberships.length > 1){
      // Владелец фракции может состоять и в других — переключатель между ними
      html += '<div class="multi-switch">' + mine.memberships.map(m =>
        `<button class="multi-chip${mine.membership && m.faction_id === mine.membership.faction_id ? ' active' : ''}" data-fx-pick="${m.faction_id}">${escapeHtml(m.name)}${m.role === 'owner' ? ' <span>владелец</span>' : ''}</button>`
      ).join('') + '</div>';
    }
    if(mine && mine.membership && mine.membership.faction_id){
      html += '<div id="fxManageZone"><div class="fx-loading">Загрузка фракции…</div></div>';
    }

    if(mine && mine.application && mine.application.status === 'pending' &&
       !(mine.membership && mine.membership.role === 'owner')){
      const a = mine.application;
      html += `<div class="fx-section">
        <div class="notice-card" style="margin-top:0;">
          <div class="notice-icon" style="background:rgba(255,180,60,0.12); color:#FFB43C;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v5l3.5 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
          <div class="notice-text">
            <b>Заявка на фракцию «${escapeHtml(a.name)}» отправлена</b>
            <span>Администрация рассматривает заявку. Результат появится здесь и придёт в бот.</span>
          </div>
        </div>
      </div>`;
    }

    if(mine && mine.application && mine.application.status === 'rejected'){
      html += `<div class="fx-section">
        <div class="notice-card" style="margin-top:0;">
          <div class="notice-icon" style="background:rgba(255,75,75,0.1); color:#FF6B6B;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </div>
          <div class="notice-text">
            <b>Заявка «${escapeHtml(mine.application.name)}» отклонена</b>
            <span>Вы можете подать новую заявку ниже.</span>
          </div>
        </div>
      </div>`;
    }

    if(mine && mine.canCreate){
      if(hasApprovedCharacterLocal()){
        html += renderCreateForm();
      } else {
        html += `<div class="fx-section">
          <div class="notice-card" style="margin-top:0;">
            <div class="notice-icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
            </div>
            <div class="notice-text">
              <b>Нужен персонаж</b>
              <span>Создать фракцию можно только при наличии одобренного персонажа.</span>
            </div>
          </div>
        </div>`;
      }
    }

    html += `<div class="fx-section"><div class="fx-section-title">Все фракции (${catalog.length})</div>`;
    if(catalog.length === 0){
      html += `<div class="fx-hint">Пока нет ни одной одобренной фракции. Создайте первую!</div>`;
    } else {
      catalog.forEach(f => {
        html += `<div class="fx-catalog-card">
          <div class="fx-avatar">${f.avatar_url ? `<img src="${escapeHtml(fxAvatarSrc(f.avatar_url))}" alt="">` : escapeHtml((f.name||'Ф')[0].toUpperCase())}</div>
          <div style="flex:1; min-width:0;">
            <div class="fx-name">${escapeHtml(f.name)}</div>
            <div class="fx-sub">${escapeHtml(f.description)}</div>
            <div class="fx-hint" style="margin-top:6px;">${f.members_count} участн. · вступление по приглашению</div>
          </div>
        </div>`;
      });
    }
    html += '</div>';

    body.innerHTML = html;

    bindCreateForm(body);
    body.querySelectorAll('[data-fx-pick]').forEach(b => b.addEventListener('click', () => {
      window.__fxSelected = parseInt(b.getAttribute('data-fx-pick'), 10);
      renderFactions();
    }));

    if(mine && mine.membership && mine.membership.faction_id){
      loadAndRenderMyFaction(mine.membership);
    }
  }

  function timeAgoFx(isoOrTs){
    const ts = typeof isoOrTs === 'string' ? new Date(isoOrTs).getTime() : isoOrTs;
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60000);
    if(min < 1) return 'только что';
    if(min < 60) return `${min} мин назад`;
    const hr = Math.floor(min / 60);
    if(hr < 24) return `${hr} ч назад`;
    return `${Math.floor(hr / 24)} дн назад`;
  }

  function renderCreateForm(){
    return `
    <div class="fx-section" id="fxCreateSection">
      <div class="fx-section-title">Создать свою фракцию</div>
      <div class="photo-upload-wrap" style="padding-bottom:0;">
        <div class="photo-preview ${factionCreateAvatar ? 'filled' : ''}" id="fxAvatarPreview">
          ${factionCreateAvatar ? `<img src="${escapeHtml(fxAvatarSrc(factionCreateAvatar))}" alt="">` : `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="1.4"/></svg>`}
        </div>
        <div class="photo-upload-actions">
          <label class="btn-pill outline photo-upload-btn" for="fxAvatarInput">${factionCreateAvatar ? 'Заменить аватар' : 'Аватар фракции'}</label>
          <input type="file" id="fxAvatarInput" accept="image/*" style="display:none;">
        </div>
        <div class="photo-hint-note">Логотип или символика фракции</div>
      </div>
      <div style="margin-top:18px; display:flex; flex-direction:column; gap:10px;">
        <div class="search-input-wrap" style="border-radius:14px;">
          <input type="text" id="fxNameInput" placeholder="Название фракции" maxlength="40" autocomplete="off">
        </div>
        <div style="position:relative;">
          <textarea class="field-box small" id="fxDescInput" maxlength="500" placeholder="Описание: чем занимается фракция, цели, требования к игрокам…"></textarea>
          <div id="fxDescCounter" style="font-size:11.5px; color:var(--text-dim); text-align:right; margin-top:2px;">0 / 500</div>
        </div>
        <div class="search-input-wrap" style="border-radius:14px;">
          <input type="url" id="fxGroupUrlInput" placeholder="Ссылка на группу (обязательно)" autocomplete="off">
        </div>
      </div>
      <button class="btn-pill solid" id="fxSubmitBtn" style="margin-top:16px; width:100%; justify-content:center;">
        Отправить заявку админам
      </button>
      <div class="fx-hint">Обязательны: название, описание и ссылка на группу. Создать фракцию можно только при наличии одобренного персонажа. Заявку рассматривает администрация.</div>
    </div>`;
  }
  function bindCreateForm(scope){
    const section = scope.querySelector('#fxCreateSection');
    if(!section) return;
    const avatarInput = section.querySelector('#fxAvatarInput');
    const descInput = section.querySelector('#fxDescInput');
    const descCounter = section.querySelector('#fxDescCounter');
    if(descInput && descCounter){
      const updateCounter = () => {
        const len = descInput.value.length;
        descCounter.textContent = `${len} / 500`;
        descCounter.style.color = len >= 500 ? '#E5484D' : 'var(--text-dim)';
      };
      descInput.addEventListener('input', updateCounter);
      updateCounter();
    }
    avatarInput.addEventListener('change', async () => {
      const file = avatarInput.files && avatarInput.files[0];
      if(!file) return;
      if(file.size > 6 * 1024 * 1024){ showToast('Файл слишком большой (макс. 6 МБ)'); return; }
      factionCreateUploading = true;
      showToast('Загрузка аватара...');
      try{
        factionCreateAvatar = await apiUpload(file);
        const preview = section.querySelector('#fxAvatarPreview');
        if(preview){
          preview.classList.add('filled');
          preview.innerHTML = `<img src="${escapeHtml(fxAvatarSrc(factionCreateAvatar))}" alt="">`;
        }
        const label = section.querySelector('label[for="fxAvatarInput"]');
        if(label) label.textContent = 'Заменить аватар';
      }catch(e){
        console.error(e);
        showToast('Не удалось загрузить аватар');
      }finally{ factionCreateUploading = false; }
    });
    section.querySelector('#fxSubmitBtn').addEventListener('click', async () => {
      if(factionCreateUploading){ showToast('Дождитесь загрузки аватара'); return; }
      const name = section.querySelector('#fxNameInput').value.trim();
      const description = section.querySelector('#fxDescInput').value.trim();
      const groupUrl = section.querySelector('#fxGroupUrlInput').value.trim();
      if(name.length < 3){ showToast('Название минимум 3 символа'); return; }
      if(!description){ showToast('Добавьте описание'); return; }
      if(description.length > 500){ showToast(`Описание слишком длинное (${description.length}/500 символов)`); return; }
      if(!groupUrl){ showToast('Добавьте ссылку на группу'); return; }
      const btn = section.querySelector('#fxSubmitBtn');
      if(btn.disabled) return;
      btn.disabled = true;
      try{
        await apiRequest('/api/factions', { method:'POST', body:{ name, description, groupUrl, avatarUrl: factionCreateAvatar || undefined } });
        showToast('Заявка отправлена админам');
        factionCreateAvatar = '';
        await renderFactions();
      }catch(e){
        console.error(e);
        const map = {
          character_required: 'Нужен одобренный персонаж',
          name_taken: 'Такое название уже занято',
          already_own_faction: 'У этого персонажа уже есть своя фракция',
          faction_limit_account: 'На аккаунте уже 2 фракции — это максимум на всех персонажей',
          already_in_another_faction: 'Вы уже состоите в другой фракции — сначала выйдите из неё',
          group_url_required: 'Ссылка на группу обязательна',
          invalid_group_url: 'Некорректная ссылка на группу',
          description_required: 'Добавьте описание',
          description_too_long: 'Описание слишком длинное (максимум 500 символов)',
          invalid_name: 'Название должно быть от 3 до 40 символов',
        };
        showToast(map[e?.data?.error] || 'Не удалось отправить заявку');
        btn.disabled = false;
      }
    });
  }

  async function loadAndRenderMyFaction(membership){
    const zone = document.getElementById('fxManageZone');
    if(!zone) return;
    let details;
    try{
      details = await apiRequest('/api/factions/' + membership.faction_id);
    }catch(e){
      console.error(e);
      zone.innerHTML = '<div class="fx-loading">Не удалось загрузить фракцию.</div>';
      return;
    }
    const isOwner = details.myRole === 'owner';
    const f = details.faction;

    let html = `<div class="fx-section"><div class="fx-section-title">Моя фракция</div>
    <div class="fx-hero-card">
      <div class="fx-hero-top">
        <div class="fx-avatar fx-hero-avatar">${f.avatar_url ? `<img src="${escapeHtml(fxAvatarSrc(f.avatar_url))}" alt="">` : escapeHtml((f.name||'Ф')[0].toUpperCase())}</div>
        <div style="min-width:0;">
          <div class="fx-hero-name">${escapeHtml(f.name)}</div>
          <span class="fx-hero-tag">${isOwner ? 'Владелец' : 'Участник'}</span>
        </div>
      </div>
      ${f.description ? `<div class="fx-desc">${escapeHtml(f.description)}</div>` : ''}
    </div>`;

    html += `
    <div class="fx-balance-card">
      <div class="fx-balance-label">Казна фракции</div>
      <div class="fx-balance-num" id="fxTreasuryNum">${fmtMoney(f.balance)}</div>
      <div class="fx-money-form">
        <input type="number" id="fxDepositInput" placeholder="Пополнить сумму…" inputmode="decimal" min="0">
        <button class="fx-btn solid" id="fxDepositBtn" style="flex:0 0 auto;">Пополнить</button>
      </div>`;
    if(isOwner){
      html += `
      <div class="fx-money-form">
        <input type="number" id="fxWithdrawInput" placeholder="Вывести сумму…" inputmode="decimal" min="0">
        <button class="fx-btn outline" id="fxWithdrawBtn" style="flex:0 0 auto;">Вывести</button>
      </div>
      <div class="fx-hint">Выводить казну может только владелец. Зарплаты платятся из этой казны автоматически каждые N дней.</div>`;
    } else {
      html += `<div class="fx-hint">Пополнить казну может любой участник. Зарплаты выплачиваются из неё автоматически.</div>`;
    }
    html += '</div>';

    html += `<div class="fx-section"><div class="fx-section-title">Состав (${(details.members||[]).length})</div><div id="fxMembersList">`;
    (details.members || []).forEach(m => {
      const isMe = String(m.user_id) === String(CURRENT_USER?.id ?? '');
      html += `<div class="fx-member-row" data-member-uid="${m.user_id}">
        <div class="fx-member-top">
          <div class="fx-member-info">
            <div class="fx-member-name">${escapeHtml(m.full_name || m.display_name)}${isMe ? ' · вы' : ''}</div>
            <div class="fx-member-meta">${m.passport_number ? 'Паспорт #' + m.passport_number : '@' + escapeHtml(m.display_name)}</div>
          </div>
          <span class="fx-role-chip ${m.role === 'owner' ? 'owner' : ''}">${m.role === 'owner' ? 'Владелец' : 'Участник'}</span>
          ${isOwner && m.role !== 'owner' ? `<button class="fx-icon-btn" data-kick-uid="${m.user_id}" aria-label="Исключить">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
          </button>` : ''}
        </div>`;

      if(m.role === 'owner'){
        html += `<div class="fx-salary-line"><span>Управляет фракцией, казной и зарплатами</span></div>`;
      } else {
        const salaryTxt = (m.salary_amount && Number(m.salary_amount) > 0)
          ? `<b>${fmtMoney(m.salary_amount)}</b> каждые ${m.salary_interval_days} дн.`
          : 'Зарплата не настроена';
        const debtTxt = Number(m.salary_debt) > 0 ? `<span class="fx-debt-note">Долг: ${fmtMoney(m.salary_debt)}</span>` : '';
        const nextTxt = m.next_pay_at ? ` · след. выплата ${fmtDateShort(m.next_pay_at)}` : '';
        html += `<div class="fx-salary-line"><span>${salaryTxt}${nextTxt} ${debtTxt}</span></div>`;
        if(isOwner){
          const curAmount = Number(m.salary_amount || 0);
          html += `
          <div class="fx-salary-editor">
            <div class="fx-salary-editor-row">
              <input type="number" data-sal-input="${m.user_id}" placeholder="Сумма зп $" value="${curAmount > 0 ? curAmount : ''}" inputmode="decimal" min="0">
              <select data-sal-interval="${m.user_id}">`;
          for(let d = 1; d <= 7; d++){
            const sel = Number(m.salary_interval_days) === d ? 'selected' : '';
            html += `<option value="${d}" ${sel}>${d} дн.</option>`;
          }
          html += `</select>
              <button class="fx-btn solid small" data-sal-save="${m.user_id}">Сохранить</button>
            </div>
          </div>`;
        }
      }
      html += '</div>';
    });
    html += '</div>';

    if(isOwner){
      html += `
      <div class="fx-section-title" style="margin-top:20px;">Пригласить игрока</div>
      <div class="search-input-wrap" style="border-radius:14px;">
        <input type="text" id="fxInviteSearch" placeholder="Имя, № паспорта или @username в Telegram" autocomplete="off">
      </div>
      <div id="fxInviteResults"></div>`;
    }

    const txs = details.transactions || [];
    html += `<div class="fx-section"><div class="fx-section-title">История казны</div><div class="fx-balance-card">`;
    if(txs.length === 0){
      html += `<div class="fx-hint" style="margin-top:0;">Операций пока нет.</div>`;
    } else {
      txs.forEach(t => {
        const [label, dir] = FX_TX_LABELS[t.kind] || [t.kind, ''];
        const sign = dir === 'plus' ? '+' : '−';
        html += `<div class="fx-tx-row">
          <div>
            <div class="fx-tx-kind ${dir}">${label}</div>
            <div class="fx-tx-meta">${escapeHtml(t.actor_name || '')} · ${fmtDateShort(t.created_at)}</div>
          </div>
          <div class="fx-tx-amount ${dir}">${sign}${fmtMoney(Math.abs(Number(t.amount)))}</div>
        </div>`;
      });
    }
    html += '</div></div>';

    if(isOwner){
      html += `<button class="fx-btn danger" id="fxDeleteBtn" style="margin-top:22px; width:100%;">Расформировать фракцию</button>`;
    } else {
      html += `<button class="fx-btn danger" id="fxLeaveBtn" style="margin-top:22px; width:100%;">Покинуть фракцию</button>`;
    }

    html += '</div>';
    zone.innerHTML = html;

    bindFactionManagement(details, isOwner);
  }

  function bindFactionManagement(details, isOwner){
    const zone = document.getElementById('fxManageZone');
    if(!zone) return;
    const factionId = details.faction.id;

    function updateTreasury(v){
      const el = document.getElementById('fxTreasuryNum');
      if(el) el.textContent = fmtMoney(v);
    }

    const depBtn = zone.querySelector('#fxDepositBtn');
    if(depBtn) depBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#fxDepositInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму пополнения'); return; }
      if(depBtn.disabled) return;
      depBtn.disabled = true;
      try{
        const res = await apiRequest(`/api/factions/${factionId}/deposit`, { method:'POST', body:{ amount } });
        input.value = '';
        updateTreasury(res.factionBalance);
        const paidCount = (res.payouts?.paid?.length || 0) + (res.payouts?.debtsRepaid?.length || 0);
        if(paidCount > 0) showToast(`Казна пополнена. Выплачено долгов/зп: ${paidCount}`);
        else showToast('Казна пополнена');
        setTimeout(() => loadAndRenderMyFaction({ faction_id: factionId }), 400);
      }catch(e){
        console.error(e);
        const map = {
          insufficient_personal_funds: 'Недостаточно средств в кошельке',
          wallet_not_found: 'Кошелёк не найден',
          not_a_member: 'Вы не состоите во фракции',
          invalid_amount: 'Введите корректную сумму',
          amount_too_large: 'Слишком большая сумма',
        };
        showToast(map[e?.data?.error] || 'Не удалось пополнить казну');
        depBtn.disabled = false;
      }
    });

    const wdBtn = zone.querySelector('#fxWithdrawBtn');
    if(wdBtn) wdBtn.addEventListener('click', async () => {
      const input = zone.querySelector('#fxWithdrawInput');
      const amount = Number(input.value);
      if(!(amount > 0)){ showToast('Введите сумму вывода'); return; }
      if(wdBtn.disabled) return;
      wdBtn.disabled = true;
      try{
        const res = await apiRequest(`/api/factions/${factionId}/withdraw`, { method:'POST', body:{ amount } });
        input.value = '';
        updateTreasury(res.factionBalance);
        showToast('Выведено в ваш кошелёк');
      }catch(e){
        console.error(e);
        const map = {
          insufficient_treasury: 'В казне недостаточно средств',
          owner_only: 'Выводить может только владелец фракции',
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
        if(!(amount >= 0)){ showToast('Укажите сумму зп (0 — отключить)'); return; }
        if(btn.disabled) return;
        btn.disabled = true;
        try{
          await apiRequest(`/api/factions/${factionId}/members/${uid}/salary`, {
            method:'PATCH', body:{ amount, intervalDays: interval },
          });
          showToast(amount > 0 ? `Зп $${amount} каждые ${interval} дн. сохранена` : 'Зарплата отключена');
          setTimeout(() => loadAndRenderMyFaction({ faction_id: factionId }), 300);
        }catch(e){
          console.error(e);
          showToast('Не удалось сохранить зарплату');
          btn.disabled = false;
        }
      });
    });

    zone.querySelectorAll('[data-kick-uid]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-kick-uid');
        const row = btn.closest('.fx-member-row');
        const name = row ? row.querySelector('.fx-member-name')?.textContent : '';
        if(!confirm(`Исключить ${name || 'участника'} из фракции?`)) return;
        try{
          await apiRequest(`/api/factions/${factionId}/kick`, { method:'POST', body:{ userId: parseInt(uid, 10) } });
          showToast('Участник исключён');
          loadAndRenderMyFaction({ faction_id: factionId });
        }catch(e){
          console.error(e);
          showToast('Не удалось исключить участника');
        }
      });
    });

    const searchInput = zone.querySelector('#fxInviteSearch');
    if(searchInput){
      let debounce = null;
      searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
          const q = searchInput.value.trim();
          const resultsEl = zone.querySelector('#fxInviteResults');
          if(q.length < 1){ resultsEl.innerHTML = ''; return; }
          try{
            const { users } = await apiRequest(`/api/factions/${factionId}/search-users?q=` + encodeURIComponent(q));
            if(users.length === 0){ resultsEl.innerHTML = '<div class="fx-hint">Никого не найдено.</div>'; return; }
            resultsEl.innerHTML = users.map(u => `
              <div class="fx-member-row" style="margin-top:8px;">
                <div class="fx-member-top">
                  <div class="fx-member-info">
                    <div class="fx-member-name">${escapeHtml(u.full_name)}</div>
                    <div class="fx-member-meta">Паспорт #${u.passport_number} · @${escapeHtml(u.display_name)}${u.tg_username ? ` · TG: @${escapeHtml(u.tg_username)}` : ''}</div>
                  </div>
                  <button class="fx-btn solid small" data-invite-uid="${u.user_id}">Пригласить</button>
                </div>
              </div>`).join('');
            resultsEl.querySelectorAll('[data-invite-uid]').forEach(ibtn => {
              ibtn.addEventListener('click', async () => {
                if(ibtn.disabled) return;
                ibtn.disabled = true;
                ibtn.textContent = 'Отправлено';
                try{
                  await apiRequest(`/api/factions/${factionId}/invite`, { method:'POST', body:{ userId: parseInt(ibtn.getAttribute('data-invite-uid'), 10) } });
                  showToast('Приглашение отправлено');
                }catch(e){
                  console.error(e);
                  const map = { invite_already_sent: 'Приглашение уже отправлено', already_member: 'Уже состоит во фракции', target_has_no_character: 'У игрока нет одобренного персонажа', user_in_another_faction: 'Игрок уже состоит в 3 фракциях — это максимум' };
                  showToast(map[e?.data?.error] || 'Не удалось отправить приглашение');
                  ibtn.disabled = false;
                  ibtn.textContent = 'Пригласить';
                }
              });
            });
          }catch(e){
            console.error(e);
          }
        }, 350);
      });
    }

    const leaveBtn = zone.querySelector('#fxLeaveBtn');
    if(leaveBtn) leaveBtn.addEventListener('click', async () => {
      if(!confirm('Покинуть фракцию?')) return;
      try{
        await apiRequest(`/api/factions/${factionId}/leave`, { method:'POST' });
        showToast('Вы покинули фракцию');
        renderFactions();
      }catch(e){
        console.error(e);
        showToast('Не удалось выйти из фракции');
      }
    });

    const deleteBtn = zone.querySelector('#fxDeleteBtn');
    if(deleteBtn) deleteBtn.addEventListener('click', async () => {
      const ok = confirm(`Расформировать «${details.faction.name}»? Участники будут исключены, остаток казны сгорит. Это нельзя отменить.`);
      if(!ok) return;
      if(deleteBtn.disabled) return;
      deleteBtn.disabled = true;
      try{
        await apiRequest(`/api/factions/${factionId}`, { method:'DELETE' });
        showToast('Фракция расформирована');
        factionCreateAvatar = '';
        renderFactions();
      }catch(e){
        console.error(e);
        showToast('Не удалось расформировать фракцию');
        deleteBtn.disabled = false;
      }
    });
  }
};

App.mapApp = function() {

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

  const API_BASE = 'https://cotphone.fly.dev';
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
      dotEl.style.background = '#34d399';
      startCountdown();
    } catch(e) {
      dotEl.style.background = '#ef4444';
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
};

App.forbesApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';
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
      fetchTop10();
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

  function escapeAttrUrl(url){
    const s = String(url == null ? '' : url);
    if(/^(https?:)?\/\//i.test(s)) return escapeHtml(s);
    return escapeHtml(API_BASE + s);
  }
  function fmtUsd(n){
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function renderSkeleton(){
    const scroll = document.getElementById('listScroll');
    let html = '';
    for(let i=0;i<6;i++){
      html += `<div class="skeleton-row">
        <div class="skeleton-circle"></div>
        <div style="flex:1;">
          <div class="skeleton-line" style="width:55%; margin-bottom:6px;"></div>
          <div class="skeleton-line" style="width:35%;"></div>
        </div>
      </div>`;
    }
    // Скелетон рисуем напрямую в listScroll (а не в отдельной обёртке
    // #skeletonWrap) — так renderTop() всегда точно знает, что лежит в
    // списке: либо .rank-row, либо .skeleton-row, без промежуточного
    // div-контейнера, который раньше мог остаться в DOM как лишний flex-item
    // и перекрывать верхние строки списка.
    scroll.innerHTML = html;
  }

  // Строим HTML одной строки рейтинга (используется и при первой отрисовке,
  // и при точечном обновлении уже существующей строки).
  function buildRowHtml(u){
    const initials = (u.displayName || '?').replace('@','').slice(0,2).toUpperCase();

    const avatarHtml = u.hasCharacter
      ? (u.avatarUrl
          ? `<img src="${escapeAttrUrl(u.avatarUrl)}" alt="" onerror="this.parentElement.textContent=${jsAttrStr(initials)};">`
          : initials)
      : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 12a4.4 4.4 0 1 0-4.4-4.4A4.4 4.4 0 0 0 12 12zm0 2.2c-3.3 0-8.8 1.66-8.8 4.95V21h17.6v-1.85c0-3.29-5.5-4.95-8.8-4.95z" fill="currentColor"/></svg>`;
    const avatarCls = u.hasCharacter ? '' : 'no-char';

    const usernameLine = u.username && ('@' + u.username) !== u.displayName ? 'владелец @' + escapeHtml(u.username) : '';
    const subLine = u.hasCharacter
      ? (u.passportNumber ? 'Паспорт #' + u.passportNumber + (usernameLine ? ' · ' + usernameLine : '') : usernameLine)
      : usernameLine;

    return {
      subLine,
      html: `
          <div class="rank-num">${u.rank}</div>
          <div class="rank-avatar ${avatarCls}">${avatarHtml}</div>
          <div class="rank-info">
            <div class="rank-name">${escapeHtml(u.displayName)}</div>
            ${subLine ? `<div class="rank-sub">${subLine}</div>` : ''}
          </div>
          <div class="rank-value">
            <div class="rank-usd">${fmtUsd(u.totalUsd)}</div>
            ${u.cryptoValueUsd > 0.01 ? `<div class="rank-usd-sub">крипта: ${fmtUsd(u.cryptoValueUsd)}</div>` : ''}
          </div>`,
    };
  }

  // ── Клик по строке рейтинга ──────────────────────────────────────
  // Один делегированный обработчик `click` на контейнере списка. Никакой
  // ручной эмуляции тапа через touchstart/touchend и никакой сортировки
  // через CSS `order` — оба этих механизма были источником бага (см. ниже),
  // а обычный делегированный click работает надёжно и в браузере, и в
  // Telegram in-app WebView.
  let clickDelegationBound = false;
  function bindRowClickDelegation(){
    if(clickDelegationBound) return;
    clickDelegationBound = true;
    const scroll = document.getElementById('listScroll');

    scroll.addEventListener('click', (e) => {
      const row = e.target.closest('.rank-row');
      if(!row || !scroll.contains(row)) return;
      openActivitySheet({
        userId: row.dataset.userId,
        name: row.dataset.name,
        sub: row.dataset.sub,
        avatar: row.dataset.avatar,
        hasChar: row.dataset.haschar === '1',
        initials: row.dataset.initials,
      });
    });
  }

  function renderTop(list){
    const scroll = document.getElementById('listScroll');
    const emptyEl = document.getElementById('emptyHint');
    const errorEl = document.getElementById('errorHint');
    errorEl.classList.remove('visible');
    bindRowClickDelegation();

    if(!list || list.length === 0){
      scroll.innerHTML = '';
      emptyEl.classList.add('visible');
      return;
    }
    emptyEl.classList.remove('visible');

    // Убираем скелетон-строки, если они ещё есть — они лежат прямо в
    // listScroll (см. renderSkeleton), поэтому просто выбрасываем всё,
    // что не .rank-row.
    scroll.querySelectorAll('.skeleton-row').forEach(el => el.remove());

    const existingRows = new Map();
    scroll.querySelectorAll('.rank-row').forEach(row => {
      existingRows.set(row.dataset.userId, row);
    });

    // Раньше порядок строк задавался через CSS `order` без физического
    // перемещения узла в DOM — идея была не срывать активный тап при
    // ре-сортировке. На деле это и было причиной бага: узел без явного
    // `order` (в частности случайно оставшийся в DOM #skeletonWrap)
    // по умолчанию получает order:0 и рисуется среди самых первых мест,
    // визуально перекрывая верхние строки списка (топ-1..5 меняются
    // местами чаще всего — из-за активной торговли лидеров — поэтому
    // именно там расхождение между "что нарисовано" и "что реально можно
    // тапнуть" было заметнее всего; топ 6-10 почти не переставляются,
    // поэтому там всё совпадало и клик работал).
    //
    // Теперь порядок — это реальный порядок узлов в DOM: строки просто
    // вставляются в правильную позицию через insertBefore. Никакой
    // рассинхронизации между визуальным порядком и кликабельной областью
    // быть не может, потому что это один и тот же порядок.
    let prevNode = null; // после какого узла должна идти следующая строка
    list.forEach((u) => {
      const uid = String(u.userId);
      const rankCls = u.rank === 1 ? 'top1' : u.rank === 2 ? 'top2' : u.rank === 3 ? 'top3' : '';
      const { subLine, html } = buildRowHtml(u);
      let row = existingRows.get(uid);

      if(row){
        existingRows.delete(uid);
      } else {
        row = document.createElement('div');
        row.dataset.userId = uid;
      }

      row.className = 'rank-row' + (rankCls ? ' ' + rankCls : '');
      row.dataset.name = escapeHtml(u.displayName);
      row.dataset.sub = escapeHtml(subLine);
      row.dataset.avatar = (u.hasCharacter && u.avatarUrl) ? escapeAttrUrl(u.avatarUrl) : '';
      row.dataset.haschar = u.hasCharacter ? '1' : '0';
      row.dataset.initials = (u.displayName || '?').replace('@','').slice(0,2).toUpperCase();
      row.innerHTML = html;

      const wantedNext = prevNode ? prevNode.nextSibling : scroll.firstChild;
      if(row !== wantedNext){
        scroll.insertBefore(row, wantedNext);
      }
      prevNode = row;
    });

    // Всё, что осталось в existingRows — юзеры, выпавшие из топ-10, удаляем.
    existingRows.forEach(row => row.remove());
  }

  const dotEl = document.getElementById('refreshDot');

  let firstLoadDone = false;
  let lastRenderedKey = null;
  // Токен запроса против гонок: если пока грузился ответ пришёл более новый
  // вызов fetchTop10 (например, из двух источников почти одновременно —
  // "app-opened" и фокус окна), устаревший ответ просто игнорируется.
  // Само по себе это больше не защита от потери клика (renderTop теперь
  // обновляет строки на месте и безопасен для вызова в любой момент) —
  // это просто чтобы не применять ответ на уже неактуальный запрос.
  let top10ReqToken = 0;
  let top10InFlight = false;

  // ── Вкладки: Люди / Фракции / Бизнесы ──────────────────────────
  let forbesTab = 'people';
  const orgCache = {};
  function orgRowHtml(o){
    const initials = (o.name || '?').slice(0,2).toUpperCase();
    const av = o.avatarUrl ? `<img src="${escapeAttrUrl(o.avatarUrl)}" alt="" onerror="this.parentElement.textContent=${jsAttrStr(initials)};">` : escapeHtml(initials);
    const owner = [o.ownerCharacter ? escapeHtml(o.ownerCharacter) : null, o.ownerUsername ? '@' + escapeHtml(o.ownerUsername) : null].filter(Boolean).join(' · ');
    const rankCls = o.rank === 1 ? ' top1' : o.rank === 2 ? ' top2' : o.rank === 3 ? ' top3' : '';
    return `<div class="rank-row org-row${rankCls}">
      <div class="rank-num">${o.rank}</div>
      <div class="rank-avatar">${av}</div>
      <div class="rank-info"><div class="rank-name">${escapeHtml(o.name)}</div>
        <div class="rank-sub">${owner ? 'Владелец: ' + owner + ' · ' : ''}${o.members} уч.</div></div>
      <div class="rank-value"><div class="rank-usd">${fmtUsd(o.balance)}</div><div class="rank-usd-sub">${forbesTab === 'factions' ? 'казна' : 'касса'}</div></div>
    </div>`;
  }
  async function fetchOrgs(kind){
    if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
    const scroll = document.getElementById('listScroll');
    if (!orgCache[kind]) renderSkeleton();
    try {
      const r = await fetch(API_BASE + '/api/wallet/forbes-orgs?kind=' + kind, { headers:{ 'Authorization':'Bearer '+AUTH_TOKEN } });
      if (!r.ok) throw new Error('http_' + r.status);
      const d = await r.json();
      orgCache[kind] = d.top || [];
    } catch(e) {
      if (forbesTab !== kind) return;
      if (!orgCache[kind]) { scroll.innerHTML = ''; document.getElementById('errorHint').classList.add('visible'); }
      return;
    }
    if (forbesTab !== kind) return;
    document.getElementById('errorHint').classList.remove('visible');
    const list = orgCache[kind];
    document.getElementById('emptyHint').classList.toggle('visible', list.length === 0);
    scroll.innerHTML = list.map(orgRowHtml).join('');
  }
  document.querySelectorAll('[data-forbes-tab]').forEach(btn => btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-forbes-tab');
    if (tab === forbesTab) return;
    forbesTab = tab;
    document.querySelectorAll('[data-forbes-tab]').forEach(b => b.classList.toggle('active', b === btn));
    const scroll = document.getElementById('listScroll');
    scroll.innerHTML = '';
    document.getElementById('emptyHint').classList.remove('visible');
    if (tab === 'people') { lastRenderedKey = null; firstLoadDone = false; fetchTop10(); }
    else fetchOrgs(tab);
  }));

  async function fetchTop10() {
    if (forbesTab !== 'people') { fetchOrgs(forbesTab); return; }
    if (top10InFlight) return; // уже грузим — не плодим параллельные запросы
    if (!AUTH_TOKEN) {
      const ok = await ensureAuth();
      if (!ok) return;
    }
    const myToken = ++top10ReqToken;
    top10InFlight = true;
    if(!firstLoadDone) renderSkeleton();
    try {
      dotEl.style.background = '#f59e0b';
      const r = await fetch(API_BASE + '/api/wallet/forbes-top10', {
        headers:{ 'Authorization':'Bearer '+AUTH_TOKEN }
      });
      if (myToken !== top10ReqToken || forbesTab !== 'people') return; // устарело — есть более новый запрос или другая вкладка
      if (r.status === 401) {
        AUTH_TOKEN = null;
        sessionStorage.removeItem('authToken');
        await ensureAuth();
        return;
      }
      if (r.status === 403) {
        const d = await r.json().catch(() => ({}));
        if (d && d.error === 'banned') { showBannedOverlay(d.reason); return; }
      }
      if (!r.ok) throw new Error('http_' + r.status);
      const d = await r.json();
      if (myToken !== top10ReqToken) return;
      document.getElementById('errorHint').classList.remove('visible');
      const top = d.top || [];
      // Пропускаем повторную отрисовку, только если данные вообще не
      // изменились (чистая экономия — раньше от этого зависела кликабельность,
      // теперь нет: renderTop() обновляет только изменившиеся строки на месте).
      const key = JSON.stringify(top.map(u => [u.userId, u.rank, u.totalUsd]));
      if (key !== lastRenderedKey) {
        renderTop(top);
        lastRenderedKey = key;
      }
      firstLoadDone = true;
      dotEl.style.background = '#34d399';
    } catch(e) {
      if (myToken !== top10ReqToken) return;
      dotEl.style.background = '#ef4444';

      if(!firstLoadDone){
        document.getElementById('listScroll').innerHTML = '';
        document.getElementById('emptyHint').classList.remove('visible');
        document.getElementById('errorHint').classList.add('visible');
      }
    } finally {
      top10InFlight = false;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) fetchTop10();
  });
  window.addEventListener('focus', fetchTop10);
  window.addEventListener('pageshow', fetchTop10);

  // ── Activity sheet: график дохода/расхода по клику на человека ──
  const activityOverlay = document.getElementById('activityOverlay');
  const activitySheet = document.getElementById('activitySheet');
  const activityAvatarEl = document.getElementById('activityAvatar');
  const activityNameEl = document.getElementById('activityName');
  const activitySubEl = document.getElementById('activitySub');
  const activityIncomeEl = document.getElementById('activityIncome');
  const activityExpenseEl = document.getElementById('activityExpense');
  const activityChartWrap = document.getElementById('activityChartWrap');
  const activityCanvas = document.getElementById('activityCanvas');
  const activityCtx = activityCanvas.getContext('2d');
  const activityRangeBtns = Array.from(document.querySelectorAll('.activity-range-btn'));

  let activityCurrentUserId = null;
  let activityCurrentRange = 'week';
  let activityReqToken = 0;

  function fmtUsdShort(n){
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function openActivitySheet(user){
    activityCurrentUserId = user.userId;
    activityCurrentRange = 'week';
    activityRangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === 'week'));

    activityNameEl.textContent = user.name || '';
    activitySubEl.textContent = user.sub || '';
    if (user.hasChar && user.avatar) {
      activityAvatarEl.innerHTML = `<img src="${user.avatar}" alt="" onerror="this.parentElement.textContent=${jsAttrStr(user.initials || '')};">`;
    } else if (user.hasChar) {
      activityAvatarEl.textContent = user.initials || '';
    } else {
      activityAvatarEl.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 12a4.4 4.4 0 1 0-4.4-4.4A4.4 4.4 0 0 0 12 12zm0 2.2c-3.3 0-8.8 1.66-8.8 4.95V21h17.6v-1.85c0-3.29-5.5-4.95-8.8-4.95z" fill="currentColor"/></svg>';
    }

    activityOverlay.classList.add('open');
    loadActivity();
  }

  function closeActivitySheet(){
    activityOverlay.classList.remove('open');
  }

  document.getElementById('activityClose').addEventListener('click', closeActivitySheet);
  activityOverlay.addEventListener('click', (e) => {
    if (e.target === activityOverlay) closeActivitySheet();
  });

  activityRangeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.range === activityCurrentRange) return;
      activityCurrentRange = btn.dataset.range;
      activityRangeBtns.forEach(b => b.classList.toggle('active', b === btn));
      loadActivity();
    });
  });

  async function loadActivity(){
    if (!activityCurrentUserId) return;
    const myToken = ++activityReqToken;
    activityChartWrap.innerHTML = '<canvas id="activityCanvas"></canvas><div class="activity-loading"><div class="activity-spinner"></div></div>';
    try {
      if (!AUTH_TOKEN) { const ok = await ensureAuth(); if (!ok) return; }
      const r = await fetch(API_BASE + '/api/wallet/user-activity/' + activityCurrentUserId + '?range=' + activityCurrentRange, {
        headers: { 'Authorization': 'Bearer ' + AUTH_TOKEN }
      });
      if (myToken !== activityReqToken) return;
      if (!r.ok) throw new Error('http_' + r.status);
      const d = await r.json();
      if (myToken !== activityReqToken) return;

      activityIncomeEl.textContent = fmtUsdShort(d.totals.income);
      activityExpenseEl.textContent = fmtUsdShort(d.totals.expense);

      activityChartWrap.innerHTML = '<canvas id="activityCanvas"></canvas>';
      const canvas = document.getElementById('activityCanvas');
      if (!d.points || d.points.length === 0) {
        activityChartWrap.innerHTML = '<div class="activity-empty">Нет активности за этот период</div>';
        return;
      }
      drawActivityChart(canvas, d.points, d.range);
    } catch(e) {
      if (myToken !== activityReqToken) return;
      activityChartWrap.innerHTML = '<div class="activity-empty">Не удалось загрузить график</div>';
    }
  }

  // ── График баланса: плавная линия с градиентной заливкой под ней ──
  // Показывает, как менялся сам баланс пользователя во времени (а не только
  // отдельные переводы).
  //
  // Раньше линия целиком красилась в один цвет по принципу "стало больше или
  // меньше, чем было в самом начале графика" — из-за этого, например, если
  // баланс сначала сильно упал, а потом немного отыграл назад (но всё ещё
  // меньше исходного), вся линия рисовалась ровным красным, и было
  // непонятно, где именно внутри периода баланс проседал, а где рос. Теперь
  // каждый отрезок между соседними точками красится по своему собственному
  // движению (вверх/вниз), в местах падения баланса ставится маленькая метка,
  // а сверху добавлены явные подписи "макс" и "мин" по деньгам — так сразу
  // видно, где именно был провал.
  function drawActivityChart(canvas, points, range){
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const values = points.map(p => p.balance);
    const n = values.length;
    const first = values[0], last = values[n - 1];
    const overallUp = last >= first;
    const upColor = '#22C55E', downColor = '#F43F5E';
    const upGlow = 'rgba(34,197,94,0.9)', downGlow = 'rgba(244,63,94,0.9)';

    let minVal = Math.min(...values), maxVal = Math.max(...values);
    const minIdx = values.indexOf(minVal), maxIdx = values.indexOf(maxVal);
    if (minVal === maxVal) { minVal -= 1; maxVal += 1; }
    const valSpan = maxVal - minVal;
    const padX = 6, topPad = 30, bottomPad = 24;
    const plotH = h - topPad - bottomPad;
    const plotW = w - padX * 2;

    function xFor(i){ return n === 1 ? padX + plotW / 2 : padX + (plotW * i) / (n - 1); }
    function yFor(v){ return topPad + plotH - ((v - minVal) / valSpan) * plotH; }

    // Лёгкие горизонтальные направляющие линии
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 2; g++) {
      const gy = topPad + (plotH / 2) * g;
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(w - padX, gy);
      ctx.stroke();
    }

    if (n < 2) {
      // Единственная точка — просто ставим маркер, красить в цвет "движения" нечего
      const x = xFor(0), y = yFor(values[0]);
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#0d0d13';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = overallUp ? upColor : downColor;
      ctx.stroke();
      return;
    }

    // Заливка под линией целиком — общий градиент по итоговому тренду,
    // просто как мягкий фон под цветными отрезками сверху.
    ctx.beginPath();
    ctx.moveTo(xFor(0), yFor(values[0]));
    for (let i = 0; i < n - 1; i++) {
      const x0 = xFor(i), y0 = yFor(values[i]);
      const x1 = xFor(i + 1), y1 = yFor(values[i + 1]);
      const midX = (x0 + x1) / 2;
      ctx.bezierCurveTo(midX, y0, midX, y1, x1, y1);
    }
    const lastX = xFor(n - 1);
    ctx.lineTo(lastX, topPad + plotH);
    ctx.lineTo(padX, topPad + plotH);
    ctx.closePath();
    const fillGrad = ctx.createLinearGradient(0, topPad, 0, topPad + plotH);
    fillGrad.addColorStop(0, overallUp ? 'rgba(34,197,94,0.22)' : 'rgba(244,63,94,0.22)');
    fillGrad.addColorStop(1, overallUp ? 'rgba(34,197,94,0)' : 'rgba(244,63,94,0)');
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Сама линия — каждый отрезок красится своим цветом: зелёный, если на
    // этом отрезке баланс вырос или не изменился, красный, если упал. Так
    // видно КАЖДЫЙ провал на графике, а не только итоговое направление.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.5;
    for (let i = 0; i < n - 1; i++) {
      const x0 = xFor(i), y0 = yFor(values[i]);
      const x1 = xFor(i + 1), y1 = yFor(values[i + 1]);
      const segUp = values[i + 1] >= values[i];
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      const midX = (x0 + x1) / 2;
      ctx.bezierCurveTo(midX, y0, midX, y1, x1, y1);
      ctx.shadowColor = segUp ? upGlow : downGlow;
      ctx.shadowBlur = 7;
      ctx.strokeStyle = segUp ? upColor : downColor;
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    // Маленькие метки-точки там, где баланс упал по сравнению с предыдущей
    // точкой — чтобы провалы были видны с первого взгляда, даже беглого.
    for (let i = 1; i < n; i++) {
      if (values[i] < values[i - 1]) {
        const x = xFor(i), y = yFor(values[i]);
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = downColor;
        ctx.fill();
      }
    }

    // Точка на последнем (текущем) значении
    const endX = xFor(n - 1), endY = yFor(values[n - 1]);
    const endColor = values[n - 1] >= values[n - 2] ? upColor : downColor;
    ctx.beginPath();
    ctx.arc(endX, endY, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#0d0d13';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = endColor;
    ctx.stroke();

    // Подписи максимума и минимума прямо на графике — сразу видно, до какой
    // суммы баланс поднимался и до какой падал за этот период.
    ctx.font = '9.5px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    if (maxIdx !== minIdx || n === 1) {
      const maxX = xFor(maxIdx), maxY = yFor(maxVal);
      ctx.fillStyle = 'rgba(34,197,94,0.85)';
      ctx.fillText(fmtUsdShort(maxVal), maxX, Math.max(10, maxY - 8));

      const minX = xFor(minIdx), minY = yFor(minVal);
      ctx.fillStyle = 'rgba(244,63,94,0.85)';
      ctx.fillText(fmtUsdShort(minVal), minX, Math.min(h - bottomPad - 6, minY + 16));
    }

    // Подписи по оси X
    ctx.font = '9.5px -apple-system, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.textAlign = 'center';
    const labelEvery = Math.max(1, Math.ceil(n / 6));
    points.forEach((p, i) => {
      if (i % labelEvery !== 0 && i !== n - 1) return;
      const d = new Date(p.bucket);
      let label;
      if (range === 'day') label = d.getHours() + ':00';
      else label = d.getDate() + '.' + (d.getMonth() + 1);
      ctx.fillText(label, xFor(i), h - 6);
    });
  }

  // Единственная точка первого запуска: если фрейм уже отрендерился в открытом
  // приложении, host (index.html) шлёт "app-opened" сразу после загрузки, и
  // fetchTop10() запускается через тот обработчик выше. Но если forbes-app.html
  // открыт напрямую (не в iframe) или сообщение потерялось, подстрахуемся здесь —
  // fetchTop10() сам защищён от повторного параллельного запуска (top10InFlight),
  // так что дублирования не будет в любом случае.
  (async () => {
    await ensureAuth();
    fetchTop10();
  })();
};

App.vpnApp = function() {
  try{ if(window.Telegram && window.Telegram.WebApp){ window.Telegram.WebApp.ready(); window.Telegram.WebApp.expand(); } }catch(e){}

  function flagSvg(code){
    const F = {
      nl: '<rect width="24" height="16" fill="#21468B"/><rect width="24" height="10.67" fill="#FFF"/><rect width="24" height="5.33" fill="#AE1C28"/>',
      de: '<rect width="24" height="16" fill="#FFCE00"/><rect width="24" height="10.67" fill="#000"/><rect width="24" height="5.33" fill="#DD0000"/>',
      se: '<rect width="24" height="16" fill="#006AA7"/><rect x="7" width="3" height="16" fill="#FECC00"/><rect y="6.5" width="24" height="3" fill="#FECC00"/>',
      fi: '<rect width="24" height="16" fill="#FFF"/><rect x="7" width="3" height="16" fill="#003580"/><rect y="6.5" width="24" height="3" fill="#003580"/>',
      us: '<rect width="24" height="16" fill="#B22234"/><rect y="1.23" width="24" height="1.23" fill="#FFF"/><rect y="3.69" width="24" height="1.23" fill="#FFF"/><rect y="6.15" width="24" height="1.23" fill="#FFF"/><rect y="8.62" width="24" height="1.23" fill="#FFF"/><rect y="11.08" width="24" height="1.23" fill="#FFF"/><rect y="13.54" width="24" height="1.23" fill="#FFF"/><rect width="10" height="8.62" fill="#3C3B6E"/>',
      sg: '<rect width="24" height="16" fill="#FFF"/><rect width="24" height="8" fill="#ED2939"/><circle cx="6" cy="4" r="2.6" fill="#FFF"/>',
      jp: '<rect width="24" height="16" fill="#FFF"/><circle cx="12" cy="8" r="4.6" fill="#BC002D"/>',
    };
    return '<svg width="20" height="14" viewBox="0 0 24 16" style="border-radius:3px; display:block; flex-shrink:0;">' + (F[code] || F.nl) + '</svg>';
  }

  const STORE_KEY = 'vpn_demo_state_v1';
  function loadState(){
    try{
      const raw = localStorage.getItem(STORE_KEY);
      if(raw) return JSON.parse(raw);
    }catch(e){}
    return { connected:false, serverId:'nl', connectedAt:null };
  }
  function saveState(s){
    try{ localStorage.setItem(STORE_KEY, JSON.stringify(s)); }catch(e){}
  }

  let state = loadState();
  let tickTimer = null;
  let netTimer = null;

  const stage = document.getElementById('stage');
  const statusText = document.getElementById('statusText');
  const statusSub = document.getElementById('statusSub');
  const headerLoc = document.getElementById('headerLoc');
  const headerFlag = document.getElementById('headerFlag');
  const headerLocName = document.getElementById('headerLocName');
  const cardFlag = document.getElementById('cardFlag');
  const cardName = document.getElementById('cardName');
  const cardPing = document.getElementById('cardPing');
  const statTime = document.getElementById('statTime');
  const statUp = document.getElementById('statUp');
  const statDown = document.getElementById('statDown');
  const powerBtn = document.getElementById('powerBtn');
  const serverCard = document.getElementById('serverCard');
  const serverPicker = document.getElementById('serverPicker');
  const pickerList = document.getElementById('pickerList');

  const SERVERS = [
    { id:'nl', name:'Амстердам',   ping:18 },
    { id:'de', name:'Франкфурт',   ping:24 },
    { id:'se', name:'Стокгольм',   ping:31 },
    { id:'fi', name:'Хельсинки',   ping:35 },
    { id:'us', name:'Нью-Йорк',    ping:96 },
    { id:'sg', name:'Сингапур',    ping:142 },
    { id:'jp', name:'Токио',       ping:158 },
  ];

  function getServer(id){ return SERVERS.find(s => s.id === id) || SERVERS[0]; }

  function fmtTime(sec){
    const m = Math.floor(sec / 60).toString().padStart(2,'0');
    const s = Math.floor(sec % 60).toString().padStart(2,'0');
    return m + ':' + s;
  }

  function renderServerCardIdle(){
    const srv = getServer(state.serverId);
    cardFlag.innerHTML = flagSvg(srv.id);
    cardName.textContent = srv.name;
    cardPing.textContent = 'Выбрать сервер';
  }

  function renderConnected(){
    const srv = getServer(state.serverId);
    stage.classList.add('on');
    statusText.textContent = 'Подключено';
    statusSub.innerHTML = '<span class="status-dot" id="statusDot"></span><span>Соединение защищено</span>';
    headerFlag.innerHTML = flagSvg(srv.id);
    headerLocName.textContent = srv.name;
    cardFlag.innerHTML = flagSvg(srv.id);
    cardName.textContent = srv.name;
    cardPing.textContent = 'Пинг ~' + srv.ping + ' мс';
  }

  function renderDisconnected(){
    stage.classList.remove('on');
    statusText.textContent = 'Отключено';
    statusSub.innerHTML = '<span class="status-dot" id="statusDot"></span><span>Нажмите, чтобы защитить соединение</span>';
    headerFlag.innerHTML = '';
    headerLocName.textContent = 'Не подключено';
    statTime.textContent = '00:00';
    statUp.textContent = '0 КБ/с';
    statDown.textContent = '0 КБ/с';
    renderServerCardIdle();
  }

  function startTimers(){
    if(!state.connectedAt){
      state.connectedAt = Date.now();
      saveState(state);
    }
    clearInterval(tickTimer);
    clearInterval(netTimer);
    tickTimer = setInterval(() => {
      const sec = (Date.now() - state.connectedAt) / 1000;
      statTime.textContent = fmtTime(sec);
    }, 1000);
    statTime.textContent = fmtTime((Date.now() - state.connectedAt) / 1000);
    netTimer = setInterval(() => {

      const down = (Math.random() * 900 + 60).toFixed(0);
      const up = (Math.random() * 220 + 10).toFixed(0);
      statDown.textContent = down + ' КБ/с';
      statUp.textContent = up + ' КБ/с';
    }, 1400);
  }
  function stopTimers(){
    clearInterval(tickTimer);
    clearInterval(netTimer);
    tickTimer = null; netTimer = null;
    if(state.connectedAt){ state.connectedAt = null; saveState(state); }
  }

  function applyState(animate){
    if(state.connected){
      renderConnected();
      startTimers();
    } else {
      renderDisconnected();
      stopTimers();
    }
    notifyHostVpnStatus();
  }

  function notifyHostVpnStatus(){
    try{
      window.parent.postMessage({ type: 'vpn-status', connected: !!state.connected }, '*');
    }catch(e){}
  }

  powerBtn.addEventListener('click', () => {
    state.connected = !state.connected;
    saveState(state);
    applyState(true);
    try{ window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light'); }catch(e){}
  });

  function renderPicker(){
    pickerList.innerHTML = SERVERS.map(s => `
      <div class="picker-row ${s.id === state.serverId ? 'selected' : ''}" data-id="${s.id}">
        <div class="server-flag">${flagSvg(s.id)}</div>
        <div class="server-info">
          <div class="server-name">${s.name}</div>
          <div class="server-ping">${s.ping} мс</div>
        </div>
        <div class="picker-check"></div>
      </div>
    `).join('');
    pickerList.querySelectorAll('.picker-row').forEach(row => {
      row.addEventListener('click', () => {
        state.serverId = row.getAttribute('data-id');
        saveState(state);
        closePicker();
        if(state.connected){ renderConnected(); } else { renderServerCardIdle(); }
      });
    });
  }

  function openPicker(){
    renderPicker();
    serverPicker.classList.add('open');
  }
  function closePicker(){
    serverPicker.classList.remove('open');
  }

  serverCard.addEventListener('click', openPicker);
  serverPicker.addEventListener('click', (e) => {
    if(e.target === serverPicker) closePicker();
  });

  applyState(false);

  window.addEventListener('message', (e) => {
    if(e.data && e.data.type === 'app-opened'){
      state = loadState();
      applyState(false);
    }
  });
};

App.businessApp = function() {

  const API_BASE = 'https://cotphone.fly.dev';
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
      html += `<button class="biz-btn danger" id="bizDeleteBtn" style="margin-top:18px; width:100%;">Закрыть бизнес</button>`;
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
};

(function bootstrap() {
  const page = document.body && document.body.getAttribute('data-page');
  const routes = {
    'index': App.index,
    'wallet': App.walletApp,
    'telegram': App.telegramApp,
    'instagram': App.instagramApp,
    'darknet': App.darknetApp,
    'admin': App.adminPanelApp,
    'usagov': App.usaGovCharacterApp,
    'map': App.mapApp,
    'forbes': App.forbesApp,
    'vpn': App.vpnApp,
    'business': App.businessApp,
  };
  const run = routes[page];
  if (typeof run === 'function') {
    run();
  } else {
    console.error('[main.js] Неизвестная или отсутствующая страница data-page="' + page + '" на <body>. Модуль не запущен.');
  }
})();
