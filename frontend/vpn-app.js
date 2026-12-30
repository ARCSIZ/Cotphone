(function () {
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
    statusSub.innerHTML = '<span class="status-dot" id="statusDot"></span><span>RP-доступ к Даркнету включён</span>';
    headerFlag.innerHTML = flagSvg(srv.id);
    headerLocName.textContent = srv.name;
    cardFlag.innerHTML = flagSvg(srv.id);
    cardName.textContent = srv.name;
    cardPing.textContent = 'Пинг ~' + srv.ping + ' мс';
  }

  function renderDisconnected(){
    stage.classList.remove('on');
    statusText.textContent = 'Отключено';
    statusSub.innerHTML = '<span class="status-dot" id="statusDot"></span><span>Нажмите, чтобы включить RP-доступ</span>';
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
})();
