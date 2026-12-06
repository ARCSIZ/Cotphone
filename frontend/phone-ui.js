/**
 * phone-ui.js — «системная» часть телефона на главном экране (index.html):
 *
 *  • применение настроек: обои (+ размытие), тема, размер иконок, оформление;
 *  • динамический остров (window.Island) — прячется при открытии приложения,
 *    возвращается на главном экране, умеет показывать уведомления и
 *    «живые активности» (задел под будущие обновления);
 *  • боковые кнопки: питание (блокировка/экран), громкость +/−;
 *  • режим настройки главного экрана по долгому нажатию на пустое место.
 *
 * Зависит от phone-settings.js (window.PhoneSettings) и main.js (window.PhoneLock).
 */
(function () {
  'use strict';
  if (document.body.getAttribute('data-page') !== 'index') return;
  const PS = window.PhoneSettings;
  if (!PS) { console.error('[phone-ui] phone-settings.js не загружен'); return; }

  const $ = (id) => document.getElementById(id);
  const phone = $('phone');
  const homescreen = $('homescreen');
  const island = $('dynamicIsland');

  let settings = PS.load();

  function haptic(kind) {
    try {
      const h = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.HapticFeedback;
      if (!h) return;
      if (kind === 'select') h.selectionChanged();
      else if (kind === 'success') h.notificationOccurred('success');
      else h.impactOccurred(kind || 'light');
    } catch (e) { /* старые клиенты Telegram */ }
  }
  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ════════════════════════════════════════════════════════════════
  // Применение настроек
  // ════════════════════════════════════════════════════════════════
  function buildGarland() {
    const colors = ['#FF4D4D', '#FFD54A', '#3DDC84', '#4DB8FF', '#FF8AD8'];
    const n = 13, w = 390;
    let wire = 'M-10 4';
    const bulbs = [];
    // Провод провисает дугами между точками крепления
    const anchors = [-10, 120, 270, 400];
    for (let i = 1; i < anchors.length; i++) {
      const a = anchors[i - 1], b = anchors[i];
      wire += ` Q${(a + b) / 2} 22 ${b} 4`;
    }
    for (let i = 0; i < n; i++) {
      const x = 14 + i * ((w - 28) / (n - 1));
      // Положение на дуге: квадратичная кривая между ближайшими креплениями
      let seg = 1;
      while (seg < anchors.length - 1 && x > anchors[seg]) seg++;
      const a = anchors[seg - 1], b = anchors[seg];
      const t = (x - a) / (b - a);
      const y = (1 - t) * (1 - t) * 4 + 2 * (1 - t) * t * 22 + t * t * 4;
      bulbs.push({ x, y, c: colors[i % colors.length], d: ((i * 0.37) % 1.6).toFixed(2) });
    }
    return `<svg viewBox="0 0 390 32" preserveAspectRatio="none" fill="none">
      <path d="${wire}" stroke="#1d2a1f" stroke-width="1.6" fill="none"/>
      ${bulbs.map((b) => `<g class="bulb" style="animation-delay:-${b.d}s">
        <rect x="${(b.x - 2.2).toFixed(1)}" y="${(b.y - 1).toFixed(1)}" width="4.4" height="4" rx="1" fill="#2b3a2e"/>
        <ellipse cx="${b.x.toFixed(1)}" cy="${(b.y + 8).toFixed(1)}" rx="3.6" ry="5.2" fill="${b.c}"/>
        <ellipse cx="${b.x.toFixed(1)}" cy="${(b.y + 8).toFixed(1)}" rx="9" ry="10" fill="${b.c}" opacity=".28"/>
        <ellipse cx="${(b.x - 1.3).toFixed(1)}" cy="${(b.y + 5.5).toFixed(1)}" rx="1.2" ry="2" fill="#fff" opacity=".7"/>
      </g>`).join('')}
    </svg>`;
  }
  document.querySelectorAll('.decor-garland').forEach((el) => { el.innerHTML = buildGarland(); });

  function applySettings(s) {
    // Обои
    $('homeWallpaper').style.background = PS.wallpaperCss(s, 'home');
    $('lockWallpaper').style.background = PS.wallpaperCss(s, 'lock');
    homescreen.classList.toggle('wp-blur', !!s.wallpaper.blurHome);
    // Тема → CSS-переменные на корпусе (их видят капсулы, остров, громкость, часы)
    PS.applyThemeVars(phone, s);
    // Размер иконок
    homescreen.classList.toggle('icons-large', s.iconSize === 'large');
    // Оформление
    const winter = s.decor.mode === 'winter';
    phone.classList.toggle('decor-garland-on', winter && s.decor.garland);
    phone.classList.toggle('decor-snowcaps', winter && s.decor.snowCaps);
  }
  applySettings(settings);

  PS.onChange((s) => {
    settings = s;
    if (!editing) applySettings(s);
    renderVolume(false);
  });

  // ════════════════════════════════════════════════════════════════
  // Динамический остров — window.Island
  // ════════════════════════════════════════════════════════════════
  const Island = (function () {
    const elTitle = island.querySelector('.island-title');
    const elSub = island.querySelector('.island-sub');
    const elIcon = island.querySelector('.island-icon');
    const elLeft = island.querySelector('.island-slot-left');
    const elRight = island.querySelector('.island-slot-right');
    let hidden = false;      // остров спрятан (открыто приложение)
    let busy = false;        // сейчас показывается уведомление
    const queue = [];
    let activity = null;

    function setHidden(h) {
      if (h === hidden) return;
      hidden = h;
      if (busy) return; // после уведомления состояние применится само
      island.classList.remove('is-hidden', 'is-showing');
      void island.offsetWidth;
      island.classList.add(h ? 'is-hidden' : 'is-showing');
    }

    function next() {
      if (busy || !queue.length) return;
      busy = true;
      const n = queue.shift();
      elTitle.textContent = n.title || '';
      elSub.textContent = n.text || '';
      elIcon.innerHTML = n.iconHtml || (n.icon ? esc(n.icon) : '');
      elIcon.style.background = n.color || '';
      // Если остров спрятан — сначала «выныриваем», потом раскрываемся
      const wasHidden = island.classList.contains('is-hidden');
      island.classList.remove('is-hidden', 'is-showing');
      if (wasHidden) { void island.offsetWidth; island.classList.add('is-showing'); }
      setTimeout(() => island.classList.add('is-expanded'), wasHidden ? 260 : 0);
      if (n.haptic !== false) haptic('light');
      setTimeout(() => {
        island.classList.remove('is-expanded');
        setTimeout(() => {
          busy = false;
          if (hidden) { island.classList.remove('is-showing'); void island.offsetWidth; island.classList.add('is-hidden'); }
          next();
        }, 520);
      }, Math.max(1200, n.duration || 3200));
    }

    return {
      /** Показать уведомление: { title, text, icon (эмодзи/текст), iconHtml, color, duration } */
      notify(n) { queue.push(n || {}); next(); },
      /** «Живая активность» в свёрнутом острове: { left, right } — короткий текст по бокам. */
      setActivity(a) {
        activity = a || null;
        elLeft.textContent = activity ? (activity.left || '') : '';
        elRight.textContent = activity ? (activity.right || '') : '';
        island.classList.toggle('is-compact', !!activity);
      },
      clearActivity() { this.setActivity(null); },
      hide() { setHidden(true); },
      show() { setHidden(false); },
      get hidden() { return hidden; },
      get activity() { return activity; },
    };
  })();
  window.Island = Island;

  // Уведомления из приложений (iframe): postMessage({type:'island-notify', title, text, icon})
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data) return;
    if (e.data.type === 'island-notify') {
      Island.notify({ title: e.data.title, text: e.data.text, icon: e.data.icon, color: e.data.color, duration: e.data.duration });
    } else if (e.data.type === 'island-activity') {
      Island.setActivity(e.data.activity || null);
    }
  });

  // Остров прячется, когда открыто приложение (и экран разблокирован)
  function syncIslandVisibility() {
    const appOpen = !!document.querySelector('.app-container.open');
    const locked = window.PhoneLock ? window.PhoneLock.isLocked() : true;
    if (appOpen && !locked) Island.hide(); else Island.show();
  }
  new MutationObserver(syncIslandVisibility).observe(phone, { subtree: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('phone-lock-change', syncIslandVisibility);

  // ════════════════════════════════════════════════════════════════
  // Боковые кнопки
  // ════════════════════════════════════════════════════════════════
  const screenOff = $('screenOff');
  let screenIsOff = false;

  function pressAnim(el) {
    el.classList.add('pressed');
    setTimeout(() => el.classList.remove('pressed'), 140);
  }
  function bindButton(el, handler) {
    let repeatTimer = null, delayTimer = null;
    const stop = () => { clearTimeout(delayTimer); clearInterval(repeatTimer); };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pressAnim(el);
      handler();
      // Удержание громкости — повтор, как на iPhone
      if (el !== $('hwPower') && el !== $('hwAction')) {
        delayTimer = setTimeout(() => { repeatTimer = setInterval(handler, 110); }, 420);
      }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => el.addEventListener(t, stop));
  }

  function powerPress() {
    haptic('medium');
    if (editing) exitEditMode(false);
    if (screenIsOff) {
      screenIsOff = false;
      screenOff.classList.remove('on');
      return;
    }
    screenIsOff = true;
    screenOff.classList.add('on');
    hideVolume(true);
    if (window.PhoneLock) setTimeout(() => window.PhoneLock.lock(), 200);
  }
  // Тап по чёрному экрану тоже будит телефон (как «поднять для активации»)
  screenOff.addEventListener('click', () => { if (screenIsOff) powerPress(); });

  // ── Громкость ──
  const volumeHud = $('volumeHud');
  const volumeFill = $('volumeFill');
  const volumeIco = $('volumeIco');
  let volHideTimer = null;
  function speakerSvg(level) {
    const body = '<path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/>';
    if (level === 0) return body + '<path d="M16 9.5l5 5M21 9.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
    let waves = '<path d="M15.5 9.2a4 4 0 0 1 0 5.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/>';
    if (level > 8) waves += '<path d="M18.3 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/>';
    return body + waves;
  }
  function renderVolume(show) {
    const v = settings.volume;
    volumeFill.style.height = (v / 16 * 100) + '%';
    volumeIco.innerHTML = speakerSvg(v);
    if (show) {
      volumeHud.classList.add('show');
      volumeHud.classList.remove('bump'); void volumeHud.offsetWidth; volumeHud.classList.add('bump');
      clearTimeout(volHideTimer);
      volHideTimer = setTimeout(() => hideVolume(), 1600);
    }
  }
  function hideVolume() { volumeHud.classList.remove('show'); }
  function changeVolume(delta) {
    if (screenIsOff) return;
    const v = Math.max(0, Math.min(16, settings.volume + delta));
    if (v !== settings.volume) haptic('select');
    settings = PS.commit(Object.assign(PS.clone(settings), { volume: v }));
    renderVolume(true);
    // Для будущих приложений со звуком
    document.querySelectorAll('iframe').forEach((f) => {
      try { f.contentWindow && f.contentWindow.postMessage({ type: 'phone-volume', volume: v / 16 }, window.location.origin); } catch (e) { /* noop */ }
    });
  }
  renderVolume(false);

  bindButton($('hwPower'), powerPress);
  bindButton($('hwVolUp'), () => changeVolume(+1));
  bindButton($('hwVolDown'), () => changeVolume(-1));
  bindButton($('hwAction'), () => { haptic('heavy'); runAction(); });

  // ── Кнопка «Действие»: что делает — выбирается в «Настройки → Кнопка «Действие»» ──
  const SYS_ICO = {
    bell: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="currentColor"/><path d="M9.5 19a2.5 2.5 0 0 0 5 0" fill="currentColor"/></svg>',
    bellOff: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="currentColor"/><path d="M9.5 19a2.5 2.5 0 0 0 5 0" fill="currentColor"/><path d="M4 3.5l16 17" stroke="#FF453A" stroke-width="2.2" stroke-linecap="round"/></svg>',
    moon: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor"/></svg>',
    gear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" stroke="currentColor" stroke-width="2"/><path d="M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-1.7 1l-.3 2h-4l-.3-2a7 7 0 0 1-1.7-1l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-3L3 9.3l2-3.4 1.9.7a7 7 0 0 1 1.7-1l.3-2h4l.3 2a7 7 0 0 1 1.7 1l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  };
  function toggleCc(key) {
    const next = PS.clone(settings);
    next.cc[key] = !next.cc[key];
    settings = PS.commit(next);
    return settings.cc[key];
  }
  function runAction() {
    const a = settings.actionButton;
    if (a === 'none') {
      Island.notify({ title: 'Кнопка «Действие»', text: 'Выберите действие в Настройках', iconHtml: SYS_ICO.gear, color: '#8E8E93' });
    } else if (a === 'silent') {
      const on = toggleCc('silent');
      Island.notify({ title: on ? 'Бесшумный режим' : 'Звонок', text: on ? 'Включён' : 'Бесшумный режим выключен', iconHtml: on ? SYS_ICO.bellOff : SYS_ICO.bell, color: on ? '#FF3B30' : '#636366', duration: 1800, haptic: false });
    } else if (a === 'focus') {
      const on = toggleCc('focus');
      Island.notify({ title: 'Фокусирование', text: on ? 'Не беспокоить — вкл.' : 'Выключено', iconHtml: SYS_ICO.moon, color: on ? '#5E5CE6' : '#636366', duration: 1800, haptic: false });
    } else if (a === 'flashlight') {
      if (window.PhoneControl) window.PhoneControl.toggleFlashlight();
    } else if (a === 'controls') {
      if (window.PhoneControl) window.PhoneControl.openControlCenter();
    } else {
      openAppFromSystem(a);
    }
  }
  /** Открыть приложение «системно»: разбудить экран, разблокировать, закрыть другое. */
  function openAppFromSystem(app) {
    if (screenIsOff) { screenIsOff = false; screenOff.classList.remove('on'); }
    if (window.PhoneControl) window.PhoneControl.closeShades();
    const go = () => {
      document.querySelectorAll('.app-container.open').forEach((el) => el.classList.remove('open'));
      setTimeout(() => { if (typeof window.openApp === 'function') window.openApp(app); }, 30);
    };
    if (window.PhoneLock && window.PhoneLock.isLocked()) { window.PhoneLock.unlock(); setTimeout(go, 380); } else go();
  }

  // ════════════════════════════════════════════════════════════════
  // Режим настройки главного экрана
  // ════════════════════════════════════════════════════════════════
  const czLayer = $('czLayer');
  const czBrush = $('czBrush');
  const czPanel = $('czPanel');
  const czDone = $('czDone');
  let editing = false;
  let draft = null;
  let panelView = null; // null (закрыта) | 'menu' | 'customize' | 'wallpaper'
  let wpTab = 'pair';

  function previewDraft() { applySettings(draft); }

  function enterEditMode() {
    if (editing) return;
    editing = true;
    draft = PS.clone(settings);
    wpTab = draft.wallpaper.type;
    haptic('medium');
    homescreen.classList.add('editing');
    phone.classList.add('editing-home');
    czLayer.classList.add('active');
    // Отменяем перетаскивание иконки, если палец был на ней
    document.querySelectorAll('.app-slot').forEach((sl) => { if (typeof sl._forceEndDrag === 'function') sl._forceEndDrag(); });
  }
  function exitEditMode(save) {
    if (!editing) return;
    closePanel();
    editing = false;
    homescreen.classList.remove('editing');
    phone.classList.remove('editing-home');
    czLayer.classList.remove('active');
    if (save) {
      const changed = JSON.stringify(draft) !== JSON.stringify(settings);
      settings = PS.commit(draft);
      applySettings(settings);
      if (changed) {
        haptic('success');
        setTimeout(() => Island.notify({ title: 'Главный экран обновлён', text: 'Изменения сохранены', iconHtml: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>', duration: 2200 }), 250);
      }
    } else {
      applySettings(settings); // откат предпросмотра
    }
    draft = null;
  }

  // ── Долгое нажатие по пустому месту ──
  (function () {
    let timer = null, sx = 0, sy = 0, active = false;
    function cancel() { clearTimeout(timer); timer = null; active = false; }
    homescreen.addEventListener('pointerdown', (e) => {
      if (editing) return;
      if (e.target.closest('.app-slot')) return;
      if (document.querySelector('.app-container.open')) return;
      if (window.PhoneLock && window.PhoneLock.isLocked()) return;
      const onb = $('onbOverlay');
      if (onb && onb.classList.contains('open')) return;
      active = true; sx = e.clientX; sy = e.clientY;
      timer = setTimeout(() => { if (active) enterEditMode(); cancel(); }, 550);
    });
    homescreen.addEventListener('pointermove', (e) => {
      if (!active) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => homescreen.addEventListener(t, cancel));
    homescreen.addEventListener('contextmenu', (e) => e.preventDefault());
  })();

  // В режиме настройки иконки не открывают приложения
  homescreen.addEventListener('click', (e) => {
    if (!editing) return;
    if (e.target.closest('.app-icon')) { e.stopPropagation(); e.preventDefault(); }
  }, true);

  // Тап по пустому месту: сворачивает меню кисти (режим настройки остаётся)
  homescreen.addEventListener('click', (e) => {
    if (!editing || !panelView) return;
    if (!e.target.closest('.app-slot')) closePanel();
  });

  czDone.addEventListener('click', (e) => { e.stopPropagation(); haptic('light'); exitEditMode(true); });
  czBrush.addEventListener('click', (e) => {
    if (panelView) return; // клики внутри открытой панели обрабатываются ниже
    e.stopPropagation();
    haptic('light');
    openPanel('menu');
  });

  function openPanel(view) {
    panelView = view;
    renderPanel();
    czBrush.classList.add('open');
    fitPanelHeight();
  }
  function closePanel() {
    if (!panelView) return;
    panelView = null;
    czBrush.classList.remove('open');
    czBrush.style.height = '';
  }
  function fitPanelHeight() {
    // Высота «капсулы» анимируется к высоте содержимого
    requestAnimationFrame(() => { czBrush.style.height = czPanel.scrollHeight + 'px'; });
  }
  function goTo(view) {
    panelView = view;
    czPanel.style.opacity = '0';
    setTimeout(() => {
      renderPanel();
      bindStrip();
      czPanel.style.opacity = '';
      fitPanelHeight();
    }, 120);
  }

  const ICO = {
    chev: '<svg width="8" height="13" viewBox="0 0 8 13" fill="none"><path d="M1.5 1.5l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg width="9" height="15" viewBox="0 0 9 15" fill="none"><path d="M7.5 1.5l-6 6 6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    grid: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/></svg>',
    plus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    flake: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="margin-right:3px;vertical-align:-1px"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/></svg>',
    photo: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="9.5" r="1.8" fill="currentColor"/><path d="M4 17l5-5 4 4 3-3 4 4" stroke="currentColor" stroke-width="2" stroke-linejoin="round" fill="none"/></svg>',
  };

  function head(title, back) {
    return `<div class="cz-head">
      ${back ? `<div class="cz-back" data-act="back">${ICO.back}</div>` : ''}
      <div class="cz-title">${esc(title)}</div>
      <div class="cz-close" data-act="close">${ICO.close}</div>
    </div>`;
  }

  function renderPanel() {
    if (panelView === 'menu') {
      const wpName = wallpaperName(draft.wallpaper);
      czPanel.innerHTML = head('Главный экран', false) + `<div class="cz-menu">
        <div class="cz-item" data-act="customize">
          <div class="cz-item-ico">${ICO.grid}</div>
          <div class="cz-item-txt"><div class="cz-item-title">Настроить</div><div class="cz-item-sub">Размер иконок: ${draft.iconSize === 'large' ? 'большие' : 'маленькие'}</div></div>
          <span class="cz-chev">${ICO.chev}</span>
        </div>
        <div class="cz-item" data-act="wallpaper">
          <div class="cz-item-ico">${ICO.photo}</div>
          <div class="cz-item-txt"><div class="cz-item-title">Изменить обои</div><div class="cz-item-sub">${esc(wpName)}${draft.wallpaper.blurHome ? ' · размытие' : ''}</div></div>
          <span class="cz-chev">${ICO.chev}</span>
        </div>
      </div>`;
    } else if (panelView === 'customize') {
      czPanel.innerHTML = head('Настроить', true) + `<div class="cz-sizes">
        <div class="cz-size ${draft.iconSize === 'small' ? 'sel' : ''}" data-act="size" data-v="small">
          <div class="cz-size-demo small">${'<i></i>'.repeat(9)}</div>
          <div class="cz-size-label">Маленькие</div>
        </div>
        <div class="cz-size ${draft.iconSize === 'large' ? 'sel' : ''}" data-act="size" data-v="large">
          <div class="cz-size-demo large">${'<i></i>'.repeat(4)}</div>
          <div class="cz-size-label">Большие</div>
        </div>
      </div>`;
    } else if (panelView === 'wallpaper') {
      const w = draft.wallpaper;
      let body = '';
      if (wpTab === 'pair') {
        const custom = PS.listCustom().map((c) => `
          <div class="cz-pair ${w.type === 'custom' && w.id === c.id ? 'sel' : ''}" data-act="custom" data-v="${c.id}">
            <div class="cz-pair-imgs"><span style="background:url('${c.data}') center/cover"></span><span style="background:url('${c.data}') center/cover"></span></div>
            <div class="cz-del" data-act="delcustom" data-v="${c.id}">${ICO.close}</div>
            <div class="cz-pair-name">Моё фото</div>
          </div>`).join('');
        body = `<div class="cz-strip-wrap">
          <div class="cz-arrow l" data-act="scroll" data-v="-1">${ICO.back}</div>
          <div class="cz-strip">
            <div class="cz-add" data-act="addphoto"><div class="cz-add-box">${ICO.plus}</div><div class="cz-pair-name">Своё фото</div></div>
            ${custom}
            ${PS.PAIRS.map((p) => `
            <div class="cz-pair ${w.type === 'pair' && w.id === p.id ? 'sel' : ''}" data-act="pair" data-v="${p.id}">
              <div class="cz-pair-imgs"><span style="background:${esc(PS.pairPreviewCss(p.id, 'lock'))}"></span><span style="background:${esc(PS.pairPreviewCss(p.id, 'home'))}"></span></div>
              <div class="cz-pair-name">${p.winter ? ICO.flake : ''}${esc(p.name)}</div>
            </div>`).join('')}
          </div>
          <div class="cz-arrow r" data-act="scroll" data-v="1">${ICO.chev}</div>
        </div>
        <input type="file" accept="image/*" id="czFile" hidden>`;
      } else if (wpTab === 'color') {
        body = `<div class="cz-swatches">${PS.COLORS.map((c) => `<div class="cz-sw ${w.type === 'color' && w.id === c ? 'sel' : ''}" data-act="color" data-v="${c}" style="background:${c}"></div>`).join('')}</div>`;
      } else {
        body = `<div class="cz-swatches">${PS.GRADIENTS.map((g) => `<div class="cz-sw grad ${w.type === 'gradient' && w.id === g.id ? 'sel' : ''}" data-act="gradient" data-v="${g.id}" title="${esc(g.name)}" style="background:${g.css}"></div>`).join('')}</div>`;
      }
      czPanel.innerHTML = head('Обои', true) + `
        <div class="cz-tabs">
          <div class="cz-tab ${wpTab === 'pair' ? 'sel' : ''}" data-act="tab" data-v="pair">Пара</div>
          <div class="cz-tab ${wpTab === 'color' ? 'sel' : ''}" data-act="tab" data-v="color">Цвет</div>
          <div class="cz-tab ${wpTab === 'gradient' ? 'sel' : ''}" data-act="tab" data-v="gradient">Градиент</div>
        </div>
        ${body}
        <div class="cz-toggle-row"><div>Размытие<small>Размыть обои главного экрана</small></div><div class="ios-switch ${w.blurHome ? 'on' : ''}" data-act="blur"></div></div>`;
    }
  }

  function wallpaperName(w) {
    if (w.type === 'pair') { const p = PS.PAIRS.find((x) => x.id === w.id); return 'Пара «' + (p ? p.name : '') + '»'; }
    if (w.type === 'gradient') { const g = PS.GRADIENTS.find((x) => x.id === w.id); return 'Градиент «' + (g ? g.name : '') + '»'; }
    if (w.type === 'custom') return 'Своё фото';
    return 'Цвет';
  }

  czPanel.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    e.stopPropagation();
    if (!t) return;
    const act = t.getAttribute('data-act'), v = t.getAttribute('data-v');
    haptic('select');
    if (act === 'close') return closePanel();
    if (act === 'back') return goTo('menu');
    if (act === 'customize' || act === 'wallpaper') return goTo(act);
    if (act === 'scroll') {
      const st = czPanel.querySelector('.cz-strip');
      if (st) st.scrollBy({ left: Number(v) * 220, behavior: 'smooth' });
      return;
    }
    if (act === 'addphoto') { const f = $('czFile'); if (f) f.click(); return; }
    if (act === 'delcustom') {
      PS.removeCustom(v);
      if (draft.wallpaper.type === 'custom' && draft.wallpaper.id === v) draft.wallpaper = PS.clone(PS.DEFAULTS.wallpaper);
      if (settings.wallpaper.type === 'custom' && settings.wallpaper.id === v) settings = PS.commit(Object.assign(PS.clone(settings), { wallpaper: PS.clone(PS.DEFAULTS.wallpaper) }));
      previewDraft(); renderPanel(); bindStrip(); fitPanelHeight();
      return;
    }
    if (stripDragged) return; // это был свайп ленты, а не выбор
    if (act === 'size') { draft.iconSize = v; }
    else if (act === 'tab') { wpTab = v; renderPanel(); bindStrip(); fitPanelHeight(); return; }
    else if (act === 'pair' || act === 'color' || act === 'gradient' || act === 'custom') {
      draft.wallpaper = { type: act, id: v, blurHome: draft.wallpaper.blurHome };
    } else if (act === 'blur') { draft.wallpaper.blurHome = !draft.wallpaper.blurHome; }
    // Сохраняем прокрутку ленты пар при перерисовке
    const strip = czPanel.querySelector('.cz-strip');
    const scroll = strip ? strip.scrollLeft : 0;
    previewDraft();
    renderPanel();
    bindStrip();
    const strip2 = czPanel.querySelector('.cz-strip');
    if (strip2) strip2.scrollLeft = scroll;
  });

  // Своё фото с устройства
  czPanel.addEventListener('change', (e) => {
    if (e.target.id !== 'czFile' || !e.target.files || !e.target.files[0]) return;
    PS.addCustomFromFile(e.target.files[0]).then((item) => {
      draft.wallpaper = { type: 'custom', id: item.id, blurHome: draft.wallpaper.blurHome };
      previewDraft(); renderPanel(); bindStrip(); fitPanelHeight();
    }).catch((err) => {
      Island.notify({ title: 'Не удалось добавить фото', text: err && err.message === 'storage_full' ? 'Мало места: удалите старые свои обои' : 'Выберите изображение', iconHtml: ICO.photo, color: '#FF3B30' });
    });
  });

  // Лента обоев листается: пальцем — нативно, мышью — перетаскиванием, колесом — вбок
  let stripDragged = false;
  function bindStrip() {
    const st = czPanel.querySelector('.cz-strip');
    if (!st || st._bound) return;
    st._bound = true;
    let down = false, sx = 0, sl = 0;
    st.addEventListener('pointerdown', (e) => {
      stripDragged = false;
      if (e.pointerType !== 'mouse') return;
      down = true; sx = e.clientX; sl = st.scrollLeft;
    });
    window.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - sx;
      if (Math.abs(dx) > 5) { stripDragged = true; st.classList.add('grabbing'); }
      st.scrollLeft = sl - dx;
    });
    window.addEventListener('pointerup', () => {
      if (!down) return;
      down = false; st.classList.remove('grabbing');
      setTimeout(() => { stripDragged = false; }, 0);
    });
    st.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { st.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
  }

  // Не даём долгому нажатию/перетаскиванию «пролезть» сквозь панель
  czLayer.addEventListener('pointerdown', (e) => { if (e.target.closest('.cz-capsule')) e.stopPropagation(); });

  // При блокировке во время настройки — выходим без сохранения
  window.addEventListener('phone-lock-change', (e) => {
    if (e.detail && e.detail.locked && editing) exitEditMode(false);
    syncIslandVisibility();
  });

  window.PhoneUI = {
    enterEditMode, exitEditMode, applySettings, haptic, esc, openAppFromSystem, runAction,
    get settings() { return settings; },
    get editing() { return editing; },
    get screenIsOff() { return screenIsOff; },
    wake() { if (screenIsOff) { screenIsOff = false; screenOff.classList.remove('on'); } },
  };
})();
