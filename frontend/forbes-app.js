(function () {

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
})();
