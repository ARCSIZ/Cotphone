const express = require('express');
const crypto = require('crypto');
const { requireAuth } = require('../middleware/auth');
const { query, pool } = require('../db/pool');

const router = express.Router();
router.use(requireAuth);

/** GET /api/treasury — баланс казны + являюсь ли я президентом (для UI-кнопок) */
router.get('/', async (req, res) => {
  try {
    const [treasuryRes, meRes] = await Promise.all([
      query('SELECT balance, updated_at FROM state_treasury WHERE id = 1'),
      query('SELECT is_president FROM users WHERE id = $1', [req.user.uid]),
    ]);
    return res.json({
      balance: Number(treasuryRes.rows[0]?.balance || 0),
      updatedAt: treasuryRes.rows[0]?.updated_at || null,
      isPresident: !!meRes.rows[0]?.is_president,
    });
  } catch (e) {
    console.error('[treasury GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/treasury/transactions — последние операции с казной (публично видно всем игрокам) */
router.get('/transactions', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT t.id, t.kind, t.amount, t.note, t.created_at,
              u.tg_username, u.tg_first_name,
              p.display_name
       FROM state_treasury_transactions t
       LEFT JOIN users u ON u.id = t.user_id
       LEFT JOIN tg_profiles p ON p.user_id = t.user_id
       ORDER BY t.created_at DESC
       LIMIT 50`
    );
    return res.json({ transactions: rows });
  } catch (e) {
    console.error('[treasury/transactions] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/treasury/deposit { amount }
 * Внести деньги в казну — доступно абсолютно любому игроку, списывается с
 * его личного кошелька (wallets.usd_balance).
 *
 * Списание с кошелька и зачисление в казну выполняются в одной транзакции
 * (BEGIN/COMMIT + FOR UPDATE на строке кошелька, по образцу wallet.js).
 * Раньше это были два отдельных query() без транзакции — при обрыве
 * соединения с БД между ними деньги списывались у игрока, но не долетали
 * до казны и исчезали безвозвратно.
 */
router.post('/deposit', async (req, res) => {
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  // Верхний предел убран: колонка balance — NUMERIC(18,2), так что суммы
  // намного больше 1 000 000 хранятся без проблем. Раньше жёсткий потолок
  // в 1 000 000 отклонял любой крупный перевод с невнятной ошибкой
  // 'invalid_amount', хотя ни личный баланс, ни казна этого не требовали.
  // Оставляем только базовую валидацию: конечное число и положительное.
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  // NUMERIC(18,2) хранит максимум 16 цифр целой части — защищаемся от
  // переполнения до похода в БД, а не после (иначе была бы ошибка 500).
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Блокируем строку кошелька, чтобы два параллельных депозита от одного
    // игрока не прочитали один и тот же баланс дважды до записи.
    const wRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (wRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }
    if (Number(wRes.rows[0].usd_balance) < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_personal_funds' });
    }

    const upd = await client.query(
      'UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1 RETURNING usd_balance',
      [req.user.uid, amount]
    );

    const treasuryUpd = await client.query(
      `UPDATE state_treasury SET balance = balance + $1, updated_at = now() WHERE id = 1 RETURNING balance`,
      [amount]
    );

    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_out', 'USD', $2, $3, $4)`,
      [req.user.uid, amount, 'Пополнение государственной казны', crypto.randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO state_treasury_transactions (user_id, kind, amount, note)
       VALUES ($1, 'deposit', $2, $3)`,
      [req.user.uid, amount, 'Пополнение казны']
    );

    await client.query('COMMIT');

    return res.json({
      ok: true,
      newBalance: Number(upd.rows[0].usd_balance),
      treasuryBalance: Number(treasuryUpd.rows[0].balance),
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[treasury/deposit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/treasury/withdraw { amount }
 * Снять деньги из казны себе в кошелёк — доступно только президенту
 * (users.is_president = true).
 *
 * Списание из казны и зачисление в кошелёк выполняются в одной транзакции
 * (как и в /deposit — см. комментарий там). Дополнительно теперь явно
 * проверяем, что у президента вообще есть строка в wallets, ДО списания
 * из казны: раньше при отсутствии строки UPDATE wallets возвращал 0 строк,
 * но это никак не проверялось — казна уже уменьшалась, а деньги никуда не
 * зачислялись и ответ всё равно выглядел успешным (newBalance тихо
 * подставлялся как 0 через `?.usd_balance || 0`).
 */
router.post('/withdraw', async (req, res) => {
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  // См. комментарий в /deposit: искусственный потолок 1 000 000 снят,
  // остаётся только базовая валидация + защита от переполнения NUMERIC(18,2).
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const meRes = await client.query('SELECT is_president FROM users WHERE id = $1', [req.user.uid]);
    if (!meRes.rows.length || !meRes.rows[0].is_president) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'president_only' });
    }

    // Блокируем строку кошелька президента и убеждаемся, что она вообще
    // существует, прежде чем трогать казну.
    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }

    const treasuryUpd = await client.query(
      'UPDATE state_treasury SET balance = balance - $1, updated_at = now() WHERE id = 1 AND balance >= $1 RETURNING balance',
      [amount]
    );
    if (treasuryUpd.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_treasury' });
    }

    const upd = await client.query(
      'UPDATE wallets SET usd_balance = usd_balance + $2 WHERE user_id = $1 RETURNING usd_balance',
      [req.user.uid, amount]
    );

    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_in', 'USD', $2, $3, $4)`,
      [req.user.uid, amount, 'Снятие из государственной казны', crypto.randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO state_treasury_transactions (user_id, kind, amount, note)
       VALUES ($1, 'withdraw', $2, $3)`,
      [req.user.uid, amount, 'Снятие из казны (президент)']
    );

    await client.query('COMMIT');

    return res.json({
      ok: true,
      newBalance: Number(upd.rows[0].usd_balance),
      treasuryBalance: Number(treasuryUpd.rows[0].balance),
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[treasury/withdraw] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
