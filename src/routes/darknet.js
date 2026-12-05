const express = require('express');
const { requireAuth, requireApprovedCharacter } = require('../middleware/auth');
const { query } = require('../db/pool');

const router = express.Router();
router.use(requireAuth);
router.use(requireApprovedCharacter);

const CATEGORIES = new Set(['other', 'documents', 'electronics', 'services', 'vehicles', 'weapons', 'valuables']);
const MAX_TITLE_LEN = 80;
const MAX_DESC_LEN = 1500;
const UPLOAD_URL_RE = /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/;

function isValidImage(v) {
  return v == null || (typeof v === 'string' && UPLOAD_URL_RE.test(v));
}

/**
 * GET /api/darknet/listings — публичная лента активных объявлений (последние сверху).
 * Продавец показывается ИСКЛЮЧИТЕЛЬНО через профиль Telegram-клона (tg_profiles):
 * никнейм (display_name), @handle клона и avatar_url клона. Реальные ФИО персонажа
 * (gov_applications.full_name), реальный tg_username/tg_first_name и настоящий Telegram
 * никогда сюда не должны попадать — даркнет обязан быть анонимным и вести только
 * во внутренний клон мессенджера, а не в реальный Telegram.
 */
router.get('/listings', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT l.id, l.title, l.description, l.price, l.category, l.image_url,
              l.status, l.created_at,
              l.seller_id, p.handle AS tg_handle, p.display_name AS tg_display_name,
              p.avatar_url AS tg_avatar_url
       FROM darknet_listings l
       LEFT JOIN tg_profiles p ON p.user_id = l.seller_id AND p.onboarded = true
       WHERE l.status = 'active'
       ORDER BY l.created_at DESC
       LIMIT 200`
    );
    return res.json({
      listings: rows.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        price: Number(r.price),
        category: r.category,
        imageUrl: r.image_url,
        createdAt: r.created_at,
        sellerId: r.seller_id,
        sellerHandle: r.tg_handle || null,
        sellerName: r.tg_display_name || 'Аноним',
        sellerAvatarUrl: r.tg_avatar_url || null,
        isMine: r.seller_id === req.user.uid,
      })),
    });
  } catch (e) {
    console.error('[darknet/listings GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/darknet/my — мои объявления (включая проданные/снятые, для управления). */
router.get('/my', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, title, description, price, category, image_url, status, created_at
       FROM darknet_listings
       WHERE seller_id = $1
       ORDER BY created_at DESC
       LIMIT 200`,
      [req.user.uid]
    );
    return res.json({
      listings: rows.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        price: Number(r.price),
        category: r.category,
        imageUrl: r.image_url,
        status: r.status,
        createdAt: r.created_at,
      })),
    });
  } catch (e) {
    console.error('[darknet/my] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/darknet/listings { title, description, price, category, imageUrl } */
router.post('/listings', async (req, res) => {
  const title = (req.body?.title || '').toString().trim();
  const description = (req.body?.description || '').toString().trim();
  const price = Math.round(Number(req.body?.price) * 100) / 100;
  const category = CATEGORIES.has(req.body?.category) ? req.body.category : 'other';
  const imageUrl = req.body?.imageUrl || null;

  if (!title || title.length > MAX_TITLE_LEN) {
    return res.status(400).json({ error: 'invalid_title' });
  }
  if (description.length > MAX_DESC_LEN) {
    return res.status(400).json({ error: 'invalid_description' });
  }
  if (!Number.isFinite(price) || price <= 0 || price >= 1e16) {
    return res.status(400).json({ error: 'invalid_price' });
  }
  if (!isValidImage(imageUrl)) {
    return res.status(400).json({ error: 'invalid_image' });
  }

  try {
    // Публиковать объявление можно только имея готовый профиль в Telegram-клоне
    // (tg_profiles.onboarded = true) — иначе покупателю физически некуда написать
    // (нет @handle клона), а молча публиковать "контактный тупик" хуже, чем явно
    // попросить пройти онбординг в клоне Telegram перед тем, как выставлять товар.
    const pRes = await query('SELECT handle FROM tg_profiles WHERE user_id = $1 AND onboarded = true', [req.user.uid]);
    if (!pRes.rows.length || !pRes.rows[0].handle) {
      return res.status(400).json({ error: 'no_telegram_clone_profile' });
    }

    const { rows } = await query(
      `INSERT INTO darknet_listings (seller_id, title, description, price, category, image_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, created_at`,
      [req.user.uid, title, description, price, category, imageUrl]
    );
    return res.json({ ok: true, id: rows[0].id, createdAt: rows[0].created_at });
  } catch (e) {
    console.error('[darknet/listings POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** PATCH /api/darknet/listings/:id { status: 'sold' | 'active' | 'removed' } — только владелец. */
router.patch('/listings/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (!['sold', 'active', 'removed'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  try {
    const { rows } = await query(
      `UPDATE darknet_listings SET status = $2 WHERE id = $1 AND seller_id = $3 RETURNING id, status`,
      [id, status, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true, status: rows[0].status });
  } catch (e) {
    console.error('[darknet/listings PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/darknet/listings/:id — только владелец. */
router.delete('/listings/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const { rowCount } = await query(
      'DELETE FROM darknet_listings WHERE id = $1 AND seller_id = $2',
      [id, req.user.uid]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[darknet/listings DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
