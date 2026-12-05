/**
 * adminLogFeed.js — пересылка событий модерации в служебную Telegram-группу.
 *
 * Каждое значимое действие администрации (принял/отклонил анкету, одобрил/
 * отклонил фракцию, удалил персонажа, выдал/списал деньги, забанил и т.д.)
 * дублируется сообщением в группу -1002434773232, тема (topic) 1023171 —
 * это даёт всей администрации общую ленту "кто что сделал" без захода в
 * админ-панель.
 *
 * Группа и топик — id конкретного чата/ветки обсуждений (message_thread_id).
 * Если бот не добавлен в группу или не имеет прав писать в неё, Telegram
 * вернёт ошибку — она только логируется в консоль и не ломает основное
 * действие администратора (та же философия, что у notifications.js).
 */

const BOT_TOKEN = process.env.BOT_TOKEN;
const API_URL = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

// Можно переопределить через env, если группа/топик когда-нибудь поменяются,
// но по умолчанию — именно то, что попросили.
const LOG_CHAT_ID = process.env.ADMIN_LOG_CHAT_ID || '-1002434773232';
const LOG_THREAD_ID = process.env.ADMIN_LOG_THREAD_ID
  ? Number(process.env.ADMIN_LOG_THREAD_ID)
  : 1023171;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Красивое отображение админа: @username, иначе имя, иначе tg_id. */
function fmtActor(actor) {
  if (!actor) return 'Неизвестный админ';
  if (actor.tg_username) return `@${escapeHtml(actor.tg_username)}`;
  if (actor.display_name) return escapeHtml(actor.display_name);
  return `ID ${escapeHtml(String(actor.tg_id ?? actor.id ?? '—'))}`;
}

/** Красивое отображение игрока-цели действия. */
function fmtTarget(target) {
  if (!target) return '—';
  if (target.full_name) return escapeHtml(target.full_name);
  if (target.tg_username) return `@${escapeHtml(target.tg_username)}`;
  return `ID ${escapeHtml(String(target.tg_id ?? target.id ?? '—'))}`;
}

async function sendLogMessage(text) {
  if (!API_URL) {
    console.warn('[adminLogFeed] BOT_TOKEN not set — skipping group log message');
    return;
  }
  try {
    const body = {
      chat_id: LOG_CHAT_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (LOG_THREAD_ID) body.message_thread_id = LOG_THREAD_ID;
    const res = await fetch(`${API_URL}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.ok) {
      console.warn('[adminLogFeed] sendMessage failed:', data.description);
    }
  } catch (e) {
    console.error('[adminLogFeed] fetch error:', e.message);
  }
}

/** Заявка на персонажа одобрена/отклонена. */
async function logCharacterDecision({ actor, target, fullName, caseNumber, passportNumber, decision, reason }) {
  const verb = decision === 'approved' ? '✅ Принял анкету персонажа' : '❌ Отклонил анкету персонажа';
  const idLabel = passportNumber ? `паспорт #${passportNumber}` : `ID персонажа ${escapeHtml(caseNumber || '—')}`;
  let text =
    `${verb}\n\n` +
    `👤 Игрок: <b>${escapeHtml(fullName || fmtTarget(target))}</b> (${idLabel})\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  if (decision === 'rejected' && reason) {
    text += `\n📝 Причина: ${escapeHtml(reason)}`;
  }
  await sendLogMessage(text);
}

/** Персонаж удалён администрацией. */
async function logCharacterDeleted({ actor, fullName, caseNumber, passportNumber }) {
  const idLabel = passportNumber ? `паспорт #${passportNumber}` : `ID персонажа ${escapeHtml(caseNumber || '—')}`;
  const text =
    `🗑 Удалил персонажа\n\n` +
    `👤 Персонаж: <b>${escapeHtml(fullName || '—')}</b> (${idLabel})\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Заявка на фракцию одобрена/отклонена. */
async function logFactionDecision({ actor, factionName, ownerName, decision, reason }) {
  const verb = decision === 'approved' ? '✅ Принял заявку на фракцию' : '❌ Отклонил заявку на фракцию';
  let text =
    `${verb}\n\n` +
    `🏛 Фракция: <b>${escapeHtml(factionName || '—')}</b>\n` +
    `👤 Владелец: ${escapeHtml(ownerName || '—')}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  if (decision === 'rejected' && reason) {
    text += `\n📝 Причина: ${escapeHtml(reason)}`;
  }
  await sendLogMessage(text);
}

/** Фракция расформирована администрацией. */
async function logFactionDeleted({ actor, factionName }) {
  const text =
    `🗑 Расформировал фракцию\n\n` +
    `🏛 Фракция: <b>${escapeHtml(factionName || '—')}</b>\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Решение по заявке на криминальную фракцию (даркнет). */
async function logCrimeFactionDecision({ actor, factionName, ownerName, decision, reason }) {
  const verb = decision === 'approved' ? '✅ Принял заявку на банду' : '❌ Отклонил заявку на банду';
  let text =
    `${verb}\n\n` +
    `💀 Банда: <b>${escapeHtml(factionName || '—')}</b>\n` +
    `👤 Главарь: ${escapeHtml(ownerName || '—')}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  if (decision === 'rejected' && reason) {
    text += `\n📝 Причина: ${escapeHtml(reason)}`;
  }
  await sendLogMessage(text);
}

/** Криминальная фракция расформирована администрацией. */
async function logCrimeFactionDeleted({ actor, factionName }) {
  const text =
    `🗑 Расформировал банду\n\n` +
    `💀 Банда: <b>${escapeHtml(factionName || '—')}</b>\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Решение по заявке на бизнес. */
async function logBusinessDecision({ actor, businessName, ownerName, decision, reason }) {
  const verb = decision === 'approved' ? '✅ Принял заявку на бизнес' : '❌ Отклонил заявку на бизнес';
  let text =
    `${verb}\n\n` +
    `💼 Бизнес: <b>${escapeHtml(businessName || '—')}</b>\n` +
    `👤 Владелец: ${escapeHtml(ownerName || '—')}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  if (decision === 'rejected' && reason) {
    text += `\n📝 Причина: ${escapeHtml(reason)}`;
  }
  await sendLogMessage(text);
}

/** Решение по заявке на лицензию (оружие/броня). */
async function logLicenseDecision({ actor, licenseTypeLabel, characterName, decision, reason }) {
  const verb = decision === 'approved' ? '✅ Одобрил лицензию' : '❌ Отклонил лицензию';
  let text =
    `${verb}\n\n` +
    `📄 Лицензия: <b>${escapeHtml(licenseTypeLabel || '—')}</b>\n` +
    `👤 Персонаж: ${escapeHtml(characterName || '—')}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  if (decision === 'rejected' && reason) {
    text += `\n📝 Причина: ${escapeHtml(reason)}`;
  }
  await sendLogMessage(text);
}

/** Бизнес удалён администрацией. */
async function logBusinessDeleted({ actor, businessName }) {
  const text =
    `🗑 Удалил бизнес\n\n` +
    `💼 Бизнес: <b>${escapeHtml(businessName || '—')}</b>\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Начисление/списание баланса игроку. */
async function logBalanceChange({ actor, target, amount, note, newBalance }) {
  const verb = amount > 0 ? '💰 Начислил баланс' : '💸 Списал баланс';
  const text =
    `${verb}\n\n` +
    `👤 Игрок: ${fmtTarget(target)}\n` +
    `Сумма: <b>${amount > 0 ? '+' : ''}$${Number(amount).toFixed(2)}</b> → новый баланс $${Number(newBalance).toFixed(2)}\n` +
    `${note ? `📝 ${escapeHtml(note)}\n` : ''}` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Начисление/списание крипты игроку. */
async function logCryptoBalanceChange({ actor, target, symbol, amount, note, newAmount }) {
  const verb = amount > 0 ? '💰 Начислил крипту' : '💸 Списал крипту';
  const text =
    `${verb}\n\n` +
    `👤 Игрок: ${fmtTarget(target)}\n` +
    `Сумма: <b>${amount > 0 ? '+' : ''}${Number(amount)} ${escapeHtml(symbol)}</b> → новый баланс ${Number(newAmount)} ${escapeHtml(symbol)}\n` +
    `${note ? `📝 ${escapeHtml(note)}\n` : ''}` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Бан/разбан. */
async function logBanChange({ actor, target, banned, reason }) {
  const text =
    `${banned ? '🚫 Забанил игрока' : '✅ Разбанил игрока'}\n\n` +
    `👤 Игрок: ${fmtTarget(target)}\n` +
    `${banned && reason ? `📝 Причина: ${escapeHtml(reason)}\n` : ''}` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Выдача/снятие роли. */
async function logRoleChange({ actor, target, previousRole, newRole }) {
  const ROLE_LABELS = { user: 'Игрок', admin: 'Админ', owner: 'Овнер', tech_admin: 'Тех-админ' };
  const text =
    `🔧 Изменил роль\n\n` +
    `👤 Игрок: ${fmtTarget(target)}\n` +
    `Роль: ${ROLE_LABELS[previousRole] || previousRole} → <b>${ROLE_LABELS[newRole] || newRole}</b>\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Игрок помечен/снят с пометки "на контроле". */
async function logFlagChange({ actor, target, flagged, note }) {
  const text =
    `${flagged ? '🚩 Поставил на контроль' : '⬜️ Снял с контроля'}\n\n` +
    `👤 Игрок: ${fmtTarget(target)}\n` +
    `${flagged && note ? `📝 Заметка: ${escapeHtml(note)}\n` : ''}` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Массовая рассылка через бота. */
async function logBroadcast({ actor, audience, count, text: messageText }) {
  const text =
    `📣 Массовая рассылка\n\n` +
    `Кому: ${audience === 'all' ? 'всем игрокам' : 'одному игроку'} (${count} чел.)\n` +
    `Текст: ${escapeHtml((messageText || '').slice(0, 300))}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Удаление поста в Instagram-клоне администрацией. */
async function logInstagramPostDeleted({ actor, target, postId }) {
  const text =
    `🗑 Удалил пост в Instagram\n\n` +
    `👤 Автор поста: ${fmtTarget(target)}\n` +
    `ID поста: ${escapeHtml(String(postId))}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/** Удаление объявления в даркнете администрацией. */
async function logDarknetListingDeleted({ actor, target, listingId, title }) {
  const text =
    `🗑 Удалил объявление в даркнете\n\n` +
    `👤 Автор объявления: ${fmtTarget(target)}\n` +
    `ID объявления: ${escapeHtml(String(listingId))}\n` +
    `Название: ${escapeHtml((title || '').slice(0, 200))}\n` +
    `🛠 Админ: ${fmtActor(actor)}`;
  await sendLogMessage(text);
}

/**
 * Анти-массовый-снос защита сработала: роль автоматически снята.
 * Намеренно самое "громкое" сообщение в ленте — вся администрация должна
 * сразу увидеть, что чей-то аккаунт (свой или чужой) массово сносил
 * одобренных персонажей и был автоматически разжалован.
 */
async function logAutoRoleLock({ actor, previousRole, count }) {
  const text =
    `🚨 <b>АВТОБЛОКИРОВКА РОЛИ</b>\n\n` +
    `${fmtActor(actor)} удалил(а) ${escapeHtml(String(count))} одобренных персонажей за 60 секунд.\n` +
    `Роль «${escapeHtml(previousRole)}» автоматически снята до «user».\n\n` +
    `⚠️ Восстановить может только тот, у кого есть доступ к базе данных (Railway console) — через прямой SQL-запрос.`;
  await sendLogMessage(text);
}

module.exports = {
  sendLogMessage,
  logCharacterDecision,
  logCharacterDeleted,
  logFactionDecision,
  logFactionDeleted,
  logCrimeFactionDecision,
  logCrimeFactionDeleted,
  logBusinessDecision,
  logBusinessDeleted,
  logLicenseDecision,
  logBalanceChange,
  logCryptoBalanceChange,
  logBanChange,
  logRoleChange,
  logFlagChange,
  logBroadcast,
  logInstagramPostDeleted,
  logDarknetListingDeleted,
  logAutoRoleLock,
};
