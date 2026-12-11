/**
 * settings-app.js — приложение «Настройки» (settings-app.html).
 * Все изменения сразу сохраняются (PhoneSettings.commit) и применяются на
 * главном экране — как в настройках iPhone.
 */
(function () {
  'use strict';
  const PS = window.PhoneSettings;
  const stackEl = document.getElementById('stack');
  let s = PS.load();

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function haptic(kind) {
    try {
      const h = window.parent && window.parent.Telegram && window.parent.Telegram.WebApp && window.parent.Telegram.WebApp.HapticFeedback;
      if (h) (kind === 'select' ? h.selectionChanged() : h.impactOccurred(kind || 'light'));
    } catch (e) { /* noop */ }
  }
  function update(patch) {
    s = PS.commit(PS.merge(s, patch));
    applyTheme();
    rerender();
  }
  function applyTheme() { PS.applyThemeVars(document.documentElement, s); }

  // ── Сервер: Cotphone ID, настройки бота ───────────────────────
  // Токен берём у главного экрана (тот же сайт, iframe того же origin)
  function token() { try { return window.parent.PhoneAuth && window.parent.PhoneAuth.token; } catch (e) { return null; } }
  function api(path, opts) {
    const t = token();
    if (!t) return Promise.reject(new Error('no_token'));
    return fetch(PS.API_BASE + path, Object.assign({ headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t } }, opts || {}))
      .then((r) => r.json().then((d) => (r.ok ? d : Promise.reject(Object.assign(new Error(d.error || 'http_' + r.status), { code: d.error })))));
  }
  let profile = null, profileState = 'idle'; // idle | loading | ok | error | noauth
  function loadProfile() {
    if (!token()) { profileState = 'noauth'; rerender(); return; }
    profileState = 'loading';
    api('/api/phone/profile').then((p) => { profile = p; profileState = 'ok'; rerender(); })
      .catch(() => { profileState = 'error'; rerender(); });
  }
  function patchProfile(body) {
    return api('/api/phone/profile', { method: 'PATCH', body: JSON.stringify(body) }).then((p) => { profile = p; rerender(); return p; });
  }
  try { window.parent.addEventListener('phone-auth', () => loadProfile()); } catch (e) { /* noop */ }
  const charName = () => (profile && profile.activeCharacter ? profile.activeCharacter.fullName : null);
  function avatarHtml(size) {
    const c = profile && profile.activeCharacter;
    if (c && c.photo) return `<img src="${esc(PS.API_BASE + c.photo)}" alt="" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;display:block">`;
    const n = charName();
    if (n) return esc(n.split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase());
    return I.person;
  }
  // Транслит ФИО → предложение для почты
  function suggestEmail() {
    const map = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };
    const n = (charName() || '').toLowerCase().split('').map((ch) => (map[ch] != null ? map[ch] : ch)).join('');
    return n.replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 30);
  }

  // ── Иконки ──
  const I = {
    gift: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="9" width="17" height="11.5" rx="2" stroke="#fff" stroke-width="1.9"/><path d="M2.5 9h19M12 9v11.5M12 9c-1.5-3.8-6.5-4.2-6.5-1.4C5.5 9 12 9 12 9zm0 0c1.5-3.8 6.5-4.2 6.5-1.4C18.5 9 12 9 12 9z" stroke="#fff" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    chev: '<svg width="8" height="14" viewBox="0 0 8 14" fill="none"><path d="M1.5 1.5l5 5.5-5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg width="12" height="20" viewBox="0 0 12 20" fill="none"><path d="M10 2L2 10l8 8" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    wallpaper: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.9 1.2-1.8-.5-1.1.3-2.2 1.5-2.2H17a4 4 0 0 0 4-4c0-5.5-4-10-9-10Z" fill="currentColor"/><circle cx="7.5" cy="11" r="1.4" fill="#fff"/><circle cx="10" cy="7" r="1.4" fill="#fff"/><circle cx="14.5" cy="7" r="1.4" fill="#fff"/></svg>',
    theme: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/></svg>',
    snow: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/></svg>',
    grid: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/></svg>',
    sound: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" fill="currentColor"/><path d="M12 11v6" stroke="#8e8e93" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="7.8" r="1.3" fill="#8e8e93"/></svg>',
    bell: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.4 15.5A1 1 0 0 0 5.3 17h13.4a1 1 0 0 0 .9-1.5L18 12.6V9a6 6 0 0 0-6-6Z" fill="currentColor"/><path d="M9.5 19a2.5 2.5 0 0 0 5 0" fill="currentColor"/></svg>',
    action: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="9" y="3" width="6" height="18" rx="3" fill="currentColor"/></svg>',
    flake: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="margin-right:4px;vertical-align:-1px"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/></svg>',
    plus: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    xmark: '<svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    person: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="8.5" r="4" fill="currentColor"/><path d="M4 20c1.2-4 4.4-6 8-6s6.8 2 8 6" fill="currentColor"/></svg>',
    spkLow: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/></svg>',
    spkHigh: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  };
  const row = (o) => `<div class="row ${o.static ? 'static' : ''}" ${o.act ? `data-act="${o.act}"` : ''} ${o.v != null ? `data-v="${esc(o.v)}"` : ''}>
      ${o.icon ? `<div class="row-ico" style="background:${o.color}">${o.icon}</div>` : ''}
      <div class="row-label">${esc(o.label)}</div>
      ${o.value != null ? `<div class="row-value">${esc(o.value)}</div>` : ''}
      ${o.right || (o.static ? '' : `<span class="chev">${I.chev}</span>`)}
    </div>`;
  const sw = (on, act) => `<div class="switch ${on ? 'on' : ''}" data-act="${act}"></div>`;

  // ── Подписи значений ──
  function wpName() {
    const w = s.wallpaper;
    if (w.type === 'pair') return (PS.PAIRS.find((p) => p.id === w.id) || {}).name || '';
    if (w.type === 'gradient') return (PS.GRADIENTS.find((g) => g.id === w.id) || {}).name || '';
    return 'Цвет';
  }
  const decorName = () => (s.decor.mode === 'winter' ? 'Зима' : 'Нет');
  function actionName(id) {
    const a = PS.ACTIONS.find((x) => x.id === id) || PS.APPS.find((x) => x.id === id);
    return a ? a.name : '';
  }
  // Мини-иллюстрации для карточек оформления (вместо эмодзи)
  const DECOR_NONE = '<svg width="44" height="72" viewBox="0 0 44 72" fill="none"><rect x="2" y="2" width="40" height="68" rx="9" stroke="#fff" stroke-opacity=".85" stroke-width="2.5"/><rect x="15" y="7" width="14" height="4" rx="2" fill="#fff" fill-opacity=".85"/><g fill="#fff" fill-opacity=".7"><rect x="9" y="18" width="7" height="7" rx="2"/><rect x="18.5" y="18" width="7" height="7" rx="2"/><rect x="28" y="18" width="7" height="7" rx="2"/><rect x="9" y="28" width="7" height="7" rx="2"/><rect x="18.5" y="28" width="7" height="7" rx="2"/></g></svg>';
  const DECOR_WINTER = '<svg width="70" height="78" viewBox="0 0 70 78" fill="none"><path d="M35 6L52 36H45L60 62H10L25 36H18Z" fill="#1F7A4A"/><rect x="31" y="62" width="8" height="10" rx="1.5" fill="#6B4425"/><path d="M35 0l2.4 5h5.4l-4.3 3.2 1.6 5.2-5.1-3.2-5.1 3.2 1.6-5.2-4.3-3.2h5.4z" fill="#FFD54A"/><g><circle cx="30" cy="28" r="2.6" fill="#FF4D4D"/><circle cx="41" cy="33" r="2.6" fill="#FFD54A"/><circle cx="26" cy="46" r="2.6" fill="#4DB8FF"/><circle cx="39" cy="49" r="2.6" fill="#FF8AD8"/><circle cx="47" cy="57" r="2.6" fill="#7CFF8A"/><circle cx="21" cy="57" r="2.6" fill="#FF4D4D"/></g></svg>';

  // ════════════════════════════════════════════════════════════════
  // Страницы
  // ════════════════════════════════════════════════════════════════
  const PAGES = {
    root: {
      title: 'Настройки',
      render() {
        return `<div class="large-title">Настройки</div>
        <div class="group"><div class="row profile" data-act="go" data-v="account">
          <div class="profile-av">${avatarHtml(58)}</div>
          <div style="flex:1;min-width:0"><div class="profile-name">${esc(charName() || 'Cotphone')}</div>
            <div class="profile-sub">${profile && profile.email ? esc(profile.email) + ' · ' : ''}Cotphone ID, персонаж и аккаунт</div></div>
          <span class="chev">${I.chev}</span>
        </div></div>
        <div class="group" style="margin-top:28px">
          ${row({ act: 'go', v: 'wallpaper', icon: I.wallpaper, color: '#32ADE6', label: 'Обои', value: wpName() })}
          ${row({ act: 'go', v: 'theme', icon: I.theme, color: 'var(--accent)', label: 'Тема', value: PS.getTheme(s).name })}
          ${row({ act: 'go', v: 'decor', icon: I.snow, color: '#5AC8FA', label: 'Оформление', value: decorName() })}
          ${row({ act: 'go', v: 'home', icon: I.grid, color: '#5856D6', label: 'Главный экран', value: s.iconSize === 'large' ? 'Большие' : 'Маленькие' })}
        </div>
        <div class="group">
          ${row({ act: 'go', v: 'notifications', icon: I.bell, color: '#FF3B30', label: 'Уведомления' })}
          ${row({ act: 'go', v: 'sound', icon: I.sound, color: '#FF2D55', label: 'Звуки', value: Math.round(s.volume / 16 * 100) + '%' })}
          ${row({ act: 'go', v: 'action', icon: I.action, color: '#FF9F0A', label: 'Кнопка «Действие»', value: actionName(s.actionButton) })}
        </div>
        <div class="group">
          ${row({ act: 'go', v: 'promo', icon: I.gift, color: '#34C759', label: 'Промокод' })}
          ${row({ act: 'go', v: 'about', icon: I.info, color: '#8E8E93', label: 'Об этом телефоне' })}
        </div>`;
      },
    },

    wallpaper: {
      title: 'Обои',
      tab: null,
      render() {
        const w = s.wallpaper;
        const tab = this.tab || w.type;
        const lock = PS.wallpaperCss(s, 'lock'), home = PS.wallpaperCss(s, 'home');
        const t = PS.getTheme(s);
        let body = '';
        if (tab === 'pair') {
          const card = (p) => `<div class="pair ${w.type === 'pair' && w.id === p.id ? 'sel' : ''}" data-act="pair" data-v="${p.id}">
              <div class="pair-imgs"><span style="background:${esc(PS.pairPreviewCss(p.id, 'lock'))}"></span><span style="background:${esc(PS.pairPreviewCss(p.id, 'home'))}"></span></div>
              <div class="pair-name">${esc(p.name)}</div></div>`;
          const custom = PS.listCustom().map((c) => `<div class="pair ${w.type === 'custom' && w.id === c.id ? 'sel' : ''}" data-act="custom" data-v="${c.id}" style="position:relative">
              <div class="pair-imgs"><span style="background:url('${c.data}') center/cover"></span><span style="background:url('${c.data}') center/cover"></span></div>
              <div class="del-x" data-act="delcustom" data-v="${c.id}">${I.xmark}</div>
              <div class="pair-name">Моё фото</div></div>`).join('');
          body = `<div class="group-title">Свои фото</div><div class="pairs">
                    <div class="pair add-photo" data-act="addphoto"><div class="pair-imgs add">${I.plus}</div><div class="pair-name">Добавить</div></div>
                    ${custom}</div>
                  <input type="file" accept="image/*" id="wpFile" hidden>
                  <div class="group-title">Пары</div><div class="pairs">${PS.PAIRS.filter((p) => !p.winter).map(card).join('')}</div>
                  <div class="group-title">${I.flake}Новый год и Рождество</div><div class="pairs">${PS.PAIRS.filter((p) => p.winter).map(card).join('')}</div>`;
        } else if (tab === 'color') {
          body = `<div class="swatches">${PS.COLORS.map((c) => `<div class="sw ${w.type === 'color' && w.id === c ? 'sel' : ''}" data-act="color" data-v="${c}" style="background:${c}"></div>`).join('')}</div>`;
        } else {
          body = `<div class="swatches grads">${PS.GRADIENTS.map((g) => `<div class="sw grad ${w.type === 'gradient' && w.id === g.id ? 'sel' : ''}" data-act="gradient" data-v="${g.id}" style="background:${g.css}"></div>`).join('')}</div>`;
        }
        return `<div class="wp-preview">
            <div><div class="mini-phone"><div class="wp" style="background:${esc(lock)}"></div><div class="isl"></div>
              <div class="d">Сегодня</div><div class="t" style="color:${t.clock.color};font-weight:${t.clock.weight}">9:41</div></div>
              <div class="mini-cap">Экран блокировки</div></div>
            <div><div class="mini-phone"><div class="wp ${w.blurHome ? 'blur' : ''}" style="background:${esc(home)}"></div><div class="isl"></div>
              <div class="icons ${s.iconSize === 'large' ? 'large' : ''}">${'<i></i>'.repeat(s.iconSize === 'large' ? 9 : 16)}</div></div>
              <div class="mini-cap">Главный экран</div></div>
          </div>
          <div class="seg">
            <div class="${tab === 'pair' ? 'sel' : ''}" data-act="wptab" data-v="pair">Пара</div>
            <div class="${tab === 'color' ? 'sel' : ''}" data-act="wptab" data-v="color">Цвет</div>
            <div class="${tab === 'gradient' ? 'sel' : ''}" data-act="wptab" data-v="gradient">Градиент</div>
          </div>
          ${body}
          <div class="group" style="margin-top:24px">${row({ static: true, label: 'Размытие главного экрана', right: sw(w.blurHome, 'blur') })}</div>
          <div class="group-foot">Совет: зажмите пустое место на главном экране, чтобы менять обои прямо там.</div>`;
      },
    },

    theme: {
      title: 'Тема',
      render() {
        const cards = PS.THEMES.map((t) => {
          const prev = PS.pairPreviewCss(t.wallpaper, 'lock');
          const glow = t.clock.glow ? `text-shadow:0 0 12px ${t.accent}, 0 0 26px ${t.accent};` : '';
          return `<div class="theme-card ${s.theme === t.id ? 'sel' : ''}" data-act="theme" data-v="${t.id}">
            <div class="theme-prev" style="background:${esc(prev)}">
              <div class="clk" style="color:${t.clock.color};font-weight:${t.clock.weight};${glow}">9:41</div>
              <div class="chips"><i style="width:34px;background:${t.accent}"></i><i style="width:20px;background:${t.ui === 'light' ? 'rgba(255,255,255,.85)' : 'rgba(30,30,34,.8)'}"></i></div>
            </div>
            <div class="theme-meta"><div class="theme-name">${t.winter ? I.flake : ''}${esc(t.name)}</div><div class="theme-tick">${s.theme === t.id ? I.check : ''}</div></div>
          </div>`;
        }).join('');
        const accents = `<div class="sw auto ${!s.accent ? 'sel' : ''}" data-act="accent" data-v="">Авто</div>` +
          PS.ACCENTS.map((c) => `<div class="sw ${s.accent === c ? 'sel' : ''}" data-act="accent" data-v="${c}" style="background:${c}"></div>`).join('');
        return `<div class="group-title">Готовые темы</div><div class="themes">${cards}</div>
          <div class="group" style="margin-top:24px">${row({ static: true, label: 'Менять обои вместе с темой', right: sw(s.themeWithWallpaper, 'themewp') })}</div>
          <div class="group-foot">Тема задаёт цвет акцента, стиль панелей и часов экрана блокировки.</div>
          <div class="group-title">Цвет акцента</div>
          <div class="group" style="padding-bottom:14px"><div class="swatches">${accents}</div></div>`;
      },
    },

    decor: {
      title: 'Оформление',
      render() {
        const winter = s.decor.mode === 'winter';
        return `<div class="group-title">Праздничное оформление</div>
          <div class="decor-opts">
            <div class="decor-card ${!winter ? 'sel' : ''}" data-act="decor" data-v="none">
              <div class="decor-prev" style="background:${esc(PS.pairPreviewCss('graphite', 'lock'))}">${DECOR_NONE}</div>
              <div class="decor-name"><div>Без оформления<small>Обычный вид</small></div></div>
            </div>
            <div class="decor-card ${winter ? 'sel' : ''}" data-act="decor" data-v="winter">
              <div class="decor-prev" style="background:${esc(PS.pairPreviewCss('snowNight', 'lock'))}">${DECOR_WINTER}</div>
              <div class="decor-name"><div>Зима<small>Новый год и Рождество</small></div></div>
            </div>
          </div>
          ${winter ? `<div class="group" style="margin-top:24px">
              ${row({ static: true, label: 'Гирлянда', right: sw(s.decor.garland, 'garland') })}
              ${row({ static: true, label: 'Снег на иконках', right: sw(s.decor.snowCaps, 'snowcaps') })}
            </div>
            <div class="btn" data-act="winterwp">Поставить зимние обои</div>` : ''}
          <div class="group-foot" style="margin-top:14px">Оформление для других праздников появится в следующих обновлениях.</div>`;
      },
    },

    home: {
      title: 'Главный экран',
      render() {
        return `<div class="group-title">Размер иконок</div>
          <div class="size-opts">
            <div class="size-opt ${s.iconSize === 'small' ? 'sel' : ''}" data-act="size" data-v="small"><div class="size-demo small">${'<i></i>'.repeat(9)}</div><div class="size-label">Маленькие</div></div>
            <div class="size-opt ${s.iconSize === 'large' ? 'sel' : ''}" data-act="size" data-v="large"><div class="size-demo large">${'<i></i>'.repeat(4)}</div><div class="size-label">Большие</div></div>
          </div>
          <div class="group-foot" style="margin-top:12px">У больших иконок подписи скрываются, как на iPhone. Зажмите пустое место на главном экране, чтобы войти в режим настройки.</div>`;
      },
    },

    account: {
      title: 'Cotphone ID',
      render() {
        if (profileState === 'noauth') return `<div class="group-foot" style="padding-top:20px">Откройте телефон через Telegram-бота, чтобы войти в Cotphone ID.</div>`;
        if (!profile) return `<div class="group-foot" style="padding-top:20px">${profileState === 'error' ? 'Не удалось загрузить аккаунт. Проверьте соединение.' : 'Загрузка…'}</div>`;
        const p = profile;
        const chars = p.characters || [];
        const activeId = p.activeCharacter && p.activeCharacter.id;
        const STATUS = { approved: '', pending: 'на рассмотрении', rejected: 'отклонена' };
        const charRows = chars.map((c) => row({
          act: 'char', v: c.id, label: c.fullName,
          value: [c.passportNumber ? 'паспорт #' + c.passportNumber : null, STATUS[c.status] || null].filter(Boolean).join(' · ') || null,
          right: c.id === activeId ? `<span class="check">${I.check}</span>` : '<span style="width:16px"></span>',
        })).join('');
        const canAdd = chars.length < (p.maxCharacters || 3);
        const lockNote = p.locked === 'pending' ? 'Анкета этого персонажа на рассмотрении — его телефон откроется после одобрения.'
          : p.locked === 'rejected' ? 'Анкета этого персонажа отклонена — исправьте её в USA.gov.' : '';
        return `<div class="acc-head">
            <div class="acc-av">${avatarHtml(96)}</div>
            <div class="acc-name">${esc(charName() || 'Нет персонажа')}</div>
            <div class="acc-mail">${esc(p.locked ? 'Телефон заблокирован' : (p.email || 'Адрес Cotphone ID не задан'))}</div>
          </div>
          ${chars.length ? `<div class="group-title">Персонажи · ${chars.length} из ${p.maxCharacters || 3}</div>
            <div class="group noicons">${charRows}${canAdd ? row({ act: 'opengov', label: 'Добавить персонажа' }) : ''}</div>
            <div class="group-foot">${lockNote || 'У каждого персонажа свой телефон: рабочий стол, обои, кошелёк, Telegram, Instagram и уведомления. Нажмите на персонажа, чтобы переключиться.'}</div>`
          : `<div class="group noicons" style="margin-top:10px">${row({ act: 'opengov', label: 'Создать персонажа в USA.gov' })}</div>
            <div class="group-foot">Когда анкета будет одобрена, её ФИО и фото появятся здесь и в профиле.</div>`}
          ${p.locked ? '' : `<div class="group-title">Почта Cotphone ID</div>
          <div class="group"><div class="email-row">
            <input id="emailLocal" type="text" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="30"
              value="${esc(p.emailLocal || '')}" placeholder="${esc(suggestEmail() || 'name')}"><span class="email-dom">@${esc(p.emailDomain)}</span>
          </div></div>
          <div class="group-foot" id="emailMsg">Латиница, цифры, точка и «_», от 3 до 30 символов.</div>
          <div class="btn" data-act="saveemail">Сохранить почту</div>`}
          <div class="group-title">Аккаунт</div>
          <div class="group noicons">
            ${row({ static: true, label: 'Баланс персонажа', value: '$' + Number(p.balance || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
            ${row({ static: true, label: 'Telegram', value: p.tgUsername ? '@' + p.tgUsername : (p.tgName || '—') })}
            ${p.activeCharacter && p.activeCharacter.passportNumber ? row({ static: true, label: 'Паспорт', value: '#' + p.activeCharacter.passportNumber }) : ''}
          </div>`;
      },
    },

    notifications: {
      title: 'Уведомления',
      render() {
        const cats = [
          ['messages', 'Сообщения', 'Telegram'], ['money', 'Деньги', 'Переводы, зарплаты, курсы'],
          ['admin', 'Решения администрации', 'Анкеты, фракции, бизнесы, лицензии'], ['instagram', 'Instagram', 'Лайки и комментарии'],
          ['system', 'Объявления', 'Сообщения от администрации'],
        ];
        const botBlock = profile
          ? `<div class="group-title">Дублировать в Telegram-бота</div>
             <div class="group noicons">${cats.map(([k, name]) => row({ static: true, label: name, right: sw(profile.botPrefs[k], 'botpref:' + k) })).join('')}</div>
             <div class="group-foot">Бот пишет в личку, только если вы хотя бы раз нажали /start у бота.</div>
             <div class="group noicons" style="margin-top:22px">${row({ static: true, label: 'Без звука в боте', right: sw(profile.botSilent, 'botsilent') })}</div>
             <div class="group-foot">Сообщения бота будут приходить беззвучно.</div>`
          : `<div class="group-foot" style="padding-top:20px">${profileState === 'noauth' ? 'Войдите через Telegram-бота, чтобы настроить уведомления бота.' : (profileState === 'error' ? 'Не удалось загрузить настройки бота.' : 'Загрузка…')}</div>`;
        return `<div class="group-title">На телефоне</div>
          <div class="group noicons">${row({ static: true, label: 'Звук уведомлений', right: sw(s.notifSound, 'notifsound') })}</div>
          <div class="group-foot">Звук не играет в бесшумном режиме и при «Фокусировании» — это включается в пункте управления (шторка справа сверху).</div>
          ${botBlock}`;
      },
    },

    action: {
      title: 'Кнопка «Действие»',
      render() {
        const pick = (id, name) => row({ act: 'setaction', v: id, label: name, right: s.actionButton === id ? `<span class="check">${I.check}</span>` : '<span style="width:16px"></span>' });
        return `<div class="action-hero"><div class="action-btn-demo"></div><div>Боковая кнопка слева на корпусе, над громкостью.</div></div>
          <div class="group-title">Системное действие</div>
          <div class="group noicons">${PS.ACTIONS.map((a) => pick(a.id, a.name)).join('')}</div>
          <div class="group-title">Открыть приложение</div>
          <div class="group noicons">${PS.APPS.filter((a) => a.id !== 'admin').map((a) => pick(a.id, a.name)).join('')}</div>`;
      },
    },

    sound: {
      title: 'Звуки',
      render() {
        return `<div class="group-title">Громкость</div>
          <div class="group"><div class="vol">${I.spkLow}<input type="range" min="0" max="16" step="1" value="${s.volume}" id="volRange">${I.spkHigh}</div></div>
          <div class="group-foot">Громкость также меняется боковыми кнопками телефона.</div>`;
      },
    },

    promo: {
      title: 'Промокод',
      render() {
        return `<div class="group-title">Введите промокод</div>
          <div class="group noicons"><div class="row email-row"><input id="promoInput" style="text-transform:uppercase" maxlength="32" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Например, PROMO2027"></div></div>
          <div class="group-foot" id="promoMsg">Промокод активируется один раз на аккаунт. Награда придёт в кошелёк активного персонажа${charName() ? ' — ' + esc(charName()) : ''}.</div>
          <div class="btn" data-act="redeempromo">Активировать</div>`;
      },
    },

    about: {
      title: 'Об этом телефоне',
      render() {
        return `<div class="group noicons" style="margin-top:8px">
            ${row({ static: true, label: 'Имя', value: 'Cotphone' })}
            ${row({ static: true, label: 'Модель', value: 'Cotphone 15 Pro' })}
            ${row({ static: true, label: 'Версия ПО', value: 'CotOS 1.1' })}
          </div>
          <div class="group noicons">
            ${row({ static: true, label: 'Тема', value: PS.getTheme(s).name })}
            ${row({ static: true, label: 'Обои', value: wpName() })}
            ${row({ static: true, label: 'Оформление', value: decorName() })}
          </div>`;
      },
    },
  };

  // ════════════════════════════════════════════════════════════════
  // Навигация (стек страниц со сдвигом, как в iOS)
  // ════════════════════════════════════════════════════════════════
  const stack = [];
  function pageHtml(id, depth) {
    const p = PAGES[id];
    const nav = depth > 0
      ? `<div class="nav"><div class="nav-back" data-act="back">${I.back}<span>${esc(PAGES[stack[depth - 1].id].title)}</span></div><div class="nav-title">${esc(p.title)}</div></div>`
      : '';
    return nav + p.render();
  }
  function push(id) {
    const el = document.createElement('div');
    el.className = 'page' + (stack.length ? ' right' : '');
    stack.push({ id, el });
    el.innerHTML = pageHtml(id, stack.length - 1);
    stackEl.appendChild(el);
    if (stack.length > 1) {
      const prev = stack[stack.length - 2].el;
      void el.offsetWidth;
      el.classList.remove('right');
      prev.classList.add('left');
    }
  }
  function pop() {
    if (stack.length < 2) return;
    const top = stack.pop();
    const prev = stack[stack.length - 1];
    prev.el.innerHTML = pageHtml(prev.id, stack.length - 1); // обновить значения в списке
    prev.el.classList.remove('left');
    top.el.classList.add('right');
    setTimeout(() => top.el.remove(), 450);
    if (top.id === 'wallpaper') PAGES.wallpaper.tab = null;
  }
  function rerender() {
    const top = stack[stack.length - 1];
    if (!top) return;
    const scroll = top.el.scrollTop;
    top.el.innerHTML = pageHtml(top.id, stack.length - 1);
    top.el.scrollTop = scroll;
  }

  // ── Действия ──
  stackEl.addEventListener('click', (e) => {
    if (e.target.closest('input')) return;
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.getAttribute('data-act');
    const v = t.getAttribute('data-v');
    haptic('select');
    switch (act) {
      case 'go': push(v); break;
      case 'back': pop(); break;
      case 'wptab': PAGES.wallpaper.tab = v; rerender(); break;
      case 'pair': case 'color': case 'gradient':
        update({ wallpaper: { type: act, id: v, blurHome: s.wallpaper.blurHome } }); break;
      case 'blur': update({ wallpaper: { blurHome: !s.wallpaper.blurHome } }); break;
      case 'theme': {
        const th = PS.THEMES.find((x) => x.id === v);
        const patch = { theme: v, accent: null };
        if (th && s.themeWithWallpaper) patch.wallpaper = { type: 'pair', id: th.wallpaper, blurHome: s.wallpaper.blurHome };
        update(patch);
        break;
      }
      case 'themewp': update({ themeWithWallpaper: !s.themeWithWallpaper }); break;
      case 'accent': update({ accent: v || null }); break;
      case 'decor': update({ decor: { mode: v } }); break;
      case 'garland': update({ decor: { garland: !s.decor.garland } }); break;
      case 'snowcaps': update({ decor: { snowCaps: !s.decor.snowCaps } }); break;
      case 'winterwp': update({ wallpaper: { type: 'pair', id: 'snowNight', blurHome: s.wallpaper.blurHome } }); flash(t, 'Готово'); break;
      case 'size': update({ iconSize: v }); break;
      case 'custom': update({ wallpaper: { type: 'custom', id: v, blurHome: s.wallpaper.blurHome } }); break;
      case 'addphoto': { const f = document.getElementById('wpFile'); if (f) f.click(); break; }
      case 'delcustom':
        e.stopPropagation();
        PS.removeCustom(v);
        if (s.wallpaper.type === 'custom' && s.wallpaper.id === v) update({ wallpaper: PS.clone(PS.DEFAULTS.wallpaper) }); else rerender();
        break;
      case 'setaction': update({ actionButton: v }); break;
      case 'notifsound': update({ notifSound: !s.notifSound }); break;
      case 'char': {
        // Смена персонажа перезапускает весь телефон (свой стол, соцсети, кошелёк)
        const pc = window.parent && window.parent.PhoneCharacters;
        if (pc) pc.switchTo(Number(v)).catch(() => {});
        else patchProfile({ activeCharacterId: Number(v) }).catch(() => {});
        break;
      }
      case 'opengov': try { window.parent.postMessage({ type: 'open-app', app: 'gov' }, window.location.origin); } catch (er) { /* noop */ } break;
      case 'redeempromo': {
        const inp = document.getElementById('promoInput');
        const msg = document.getElementById('promoMsg');
        const code = (inp && inp.value || '').trim();
        if (!code) { if (inp) inp.focus(); break; }
        if (t.dataset.busy) break;
        t.dataset.busy = '1'; t.style.opacity = '.6';
        const ERR = {
          promo_invalid: 'Такого промокода нет или срок его действия закончился.',
          promo_already_used: 'Вы уже активировали этот промокод.',
          promo_exhausted: 'Активации этого промокода закончились.',
          promo_account_too_new: 'Этот промокод доступен только аккаунтам постарше.',
          character_locked: 'Сначала выберите персонажа с одобренной анкетой.',
          too_many_requests: 'Слишком много попыток. Подождите минуту.',
          promo_blocked: 'Слишком много неверных кодов. Попробуйте через час.',
        };
        api('/api/promo/redeem', { method: 'POST', body: JSON.stringify({ code }) })
          .then((r) => {
            const parts = [r.rewardUsd > 0 ? '$' + Number(r.rewardUsd).toLocaleString('en-US') : null, r.rewardStars > 0 ? r.rewardStars + ' звёзд' : null].filter(Boolean).join(' и ');
            if (msg) { msg.textContent = 'Готово: +' + parts + ' на кошелёк персонажа.'; msg.style.color = '#30D158'; }
            if (inp) inp.value = '';
            loadProfile();
          })
          .catch((er) => { if (msg) { msg.textContent = ERR[er.code] || 'Не удалось активировать. Проверьте соединение.'; msg.style.color = '#FF453A'; } })
          .finally(() => { delete t.dataset.busy; t.style.opacity = ''; });
        break;
      }
      case 'saveemail': {
        const inp = document.getElementById('emailLocal');
        const msg = document.getElementById('emailMsg');
        const val = (inp.value || inp.placeholder || '').trim().toLowerCase();
        t.style.opacity = '.6';
        patchProfile({ emailLocal: val }).then(() => { flash(t, 'Сохранено'); })
          .catch((er) => {
            if (msg) msg.textContent = er.code === 'email_taken' ? 'Этот адрес уже занят — выберите другой.' : (er.code === 'invalid_email' ? 'Недопустимый адрес: латиница, цифры, точка и «_», 3–30 символов.' : 'Не удалось сохранить. Проверьте соединение.');
            if (msg) msg.style.color = '#FF453A';
          }).finally(() => { t.style.opacity = ''; });
        break;
      }
      case 'botsilent': if (profile) { profile.botSilent = !profile.botSilent; rerender(); patchProfile({ botSilent: profile.botSilent }).catch(() => loadProfile()); } break;
      default:
        if (act && act.indexOf('botpref:') === 0 && profile) {
          const k = act.slice(8);
          profile.botPrefs[k] = !profile.botPrefs[k];
          rerender();
          patchProfile({ botPrefs: { [k]: profile.botPrefs[k] } }).catch(() => loadProfile());
        }
        break;
    }
  });
  // Своё фото с устройства (страница «Обои»)
  stackEl.addEventListener('change', (e) => {
    if (e.target.id !== 'wpFile' || !e.target.files || !e.target.files[0]) return;
    PS.addCustomFromFile(e.target.files[0])
      .then((item) => update({ wallpaper: { type: 'custom', id: item.id, blurHome: s.wallpaper.blurHome } }))
      .catch(() => {
        try { window.parent.Island.notify({ title: 'Не удалось добавить фото', text: 'Мало места — удалите старые свои обои', color: '#FF3B30' }); } catch (er) { /* noop */ }
      });
  });
  function flash(el, text) {
    const old = el.textContent;
    el.textContent = text;
    setTimeout(() => { if (el.isConnected) el.textContent = old; }, 1300);
  }
  // Ползунок громкости: сохраняем по мере движения, без полной перерисовки
  stackEl.addEventListener('input', (e) => {
    if (e.target.id !== 'volRange') return;
    s = PS.commit(PS.merge(s, { volume: Number(e.target.value) }));
  });

  // Изменения с главного экрана (кнопки громкости, режим настройки)
  PS.onChange((next) => {
    const volOnly = JSON.stringify(Object.assign({}, next, { volume: 0 })) === JSON.stringify(Object.assign({}, s, { volume: 0 }));
    s = next;
    applyTheme();
    const range = document.getElementById('volRange');
    if (volOnly && range) { range.value = s.volume; return; }
    rerender();
  });

  // При открытии приложения подтягиваем свежие настройки (их могли поменять
  // на главном экране, пока «Настройки» были свёрнуты)
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data) return;
    if (e.data.type === 'app-opened') { s = PS.load(); applyTheme(); rerender(); loadProfile(); }
  });

  applyTheme();
  push('root');
  loadProfile();
})();
