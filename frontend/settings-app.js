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

  // ── Иконки ──
  const I = {
    chev: '<svg width="8" height="14" viewBox="0 0 8 14" fill="none"><path d="M1.5 1.5l5 5.5-5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg width="12" height="20" viewBox="0 0 12 20" fill="none"><path d="M10 2L2 10l8 8" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    wallpaper: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.9 1.2-1.8-.5-1.1.3-2.2 1.5-2.2H17a4 4 0 0 0 4-4c0-5.5-4-10-9-10Z" fill="currentColor"/><circle cx="7.5" cy="11" r="1.4" fill="#fff"/><circle cx="10" cy="7" r="1.4" fill="#fff"/><circle cx="14.5" cy="7" r="1.4" fill="#fff"/></svg>',
    theme: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/></svg>',
    snow: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/></svg>',
    grid: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" fill="currentColor"/></svg>',
    sound: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M4 9h3.5L12 5v14l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" fill="currentColor"/><path d="M12 11v6" stroke="#8e8e93" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="7.8" r="1.3" fill="#8e8e93"/></svg>',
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

  // ════════════════════════════════════════════════════════════════
  // Страницы
  // ════════════════════════════════════════════════════════════════
  const PAGES = {
    root: {
      title: 'Настройки',
      render() {
        return `<div class="large-title">Настройки</div>
        <div class="group"><div class="profile">
          <div class="profile-av">C</div>
          <div><div class="profile-name">Cotphone</div><div class="profile-sub">Оформление и персонализация телефона</div></div>
        </div></div>
        <div class="group" style="margin-top:28px">
          ${row({ act: 'go', v: 'wallpaper', icon: I.wallpaper, color: '#32ADE6', label: 'Обои', value: wpName() })}
          ${row({ act: 'go', v: 'theme', icon: I.theme, color: 'var(--accent)', label: 'Тема', value: PS.getTheme(s).name })}
          ${row({ act: 'go', v: 'decor', icon: I.snow, color: '#5AC8FA', label: 'Оформление', value: decorName() })}
          ${row({ act: 'go', v: 'home', icon: I.grid, color: '#5856D6', label: 'Главный экран', value: s.iconSize === 'large' ? 'Большие' : 'Маленькие' })}
        </div>
        <div class="group">
          ${row({ act: 'go', v: 'sound', icon: I.sound, color: '#FF2D55', label: 'Звуки', value: Math.round(s.volume / 16 * 100) + '%' })}
        </div>
        <div class="group">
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
          body = `<div class="group-title">Пары</div><div class="pairs">${PS.PAIRS.filter((p) => !p.winter).map(card).join('')}</div>
                  <div class="group-title">Новый год и Рождество ❄</div><div class="pairs">${PS.PAIRS.filter((p) => p.winter).map(card).join('')}</div>`;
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
            <div class="theme-meta"><div class="theme-name">${t.winter ? '❄ ' : ''}${esc(t.name)}</div><div class="theme-tick">${s.theme === t.id ? I.check : ''}</div></div>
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
              <div class="decor-prev" style="background:${esc(PS.pairPreviewCss('graphite', 'lock'))}">📱</div>
              <div class="decor-name"><div>Без оформления<small>Обычный вид</small></div></div>
            </div>
            <div class="decor-card ${winter ? 'sel' : ''}" data-act="decor" data-v="winter">
              <div class="decor-prev" style="background:${esc(PS.pairPreviewCss('snowNight', 'lock'))}">🎄</div>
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

    sound: {
      title: 'Звуки',
      render() {
        return `<div class="group-title">Громкость</div>
          <div class="group"><div class="vol">${I.spkLow}<input type="range" min="0" max="16" step="1" value="${s.volume}" id="volRange">${I.spkHigh}</div></div>
          <div class="group-foot">Громкость также меняется боковыми кнопками телефона.</div>`;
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
      case 'winterwp': update({ wallpaper: { type: 'pair', id: 'snowNight', blurHome: s.wallpaper.blurHome } }); flash(t, 'Готово ✓'); break;
      case 'size': update({ iconSize: v }); break;
      default: break;
    }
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
    if (e.data.type === 'app-opened') { s = PS.load(); applyTheme(); rerender(); }
  });

  applyTheme();
  push('root');
})();
