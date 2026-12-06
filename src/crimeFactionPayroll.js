/**
 * crimeFactionPayroll.js — автоматическая выплата долей участникам криминальных
 * фракций (банд/синдикатов) из общака. Логика 1-в-1 с factionPayroll.js —
 * см. комментарии там; здесь только другие таблицы и текст уведомлений.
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

/** Принимает client, чтобы выполняться в той же транзакции, что и списание
 *  из общака/захват выплаты — иначе при обрыве соединения посреди выплаты
 *  деньги могут списаться из общака, но не долететь до игрока (или наоборот). */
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

/** Выплаты по одной банде: сначала долги, потом созревшие доли. */
async function payoutCrimeFaction(factionId) {
  const summary = { paid: [], debtsRepaid: [], unpaid: [] };

  const fRes = await query(
    `SELECT id, name, owner_id FROM crime_factions WHERE id = $1 AND status = 'approved'`,
    [factionId]
  );
  if (fRes.rows.length === 0) return summary;
  const faction = fRes.rows[0];

  const debtors = await query(
    `SELECT m.id, m.user_id, m.salary_debt, u.tg_id
     FROM crime_faction_members m JOIN users u ON u.id = m.user_id
     WHERE m.faction_id = $1 AND m.salary_debt > 0
     ORDER BY m.joined_at ASC`,
    [factionId]
  );
  // Захват долга, списание из общака и зачисление на кошелёк выполняются в
  // ОДНОЙ транзакции client'а: если процесс упадёт в середине, вся операция
  // откатывается — долг остаётся долгом, деньги остаются в общаке, а не
  // исчезают бесследно между шагами.
  for (const d of debtors.rows) {
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');

      // Читаем и блокируем строку, чтобы узнать РЕАЛЬНУЮ сумму долга ДО обнуления.
      // (UPDATE ... RETURNING salary_debt вернул бы уже НОВОЕ значение (0) —
      // так нельзя было бы узнать, сколько именно списывать из общака и зачислять
      // участнику: общак не дебетовался бы, а долг тихо обнулялся бы бесплатно.)
      const locked = await client.query(
        `SELECT salary_debt FROM crime_faction_members WHERE id = $1 AND salary_debt > 0 FOR UPDATE`,
        [d.id]
      );
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        continue;
      }
      const debt = Number(locked.rows[0].salary_debt);

      const claimed = await client.query(
        `UPDATE crime_faction_members SET salary_debt = 0
         WHERE id = $1 AND salary_debt = $2
         RETURNING salary_debt`,
        [d.id, debt]
      );
      if (claimed.rows.length === 0) {
        await client.query('ROLLBACK');
        continue;
      }

      const upd = await client.query(
        `UPDATE crime_factions SET balance = balance - $2
         WHERE id = $1 AND balance >= $2
         RETURNING balance`,
        [factionId, debt]
      );
      if (upd.rows.length === 0) {
        await client.query('ROLLBACK');
        result = 'insufficient';
      } else {
        await client.query(
          `INSERT INTO crime_faction_transactions (faction_id, user_id, kind, amount, note)
           VALUES ($1, $2, 'salary_debt', $3, $4)`,
          [factionId, d.user_id, debt, `Погашение долга — ${faction.name}`]
        );
        await creditUserWallet(client, d.user_id, debt, `Долг по доле — банда «${faction.name}»`);
        await client.query('COMMIT');
        summary.debtsRepaid.push({ userId: d.user_id, amount: debt });
        await notifyUser(d.tg_id,
          `💀 <b>Банда «${escapeHtml(faction.name)}»</b>\n\n` +
          `Долг по доле погашен: <b>$${debt.toFixed(2)}</b> зачислены на ваш кошелёк.`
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

  const dueRes = await query(
    `SELECT m.id AS member_id, m.user_id, m.role, m.salary_amount, m.salary_debt,
            m.salary_interval_days, u.tg_id,
            COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS display_name
     FROM crime_faction_members m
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

    // Захват выплаты (next_pay_at), списание из общака и зачисление на кошелёк
    // выполняются в одной транзакции — при обрыве посреди выплаты всё
    // откатывается, деньги не пропадают между шагами.
    const client = await pool.connect();
    let unpaidInfo = null;
    try {
      await client.query('BEGIN');

      const claimed = await client.query(
        `UPDATE crime_faction_members
         SET last_paid_at = now(), next_pay_at = now() + ($2 || ' days')::interval
         WHERE id = $1 AND next_pay_at <= now()
         RETURNING salary_amount`,
        [m.member_id, String(intervalDays)]
      );
      if (claimed.rows.length === 0) {
        await client.query('ROLLBACK');
        continue;
      }

      const upd = await client.query(
        `UPDATE crime_factions SET balance = balance - $2
         WHERE id = $1 AND balance >= $2
         RETURNING balance`,
        [factionId, salary]
      );

      if (upd.rows.length === 0) {
        await client.query(
          'UPDATE crime_faction_members SET salary_debt = salary_debt + $2 WHERE id = $1',
          [m.member_id, salary]
        );
        await client.query('COMMIT');
        unpaidInfo = { userId: m.user_id, amount: salary };
      } else {
        await client.query(
          `INSERT INTO crime_faction_transactions (faction_id, user_id, kind, amount, note)
           VALUES ($1, $2, 'salary', $3, $4)`,
          [factionId, m.user_id, salary, `Доля (${intervalDays} дн.) — ${m.display_name}`]
        );
        await creditUserWallet(client, m.user_id, salary, `Доля — банда «${faction.name}»`);
        await client.query('COMMIT');
        summary.paid.push({ userId: m.user_id, amount: salary });

        await notifyUser(m.tg_id,
          `💵 <b>Доля выплачена</b>\n\nБанда «${escapeHtml(faction.name)}» выплатила вам ` +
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
      const members = await query(
        `SELECT u.tg_id FROM crime_faction_members mm JOIN users u ON u.id = mm.user_id
         WHERE mm.faction_id = $1`,
        [factionId]
      );
      const text =
        `⚠️ <b>Банда «${escapeHtml(faction.name)}»</b>\n\n` +
        `Не удалось выплатить долю <b>$${salary.toFixed(2)}</b> для ` +
        `${escapeHtml(m.display_name)}: в общаке недостаточно средств.\n` +
        `Сумма добавлена в долг и будет выплачена автоматически после пополнения общака.`;
      for (const mm of members.rows) await notifyUser(mm.tg_id, text);

      summary.unpaid.push(unpaidInfo);
    }
  }

  return summary;
}

let running = false;
async function runCrimeFactionPayroll() {
  if (running) return;
  running = true;
  try {
    const { rows } = await query(
      `SELECT DISTINCT f.id
       FROM crime_factions f
       JOIN crime_faction_members m ON m.faction_id = f.id
       WHERE f.status = 'approved'
         AND (
           (m.salary_debt > 0)
           OR (m.salary_amount IS NOT NULL AND m.salary_amount > 0
               AND m.next_pay_at IS NOT NULL AND m.next_pay_at <= now())
         )`
    );
    for (const r of rows) {
      try {
        await payoutCrimeFaction(r.id);
      } catch (e) {
        console.error(`[crimeFactionPayroll] payout failed for faction ${r.id}:`, e);
      }
    }
  } catch (e) {
    console.error('[crimeFactionPayroll] run failed:', e);
  } finally {
    running = false;
  }
}

function startCrimeFactionPayrollTimer() {
  setTimeout(() => { runCrimeFactionPayroll().catch(() => {}); }, 90 * 1000);
  setInterval(() => { runCrimeFactionPayroll().catch(() => {}); }, 15 * 60 * 1000);
}

module.exports = { payoutCrimeFaction, runCrimeFactionPayroll, startCrimeFactionPayrollTimer };
