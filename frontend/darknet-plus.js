/* Даркнет: вкладки «Форум» (анонимный, ник Ghost-XXXX) и «Бизнес» (криминальные бизнесы).
   Работает через window.DNX из main.js. */
(function () {
  const D = () => window.DNX;
  const esc = (x) => D().esc(x == null ? '' : String(x));
  const CATS = [['', 'Все'], ['deals', 'Сделки'], ['services', 'Услуги'], ['rumors', 'Слухи'], ['recruit', 'Набор'], ['other', 'Разное']];
  const catName = (k) => (CATS.find((c) => c[0] === k) || CATS[5])[1];
  const ago = (d) => {
    const s = Math.max(1, (Date.now() - new Date(d)) / 1000);
    if (s < 60) return 'только что';
    if (s < 3600) return Math.floor(s / 60) + ' мин';
    if (s < 86400) return Math.floor(s / 3600) + ' ч';
    return Math.floor(s / 86400) + ' д';
  };
  const ERR = {
    slow_down: 'Слишком часто. Подождите немного', forum_banned: 'Вам закрыт доступ к форуму', locked: 'Тема закрыта',
    too_short: 'Заголовок и текст минимум 3 символа', crime_faction_required: 'Нужно состоять в банде',
    business_limit: 'У персонажа уже 2 бизнеса', name_taken: 'Название занято', insufficient_funds: 'Недостаточно средств',
    passport_not_found: 'Паспорт не найден', owner_only: 'Только для владельца', invalid_fields: 'Заполните название и тип',
  };
  const errText = (e) => ERR[e && e.data && e.data.error] || 'Ошибка сети';
  const PLUS = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>';
  const BACK = '<svg width="10" height="16" viewBox="0 0 10 16" fill="none"><path d="M8.5 1.5 2 8l6.5 6.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const fab = document.createElement('button');
  fab.className = 'dn-fab'; fab.innerHTML = PLUS; fab.setAttribute('aria-label', 'Создать');
  document.querySelector('.stage').appendChild(fab);
  let fabAction = null;
  fab.addEventListener('click', () => fabAction && fabAction());
  function setFab(fn) { fabAction = fn; fab.classList.toggle('show', !!fn); }

  let current = 'market';
  window.DNX_onTab = (which) => {
    current = which;
    setFab(null);
    removeReplyBar();
    if (which === 'forum') renderForum();
    if (which === 'biz') renderBiz();
  };
  const view = (k) => document.getElementById(k === 'forum' ? 'viewForum' : 'viewBiz');
  function removeReplyBar() { document.querySelectorAll('.dn-reply-bar').forEach((x) => x.remove()); }

  // ── Форум ───────────────────────────────────────────────────
  let forumCat = '';
  async function renderForum() {
    const el = view('forum');
    el.style.paddingBottom = '96px';
    el.innerHTML = `<div class="dn-chips">${CATS.map(([k, l]) => `<div class="dn-chip${forumCat === k ? ' active' : ''}" data-cat="${k}">${l}</div>`).join('')}</div><div id="dnThreads"><div class="dn-hint">Загрузка…</div></div>`;
    el.querySelectorAll('[data-cat]').forEach((c) => c.addEventListener('click', () => { forumCat = c.dataset.cat; renderForum(); }));
    setFab(newThread);
    let d;
    try { d = await D().api('/api/dn/forum' + (forumCat ? '?cat=' + forumCat : '')); } catch (e) { el.querySelector('#dnThreads').innerHTML = '<div class="dn-hint">Не удалось загрузить форум</div>'; return; }
    if (current !== 'forum') return;
    el.querySelector('#dnThreads').innerHTML = `<div class="dn-hint">Вы пишете как <b style="color:var(--acid);font-family:var(--mono)">${esc(d.me)}</b>. Ник постоянный для этого персонажа, имя никто не видит.</div>`
      + (d.threads.length ? d.threads.map((t) => `<div class="dn-card" data-id="${t.id}">
        <div class="dn-meta"><span>${esc(t.author)}</span><span>${catName(t.category)}</span><span>${ago(t.last_post_at)}</span><span>ответов: ${t.replies}</span>${t.locked ? '<span class="dn-lock">закрыто</span>' : ''}</div>
        <div class="dn-title">${esc(t.title)}</div><div class="dn-text" style="max-height:58px;overflow:hidden">${esc(t.preview)}</div></div>`).join('') : '<div class="dn-hint">Тем пока нет. Создайте первую.</div>');
    el.querySelectorAll('.dn-card[data-id]').forEach((c) => c.addEventListener('click', () => openThread(c.dataset.id)));
  }
  function newThread() {
    const el = view('forum');
    setFab(null);
    el.innerHTML = `<div class="dn-back" id="dnBack">${BACK} Назад</div>
      <div class="dn-chips">${CATS.slice(1).map(([k, l], i) => `<div class="dn-chip${i === 4 ? ' active' : ''}" data-cat="${k}">${l}</div>`).join('')}</div>
      <input class="dn-in" id="dnTitle" maxlength="120" placeholder="Заголовок">
      <textarea class="dn-in" id="dnBody" maxlength="2000" placeholder="Текст. Не указывайте ничего, что раскроет вашего персонажа."></textarea>
      <button class="dn-btn" id="dnPost" style="width:100%">Опубликовать анонимно</button>`;
    let cat = 'other';
    el.querySelectorAll('[data-cat]').forEach((c) => c.addEventListener('click', () => { cat = c.dataset.cat; el.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('active', x === c)); }));
    el.querySelector('#dnBack').addEventListener('click', renderForum);
    el.querySelector('#dnPost').addEventListener('click', async (e) => {
      const b = e.currentTarget; if (b.disabled) return; b.disabled = true;
      try {
        const r = await D().api('/api/dn/forum', { method: 'POST', body: { title: el.querySelector('#dnTitle').value, body: el.querySelector('#dnBody').value, category: cat } });
        openThread(r.id);
      } catch (er) { D().toast(errText(er)); b.disabled = false; }
    });
  }
  async function openThread(id) {
    const el = view('forum');
    setFab(null);
    el.innerHTML = '<div class="dn-hint">Загрузка…</div>';
    let d;
    try { d = await D().api('/api/dn/forum/' + id); } catch (e) { D().toast('Тема удалена'); renderForum(); return; }
    if (current !== 'forum') return;
    const t = d.thread;
    el.style.paddingBottom = '90px';
    el.innerHTML = `<div class="dn-back" id="dnBack">${BACK} Форум</div>
      <div class="dn-card" style="cursor:default"><div class="dn-meta"><span class="op">${esc(t.author)}</span><span>${catName(t.category)}</span><span>${ago(t.created_at)}</span>${t.locked ? '<span class="dn-lock">закрыто</span>' : ''}</div>
      <div class="dn-title">${esc(t.title)}</div><div class="dn-text">${esc(t.body)}</div></div>
      ${d.posts.map((p) => `<div class="dn-card" style="cursor:default" data-pid="${p.id}"><div class="dn-meta"><span class="${p.op ? 'op' : ''}">${esc(p.author)}${p.op ? ' · автор' : ''}</span><span>${ago(p.created_at)}</span>${p.mine ? '<span data-del style="color:var(--danger);cursor:pointer;margin-left:auto">удалить</span>' : ''}</div><div class="dn-text" style="margin-top:5px">${esc(p.body)}</div></div>`).join('')}`;
    el.querySelector('#dnBack').addEventListener('click', () => { removeReplyBar(); renderForum(); });
    el.querySelectorAll('[data-del]').forEach((x) => x.addEventListener('click', async () => {
      try { await D().api('/api/dn/forum/posts/' + x.closest('[data-pid]').dataset.pid, { method: 'DELETE' }); openThread(id); } catch (e) { D().toast(errText(e)); }
    }));
    removeReplyBar();
    if (!t.locked) {
      const bar = document.createElement('div');
      bar.className = 'dn-reply-bar';
      bar.innerHTML = '<input class="dn-in" maxlength="2000" placeholder="Ответить анонимно"><button class="dn-btn">Отпр.</button>';
      document.querySelector('.stage').appendChild(bar);
      const inp = bar.querySelector('input'), btn = bar.querySelector('button');
      const send = async () => {
        const body = inp.value.trim(); if (!body || btn.disabled) return;
        btn.disabled = true;
        try { await D().api('/api/dn/forum/' + id + '/posts', { method: 'POST', body: { body } }); inp.value = ''; await openThread(id); el.scrollTop = el.scrollHeight; }
        catch (e) { D().toast(errText(e)); }
        btn.disabled = false;
      };
      btn.addEventListener('click', send);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    }
  }

  // ── Криминальные бизнесы ────────────────────────────────────
  async function renderBiz() {
    const el = view('biz');
    el.style.paddingBottom = '96px';
    el.innerHTML = '<div class="dn-hint">Загрузка…</div>';
    let d;
    try { d = await D().api('/api/dn/biz'); } catch (e) { el.innerHTML = '<div class="dn-hint">Не удалось загрузить</div>'; return; }
    if (current !== 'biz') return;
    setFab(d.canCreate ? () => newBiz() : null);
    const st = { pending: 'на проверке', rejected: 'отклонено', approved: '' };
    el.innerHTML = `<div class="dn-hint">Криминальный бизнес может открыть участник банды. Он входит в общий лимит: ${d.used} из ${d.limit} бизнесов у персонажа.${d.inCrimeFaction ? '' : ' <b style="color:var(--danger)">Сейчас вы не состоите в банде.</b>'}</div>
      ${d.mine.length ? '<div class="dn-hint" style="color:#fff;font-weight:800;margin-bottom:8px">Мои</div>' : ''}
      ${d.mine.map((b) => `<div class="dn-card" data-id="${b.id}" data-status="${b.status}"><div class="dn-meta"><span>${esc(b.kind)}</span>${st[b.status] ? `<span class="${b.status === 'rejected' ? 'dn-lock' : ''}">${st[b.status]}</span>` : `<span>роль: ${b.role === 'owner' ? 'владелец' : 'участник'}</span>`}</div>
        <div class="dn-title">${esc(b.name)}</div>${b.status === 'approved' ? `<div class="dn-meta" style="color:var(--accent)">касса ${D().fmtUsd(b.balance)} · участников ${b.members.length}</div>` : ''}${b.reject_reason ? `<div class="dn-text">${esc(b.reject_reason)}</div>` : ''}</div>`).join('')}
      <div class="dn-hint" style="color:#fff;font-weight:800;margin:14px 2px 8px">Действующие</div>
      ${d.all.length ? d.all.map((b) => `<div class="dn-card" style="cursor:default"><div class="dn-meta"><span>${esc(b.kind)}</span><span>участников ${b.members}</span></div><div class="dn-title">${esc(b.name)}</div>${b.description ? `<div class="dn-text">${esc(b.description)}</div>` : ''}</div>`).join('') : '<div class="dn-hint">Пока ни одного.</div>'}`;
    el.querySelectorAll('.dn-card[data-id][data-status="approved"]').forEach((c) => c.addEventListener('click', () => openBiz(d.mine.find((x) => String(x.id) === c.dataset.id))));
  }
  function newBiz() {
    const el = view('biz');
    setFab(null);
    el.innerHTML = `<div class="dn-back" id="dnBack">${BACK} Назад</div>
      <div class="dn-hint">Опишите, чем занимается бизнес. Заявку проверит администрация. Открытие бесплатное.</div>
      <input class="dn-in" id="bzName" maxlength="40" placeholder="Название">
      <input class="dn-in" id="bzKind" maxlength="60" placeholder="Тип, например: подпольная мастерская, нелегальное казино">
      <textarea class="dn-in" id="bzDesc" maxlength="500" placeholder="Описание (необязательно)"></textarea>
      <button class="dn-btn" id="bzSend" style="width:100%">Подать заявку</button>`;
    el.querySelector('#dnBack').addEventListener('click', renderBiz);
    el.querySelector('#bzSend').addEventListener('click', async (e) => {
      const b = e.currentTarget; if (b.disabled) return; b.disabled = true;
      try { await D().api('/api/dn/biz', { method: 'POST', body: { name: el.querySelector('#bzName').value, kind: el.querySelector('#bzKind').value, description: el.querySelector('#bzDesc').value } }); D().toast('Заявка отправлена'); renderBiz(); }
      catch (er) { D().toast(errText(er)); b.disabled = false; }
    });
  }
  function openBiz(b) {
    const el = view('biz');
    setFab(null);
    const owner = b.role === 'owner';
    el.innerHTML = `<div class="dn-back" id="dnBack">${BACK} Бизнесы</div>
      <div class="dn-card" style="cursor:default"><div class="dn-meta"><span>${esc(b.kind)}</span></div><div class="dn-title">${esc(b.name)}</div>${b.description ? `<div class="dn-text">${esc(b.description)}</div>` : ''}
      <div class="dn-kv" style="margin-top:8px"><span>Касса</span><b>${D().fmtUsd(b.balance)}</b></div></div>
      ${owner ? `<input class="dn-in" id="bzAmt" type="number" inputmode="decimal" min="1" placeholder="Сумма">
      <div class="dn-row" style="margin-bottom:14px"><button class="dn-btn" data-op="deposit">Внести</button><button class="dn-btn ghost" data-op="withdraw">Снять</button></div>` : ''}
      <div class="dn-hint" style="color:#fff;font-weight:800;margin-bottom:6px">Участники</div>
      ${b.members.map((m) => `<div class="dn-kv" data-uid="${m.user_id}"><span>${esc(m.full_name || 'Персонаж')} <span style="opacity:.45;font-family:var(--mono)">#${m.passport_number || '—'}</span></span>${m.role === 'owner' ? '<b>владелец</b>' : owner ? '<span data-kick style="color:var(--danger);cursor:pointer">убрать</span>' : ''}</div>`).join('')}
      ${owner ? `<div class="dn-row" style="margin-top:12px"><input class="dn-in" id="bzPass" inputmode="numeric" placeholder="Паспорт №" style="margin:0"><button class="dn-btn" id="bzAdd" style="flex:0 0 auto">Добавить</button></div>`
        : `<button class="dn-btn danger" id="bzLeave" style="width:100%;margin-top:14px">Выйти из бизнеса</button>`}`;
    el.querySelector('#dnBack').addEventListener('click', renderBiz);
    const reload = async () => { const d = await D().api('/api/dn/biz'); const nb = d.mine.find((x) => x.id === b.id); nb ? openBiz(nb) : renderBiz(); };
    el.querySelectorAll('[data-op]').forEach((btn) => btn.addEventListener('click', async () => {
      if (btn.disabled) return; btn.disabled = true;
      try { await D().api('/api/dn/biz/' + b.id + '/' + btn.dataset.op, { method: 'POST', body: { amount: el.querySelector('#bzAmt').value } }); D().toast('Готово'); await reload(); }
      catch (e) { D().toast(errText(e)); btn.disabled = false; }
    }));
    const add = el.querySelector('#bzAdd');
    if (add) add.addEventListener('click', async () => {
      if (add.disabled) return; add.disabled = true;
      try { await D().api('/api/dn/biz/' + b.id + '/members', { method: 'POST', body: { passport: el.querySelector('#bzPass').value } }); D().toast('Участник добавлен'); await reload(); }
      catch (e) { D().toast(errText(e)); add.disabled = false; }
    });
    el.querySelectorAll('[data-kick]').forEach((k) => k.addEventListener('click', async () => {
      try { await D().api('/api/dn/biz/' + b.id + '/members/' + k.closest('[data-uid]').dataset.uid, { method: 'DELETE' }); await reload(); } catch (e) { D().toast(errText(e)); }
    }));
    if (owner) {
      const transfer = document.createElement('button');
      transfer.className = 'dn-btn';
      transfer.type = 'button';
      transfer.textContent = 'Передать владение';
      el.append(transfer);
      window.RpLinks?.bind(transfer, 'crime_business', b.id, D().api, D().toast);
    }
    const leave = el.querySelector('#bzLeave');
    if (leave) leave.addEventListener('click', async () => {
      if (!confirm('Выйти из бизнеса?')) return;
      try { await D().api('/api/dn/biz/' + b.id + '/leave', { method: 'POST' }); renderBiz(); } catch (e) { D().toast(errText(e)); }
    });
  }
})();
