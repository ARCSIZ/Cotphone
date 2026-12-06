/**
 * factionPayroll.js — автоматическая выплата зарплат участникам фракций из казны.
 *
 * Правила:
 * - Владелец настраивает каждому участнику сумму зп и интервал (1..7 дней).
 * - Раз в интервал сервер пытается выплатить зп участнику из баланса фракции.
 * - Если в казне не хватает денег — сумма уходит в долг участнику (salary_debt),
 *   а всем членам фракции уходит уведомление «не удалось выплатить зарплату».
 * - При любом пополнении казны сначала гасятся долги (по старшинству),
 *   затем выплачиваются созревшие зарплаты — всё автоматически.
 */

const crypto = require('crypto');
const { query, pool } = require('./db/pool');
const { sendTelegramMessage } = require('./notifications');

function genTxHash() {
  return '0x' + crypto.randomBytes(32).toString('hex');
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Начислить игроку на личный кошелёк + запись в ленте транзакций кошелька.
 *  UPSERT на случай отсутствия строки кошелька (теоретически возможно для
 *  старых аккаунтов) — деньги не должны теряться молча.
 *  Принимает client, чтобы выполняться в той же транзакции, что и списание
 *  из казны/захват выплаты — иначе при обрыве соединения посреди выплаты
 *  деньги могут списаться из казны, но не долететь до игрока (или наоборот). */
async function creditUserWallet(client, userId, amount, note) {
  await client.query(
    `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET usd_balance = wallets.usd_balance + EXCLUDED.usd_balance`,
    [userId, amount]
  );
  await client.query(
    `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
     VALUES ($1, 'salary', 'USD', $2, $3, $4)`,
    [userId, amount, note, genTxHash()]
  );
}

async function notifyUser(tgId, text) {
  if (!tgId) return;
  await sendTelegramMessage(tgId, text, { category: 'money', app: 'wallet' });
}

/**
 * Выплаты по одной фракции: сначала долги (если казна пополнилась),
 * потом созревшие зарплаты. Возвращает краткую сводку для ответа API.
 */
async function payoutFaction(factionId) {
  const summary = { paid: [], debtsRepaid: [], unpaid: [] };

  const fRes = await query(
    `SELECT id, name, owner_id FROM factions WHERE id = $1 AND status = 'approved'`,
    [factionId]
  );
  if (fRes.rows.length === 0) return summary;
  const faction = fRes.rows[0];

  // ── 1. Гасим накопленные долги (по старшинству вступления) ──
  // Атомарный «захват» долга (UPDATE ... WHERE debt > 0 RETURNING) гарантирует,
  // что два параллельных прогона (таймер + пополнение казны) не выплатят один
  // и тот же долг дважды: проигравший гонку просто не получит строку.
  //
  // Захват долга, списание из казны и зачисление на кошелёк выполняются в
  // ОДНОЙ транзакции client'а: если процесс упадёт в середине, вся операция
  // откатывается — долг остаётся долгом, деньги остаются в казне, а не
  // исчезают бесследно между шагами.
  const debtors = await query(
    `SELECT m.id, m.user_id, m.salary_debt, u.tg_id
     FROM faction_members m JOIN users u ON u.id = m.user_id
     WHERE m.faction_id = $1 AND m.salary_debt > 0
     ORDER BY m.joined_at ASC`,
    [factionId]
  );
  for (const d of debtors.rows) {
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');

      // Читаем и блокируем строку, чтобы узнать РЕАЛЬНУЮ сумму долга ДО обнуления.
      // (UPDATE ... RETURNING salary_debt вернул бы уже НОВОЕ значение (0) —
      // так нельзя было бы узнать, сколько именно списывать из казны и зачислять
      // сотруднику: казна не дебетовалась бы, а долг тихо обнулялся бы бесплатно.)
      const locked = await client.query(
        `SELECT salary_debt FROM faction_members WHERE id = $1 AND salary_debt > 0 FOR UPDATE`,
        [d.id]
      );
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        continue; // долг уже погашен параллельным прогоном
      }
      const debt = Number(locked.rows[0].salary_debt);

      const claimed = await client.query(
        `UPDATE faction_members SET salary_debt = 0
         WHERE id = $1 AND salary_debt = $2
         RETURNING salary_debt`,
        [d.id, debt]
      );
      if (claimed.rows.length === 0) {
        await client.query('ROLLBACK');
        continue; // долг уже погашен параллельным прогоном
      }

      // Атомарное списание только при достаточном балансе — без ухода в минус.
      const upd = await client.query(
        `UPDATE factions SET balance = balance - $2
         WHERE id = $1 AND balance >= $2
         RETURNING balance`,
        [factionId, debt]
      );
      if (upd.rows.length === 0) {
        // В казне не хватило — откатываем всю транзакцию (долг остаётся как был);
        // остальные долги тоже ждут пополнения.
        await client.query('ROLLBACK');
        result = 'insufficient';
      } else {
        await client.query(
          `INSERT INTO faction_transactions (faction_id, user_id, kind, amount, note)
           VALUES ($1, $2, 'salary_debt', $3, $4)`,
          [factionId, d.user_id, debt, `Погашение долга по зп — ${faction.name}`]
        );
        await creditUserWallet(client, d.user_id, debt, `Долг по зарплате — фракция «${faction.name}»`);
        await client.query('COMMIT');
        summary.debtsRepaid.push({ userId: d.user_id, amount: debt });
        await notifyUser(d.tg_id,
          `🏛 <b>Фракция «${escapeHtml(faction.name)}»</b>\n\n` +
          `Долг по зарплате погашен: <b>$${debt.toFixed(2)}</b> зачислены на ваш кошелёк.`
        );
        result = 'paid';
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (result === 'insufficient') break;
  }

  // ── 2. Выплачиваем созревшие зарплаты ──
  const dueRes = await query(
    `SELECT m.id AS member_id, m.user_id, m.role, m.salary_amount, m.salary_debt,
            m.salary_interval_days, u.tg_id,
            COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS display_name
     FROM faction_members m
     JOIN users u ON u.id = m.user_id
     LEFT JOIN tg_profiles p ON p.user_id = m.user_id
     WHERE m.faction_id = $1
       AND m.salary_amount IS NOT NULL AND m.salary_amount > 0
       AND m.next_pay_at IS NOT NULL AND m.next_pay_at <= now()
     ORDER BY m.id ASC`,
    [factionId]
  );

  for (const m of dueRes.rows) {
    const salary = Number(m.salary_amount);
    const intervalDays = Math.min(7, Math.max(1, parseInt(m.salary_interval_days, 10) || 7));

    // Захват выплаты (next_pay_at), списание из казны и зачисление на кошелёк
    // выполняются в одной транзакции — если процесс упадёт посреди выплаты,
    // всё откатывается, и участник НЕ считается оплаченным без реального
    // движения денег (next_pay_at не останется сдвинутым «в никуда»).
    const client = await pool.connect();
    let unpaidInfo = null;
    try {
      await client.query('BEGIN');

      // Захватываем выплату атомарно: next_pay_at сдвигается ТОЛЬКО у одного
      // победителя, поэтому двойное начисление при параллельных прогонах невозможно.
      const claimed = await client.query(
        `UPDATE faction_members
         SET last_paid_at = now(), next_pay_at = now() + ($2 || ' days')::interval
         WHERE id = $1 AND next_pay_at <= now()
         RETURNING salary_amount`,
        [m.member_id, String(intervalDays)]
      );
      if (claimed.rows.length === 0) {
        await client.query('ROLLBACK');
        continue; // уже обработано параллельным прогоном
      }

      const upd = await client.query(
        `UPDATE factions SET balance = balance - $2
         WHERE id = $1 AND balance >= $2
         RETURNING balance`,
        [factionId, salary]
      );

      if (upd.rows.length === 0) {
        // Денег не хватило: next_pay_at всё равно фиксируем сдвинутым (коммитим
        // транзакцию) и копим долг — это и есть расписание следующей попытки.
        await client.query(
          'UPDATE faction_members SET salary_debt = salary_debt + $2 WHERE id = $1',
          [m.member_id, salary]
        );
        await client.query('COMMIT');
        unpaidInfo = { userId: m.user_id, amount: salary };
      } else {
        // Успешная выплата
        await client.query(
          `INSERT INTO faction_transactions (faction_id, user_id, kind, amount, note)
           VALUES ($1, $2, 'salary', $3, $4)`,
          [factionId, m.user_id, salary, `Зарплата (${intervalDays} дн.) — ${m.display_name}`]
        );
        await creditUserWallet(client, m.user_id, salary, `Зарплата — фракция «${faction.name}»`);
        await client.query('COMMIT');
        summary.paid.push({ userId: m.user_id, amount: salary });

        await notifyUser(m.tg_id,
          `💵 <b>Зарплата</b>\n\nФракция «${escapeHtml(faction.name)}» выплатила вам ` +
          `<b>$${salary.toFixed(2)}</b>. Средства зачислены на ваш кошелёк.`
        );
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    if (unpaidInfo) {
      // Уведомление всем участникам фракции о неудавшейся выплате (после коммита,
      // не критично для консистентности данных — просто нотификация).
      const members = await query(
        `SELECT u.tg_id FROM faction_members mm JOIN users u ON u.id = mm.user_id
         WHERE mm.faction_id = $1`,
        [factionId]
      );
      const text =
        `⚠️ <b>Фракция «${escapeHtml(faction.name)}»</b>\n\n` +
        `Не удалось выплатить зарплату <b>$${salary.toFixed(2)}</b> для ` +
        `${escapeHtml(m.display_name)}: в казне недостаточно средств.\n` +
        `Сумма добавлена в долг и будет выплачена автоматически после пополнения казны.`;
      for (const mm of members.rows) await notifyUser(mm.tg_id, text);

      summary.unpaid.push(unpaidInfo);
    }
  }

  return summary;
}

/** Прогон выплат по всем одобренным фракциям (запускается по таймеру). */
let running = false;
async function runFactionPayroll() {
  if (running) return;
  running = true;
  try {
    const { rows } = await query(
      `SELECT DISTINCT f.id
       FROM factions f
       JOIN faction_members m ON m.faction_id = f.id
       WHERE f.status = 'approved'
         AND (
           (m.salary_debt > 0)
           OR (m.salary_amount IS NOT NULL AND m.salary_amount > 0
               AND m.next_pay_at IS NOT NULL AND m.next_pay_at <= now())
         )`
    );
    for (const r of rows) {
      try {
        await payoutFaction(r.id);
      } catch (e) {
        console.error(`[factionPayroll] payout failed for faction ${r.id}:`, e);
      }
    }
  } catch (e) {
    console.error('[factionPayroll] run failed:', e);
  } finally {
    running = false;
  }
}

function startFactionPayrollTimer() {
  // Первый прогон через минуту после старта, далее каждые 15 минут.
  setTimeout(() => { runFactionPayroll().catch(() => {}); }, 60 * 1000);
  setInterval(() => { runFactionPayroll().catch(() => {}); }, 15 * 60 * 1000);
}

module.exports = { payoutFaction, runFactionPayroll, startFactionPayrollTimer };
