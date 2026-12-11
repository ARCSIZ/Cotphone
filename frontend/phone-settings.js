/**
 * phone-settings.js — общая модель настроек телефона.
 *
 * Подключается и на главном экране (index.html), и в приложении «Настройки»
 * (settings-app.html). Хранит всё в localStorage устройства (ключ STORE_KEY),
 * знает пресеты тем, обои (пары «блокировка + главный экран», цвета,
 * градиенты) и умеет превращать настройки в CSS.
 *
 * Глобальный объект: window.PhoneSettings
 */
(function () {
  'use strict';

  const STORE_KEY = 'phone_settings_v1';
  // У каждого персонажа свой «телефон»: обои, тема, порядок иконок и т.д.
  // хранятся под ключом phone_settings_v1:c<id анкеты>. Активный персонаж
  // запоминается в ACTIVE_KEY (его выставляет phone-characters.js после входа).
  // Новый персонаж начинает с общих настроек устройства (старый ключ STORE_KEY).
  const ACTIVE_KEY = 'phone_active_character_v1';
  function activeCharacterId() { try { return localStorage.getItem(ACTIVE_KEY) || null; } catch (e) { return null; } }
  function storeKey() { const c = activeCharacterId(); return c ? STORE_KEY + ':c' + c : STORE_KEY; }
  function setActiveCharacterId(id) {
    const v = id == null ? null : String(id);
    if (v === activeCharacterId()) return false;
    try { if (v) localStorage.setItem(ACTIVE_KEY, v); else localStorage.removeItem(ACTIVE_KEY); } catch (e) { /* noop */ }
    return true;
  }
  const CUSTOM_KEY = 'phone_wallpapers_custom_v1'; // свои обои с устройства (сжатые JPEG data URL)
  const MAX_CUSTOM = 6;
  const API_BASE = 'https://cotphone.fly.dev';

  // ── SVG-хелперы ────────────────────────────────────────────────
  function svgUri(svg) {
    return 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
  }
  const W = 780, H = 1688; // 2x от экрана 390x844

  // Детерминированный «рандом», чтобы звёзды/снег не прыгали при каждой отрисовке.
  function rng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  function stars(seed, n, maxY, opacity) {
    const r = rng(seed);
    let out = '';
    for (let i = 0; i < n; i++) {
      const x = (r() * W).toFixed(0), y = (r() * maxY).toFixed(0);
      const rad = (0.8 + r() * 1.8).toFixed(1);
      out += `<circle cx="${x}" cy="${y}" r="${rad}" fill="#fff" opacity="${(opacity * (0.35 + r() * 0.65)).toFixed(2)}"/>`;
    }
    return out;
  }
  const GRAIN = `<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.02 0"/></filter>`;
  function wrap(defs, body, homeDim) {
    // homeDim — затемнение для варианта «главный экран», чтобы иконки читались.
    const dim = homeDim ? `<rect width="${W}" height="${H}" fill="#000" opacity="${homeDim}"/>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs>${defs}${GRAIN}</defs>${body}${dim}<rect width="${W}" height="${H}" filter="url(#grain)" opacity="0.5"/></svg>`;
  }

  // ── Обои-«пары» (как в iOS: экран блокировки + главный экран) ────
  const ART = {
    aurora(home) {
      return wrap(
        `<radialGradient id="g1" cx="30%" cy="15%" r="75%"><stop offset="0%" stop-color="#8A5CF6"/><stop offset="45%" stop-color="#5B6EF5"/><stop offset="100%" stop-color="#1B1F3B"/></radialGradient>
         <radialGradient id="g2" cx="75%" cy="80%" r="70%"><stop offset="0%" stop-color="#FF7A6B" stop-opacity="0.85"/><stop offset="55%" stop-color="#FF9E4A" stop-opacity="0.35"/><stop offset="100%" stop-color="#FF9E4A" stop-opacity="0"/></radialGradient>
         <radialGradient id="g3" cx="20%" cy="85%" r="55%"><stop offset="0%" stop-color="#2FD5C8" stop-opacity="0.6"/><stop offset="100%" stop-color="#2FD5C8" stop-opacity="0"/></radialGradient>
         <linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0B0C1F"/><stop offset="100%" stop-color="#05060F"/></linearGradient>
         <filter id="b1" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="60"/></filter><filter id="b2" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="90"/></filter>`,
        `<rect width="${W}" height="${H}" fill="url(#base)"/><rect width="${W}" height="${H}" fill="url(#g1)"/>
         <ellipse cx="600" cy="1300" rx="420" ry="480" fill="url(#g2)" filter="url(#b1)"/>
         <ellipse cx="140" cy="1450" rx="380" ry="360" fill="url(#g3)" filter="url(#b2)"/>
         <ellipse cx="380" cy="500" rx="500" ry="360" fill="#A78BFA" opacity="0.25" filter="url(#b2)"/>`,
        home ? 0 : 0
      );
    },
    sunset(home) {
      return wrap(
        `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1B1035"/><stop offset="45%" stop-color="#7A2E6B"/><stop offset="75%" stop-color="#F0695A"/><stop offset="100%" stop-color="#FFB25B"/></linearGradient>
         <radialGradient id="sun" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FFE3A3"/><stop offset="60%" stop-color="#FFB25B" stop-opacity="0.6"/><stop offset="100%" stop-color="#FFB25B" stop-opacity="0"/></radialGradient>
         <filter id="b1" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="50"/></filter>`,
        `<rect width="${W}" height="${H}" fill="url(#sky)"/>
         <circle cx="390" cy="1180" r="360" fill="url(#sun)"/>
         <ellipse cx="160" cy="420" rx="320" ry="160" fill="#C2408A" opacity="0.35" filter="url(#b1)"/>
         <path d="M0 1330 Q200 1250 390 1300 T780 1270 V${H} H0Z" fill="#3A1840" opacity="0.92"/>
         <path d="M0 1430 Q260 1360 520 1420 T780 1400 V${H} H0Z" fill="#22102B"/>`,
        home ? 0.12 : 0
      );
    },
    ocean(home) {
      return wrap(
        `<linearGradient id="base" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#031B2E"/><stop offset="100%" stop-color="#021019"/></linearGradient>
         <filter id="b1" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="70"/></filter>`,
        `<rect width="${W}" height="${H}" fill="url(#base)"/>
         <ellipse cx="200" cy="300" rx="420" ry="320" fill="#0EA5E9" opacity="0.55" filter="url(#b1)"/>
         <ellipse cx="640" cy="900" rx="380" ry="420" fill="#2DD4BF" opacity="0.45" filter="url(#b1)"/>
         <ellipse cx="260" cy="1450" rx="460" ry="300" fill="#6366F1" opacity="0.45" filter="url(#b1)"/>`,
        home ? 0.08 : 0
      );
    },
    hills(home) {
      return wrap(
        `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0E2A47"/><stop offset="60%" stop-color="#3D7EA6"/><stop offset="100%" stop-color="#9BD0D8"/></linearGradient>`,
        `<rect width="${W}" height="${H}" fill="url(#sky)"/>
         <circle cx="560" cy="520" r="70" fill="#FFF3D1" opacity="0.9"/>
         <path d="M0 1000 L180 820 L330 960 L520 760 L780 980 V${H} H0Z" fill="#2B5876" opacity="0.85"/>
         <path d="M0 1150 Q200 1020 400 1120 T780 1080 V${H} H0Z" fill="#1E3F5A"/>
         <path d="M0 1320 Q260 1220 520 1300 T780 1270 V${H} H0Z" fill="#132A3E"/>
         <path d="M0 1480 Q300 1400 560 1470 T780 1450 V${H} H0Z" fill="#0B1A28"/>`,
        home ? 0.1 : 0
      );
    },
    cosmos(home) {
      return wrap(
        `<radialGradient id="neb" cx="60%" cy="40%" r="60%"><stop offset="0%" stop-color="#7C3AED" stop-opacity="0.55"/><stop offset="100%" stop-color="#7C3AED" stop-opacity="0"/></radialGradient>
         <radialGradient id="neb2" cx="25%" cy="75%" r="50%"><stop offset="0%" stop-color="#EC4899" stop-opacity="0.4"/><stop offset="100%" stop-color="#EC4899" stop-opacity="0"/></radialGradient>`,
        `<rect width="${W}" height="${H}" fill="#04030A"/>
         <rect width="${W}" height="${H}" fill="url(#neb)"/><rect width="${W}" height="${H}" fill="url(#neb2)"/>
         ${stars(7, 220, H, 1)}
         <circle cx="600" cy="1250" r="120" fill="#1E1B4B"/><circle cx="560" cy="1210" r="120" fill="#04030A" opacity="0.55"/>`,
        home ? 0.1 : 0
      );
    },
    graphite(home) {
      return wrap(
        `<linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2A2A2E"/><stop offset="100%" stop-color="#0D0D0F"/></linearGradient>`,
        `<rect width="${W}" height="${H}" fill="url(#base)"/>
         <circle cx="700" cy="200" r="420" fill="none" stroke="#fff" stroke-opacity="0.06" stroke-width="60"/>
         <circle cx="60" cy="1300" r="380" fill="none" stroke="#fff" stroke-opacity="0.05" stroke-width="90"/>
         <circle cx="420" cy="860" r="180" fill="#fff" opacity="0.03"/>`,
        home ? 0.05 : 0
      );
    },

    // ── Зима / Новый год / Рождество ──
    snowNight(home) {
      const r = rng(42);
      let flakes = '';
      for (let i = 0; i < 140; i++) {
        flakes += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * H * 0.85).toFixed(0)}" r="${(1.5 + r() * 3.5).toFixed(1)}" fill="#fff" opacity="${(0.35 + r() * 0.55).toFixed(2)}"/>`;
      }
      return wrap(
        `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#061026"/><stop offset="70%" stop-color="#18325C"/><stop offset="100%" stop-color="#3B5F8F"/></linearGradient>
         <radialGradient id="moon" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#F8FBFF"/><stop offset="70%" stop-color="#DCE8FF"/><stop offset="100%" stop-color="#DCE8FF" stop-opacity="0"/></radialGradient>`,
        `<rect width="${W}" height="${H}" fill="url(#sky)"/>
         <circle cx="590" cy="380" r="110" fill="url(#moon)" opacity="0.9"/>
         ${flakes}
         <path d="M0 1240 Q220 1140 420 1220 T780 1180 V${H} H0Z" fill="#DCE8F7"/>
         <path d="M0 1380 Q300 1290 560 1370 T780 1350 V${H} H0Z" fill="#F4F8FD"/>
         <path d="M110 1250 l40 -120 l40 120z M95 1290 l55 -150 l55 150z" fill="#0E2238"/>
         <path d="M640 1220 l34 -100 l34 100z M628 1255 l46 -128 l46 128z" fill="#0E2238"/>`,
        home ? 0.12 : 0
      );
    },
    xmasTree(home) {
      const lights = ['#FF4D4D', '#FFD54A', '#4DD0FF', '#7CFF8A', '#FF8AD8'];
      const r = rng(11);
      let bulbs = '';
      for (let i = 0; i < 46; i++) {
        const t = r();
        const y = 520 + t * 820;
        const half = 40 + t * 260;
        const x = 390 + (r() * 2 - 1) * half * 0.85;
        const c = lights[i % lights.length];
        bulbs += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="9" fill="${c}"/><circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="26" fill="${c}" opacity="0.25"/>`;
      }
      return wrap(
        `<radialGradient id="bg" cx="50%" cy="45%" r="70%"><stop offset="0%" stop-color="#16324A"/><stop offset="100%" stop-color="#050B16"/></radialGradient>
         <linearGradient id="tree" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1F7A4A"/><stop offset="100%" stop-color="#0B3D25"/></linearGradient>`,
        `<rect width="${W}" height="${H}" fill="url(#bg)"/>
         ${stars(5, 70, 600, 0.8)}
         <path d="M390 470 L520 760 H470 L600 1040 H540 L680 1360 H100 L240 1040 H180 L310 760 H260Z" fill="url(#tree)"/>
         <rect x="360" y="1360" width="60" height="90" rx="6" fill="#5A3A22"/>
         <path d="M390 400 l18 40 h44 l-36 26 l14 42 l-40 -26 l-40 26 l14 -42 l-36 -26 h44z" fill="#FFD54A"/>
         ${bulbs}
         <path d="M0 1450 Q390 1400 780 1450 V${H} H0Z" fill="#E8F1FB"/>`,
        home ? 0.15 : 0
      );
    },
    bokeh(home) {
      const cols = ['#FF4D4D', '#FFD54A', '#3DDC84', '#FFB13D', '#FF6FAE'];
      const r = rng(77);
      let b = '';
      for (let i = 0; i < 34; i++) {
        b += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * H).toFixed(0)}" r="${(30 + r() * 90).toFixed(0)}" fill="${cols[i % cols.length]}" opacity="${(0.15 + r() * 0.35).toFixed(2)}" filter="url(#b1)"/>`;
      }
      return wrap(
        `<filter id="b1" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="14"/></filter>`,
        `<rect width="${W}" height="${H}" fill="#120608"/>${b}`,
        home ? 0.15 : 0
      );
    },
    frost(home) {
      const r = rng(3);
      let flakes = '';
      function flake(x, y, s, o) {
        let p = '';
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k;
          const x2 = x + Math.cos(a) * s, y2 = y + Math.sin(a) * s;
          p += `M${x} ${y} L${x2.toFixed(1)} ${y2.toFixed(1)} `;
          const bx = x + Math.cos(a) * s * 0.6, by = y + Math.sin(a) * s * 0.6;
          p += `M${bx.toFixed(1)} ${by.toFixed(1)} L${(bx + Math.cos(a + 0.6) * s * 0.3).toFixed(1)} ${(by + Math.sin(a + 0.6) * s * 0.3).toFixed(1)} `;
          p += `M${bx.toFixed(1)} ${by.toFixed(1)} L${(bx + Math.cos(a - 0.6) * s * 0.3).toFixed(1)} ${(by + Math.sin(a - 0.6) * s * 0.3).toFixed(1)} `;
        }
        return `<path d="${p}" stroke="#fff" stroke-width="${(s / 14).toFixed(1)}" stroke-linecap="round" opacity="${o}" fill="none"/>`;
      }
      for (let i = 0; i < 18; i++) flakes += flake(r() * W, r() * H, 24 + r() * 70, (0.12 + r() * 0.3).toFixed(2));
      return wrap(
        `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#9BD3F7"/><stop offset="50%" stop-color="#4C8BD6"/><stop offset="100%" stop-color="#1D3E7A"/></linearGradient>`,
        `<rect width="${W}" height="${H}" fill="url(#bg)"/>${flakes}`,
        home ? 0.12 : 0
      );
    },
  };

  const PAIRS = [
    { id: 'aurora', name: 'Аврора', art: 'aurora' },
    { id: 'sunset', name: 'Закат', art: 'sunset' },
    { id: 'ocean', name: 'Океан', art: 'ocean' },
    { id: 'hills', name: 'Холмы', art: 'hills' },
    { id: 'cosmos', name: 'Космос', art: 'cosmos' },
    { id: 'graphite', name: 'Графит', art: 'graphite' },
    { id: 'snowNight', name: 'Снежная ночь', art: 'snowNight', winter: true },
    { id: 'xmasTree', name: 'Ёлка', art: 'xmasTree', winter: true },
    { id: 'bokeh', name: 'Огни', art: 'bokeh', winter: true },
    { id: 'frost', name: 'Иней', art: 'frost', winter: true },
  ];

  const COLORS = [
    '#0B0C1F', '#1C1C1E', '#3A3A3C', '#0A2540', '#0E3B43', '#123524',
    '#3B0A45', '#4A0E0E', '#5B3A00', '#1E3A8A', '#7C3AED', '#BE185D',
  ];

  const GRADIENTS = [
    { id: 'dusk', name: 'Сумерки', css: 'linear-gradient(160deg,#1B1035 0%,#7A2E6B 55%,#F0695A 100%)' },
    { id: 'lagoon', name: 'Лагуна', css: 'linear-gradient(160deg,#02111F 0%,#0E7490 55%,#2DD4BF 100%)' },
    { id: 'violet', name: 'Фиалка', css: 'linear-gradient(160deg,#0F0C29 0%,#302B63 50%,#8E7CF0 100%)' },
    { id: 'peach', name: 'Персик', css: 'linear-gradient(160deg,#3A1C32 0%,#C8577A 55%,#FFC4A3 100%)' },
    { id: 'forest', name: 'Лес', css: 'linear-gradient(160deg,#04140C 0%,#14532D 55%,#65A30D 100%)' },
    { id: 'steel', name: 'Сталь', css: 'linear-gradient(160deg,#0F1115 0%,#2F3640 55%,#6B7785 100%)' },
    { id: 'ice', name: 'Лёд', css: 'linear-gradient(160deg,#0B1E3F 0%,#3B82C4 55%,#CDE9FF 100%)' },
    { id: 'ember', name: 'Угли', css: 'linear-gradient(160deg,#120404 0%,#7F1D1D 55%,#F97316 100%)' },
  ];

  // ── Темы (пресеты) ─────────────────────────────────────────────
  // ui: 'dark' | 'light' — оформление стеклянных панелей (капсулы, меню,
  // остров-уведомления, громкость, приложение «Настройки»).
  // clock — стиль больших часов экрана блокировки.
  const THEMES = [
    { id: 'classic', name: 'Классика', ui: 'dark', accent: '#0A84FF', clock: { weight: 600, color: '#FFFFFF', glow: false }, wallpaper: 'aurora' },
    { id: 'light', name: 'Светлая', ui: 'light', accent: '#007AFF', clock: { weight: 300, color: '#FFFFFF', glow: false }, wallpaper: 'hills' },
    { id: 'midnight', name: 'Полночь', ui: 'dark', accent: '#5E5CE6', clock: { weight: 200, color: '#E9E8FF', glow: false }, wallpaper: 'cosmos' },
    { id: 'ocean', name: 'Океан', ui: 'dark', accent: '#2FD5C8', clock: { weight: 500, color: '#E6FFFC', glow: false }, wallpaper: 'ocean' },
    { id: 'sunset', name: 'Закат', ui: 'dark', accent: '#FF7A6B', clock: { weight: 700, color: '#FFF4E8', glow: false }, wallpaper: 'sunset' },
    { id: 'neon', name: 'Неон', ui: 'dark', accent: '#BF5AF2', clock: { weight: 800, color: '#F5E8FF', glow: true }, wallpaper: 'cosmos' },
    { id: 'emerald', name: 'Изумруд', ui: 'dark', accent: '#30D158', clock: { weight: 600, color: '#ECFFF1', glow: false }, wallpaper: 'graphite' },
    { id: 'frost', name: 'Морозная', ui: 'light', accent: '#4FA8FF', clock: { weight: 300, color: '#FFFFFF', glow: true }, wallpaper: 'frost', winter: true },
  ];

  const ACCENTS = ['#0A84FF', '#5E5CE6', '#BF5AF2', '#FF375F', '#FF7A6B', '#FF9F0A', '#FFD60A', '#30D158', '#2FD5C8', '#64D2FF', '#8E8E93'];

  // Приложения телефона: id → подпись (для кнопки «Действие», уведомлений и т.п.)
  const APPS = [
    { id: 'wallet', name: 'Wallet' }, { id: 'telegram', name: 'Telegram' }, { id: 'gov', name: 'USA.gov' },
    { id: 'map', name: 'Карты' }, { id: 'instagram', name: 'Instagram' }, { id: 'forbes', name: 'Forbes' },
    { id: 'vpn', name: 'VPN' }, { id: 'business', name: 'Business' }, { id: 'darknet', name: 'Даркнет' },
    { id: 'admin', name: 'Админ' }, { id: 'mail', name: 'Почта' }, { id: 'inventory', name: 'Инвентарь' }, { id: 'settings', name: 'Настройки' },
  ];
  // Кнопка «Действие»: приложение или системное действие
  const ACTIONS = [
    { id: 'silent', name: 'Бесшумный режим' },
    { id: 'flashlight', name: 'Фонарик' },
    { id: 'focus', name: 'Фокусирование' },
    { id: 'controls', name: 'Пункт управления' },
    { id: 'none', name: 'Без действия' },
  ];

  const DEFAULTS = {
    v: 1,
    wallpaper: { type: 'pair', id: 'aurora', blurHome: false },
    layout: [],            // порядок иконок на главном экране (id слотов)
    actionButton: 'silent',
    notifSound: true,      // звук уведомлений на телефоне
    cc: {                  // пункт управления
      airplane: false, wifi: true, cellular: true, bluetooth: true, hotspot: false, airdrop: false,
      rotationLock: false, silent: false, focus: false, lowPower: false, brightness: 1,
    },
    iconSize: 'small',
    theme: 'classic',
    accent: null, // свой акцент поверх темы (null = акцент темы)
    themeWithWallpaper: true,
    decor: { mode: 'none', garland: true, snowCaps: true },
    volume: 10, // 0..16, как ступени громкости на iPhone
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function merge(base, patch) {
    const out = clone(base);
    if (!patch || typeof patch !== 'object') return out;
    for (const k of Object.keys(patch)) {
      if (patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k]) && base[k] && typeof base[k] === 'object') {
        out[k] = merge(base[k], patch[k]);
      } else if (patch[k] !== undefined) {
        out[k] = patch[k];
      }
    }
    return out;
  }

  function sanitize(s) {
    const out = merge(DEFAULTS, s);
    const w = out.wallpaper;
    if (!['pair', 'color', 'gradient', 'custom'].includes(w.type)) out.wallpaper = clone(DEFAULTS.wallpaper);
    if (w.type === 'custom' && !getCustom(w.id)) out.wallpaper = clone(DEFAULTS.wallpaper);
    if (w.type === 'pair' && !PAIRS.some((p) => p.id === w.id)) w.id = DEFAULTS.wallpaper.id;
    if (w.type === 'gradient' && !GRADIENTS.some((g) => g.id === w.id)) w.id = GRADIENTS[0].id;
    if (w.type === 'color' && !/^#[0-9a-fA-F]{6}$/.test(String(w.id))) w.id = COLORS[0];
    w.blurHome = !!w.blurHome;
    if (!['small', 'large'].includes(out.iconSize)) out.iconSize = 'small';
    if (!THEMES.some((t) => t.id === out.theme)) out.theme = DEFAULTS.theme;
    if (out.accent && !/^#[0-9a-fA-F]{6}$/.test(out.accent)) out.accent = null;
    if (!['none', 'winter'].includes(out.decor.mode)) out.decor.mode = 'none';
    out.volume = Math.max(0, Math.min(16, Math.round(Number(out.volume) || 0)));
    if (!Array.isArray(out.layout)) out.layout = [];
    out.layout = out.layout.filter((x) => typeof x === 'string').slice(0, 40);
    const okAction = ACTIONS.some((a) => a.id === out.actionButton) || APPS.some((a) => a.id === out.actionButton);
    if (!okAction) out.actionButton = DEFAULTS.actionButton;
    out.notifSound = out.notifSound !== false;
    out.cc.brightness = Math.max(0.15, Math.min(1, Number(out.cc.brightness) || 1));
    for (const k of Object.keys(DEFAULTS.cc)) if (k !== 'brightness') out.cc[k] = !!out.cc[k];
    return out;
  }

  function load() {
    try {
      const raw = localStorage.getItem(storeKey()) || localStorage.getItem(STORE_KEY);
      if (raw) return sanitize(JSON.parse(raw));
    } catch (e) { /* повреждённые данные — берём умолчания */ }
    return clone(DEFAULTS);
  }
  function save(s) {
    const clean = sanitize(s);
    try { localStorage.setItem(storeKey(), JSON.stringify(clean)); } catch (e) { /* приватный режим */ }
    return clean;
  }

  // ── Свои обои (с устройства) ───────────────────────────────────
  function listCustom() {
    try { const a = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function getCustom(id) { return listCustom().find((c) => c.id === id) || null; }
  function saveCustomList(list) {
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  }
  /** Сжать выбранный файл и сохранить. Возвращает Promise<{id}|null>. */
  function addCustomFromFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('not_image'));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          // Под экран 390x844 с запасом на ретину, но так, чтобы влезло в localStorage
          const maxW = 860, maxH = 1860;
          const k = Math.min(1, maxW / img.width, maxH / img.height);
          const w = Math.round(img.width * k), h = Math.round(img.height * k);
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          let data = c.toDataURL('image/jpeg', 0.82);
          if (data.length > 1600000) data = c.toDataURL('image/jpeg', 0.6);
          URL.revokeObjectURL(url);
          const item = { id: 'c' + Date.now().toString(36), data };
          let list = [item].concat(listCustom()).slice(0, MAX_CUSTOM);
          // Если места мало — выкидываем самые старые, пока не сохранится
          while (!saveCustomList(list) && list.length > 1) list = list.slice(0, -1);
          if (!getCustom(item.id)) return reject(new Error('storage_full'));
          resolve(item);
        } catch (e) { reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad_image')); };
      img.src = url;
    });
  }
  function removeCustom(id) { saveCustomList(listCustom().filter((c) => c.id !== id)); }

  // ── Обои → CSS ────────────────────────────────────────────────
  const artCache = {};
  function artUri(artId, home) {
    const key = artId + (home ? ':h' : ':l');
    if (!artCache[key]) artCache[key] = svgUri(ART[artId](home));
    return artCache[key];
  }
  /** CSS-значение `background` для экрана: which = 'lock' | 'home'. */
  function wallpaperCss(settings, which) {
    const w = (settings || DEFAULTS).wallpaper;
    if (w.type === 'color') return w.id;
    if (w.type === 'custom') {
      const c = getCustom(w.id);
      if (c) return 'url("' + c.data + '") center / cover no-repeat';
    }
    if (w.type === 'gradient') {
      const g = GRADIENTS.find((x) => x.id === w.id) || GRADIENTS[0];
      return g.css;
    }
    const p = PAIRS.find((x) => x.id === w.id) || PAIRS[0];
    return artUri(p.art, which === 'home') + ' center / cover no-repeat';
  }
  function pairPreviewCss(pairId, which) {
    const p = PAIRS.find((x) => x.id === pairId) || PAIRS[0];
    return artUri(p.art, which === 'home') + ' center / cover no-repeat';
  }

  // ── Тема → CSS-переменные ──────────────────────────────────────
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [10, 132, 255];
  }
  function contrastText(hex) {
    const [r, g, b] = hexToRgb(hex);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#000000' : '#FFFFFF';
  }
  function getTheme(settings) {
    return THEMES.find((t) => t.id === (settings || DEFAULTS).theme) || THEMES[0];
  }
  function themeVars(settings) {
    const t = getTheme(settings);
    const accent = (settings && settings.accent) || t.accent;
    const [r, g, b] = hexToRgb(accent);
    const light = t.ui === 'light';
    return {
      '--accent': accent,
      '--accent-rgb': `${r}, ${g}, ${b}`,
      '--accent-contrast': contrastText(accent),
      '--glass-bg': light ? 'rgba(246,246,250,0.78)' : 'rgba(30,30,34,0.72)',
      '--glass-bg-strong': light ? 'rgba(250,250,252,0.94)' : 'rgba(28,28,32,0.94)',
      '--glass-border': light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.12)',
      '--glass-text': light ? '#111114' : '#FFFFFF',
      '--glass-sub': light ? 'rgba(17,17,20,0.55)' : 'rgba(255,255,255,0.55)',
      '--glass-fill': light ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.08)',
      '--clock-color': t.clock.color,
      '--clock-weight': String(t.clock.weight),
      '--clock-shadow': t.clock.glow ? `0 0 18px rgba(${r},${g},${b},0.85), 0 0 42px rgba(${r},${g},${b},0.45)` : '0 2px 24px rgba(0,0,0,0.25)',
    };
  }
  function applyThemeVars(el, settings) {
    const vars = themeVars(settings);
    for (const k of Object.keys(vars)) el.style.setProperty(k, vars[k]);
    el.setAttribute('data-ui', getTheme(settings).ui);
  }

  // ── Синхронизация между главным экраном и «Настройками» ─────────
  const listeners = [];
  function onChange(cb) { listeners.push(cb); }
  function emit(s) { listeners.forEach((cb) => { try { cb(s); } catch (e) { console.error(e); } }); }
  window.addEventListener('storage', (e) => {
    if (e.key === storeKey()) emit(load());
  });
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin) return;
    if (e.data && e.data.type === 'phone-settings-changed') emit(load());
  });
  /** Сохранить и оповестить все окна (главный экран и iframe'ы). */
  function commit(s) {
    const clean = save(s);
    emit(clean);
    const msg = { type: 'phone-settings-changed' };
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(msg, window.location.origin);
      document.querySelectorAll('iframe').forEach((f) => {
        if (f.contentWindow) f.contentWindow.postMessage(msg, window.location.origin);
      });
    } catch (e) { /* noop */ }
    return clean;
  }

  window.PhoneSettings = {
    STORE_KEY, storeKey, activeCharacterId, setActiveCharacterId, DEFAULTS, THEMES, PAIRS, COLORS, GRADIENTS, ACCENTS, APPS, ACTIONS, API_BASE,
    listCustom, getCustom, addCustomFromFile, removeCustom,
    load, save, commit, sanitize, merge, clone, onChange,
    wallpaperCss, pairPreviewCss, themeVars, applyThemeVars, getTheme,
  };
})();
