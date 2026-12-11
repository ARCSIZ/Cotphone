/**
 * Команды бота поверх botPolling.js:
 *   /register  — регистрация персонажа в чате (вопросы как в анкете USA.gov, первым шагом фото)
 *   /cancel    — прервать текущий диалог
 *   /promo КОД — активировать промокод
 *   /sub       — проверить обязательную подписку
 *   Для администрации: /queue (анкеты с кнопками), /approve НОМЕР, /reject НОМЕР причина
 *
 * Все действия идут через обычный HTTP API сервера от имени игрока/админа
 * (короткий JWT), поэтому работают те же проверки, лимиты, журнал и уведомления,
 * что и в Mini App. Игрок должен хотя бы раз открыть Mini App — тогда у него есть аккаунт.
 */
const { query } = require('./db/pool');
const { issueToken } = require('./middleware/auth');
const { isStaff } = require('./roles');
const subscription = require('./subscription');

const PORT = process.env.PORT || 3000;
const SELF = `http://127.0.0.1:${PORT}`;

const STEPS = [
  { id: 'photo', q: 'Пришлите фотографию персонажа — портрет для удостоверения личности (как обычное фото, не файлом).', photo: true },
  { id: 'lastName', q: 'Фамилия персонажа', ex: 'Волков', min: 2, max: 40 },
  { id: 'firstName', q: 'Имя персонажа', ex: 'Артём', min: 2, max: 40 },
  { id: 'middleName', q: 'Второе имя персонажа (если нет — напишите «нет»)', min: 2, max: 40 },
  { id: 'gender', q: 'Пол персонажа', choices: ['Мужской', 'Женский'] },
  { id: 'birthDate', q: 'Дата рождения в формате ДД.ММ.ГГГГ', ex: '14.03.1994', date: true },
  { id: 'birthPlace', q: 'Место рождения в формате «Город, Страна»', ex: 'Нью-Йорк, США', min: 3, max: 80 },
  { id: 'citizenship', q: 'Гражданство персонажа', ex: 'США', min: 2, max: 40 },
  { id: 'bio', q: 'Краткая биография персонажа (минимум 50 слов)', words: 50, max: 4000 },
  { id: 'psyche', q: 'Психика персонажа', choices: ['Стабильная', 'Нестабильная'] },
  { id: 'health', q: 'Проблемы со здоровьем (если нет — напишите «нет»)', min: 2, max: 500 },
  { id: 'painTolerance', q: 'Болевой порог', choices: ['Низкий', 'Высокий'] },
  { id: 'height', q: 'Рост персонажа в сантиметрах', num: [120, 230] },
  { id: 'weight', q: 'Вес персонажа в килограммах', num: [35, 250] },
  { id: 'robloxNick', q: 'Ваш ник в Roblox (основной)', min: 3, max: 20, nick: true },
];

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function create(tgCall) {
  const send = (chatId, text, extra = {}) => tgCall('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra });

  async function userByTg(tgId) {
    const r = await query('SELECT id, tg_id, role, is_admin, is_banned FROM users WHERE tg_id = $1', [tgId]);
    return r.rows[0] || null;
  }
  async function api(user, method, path, body) {
    const token = issueToken({ uid: user.id, tg_id: user.tg_id, is_admin: !!user.is_admin });
    const r = await fetch(SELF + path, {
      method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data: d };
  }
  const getSession = async (tgId) => (await query('SELECT state, data FROM bot_sessions WHERE tg_id = $1', [tgId])).rows[0] || null;
  const setSession = (tgId, state, data) => query(
    `INSERT INTO bot_sessions (tg_id, state, data, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (tg_id) DO UPDATE SET state = EXCLUDED.state, data = EXCLUDED.data, updated_at = now()`, [tgId, state, JSON.stringify(data || {})]);
  const clearSession = (tgId) => query('DELETE FROM bot_sessions WHERE tg_id = $1', [tgId]);

  // ── Подписка ──────────────────────────────────────────────
  async function subscriptionGate(chatId, tgId, recheck) {
    if (recheck) subscription.forget(tgId);
    const s = await subscription.check(tgId);
    if (s.ok) return true;
    await send(chatId,
      '<b>Нужна подписка</b>\n\nЧтобы играть, подпишитесь на канал и вступите в группу проекта, затем нажмите «Я подписался».',
      { reply_markup: { inline_keyboard: [...s.missing.map((m) => [{ text: m.title, url: m.url }]), [{ text: 'Я подписался', callback_data: 'sub:check' }]] } });
    return false;
  }

  // ── Регистрация ───────────────────────────────────────────
  function askStep(chatId, i) {
    const st = STEPS[i];
    const head = `<b>Анкета персонажа · ${i + 1}/${STEPS.length}</b>\n\n${esc(st.q)}${st.ex ? `\n<i>Например: ${esc(st.ex)}</i>` : ''}`;
    const extra = st.choices ? { reply_markup: { inline_keyboard: [st.choices.map((c) => ({ text: c, callback_data: 'reg:' + i + ':' + c }))] } } : {};
    return send(chatId, head + '\n\nОтменить: /cancel', extra);
  }
  function validate(st, raw) {
    const v = String(raw || '').trim();
    if (st.photo) return { err: 'Нужна именно фотография: нажмите скрепку и выберите фото.' };
    if (st.choices) return st.choices.includes(v) ? { v } : { err: 'Выберите вариант кнопкой ниже.' };
    if (st.date) {
      const m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
      if (!m) return { err: 'Формат даты: ДД.ММ.ГГГГ' };
      const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
      if (d.getUTCDate() !== +m[1] || +m[3] < 1900 || d > new Date()) return { err: 'Такой даты нет.' };
      return { v: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` };
    }
    if (st.num) { const n = parseInt(v, 10); return n >= st.num[0] && n <= st.num[1] ? { v: String(n) } : { err: `Число от ${st.num[0]} до ${st.num[1]}.` }; }
    if (st.words) { const w = v.split(/\s+/).filter(Boolean).length; if (w < st.words) return { err: `Сейчас ${w} слов, нужно минимум ${st.words}.` }; }
    if (st.nick && !/^[A-Za-z0-9_]{3,20}$/.test(v)) return { err: 'Ник Roblox: латиница, цифры и _, от 3 до 20 символов.' };
    if (st.min && v.length < st.min) return { err: `Минимум ${st.min} символа.` };
    if (st.max && v.length > st.max) return { err: `Максимум ${st.max} символов.` };
    return { v };
  }
  async function startRegister(chatId, tgId) {
    const u = await userByTg(tgId);
    if (!u) return send(chatId, 'Сначала откройте приложение кнопкой из /start — так создаётся аккаунт. Потом возвращайтесь к /register.');
    if (u.is_banned) return send(chatId, 'Аккаунт заблокирован.');
    if (!(await subscriptionGate(chatId, tgId))) return;
    await setSession(tgId, 'reg', { i: 0, form: {} });
    await send(chatId, 'Заполним анкету персонажа прямо здесь. После отправки анкету проверит администрация.');
    return askStep(chatId, 0);
  }
  /** Скачивает фото из Telegram и сохраняет в uploads, как загрузка из Mini App. */
  async function savePhoto(tgId, fileId) {
    const f = await tgCall('getFile', { file_id: fileId });
    if (!f || !f.ok || !f.result.file_path) throw new Error('getFile failed');
    if (f.result.file_size && f.result.file_size > 8 * 1024 * 1024) throw new Error('too_big');
    const r = await fetch(`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${f.result.file_path}`);
    if (!r.ok) throw new Error('download failed');
    const raw = Buffer.from(await r.arrayBuffer());
    const { compressImage, guessExt } = require('./routes/upload');
    const ext0 = (f.result.file_path.split('.').pop() || 'jpg').toLowerCase();
    const mime0 = ext0 === 'png' ? 'image/png' : ext0 === 'webp' ? 'image/webp' : 'image/jpeg';
    const { buffer, mime } = await compressImage(raw, mime0);
    const ext = guessExt(mime);
    const u = await userByTg(tgId);
    const { rows } = await query(
      'INSERT INTO uploads (owner_id, filename, mime_type, data) VALUES ($1, $2, $3, $4) RETURNING id',
      [u.id, `${Date.now()}-tg${ext}`, mime, buffer]);
    return `/api/upload/${rows[0].id}${ext}`;
  }
  async function regPhoto(chatId, tgId, sess, msg) {
    const st = STEPS[sess.data.i];
    if (!st.photo) return send(chatId, 'Сейчас нужен текстовый ответ на вопрос выше.');
    const sizes = msg.photo || [];
    const doc = msg.document && /^image\/(jpeg|png|webp)$/.test(msg.document.mime_type || '') ? msg.document : null;
    const fileId = sizes.length ? sizes[sizes.length - 1].file_id : doc && doc.file_id;
    if (!fileId) return send(chatId, 'Нужна фотография в формате JPG, PNG или WEBP.');
    let url;
    try { url = await savePhoto(tgId, fileId); }
    catch (e) { return send(chatId, e.message === 'too_big' ? 'Фото больше 8 МБ, пришлите поменьше.' : 'Не удалось сохранить фото, попробуйте ещё раз.'); }
    return regAnswer(chatId, tgId, sess, url, true);
  }
  async function regAnswer(chatId, tgId, sess, raw, isPhoto) {
    const i = sess.data.i;
    const st = STEPS[i];
    const r = isPhoto ? { v: raw } : validate(st, raw);
    if (r.err) return send(chatId, esc(r.err));
    const form = { ...sess.data.form, [st.id]: st.id === 'middleName' && /^нет$/i.test(r.v) ? 'Нет' : r.v };
    if (i + 1 < STEPS.length) { await setSession(tgId, 'reg', { i: i + 1, form }); return askStep(chatId, i + 1); }
    await clearSession(tgId);
    const u = await userByTg(tgId);
    const res = await api(u, 'POST', '/api/gov/applications', { formData: form });
    if (res.ok) {
      const a = res.data.application || {};
      return send(chatId, `<b>Анкета отправлена</b>\n\n${esc(a.full_name)}\nНомер дела: <code>${esc(a.case_number)}</code>\nПаспорт: #${esc(a.passport_number)}\n\nКогда администрация её проверит, придёт уведомление.`);
    }
    const msg = { slot_limit_reached: 'У вас уже 3 персонажа — свободных слотов нет.', subscription_required: 'Нужна подписка на канал и группу (/sub).' }[res.data.error] || 'Не удалось отправить анкету, попробуйте позже.';
    return send(chatId, msg);
  }

  // ── Промокод ──────────────────────────────────────────────
  async function promo(chatId, tgId, code) {
    if (!code) return send(chatId, 'Напишите так: <code>/promo КОД</code>');
    const u = await userByTg(tgId);
    if (!u) return send(chatId, 'Сначала откройте приложение кнопкой из /start.');
    const r = await api(u, 'POST', '/api/promo/redeem', { code });
    // при успехе сервер сам присылает «Промокод активирован» (phoneNotify) — не дублируем
    if (r.ok) return null;
    const err = {
      promo_invalid: 'Такого промокода нет или он истёк.', invalid_code: 'Такого промокода нет или он истёк.',
      promo_already_used: 'Этот промокод уже активирован на вашем аккаунте.', promo_exhausted: 'Активации промокода закончились.',
      too_many_requests: 'Слишком много попыток, подождите минуту.', promo_blocked: 'Слишком много неверных кодов — попробуйте через час.',
      character_locked: 'Сначала дождитесь одобрения анкеты персонажа.', subscription_required: 'Нужна подписка на канал и группу (/sub).',
      promo_account_too_new: `Аккаунт слишком новый для этого промокода (нужно ${r.data.days || ''} дн.).`,
    }[r.data.error];
    return send(chatId, err || 'Не удалось активировать промокод.');
  }

  // ── Администрация ─────────────────────────────────────────
  /** Отправляет фото анкеты из нашей БД (/api/upload/ID.ext) в чат — Telegram не видит наш сервер по ссылке. */
  async function sendStoredPhoto(chatId, url, caption) {
    const m = String(url || '').match(/^\/api\/upload\/(\d+)\./);
    if (!m) return;
    const { rows } = await query('SELECT mime_type, data, filename FROM uploads WHERE id = $1', [m[1]]);
    if (!rows.length) return;
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (caption) fd.append('caption', String(caption).slice(0, 200));
    fd.append('photo', new Blob([rows[0].data], { type: rows[0].mime_type }), rows[0].filename || 'photo.jpg');
    await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd });
  }
  async function staffOnly(chatId, tgId) {
    const u = await userByTg(tgId);
    if (!u || !(isStaff(u.role) || u.is_admin)) { await send(chatId, 'Команда доступна только администрации.'); return null; }
    return u;
  }
  async function queue(chatId, tgId) {
    const u = await staffOnly(chatId, tgId); if (!u) return;
    const r = await api(u, 'GET', '/api/admin/applications?status=pending');
    const list = (r.data.applications || []).slice(0, 5);
    if (!list.length) return send(chatId, 'Анкет на рассмотрении нет.');
    for (const a0 of list) {
      // список отдаёт урезанную анкету — полную берём отдельно
      const full = await api(u, 'GET', '/api/admin/applications/' + encodeURIComponent(a0.case_number));
      const a = (full.ok && (full.data.application || full.data)) || a0;
      const f = a.form_data || a0.form_data_brief || {};
      await sendStoredPhoto(chatId, f.photo, a.full_name).catch(() => {});
      const bio = String(f.bio || '').slice(0, 700);
      await send(chatId,
        `<b>${esc(a.full_name)}</b> · дело <code>${esc(a.case_number)}</code>${a.tg_username ? " · @" + esc(a.tg_username) : ""}\n` +
        `${esc(f.gender || '')}, ${esc(f.birthDate || '')}, ${esc(f.birthPlace || '')}\nГражданство: ${esc(f.citizenship || '')} · Roblox: ${esc(f.robloxNick || '')}\n` +
        `Рост ${esc(f.height || '—')} см, вес ${esc(f.weight || '—')} кг · психика: ${esc(f.psyche || '—')}\n\n${esc(bio)}${String(f.bio || '').length > 700 ? '…' : ''}`,
        { reply_markup: { inline_keyboard: [[{ text: 'Одобрить', callback_data: 'app:ok:' + a.case_number }, { text: 'Отклонить', callback_data: 'app:no:' + a.case_number }]] } });
    }
    if ((r.data.applications || []).length > 5) await send(chatId, `Показаны 5 из ${r.data.applications.length}. После решения отправьте /queue ещё раз.`);
  }
  async function decide(chatId, tgId, caseNumber, status, reason) {
    const u = await staffOnly(chatId, tgId); if (!u) return;
    const r = await api(u, 'PATCH', '/api/admin/applications/' + encodeURIComponent(caseNumber), { status, reason });
    if (r.ok) return send(chatId, `${status === 'approved' ? 'Одобрено' : 'Отклонено'}: <b>${esc(r.data.application.full_name)}</b> (<code>${esc(caseNumber)}</code>)`);
    return send(chatId, { not_found: 'Анкета не найдена.', reason_required: 'Укажите причину отказа.', forbidden: 'Недостаточно прав.' }[r.data.error] || 'Не удалось сохранить решение.');
  }

  // ── Точки входа ───────────────────────────────────────────
  /** @returns {Promise<boolean>} true, если сообщение обработано */
  async function onMessage(msg) {
    if (!msg.chat || msg.chat.type !== 'private') return false;
    const chatId = msg.chat.id, tgId = msg.from && msg.from.id;
    const text = String(msg.text || msg.caption || '').trim();
    if (!tgId) return false;
    if (msg.photo || msg.document) {
      const sess = await getSession(tgId);
      if (sess && sess.state === 'reg') { await regPhoto(chatId, tgId, sess, msg); return true; }
      return false;
    }
    const [cmd, ...rest] = text.split(/\s+/);
    const arg = rest.join(' ');
    switch (cmd.toLowerCase().replace(/@\w+$/, '')) {
      case '/register': await startRegister(chatId, tgId); return true;
      case '/cancel': await clearSession(tgId); await send(chatId, 'Отменено.'); return true;
      case '/promo': await promo(chatId, tgId, arg); return true;
      case '/sub': if (await subscriptionGate(chatId, tgId, true)) await send(chatId, 'Подписка в порядке.'); return true;
      case '/queue': await queue(chatId, tgId); return true;
      case '/approve': if (!rest[0]) { await send(chatId, '<code>/approve НОМЕР_ДЕЛА</code>'); return true; } await decide(chatId, tgId, rest[0], 'approved'); return true;
      case '/reject': if (rest.length < 2) { await send(chatId, '<code>/reject НОМЕР_ДЕЛА причина</code>'); return true; } await decide(chatId, tgId, rest[0], 'rejected', rest.slice(1).join(' ')); return true;
      default: break;
    }
    if (text.startsWith('/')) return false;
    const sess = await getSession(tgId);
    if (!sess) return false;
    if (sess.state === 'reg') { await regAnswer(chatId, tgId, sess, text); return true; }
    if (sess.state === 'reject_reason') {
      await clearSession(tgId);
      await decide(chatId, tgId, sess.data.caseNumber, 'rejected', text);
      return true;
    }
    return false;
  }

  async function onCallback(cb) {
    const tgId = cb.from && cb.from.id, chatId = cb.message && cb.message.chat.id;
    const data = String(cb.data || '');
    tgCall('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
    if (!tgId || !chatId) return;
    const clearButtons = () => tgCall('editMessageReplyMarkup', { chat_id: chatId, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (data === 'sub:check') {
      if (await subscriptionGate(chatId, tgId, true)) { await clearButtons(); await send(chatId, 'Спасибо! Подписка подтверждена — можно играть.'); }
      return;
    }
    if (data.startsWith('reg:')) {
      const [, i, val] = data.split(':');
      const sess = await getSession(tgId);
      if (!sess || sess.state !== 'reg' || String(sess.data.i) !== i) return; // старая кнопка
      await clearButtons();
      await send(chatId, '<i>' + esc(val) + '</i>');
      return regAnswer(chatId, tgId, sess, val);
    }
    if (data.startsWith('app:')) {
      const [, op, caseNumber] = data.split(':');
      if (op === 'ok') { await clearButtons(); return decide(chatId, tgId, caseNumber, 'approved'); }
      if (op === 'no') {
        if (!(await staffOnly(chatId, tgId))) return;
        await setSession(tgId, 'reject_reason', { caseNumber });
        await clearButtons();
        return send(chatId, `Напишите причину отказа для дела <code>${esc(caseNumber)}</code>. Отменить: /cancel`);
      }
    }
  }

  // ── Меню команд (список, который появляется по «/») ───────
  const PLAYER_COMMANDS = [
    { command: 'start', description: 'Открыть Котфон' },
    { command: 'register', description: 'Анкета нового персонажа' },
    { command: 'promo', description: 'Активировать промокод: /promo КОД' },
    { command: 'me', description: 'Мой аккаунт' },
    { command: 'sub', description: 'Проверить подписку на канал и группу' },
    { command: 'cancel', description: 'Отменить текущую анкету' },
  ];
  const STAFF_COMMANDS = [
    ...PLAYER_COMMANDS,
    { command: 'queue', description: 'Анкеты на проверке' },
    { command: 'approve', description: 'Одобрить: /approve НОМЕР' },
    { command: 'reject', description: 'Отклонить: /reject НОМЕР причина' },
  ];
  async function syncCommands() {
    await tgCall('setMyCommands', { commands: PLAYER_COMMANDS, scope: { type: 'all_private_chats' }, language_code: '' });
    await tgCall('setMyCommands', { commands: PLAYER_COMMANDS, scope: { type: 'default' } });
    const { rows } = await query(`SELECT tg_id, role, is_admin FROM users WHERE (role <> 'user' OR is_admin) AND tg_id > 0 AND owner_user_id IS NULL`);
    for (const r of rows) {
      if (!(isStaff(r.role) || r.is_admin)) continue;
      await tgCall('setMyCommands', { commands: STAFF_COMMANDS, scope: { type: 'chat', chat_id: Number(r.tg_id) } }).catch(() => {});
    }
  }

  return { onMessage, onCallback, subscriptionGate, syncCommands };
}

module.exports = { create, STEPS };
