/**
 * phone-statusbar.js — единая строка состояния (часы + индикаторы) поверх приложений.
 *
 * Раньше каждое приложение (Telegram, Instagram, Кошелёк…) рисовало СВОИ часы
 * и иконки — время и значки прыгали при входе в приложение. Теперь:
 *  - у телефона одна строка состояния (#appStatusBar) поверх открытого приложения;
 *  - внутри приложений их собственные .status-bar / .statusbar скрываются
 *    (visibility:hidden — место под строку остаётся, вёрстка не сдвигается);
 *  - цвет текста (белый/чёрный) подбирается по фону верха приложения.
 */
(function () {
  'use strict';
  const phone = document.getElementById('phone');
  if (!phone) return;

  const bar = document.createElement('div');
  bar.id = 'appStatusBar';
  bar.className = 'dynamic-status app-status';
  bar.innerHTML = '<span id="clockApp"></span><span></span><span class="icons" data-status-icons></span>';
  phone.appendChild(bar);

  const css = document.createElement('style');
  css.textContent = `
    #appStatusBar{z-index:199;opacity:0;transition:opacity .2s ease,color .25s ease}
    #appStatusBar.show{opacity:1}
    #appStatusBar.dark{color:#000}
    #appStatusBar.dark .icons .status-vpn{border-color:#000;color:#000}
  `;
  document.head.appendChild(css);

  // Копия иконок с домашнего экрана (phone-control.js обновляет все [data-status-icons])
  const home = document.querySelector('#homescreen [data-status-icons]');
  if (home) bar.querySelector('.icons').innerHTML = home.innerHTML;

  function syncClock() {
    const src = document.getElementById('clockHome');
    const el = document.getElementById('clockApp');
    if (src && el && el.textContent !== src.textContent) el.textContent = src.textContent;
  }

  const HIDE_CSS = '.status-bar,.statusbar{visibility:hidden!important}';
  // Приложения без своей строки состояния начинались прямо под островом — теперь
  // сверху общая строка, поэтому даём им отступ (как safe-area на iPhone).
  const SAFE_TOP = 46;
  // flow-вёрстка — отступ у body; абсолютная шапка (top:0) — сдвигаем сам body
  const PAD = `body{padding-top:${SAFE_TOP}px!important;box-sizing:border-box}`;
  const SHIFT = `body{position:relative!important;top:${SAFE_TOP}px!important;height:calc(100% - ${SAFE_TOP}px)!important}`;
  const SAFE_CSS = {
    gov: PAD, admin: `body{padding-top:${SAFE_TOP - 8}px!important;box-sizing:border-box}.side-menu{padding-top:${SAFE_TOP + 6}px!important}`, trading: PAD,
    darknet: SHIFT, vpn: SHIFT, forbes: SHIFT, map: SHIFT, business: SHIFT,
  };
  function appOf(frame) {
    const c = frame.closest('.app-container');
    return c ? (c.id || '').replace(/Container$/, '').replace(/^usaGov$/, 'gov') : '';
  }
  function hideInnerBars(frame) {
    try {
      const doc = frame.contentDocument;
      if (!doc || !doc.head || doc.getElementById('phoneHideStatus')) return;
      if (!doc.querySelector('.status-bar,.statusbar') && !doc.body) return;
      const st = doc.createElement('style');
      st.id = 'phoneHideStatus';
      const hasOwnBar = !!doc.querySelector('.status-bar,.statusbar');
      st.textContent = HIDE_CSS + (hasOwnBar ? '' : (SAFE_CSS[appOf(frame)] || ''));
      doc.head.appendChild(st);
    } catch (e) { /* другой origin — пропускаем */ }
  }

  function luminance(rgb) {
    const m = String(rgb).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x));
    if (p.length === 4 && p[3] === 0) return null; // прозрачный
    return (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255;
  }
  /** Цвет фона в верхней полосе приложения (под строкой состояния). */
  function topBackground(frame) {
    try {
      const doc = frame.contentDocument;
      const win = frame.contentWindow;
      if (!doc || !win) return null;
      const w = doc.documentElement.clientWidth || 390;
      let el = doc.elementFromPoint(Math.round(w * 0.22), 22);
      for (let i = 0; el && i < 12; i++) {
        const l = luminance(win.getComputedStyle(el).backgroundColor);
        if (l !== null) return l;
        el = el.parentElement;
      }
      const lb = luminance(win.getComputedStyle(doc.body).backgroundColor);
      if (lb !== null) return lb;
      return luminance(win.getComputedStyle(doc.documentElement).backgroundColor);
    } catch (e) { return null; }
  }

  function openContainer() {
    return document.querySelector('.app-container.open');
  }

  function sync() {
    syncClock();
    const c = openContainer();
    const locked = window.PhoneLock ? window.PhoneLock.isLocked() : false;
    const show = !!c && !locked;
    bar.classList.toggle('show', show);
    if (!show) return;
    const frame = c.querySelector('iframe');
    if (frame) {
      hideInnerBars(frame);
      const l = topBackground(frame);
      bar.classList.toggle('dark', l !== null && l > 0.6);
    }
  }

  // Новые iframe грузятся лениво (data-src) — прячем их строки состояния сразу при загрузке
  document.querySelectorAll('.app-container iframe').forEach((f) => {
    f.addEventListener('load', () => { hideInnerBars(f); sync(); });
    hideInnerBars(f);
  });
  new MutationObserver(sync).observe(phone, { subtree: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('phone-lock-change', sync);
  // Экраны внутри приложений меняют фон (тёмная тема, просмотр фото) — сверяемся раз в секунду
  setInterval(() => { if (openContainer()) sync(); else syncClock(); }, 1000);
  sync();

  window.PhoneStatusBar = { sync };
})();
