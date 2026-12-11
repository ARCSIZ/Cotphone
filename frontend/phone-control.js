/**
 * phone-control.js — шторки и пункт управления.
 *
 *  • свайп вниз от часов (левый верх) — центр уведомлений;
 *  • свайп вниз от индикаторов (правый верх) — пункт управления;
 *  • строка состояния отражает реальное состояние: авиарежим, Wi‑Fi, сотовая,
 *    VPN, «Не беспокоить», бесшумный режим, запись экрана, заряд батареи;
 *  • рабочие переключатели: яркость (затемняет экран), громкость, бесшумный,
 *    фокусирование (глушит баннеры и звук), фонарик, запись экрана (остров),
 *    VPN/Настройки/Камера открывают приложения.
 */
(function () {
  'use strict';
  if (document.body.getAttribute('data-page') !== 'index') return;
  const PS = window.PhoneSettings;
  const $ = (id) => document.getElementById(id);
  const phone = $('phone');
  const S = () => (window.PhoneUI ? window.PhoneUI.settings : PS.load());
  const haptic = (k) => window.PhoneUI && window.PhoneUI.haptic(k);

  function setCc(patch) {
    const next = PS.clone(S());
    Object.assign(next.cc, patch);
    PS.commit(next);
  }

  // ── Иконки ────────────────────────────────────────────────────
  const I = {
    signal: (c) => `<svg width="18" height="12" viewBox="0 0 18 12" fill="none"><rect x="0" y="7" width="3" height="5" rx=".6" fill="${c}"/><rect x="5" y="4.5" width="3" height="7.5" rx=".6" fill="${c}"/><rect x="10" y="2" width="3" height="10" rx=".6" fill="${c}"/><rect x="15" y="0" width="3" height="12" rx=".6" fill="${c}"/></svg>`,
    wifi: (c) => `<svg width="16" height="12" viewBox="0 0 16 12" fill="none"><path d="M8 2.5C10.5 2.5 12.7 3.5 14.3 5.1L15.4 4C13.5 2 10.9.8 8 .8S2.5 2 .6 4l1.1 1.1C3.3 3.5 5.5 2.5 8 2.5Z" fill="${c}"/><path d="M8 6c1.4 0 2.6.5 3.6 1.4L8 11 4.4 7.4C5.4 6.5 6.6 6 8 6Z" fill="${c}"/></svg>`,
    airplane: (c) => `<svg width="16" height="14" viewBox="0 0 24 24" fill="none"><path d="M21 15.5v-1.7l-8-5V3.5a1.5 1.5 0 0 0-3 0v5.3l-8 5v1.7l8-2.5v5.2l-2 1.5V21l3.5-1 3.5 1v-1.3l-2-1.5V13z" fill="${c}"/></svg>`,
    moon: (c) => `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="${c}"/></svg>`,
    bellOff: (c) => `<svg width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="${c}"/><path d="M3.5 3l17 18" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/></svg>`,
    rot: (c) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 3a9 9 0 1 0 9 9" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/><path d="M21 4v5h-5" stroke="${c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="10.5" width="6" height="5" rx="1" fill="${c}"/><path d="M10 10.5V9a2 2 0 0 1 4 0v1.5" stroke="${c}" stroke-width="1.6"/></svg>`,
    battery: (c, pct, fill) => `<svg width="26" height="13" viewBox="0 0 26 13" fill="none"><rect x="1" y="1" width="21" height="11" rx="3" stroke="${c}" opacity=".45"/><rect x="2.6" y="2.6" width="${Math.max(2, 17.8 * pct).toFixed(1)}" height="7.8" rx="1.6" fill="${fill || c}" class="${fill ? 'batt-lp' : ''}"/><rect x="23.2" y="4.4" width="1.6" height="4.2" rx=".8" fill="${c}" opacity=".45"/></svg>`,
  };
  const BIG = {
    airplane: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M21 15.5v-1.7l-8-5V3.5a1.5 1.5 0 0 0-3 0v5.3l-8 5v1.7l8-2.5v5.2l-2 1.5V21l3.5-1 3.5 1v-1.3l-2-1.5V13z" fill="currentColor"/></svg>',
    airdrop: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M8.6 15.4a4.8 4.8 0 1 1 6.8 0"/><path d="M6 18a8.5 8.5 0 1 1 12 0"/></svg>',
    wifi: '<svg width="26" height="22" viewBox="0 0 16 12" fill="none"><path d="M8 2.5C10.5 2.5 12.7 3.5 14.3 5.1L15.4 4C13.5 2 10.9.8 8 .8S2.5 2 .6 4l1.1 1.1C3.3 3.5 5.5 2.5 8 2.5Z" fill="currentColor"/><path d="M8 6c1.4 0 2.6.5 3.6 1.4L8 11 4.4 7.4C5.4 6.5 6.6 6 8 6Z" fill="currentColor"/></svg>',
    cell: '<svg width="14" height="12" viewBox="0 0 18 12" fill="none"><rect x="0" y="7" width="3" height="5" rx=".6" fill="currentColor"/><rect x="5" y="4.5" width="3" height="7.5" rx=".6" fill="currentColor"/><rect x="10" y="2" width="3" height="10" rx=".6" fill="currentColor"/><rect x="15" y="0" width="3" height="12" rx=".6" fill="currentColor"/></svg>',
    bt: '<svg width="13" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7l10 10-5 4V3l5 4L7 17"/></svg>',
    hotspot: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9.5 14.5l5-5"/><path d="M11 6.5l1.5-1.5a4 4 0 0 1 6 6L17 12.5M13 17.5L11.5 19a4 4 0 0 1-6-6L7 11.5"/></svg>',
    globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/></svg>',
    rot: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><path d="M12 3a9 9 0 1 0 9 9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M21 4v5h-5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="10.5" width="6" height="5" rx="1" fill="currentColor"/><path d="M10 10.5V9a2 2 0 0 1 4 0v1.5" stroke="currentColor" stroke-width="1.5"/></svg>',
    bell: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="currentColor"/><path d="M9.5 19a2.5 2.5 0 0 0 5 0" fill="currentColor"/></svg>',
    bellOff: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="currentColor"/><path d="M9.5 19a2.5 2.5 0 0 0 5 0" fill="currentColor"/><path d="M3.5 3l17 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    moon: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor"/></svg>',
    sun: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></g></svg>',
    spk: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    spkOff: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    flash: '<svg width="24" height="26" viewBox="0 0 24 24" fill="none"><path d="M8 2h8v4l-2 3v11a2 2 0 0 1-2 2h0a2 2 0 0 1-2-2V9L8 6V2Z" fill="currentColor"/><circle cx="12" cy="13" r="1.3" fill="#000" opacity=".5"/></svg>',
    rec: '<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="5" fill="currentColor"/></svg>',
    cam: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M4 7h3l1.6-2.2h6.8L17 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" fill="currentColor"/><circle cx="12" cy="13" r="3.6" fill="#000" opacity=".45"/></svg>',
    gear: '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path fill-rule="evenodd" d="M10.3 2h3.4l.5 2.6c.6.2 1.2.5 1.7.9l2.5-.9 1.7 2.9-2 1.7c.1.6.1 1.2 0 1.8l2 1.7-1.7 2.9-2.5-.9c-.5.4-1.1.7-1.7.9l-.5 2.6h-3.4l-.5-2.6c-.6-.2-1.2-.5-1.7-.9l-2.5.9-1.7-2.9 2-1.7a5.6 5.6 0 0 1 0-1.8l-2-1.7 1.7-2.9 2.5.9c.5-.4 1.1-.7 1.7-.9L10.3 2Zm1.7 6.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z" transform="translate(0 1)"/></svg>',
    leaf: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="3" y="7" width="15" height="10" rx="2.6" stroke="currentColor" stroke-width="2"/><rect x="5.5" y="9.5" width="6" height="5" rx="1" fill="currentColor"/><rect x="19.5" y="10.2" width="1.8" height="3.6" rx=".9" fill="currentColor"/></svg>',
    plus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    power: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/></svg>',
    play: '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
    prev: '<svg width="24" height="22" viewBox="0 0 28 24" fill="currentColor"><path d="M13 4v16L2 12zM26 4v16L15 12z"/></svg>',
    next: '<svg width="24" height="22" viewBox="0 0 28 24" fill="currentColor"><path d="M2 4v16l11-8zM15 4v16l11-8z"/></svg>',
    note: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M9 18V6l11-2v12" stroke="currentColor" stroke-width="2"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="17.5" cy="16" r="2.5" fill="currentColor"/></svg>',
    airplay: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M12 15l5 6H7z" fill="currentColor"/></svg>',
  };

  // ── Внешние состояния: VPN, батарея, фонарик, запись экрана ───
  function vpnOn() {
    try { const s = JSON.parse(localStorage.getItem('vpn_demo_state_v1') || 'null'); return !!(s && s.connected); } catch (e) { return false; }
  }
  let battery = { level: 0.8, charging: false };
  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      const upd = () => { battery = { level: b.level, charging: b.charging }; renderStatus(); if (ccOpen()) renderCC(); };
      upd(); b.addEventListener('levelchange', upd); b.addEventListener('chargingchange', upd);
    }).catch(() => {});
  }
  let flashlight = false;
  let recording = null; // { start, timer }

  // ── Строка состояния ──────────────────────────────────────────
  function statusHtml() {
    const cc = S().cc, c = 'currentColor';
    let h = '';
    if (cc.focus) h += I.moon(c);
    if (cc.silent) h += I.bellOff(c);
    if (cc.rotationLock) h += I.rot(c);
    if (recording) h += '<span class="status-rec"></span>';
    if (cc.airplane) h += I.airplane(c);
    else if (cc.cellular) h += I.signal(c);
    if (cc.wifi && !cc.airplane) h += I.wifi(c);
    if (vpnOn() && !cc.airplane && (cc.wifi || cc.cellular)) h += '<span class="status-vpn">VPN</span>';
    h += I.battery(c, battery.level, S().cc.lowPower ? '#FFD60A' : null);
    return h;
  }
  function renderStatus() {
    const html = statusHtml();
    document.querySelectorAll('[data-status-icons]').forEach((el) => { if (el.innerHTML !== html) el.innerHTML = html; });
  }

  // ── Яркость и фонарик ─────────────────────────────────────────
  function applyBrightness() {
    $('brightnessDim').style.opacity = String((1 - S().cc.brightness) * 0.82);
  }
  function toggleFlashlight(force) {
    flashlight = typeof force === 'boolean' ? force : !flashlight;
    $('flashGlow').classList.toggle('on', flashlight);
    $('lockFlashBtn').classList.toggle('on', flashlight);
    haptic('medium');
    if (ccOpen()) renderCC();
  }

  // ── Запись экрана (индикатор в острове) ───────────────────────
  function toggleRecording() {
    if (recording) {
      clearInterval(recording.timer);
      recording = null;
      window.Island && window.Island.clearActivity();
      window.Island && window.Island.notify({ title: 'Запись экрана', text: 'Остановлена', iconHtml: BIG.rec, color: '#FF3B30', duration: 1800, haptic: false });
    } else {
      const start = Date.now();
      const tick = () => {
        const s = Math.floor((Date.now() - start) / 1000);
        window.Island && window.Island.setActivity({ left: 'REC', right: Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') });
      };
      recording = { start, timer: setInterval(tick, 1000) };
      tick();
    }
    renderStatus();
    if (ccOpen()) renderCC();
  }

  // ── Пункт управления ──────────────────────────────────────────
  const cc = $('controlCenter'), ccSheet = $('ccSheet');
  const ccOpen = () => cc.classList.contains('open');
  function btn(id, icon, on, color, cls) {
    return `<div class="cc-btn glass ${cls || ''} ${on ? 'on ' + (color || '') : ''}" data-cc="${id}">${icon}</div>`;
  }
  // Группа связи: сначала раскрывается крупной панелью, и только там кнопки нажимаются (как на iPhone)
  let connExpanded = false;
  const CONN = [
    ['airplane', 'Авиарежим', 'orange'], ['cellular', 'Сотовые данные', 'green'], ['wifi', 'Wi-Fi', 'blue'],
    ['bluetooth', 'Bluetooth', 'blue'], ['airdrop', 'AirDrop', 'blue'], ['hotspot', 'Режим модема', 'green'], ['vpn', 'VPN', 'blue'],
  ];
  function connState(id, c) {
    if (id === 'wifi') return c.wifi && !c.airplane;
    if (id === 'cellular') return c.cellular && !c.airplane;
    if (id === 'vpn') return vpnOn();
    return !!c[id];
  }
  function connPanel(c) {
    return `<div class="cc-conn-panel glass" data-conn-panel>
      ${CONN.map(([id, label, color]) => {
        const on = connState(id, c);
        const icon = { airplane: BIG.airplane, cellular: BIG.cell, wifi: BIG.wifi, bluetooth: BIG.bt, airdrop: BIG.airdrop, hotspot: BIG.hotspot, vpn: BIG.globe }[id];
        return `<div class="cc-conn-item"><div class="cc-btn ${on ? 'on ' + color : ''}" data-cc="${id}">${icon}</div><div class="cc-conn-label">${label}<small>${on ? 'Вкл.' : 'Выкл.'}</small></div></div>`;
      }).join('')}
    </div>`;
  }
  function renderCC() {
    const s = S(), c = s.cc;
    const vol = s.volume / 16;
    const pct = Math.round(battery.level * 100);
    ccSheet.innerHTML = `
      <div class="cc-top">
        <div class="cc-round glass" data-cc="openSettings" title="Настройки">${BIG.plus}</div>
        <div class="cc-round glass" data-cc="power" title="Заблокировать">${BIG.power}</div>
      </div>
      <div class="cc-status">
        ${c.airplane ? I.airplane('#fff') + '<span>Авиарежим</span>' : (c.cellular ? I.signal('#fff') + '<span>Cotphone 5G</span>' : '<span>Нет сети</span>')}
        ${c.wifi && !c.airplane ? I.wifi('#fff') : ''}
        ${vpnOn() && !c.airplane ? '<span class="cc-vpn">VPN</span>' : ''}
        <span class="sp"></span><span>${pct} %</span>${I.battery('#fff', battery.level, c.lowPower ? '#FFD60A' : null)}
      </div>
      <div class="cc-grid">
        <div class="cc-tile w2 h2 glass cc-conn${connExpanded ? ' expanded' : ''}" data-conn>
          ${btn('airplane', BIG.airplane, c.airplane, 'orange')}
          ${btn('airdrop', BIG.airdrop, c.airdrop, 'blue')}
          ${btn('wifi', BIG.wifi, c.wifi && !c.airplane, 'blue')}
          <div class="cc-mini">
            ${btn('cellular', BIG.cell, c.cellular && !c.airplane, 'green')}
            ${btn('bluetooth', BIG.bt, c.bluetooth, 'blue')}
            ${btn('hotspot', BIG.hotspot, c.hotspot, 'green')}
            ${btn('vpn', BIG.globe, vpnOn(), 'blue')}
          </div>
        </div>
        <div class="cc-tile w2 h2 glass cc-media">
          <div style="display:flex;justify-content:space-between"><div class="cc-media-art">${BIG.note}</div><div style="opacity:.8">${BIG.airplay}</div></div>
          <div class="cc-media-title">Не исполняется</div>
          <div class="cc-media-ctrl">${BIG.prev}${BIG.play}${BIG.next}</div>
        </div>
        ${connExpanded ? connPanel(c) : ''}
        ${btn('rotationLock', BIG.rot, c.rotationLock, 'green', 'cc-tile round')}
        ${btn('silent', c.silent ? BIG.bellOff : BIG.bell, c.silent, 'red', 'cc-tile round')}
        <div class="cc-tile h2 glass cc-slider" data-slider="brightness"><div class="fill" style="height:${(c.brightness * 100).toFixed(0)}%"></div><div class="ico">${BIG.sun}</div></div>
        <div class="cc-tile h2 glass cc-slider ${c.silent || vol === 0 ? 'muted' : ''}" data-slider="volume"><div class="fill" style="height:${(vol * 100).toFixed(0)}%"></div><div class="ico">${c.silent || vol === 0 ? BIG.spkOff : BIG.spk}</div></div>
        ${btn('focus', BIG.moon, c.focus, 'purple', 'cc-tile round')}
        ${btn('lowPower', BIG.leaf, c.lowPower, 'orange', 'cc-tile round')}
        ${btn('flashlight', BIG.flash, flashlight, 'blue', 'cc-tile round')}
        ${btn('record', BIG.rec, !!recording, 'red', 'cc-tile round')}
        ${btn('camera', BIG.cam, false, '', 'cc-tile round')}
        ${btn('openSettings2', BIG.gear, false, '', 'cc-tile round')}
      </div>
      <div class="cc-hint">Смахните вверх или коснитесь пустого места, чтобы закрыть</div>`;
  }

  ccSheet.addEventListener('click', (e) => {
    // Свёрнутая группа связи: любое нажатие только раскрывает её
    const connTile = e.target.closest('[data-conn]');
    if (connTile && !connExpanded) { connExpanded = true; haptic('light'); renderCC(); return; }
    if (connExpanded && !e.target.closest('[data-conn-panel]')) { connExpanded = false; renderCC(); return; }
    const t = e.target.closest('[data-cc]');
    if (!t) {
      if (!e.target.closest('.cc-tile, .cc-round, [data-conn-panel]')) closeShades();
      return;
    }
    const id = t.getAttribute('data-cc');
    const c = S().cc;
    haptic('light');
    switch (id) {
      case 'airplane':
        if (!c.airplane) setCc({ airplane: true, wifi: false, cellular: false, bluetooth: false });
        else setCc({ airplane: false, wifi: true, cellular: true });
        break;
      case 'wifi': setCc({ wifi: !(c.wifi && !c.airplane) }); break;
      case 'cellular': if (!c.airplane) setCc({ cellular: !c.cellular }); break;
      case 'bluetooth': case 'hotspot': case 'airdrop': case 'rotationLock': case 'silent': case 'focus': case 'lowPower':
        setCc({ [id]: !c[id] }); break;
      case 'flashlight': toggleFlashlight(); return;
      case 'record': toggleRecording(); return;
      case 'vpn': connExpanded = false; closeShades(); window.PhoneUI.openAppFromSystem('vpn'); return;
      case 'camera': closeShades(); window.PhoneUI.openAppFromSystem('instagram'); return;
      case 'openSettings': case 'openSettings2': closeShades(); window.PhoneUI.openAppFromSystem('settings'); return;
      case 'power': closeShades(); document.getElementById('hwPower').dispatchEvent(new PointerEvent('pointerdown')); return;
      default: break;
    }
  });

  // Вертикальные слайдеры яркости и громкости
  ccSheet.addEventListener('pointerdown', (e) => {
    const sl = e.target.closest('[data-slider]');
    if (!sl || e.button > 0) return; // правая/средняя кнопка мыши не двигает ползунок
    e.stopPropagation();
    const kind = sl.getAttribute('data-slider');
    try { sl.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
    const fill = sl.querySelector('.fill');
    const set = (cy) => {
      const r = sl.getBoundingClientRect();
      const v = Math.max(0, Math.min(1, 1 - (cy - r.top) / r.height));
      fill.style.height = (v * 100).toFixed(0) + '%';
      if (kind === 'brightness') {
        const b = Math.max(0.15, v);
        const next = PS.clone(S()); next.cc.brightness = b; PS.save(next);
        $('brightnessDim').style.opacity = String((1 - b) * 0.82);
      } else {
        const vol = Math.round(v * 16);
        const next = PS.clone(S()); next.volume = vol; PS.save(next);
      }
    };
    set(e.clientY);
    const mv = (ev) => set(ev.clientY);
    const up = () => {
      sl.removeEventListener('pointermove', mv);
      sl.removeEventListener('pointerup', up);
      sl.removeEventListener('pointercancel', up);
      PS.commit(PS.load()); // разослать всем окнам один раз в конце
    };
    sl.addEventListener('pointermove', mv);
    sl.addEventListener('pointerup', up);
    sl.addEventListener('pointercancel', up);
  });

  // ── Шторки: жесты ─────────────────────────────────────────────
  const nc = $('notifCenter'), ncSheet = $('ncSheet');
  const H = 844;
  const days = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function prepNC() {
    const d = new Date();
    $('ncTime').textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
    $('ncDate').textContent = days[d.getDay()][0].toUpperCase() + days[d.getDay()].slice(1) + ', ' + d.getDate() + ' ' + months[d.getMonth()];
    ncSheet.style.setProperty('--nc-wall', PS.wallpaperCss(S(), 'lock'));
    if (window.PhoneNotifications) window.PhoneNotifications.renderCenter();
  }
  function setNC(p, animate) { // p: 0 закрыто … 1 открыто
    ncSheet.classList.toggle('anim', !!animate);
    ncSheet.style.transform = `translateY(${(-100 + p * 100).toFixed(2)}%)`;
  }
  function setCC(p, animate) {
    cc.classList.toggle('anim', !!animate);
    cc.querySelector('.cc-bg').style.opacity = String(p);
    ccSheet.style.opacity = String(Math.min(1, p * 1.4));
    ccSheet.style.transform = `translateY(${(-40 * (1 - p)).toFixed(1)}px) scale(${(0.94 + 0.06 * p).toFixed(3)})`;
  }
  // Баннер не должен висеть поверх открытой шторки
  function hideBanners() { document.querySelectorAll('#bannerHost .banner').forEach((b) => b.remove()); }
  function openNC() { hideBanners(); prepNC(); nc.classList.add('open'); setNC(1, true); }
  function openCC() { hideBanners(); renderCC(); cc.classList.add('open'); setCC(1, true); }
  function closeShades() {
    connExpanded = false;
    if (nc.classList.contains('open') || nc.classList.contains('dragging')) { nc.classList.remove('open', 'dragging'); setNC(0, true); }
    if (cc.classList.contains('open') || cc.classList.contains('dragging')) { cc.classList.remove('open', 'dragging'); setCC(0, true); }
  }

  function bindPull(zone, which) {
    let sy = 0, st = 0, active = false;
    zone.addEventListener('pointerdown', (e) => {
      if (window.PhoneUI && (window.PhoneUI.editing || window.PhoneUI.screenIsOff)) return;
      if (e.button > 0) return; // шторку тянет только основная кнопка / палец
      active = true; sy = e.clientY; st = performance.now();
      try { zone.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
      closeShades();
      hideBanners();
      if (which === 'nc') { prepNC(); nc.classList.add('dragging'); } else { renderCC(); cc.classList.add('dragging'); }
    });
    zone.addEventListener('pointermove', (e) => {
      if (!active) return;
      const k = phoneScale();
      const p = Math.max(0, Math.min(1, (e.clientY - sy) / k / (H * 0.55)));
      which === 'nc' ? setNC(p, false) : setCC(p, false);
    });
    const up = (e) => {
      if (!active) return;
      active = false;
      const k = phoneScale();
      const dy = (e.clientY - sy) / k;
      const v = dy / Math.max(1, performance.now() - st);
      const open = dy > 90 || (dy > 25 && v > 0.45);
      if (which === 'nc') { nc.classList.remove('dragging'); if (open) { nc.classList.add('open'); setNC(1, true); haptic('light'); } else setNC(0, true); }
      else { cc.classList.remove('dragging'); if (open) { cc.classList.add('open'); setCC(1, true); haptic('light'); } else setCC(0, true); }
    };
    zone.addEventListener('pointerup', up);
    zone.addEventListener('pointercancel', up);
    // если захват указателя потерян (окно потеряло фокус, alt-tab) — не оставляем шторку
    // «полуоткрытой» в состоянии dragging
    zone.addEventListener('lostpointercapture', (e) => { if (active) up(e); });
    // Колесо мыши / тачпад: прокрутка вниз над краем экрана открывает шторку
    let wAcc = 0, wT = 0;
    zone.addEventListener('wheel', (e) => {
      if (window.PhoneUI && (window.PhoneUI.editing || window.PhoneUI.screenIsOff)) return;
      e.preventDefault();
      if (performance.now() - wT > 300) wAcc = 0;
      wT = performance.now(); wAcc += e.deltaY;
      if (wAcc < -40) { wAcc = 0; closeShades(); which === 'nc' ? openNC() : openCC(); haptic('light'); }
    }, { passive: false });
  }
  function phoneScale() {
    const m = ($('phoneWrap').style.transform || '').match(/scale\(([\d.]+)\)/);
    return m ? parseFloat(m[1]) : 1;
  }
  bindPull($('shadeZoneLeft'), 'nc');
  bindPull($('shadeZoneRight'), 'cc');

  // Закрытие свайпом вверх (центр уведомлений — вне списка, пункт управления — где угодно, кроме слайдеров)
  function bindClose(el, which, ignoreSel) {
    let sy = 0, active = false, moved = false;
    el.addEventListener('pointerdown', (e) => {
      if (ignoreSel && e.target.closest(ignoreSel)) return;
      active = true; moved = false; sy = e.clientY;
    });
    el.addEventListener('pointermove', (e) => {
      if (!active) return;
      const dy = (e.clientY - sy) / phoneScale();
      if (dy < -6) moved = true;
      const p = Math.max(0, Math.min(1, 1 + dy / (H * 0.55)));
      if (moved) which === 'nc' ? setNC(p, false) : setCC(p, false);
    });
    const up = (e) => {
      if (!active) return;
      active = false;
      const dy = (e.clientY - sy) / phoneScale();
      if (moved && dy < -70) closeShades();
      else if (moved) which === 'nc' ? setNC(1, true) : setCC(1, true);
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    // Колесо: прокрутка вверх закрывает шторку (в списке уведомлений — сначала листает список)
    let wAcc = 0, wT = 0;
    el.addEventListener('wheel', (e) => {
      const list = e.target.closest('.nc-list');
      if (list && list.scrollHeight > list.clientHeight + 2) return;
      e.preventDefault();
      if (performance.now() - wT > 300) wAcc = 0;
      wT = performance.now(); wAcc += e.deltaY;
      if (wAcc > 60) { wAcc = 0; closeShades(); }
    }, { passive: false });
  }
  bindClose(ncSheet, 'nc', '.nc-list, .nc-clear');
  bindClose(ccSheet, 'cc', '[data-slider]');
  // Тап по пустому месту центра уведомлений (часы/дата) — закрыть
  ncSheet.addEventListener('click', (e) => {
    if (!e.target.closest('.nc-list, .nc-clear, .nc-head')) closeShades();
  });

  // ── Экран блокировки: фонарик и камера ────────────────────────
  ['lockFlashBtn', 'lockCamBtn'].forEach((id) => {
    const el = $(id);
    ['touchstart', 'mousedown', 'pointerdown'].forEach((t) => el.addEventListener(t, (e) => e.stopPropagation()));
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (id === 'lockFlashBtn') toggleFlashlight();
      else window.PhoneUI.openAppFromSystem('instagram');
    });
  });

  // ── Синхронизация ─────────────────────────────────────────────
  PS.onChange(() => { renderStatus(); applyBrightness(); if (ccOpen()) renderCC(); });
  window.addEventListener('message', (e) => { if (e.data && e.data.type === 'vpn-status') { renderStatus(); if (ccOpen()) renderCC(); } });
  window.addEventListener('phone-lock-change', (e) => { if (e.detail && e.detail.locked) closeShades(); });
  setInterval(renderStatus, 5000);
  renderStatus();
  applyBrightness();
  setNC(0, false); setCC(0, false);

  window.PhoneControl = {
    openControlCenter: openCC, openNotificationCenter: openNC, closeShades, toggleFlashlight, renderStatus,
    get flashlight() { return flashlight; },
  };
})();
