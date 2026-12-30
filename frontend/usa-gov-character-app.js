(function () {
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

  const API_BASE = window.CotphoneApiBase;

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
      const [year = '', month = '', day = ''] = (state[f.id] || '').split('-');
      html += `<div class="birth-fields">
        <label>День<input id="birthDay" type="text" inputmode="numeric" maxlength="2" autocomplete="off" placeholder="ДД" value="${escapeHtml(day)}"></label>
        <label>Месяц<input id="birthMonth" type="text" inputmode="numeric" maxlength="2" autocomplete="off" placeholder="ММ" value="${escapeHtml(month)}"></label>
        <label>Год<input id="birthYear" type="text" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="ГГГГ" value="${escapeHtml(year)}"></label>
      </div><div class="date-age" id="dateAge"></div>`;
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
      const day = document.getElementById('birthDay');
      const month = document.getElementById('birthMonth');
      const year = document.getElementById('birthYear');
      const age = document.getElementById('dateAge');
      function syncDate(){
        const [y,m,d] = [year,month,day].map(input => input.value.replace(/\D/g, ''));
        const iso = y + '-' + m.padStart(2,'0') + '-' + d.padStart(2,'0');
        const date = new Date(iso + 'T00:00:00Z');
        const valid = y.length === 4 && Number(y) >= 1000 && m && d &&
          !isNaN(date) && date.toISOString().slice(0,10) === iso && date <= new Date();
        state[f.id] = valid ? iso : '';
        age.textContent = valid ? calcAge(iso) : '';
        validateStep();
      }
      for (const input of [day,month,year]) input.addEventListener('input',syncDate);
      if (state[f.id]) syncDate();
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
  let registryReturn = 'intro';
  function openRegistry(section) {
    closeCharMenu();
    const active = document.querySelector('.screen.active');
    if (active && active.id !== 'screen-register') registryReturn = active.id.slice(7);
    const names = { vehicle: 'Регистрация авто', equipment: 'Снаряжение', transfers: 'Организации' };
    const frame = document.getElementById('registryFrame');
    frame.title = names[section];
    document.getElementById('registryTitle').textContent = frame.title;
    frame.src = 'rp-app.html?' + new URLSearchParams({ view: 'gov', tab: section, embedded: '1' });
    showScreen('register');
  }
  document.getElementById('transportMenuBtn').onclick = () => openRegistry('vehicle');
  document.getElementById('orgMenuBtn').onclick = () => openRegistry('transfers');
  document.getElementById('registryBack').onclick = () => showScreen(registryReturn);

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
        <button type="button" class="btn-pill outline" id="rpLicenseOpen" style="width:100%; justify-content:center;">
          Лицензия на оружие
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

    body.querySelector('#rpLicenseOpen')?.addEventListener('click', () => openRegistry('equipment'));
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
      html += `<button class="fx-btn outline" id="fxTransferBtn">Передать владение</button><button class="fx-btn danger" id="fxDeleteBtn" style="margin-top:22px; width:100%;">Расформировать фракцию</button>`;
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

    window.RpLinks?.bind(zone.querySelector('#fxTransferBtn'), 'faction', factionId, apiRequest, showToast);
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
})();
