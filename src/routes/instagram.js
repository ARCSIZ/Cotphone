const express = require('express');
const crypto = require('crypto');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');
const { deliver } = require('../phoneNotify');

const router = express.Router();

// Юзернейм Instagram: 3-20 символов, буквы/цифры/точки/подчёркивания,
// начинается с буквы или цифры.
const HANDLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._]{2,19}$/;

// Разрешаем в качестве avatarUrl/imageUrl только относительные пути вида
// "/api/upload/<id>.<ext>", которые реально выдаёт POST /api/upload/image —
// та же защита от XSS/произвольных внешних ссылок, что и в telegramClone.js.
const UPLOAD_URL_RE = /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/;
function isValidUploadUrl(v) {
  return typeof v === 'string' && UPLOAD_URL_RE.test(v);
}

function normalizeHandle(h) {
  return (h || '').trim().replace(/^@/, '');
}

/**
 * Гарантирует существование строки insta_profiles для пользователя.
 * Как и в auth.js для tg_profiles, вставляем временный handle, который клиент
 * обязан сменить на онбординге. Ретраим на редкую коллизию временного handle.
 * Отображаемое имя по умолчанию берём из users.tg_first_name.
 */
async function ensureProfile(userId) {
  const existing = await query(
    'SELECT user_id, display_name, handle, avatar_url, bio, onboarded FROM insta_profiles WHERE user_id = $1',
    [userId]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  const u = await query('SELECT tg_first_name FROM users WHERE id = $1', [userId]);
  const fallbackName = (u.rows[0] && u.rows[0].tg_first_name) || 'User';

  let inserted = false;
  let row = null;
  for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
    const tempHandle = 'u' + crypto.randomBytes(5).toString('hex').slice(0, 9);
    try {
      const { rows } = await query(
        `INSERT INTO insta_profiles (user_id, display_name, handle, onboarded)
         VALUES ($1, $2, $3, false)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
        [userId, fallbackName, tempHandle]
      );
      if (rows.length > 0) { row = rows[0]; inserted = true; }
    } catch (e) {
      if (e.code === '23505') continue; // коллизия временного handle — пробуем другой
      throw e;
    }
    // ON CONFLICT DO NOTHING вернул 0 строк — профиль успел создать параллельный
    // запрос, просто дочитываем его.
    if (!inserted) {
      const again = await query(
        'SELECT user_id, display_name, handle, avatar_url, bio, onboarded FROM insta_profiles WHERE user_id = $1',
        [userId]
      );
      if (again.rows.length > 0) { row = again.rows[0]; inserted = true; }
    }
  }
  if (!inserted) throw new Error('failed_to_ensure_insta_profile');
  return row;
}

// ────────────────────────────────────────────────────────────────
// ПРОФИЛЬ
// ────────────────────────────────────────────────────────────────

/** GET /api/instagram/profile — мой профиль (+ публикации, подписчики, подписки) */
router.get('/profile', requireAuth, async (req, res) => {
  try {
    const profile = await ensureProfile(req.user.uid);
    const cnt = await query(
      `SELECT
         (SELECT count(*) FROM insta_posts WHERE user_id = $1) AS posts,
         (SELECT count(*) FROM insta_follows WHERE followee_id = $1) AS followers,
         (SELECT count(*) FROM insta_follows WHERE follower_id = $1) AS following`,
      [req.user.uid]
    );
    return res.json({
      profile,
      postsCount: cnt.rows[0].posts,
      followersCount: cnt.rows[0].followers,
      followingCount: cnt.rows[0].following,
    });
  } catch (e) {
    console.error('[instagram/profile GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/instagram/onboard
 * body: { displayName: string, handle: string }
 * Первый запуск: пользователь придумывает имя и @юзернейм.
 */
router.post('/onboard', requireAuth, async (req, res) => {
  const displayName = (req.body?.displayName || '').trim().slice(0, 40);
  const handle = normalizeHandle(req.body?.handle);
  // Клиент может сразу приложить аватар, выбранный на онбординге.
  const avatarUrl = req.body?.avatarUrl || null;

  if (!displayName) return res.status(400).json({ error: 'display_name_required' });
  if (!HANDLE_RE.test(handle)) return res.status(400).json({ error: 'invalid_handle' });
  if (avatarUrl && !isValidUploadUrl(avatarUrl)) {
    return res.status(400).json({ error: 'invalid_avatar_url' });
  }

  try {
    // Регистрация (первый онбординг) разрешена только если у аккаунта есть
    // хотя бы один одобренный персонаж (gov_applications.status = 'approved').
    // Тех, кто уже прошёл онбординг раньше (до введения этого правила), это
    // не трогает — проверяем только на входе в сам онбординг.
    const approved = await query(
      `SELECT id FROM gov_applications WHERE persona_user_id = $1 AND status = 'approved' AND deleted_at IS NULL LIMIT 1`,
      [req.user.uid]
    );
    if (approved.rows.length === 0) {
      return res.status(403).json({ error: 'no_approved_character' });
    }

    await ensureProfile(req.user.uid);
    const taken = await query(
      'SELECT user_id FROM insta_profiles WHERE lower(handle) = lower($1) AND user_id != $2',
      [handle, req.user.uid]
    );
    if (taken.rows.length > 0) return res.status(409).json({ error: 'handle_taken' });

    const { rows } = avatarUrl
      ? await query(
        `UPDATE insta_profiles SET display_name = $2, handle = $3, avatar_url = $4, onboarded = true
         WHERE user_id = $1
         RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
        [req.user.uid, displayName, handle, avatarUrl]
      )
      : await query(
        `UPDATE insta_profiles SET display_name = $2, handle = $3, onboarded = true
         WHERE user_id = $1
         RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
        [req.user.uid, displayName, handle]
      );
    if (rows.length === 0) return res.status(404).json({ error: 'profile_not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[instagram/onboard] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/instagram/profile
 * body: { displayName?, handle?, avatarUrl?, bio? }
 */
router.patch('/profile', requireAuth, async (req, res) => {
  const fields = [];
  const values = [];
  let idx = 2;

  if (req.body?.displayName !== undefined) {
    const v = (req.body.displayName || '').trim().slice(0, 40);
    if (!v) return res.status(400).json({ error: 'display_name_required' });
    fields.push(`display_name = $${idx++}`);
    values.push(v);
  }
  if (req.body?.handle !== undefined) {
    const v = normalizeHandle(req.body.handle);
    if (!HANDLE_RE.test(v)) return res.status(400).json({ error: 'invalid_handle' });
    try {
      const taken = await query(
        'SELECT user_id FROM insta_profiles WHERE lower(handle) = lower($1) AND user_id != $2',
        [v, req.user.uid]
      );
      if (taken.rows.length > 0) return res.status(409).json({ error: 'handle_taken' });
    } catch (e) {
      console.error('[instagram/profile PATCH] handle check error:', e);
      return res.status(500).json({ error: 'server_error' });
    }
    fields.push(`handle = $${idx++}`);
    values.push(v);
  }
  if (req.body?.avatarUrl !== undefined) {
    const v = req.body.avatarUrl;
    if (v !== null && !isValidUploadUrl(v)) {
      return res.status(400).json({ error: 'invalid_avatar_url' });
    }
    fields.push(`avatar_url = $${idx++}`);
    values.push(v);
  }
  if (req.body?.bio !== undefined) {
    fields.push(`bio = $${idx++}`);
    values.push(String(req.body.bio).slice(0, 150));
  }

  if (fields.length === 0) return res.status(400).json({ error: 'nothing_to_update' });

  try {
    const { rows } = await query(
      `UPDATE insta_profiles SET ${fields.join(', ')} WHERE user_id = $1
       RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
      [req.user.uid, ...values]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[instagram/profile PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/instagram/users/:userId — публичный профиль пользователя (+ публикации, подписчики) */
router.get('/users/:userId', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  try {
    const { rows } = await query(
      `SELECT p.user_id, p.display_name, p.handle, p.avatar_url, p.bio,
              (SELECT count(*) FROM insta_posts ip WHERE ip.user_id = p.user_id) AS posts_count,
              (SELECT count(*) FROM insta_follows f WHERE f.followee_id = p.user_id) AS followers_count,
              (SELECT count(*) FROM insta_follows f WHERE f.follower_id = p.user_id) AS following_count,
              EXISTS(
                SELECT 1 FROM insta_follows f
                WHERE f.follower_id = $2 AND f.followee_id = p.user_id
              ) AS followed_by_me
       FROM insta_profiles p WHERE p.user_id = $1`,
      [targetId, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[instagram/users GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/instagram/users/:userId/posts — публикации пользователя (сетка профиля) */
router.get('/users/:userId/posts', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  const limit = Math.min(parseInt(req.query.limit, 10) || 60, 100);
  try {
    const { rows } = await query(
      `SELECT id, image_url, caption, created_at,
              (SELECT count(*) FROM insta_likes l WHERE l.post_id = p.id) AS like_count,
              (SELECT count(*) FROM insta_comments c WHERE c.post_id = p.id) AS comment_count
       FROM insta_posts p WHERE p.user_id = $1
       ORDER BY id DESC LIMIT $2`,
      [targetId, limit]
    );
    return res.json({ posts: rows });
  } catch (e) {
    console.error('[instagram/user posts] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПОДПИСКИ
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/instagram/users/:userId/follow — подписаться на пользователя.
 * Идемпотентно: повторный вызов на уже подписанного просто вернёт текущее состояние.
 */
router.post('/users/:userId/follow', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  if (targetId === req.user.uid) return res.status(400).json({ error: 'cannot_follow_self' });

  try {
    const target = await query('SELECT user_id FROM insta_profiles WHERE user_id = $1', [targetId]);
    if (target.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    // Подписываться может только тот, кто сам прошёл онбординг в Instagram.
    const me = await ensureProfile(req.user.uid);
    if (!me.onboarded) return res.status(403).json({ error: 'not_onboarded' });

    try {
      await query(
        'INSERT INTO insta_follows (follower_id, followee_id) VALUES ($1, $2)',
        [req.user.uid, targetId]
      );
    } catch (e) {
      if (e.code !== '23505') throw e; // 23505 = уже подписан, гонка — ок, продолжаем
    }

    const { rows } = await query('SELECT count(*) AS n FROM insta_follows WHERE followee_id = $1', [targetId]);
    return res.json({ following: true, followersCount: rows[0].n });
  } catch (e) {
    console.error('[instagram/follow] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/instagram/users/:userId/follow — отписаться от пользователя */
router.delete('/users/:userId/follow', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });

  try {
    await query(
      'DELETE FROM insta_follows WHERE follower_id = $1 AND followee_id = $2',
      [req.user.uid, targetId]
    );
    const { rows } = await query('SELECT count(*) AS n FROM insta_follows WHERE followee_id = $1', [targetId]);
    return res.json({ following: false, followersCount: rows[0].n });
  } catch (e) {
    console.error('[instagram/unfollow] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// Общий SELECT для списков подписчиков/подписок: профиль + подписан ли я сам на этого человека.
const FOLLOW_LIST_SELECT = `
  SELECT pr.user_id, pr.display_name, pr.handle, pr.avatar_url,
         EXISTS(
           SELECT 1 FROM insta_follows f2
           WHERE f2.follower_id = $1 AND f2.followee_id = pr.user_id
         ) AS followed_by_me`;

/** GET /api/instagram/users/:userId/followers — список подписчиков пользователя */
router.get('/users/:userId/followers', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  try {
    const { rows } = await query(
      `${FOLLOW_LIST_SELECT}
       FROM insta_follows f
       JOIN insta_profiles pr ON pr.user_id = f.follower_id
       WHERE f.followee_id = $2
       ORDER BY f.created_at DESC
       LIMIT $3 OFFSET $4`,
      [req.user.uid, targetId, limit, offset]
    );
    return res.json({ users: rows });
  } catch (e) {
    console.error('[instagram/followers] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/instagram/users/:userId/following — на кого подписан пользователь */
router.get('/users/:userId/following', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  try {
    const { rows } = await query(
      `${FOLLOW_LIST_SELECT}
       FROM insta_follows f
       JOIN insta_profiles pr ON pr.user_id = f.followee_id
       WHERE f.follower_id = $2
       ORDER BY f.created_at DESC
       LIMIT $3 OFFSET $4`,
      [req.user.uid, targetId, limit, offset]
    );
    return res.json({ users: rows });
  } catch (e) {
    console.error('[instagram/following] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ЛЕНТА И ПОСТЫ
// ────────────────────────────────────────────────────────────────

// Общий SELECT поста с данными автора и счётчиками.
// Раньше здесь было 4 отдельных коррелированных подзапроса на каждую строку —
// на ленте из 10-30 постов набегало 40-120 обращений к БД на один ответ.
// LATERAL JOIN даёт тот же план выполнения, что и раньше (агрегат считается
// отдельно для каждого поста, используя индекс по post_id), но Postgres
// выполняет его как часть единого плана запроса, а не как самостоятельные
// подзапросы в SELECT-списке — на практике заметно быстрее засчёт лучшего
// использования индекса и меньших накладных расходов на каждую строку.
const POST_SELECT = `
  SELECT p.id, p.user_id, p.image_url, p.caption, p.created_at,
         pr.display_name, pr.handle, pr.avatar_url,
         COALESCE(lc.n, 0) AS like_count,
         COALESCE(cc.n, 0) AS comment_count,
         COALESCE(vc.n, 0) AS view_count,
         (my.liked IS NOT NULL) AS liked_by_me
  FROM insta_posts p
  JOIN insta_profiles pr ON pr.user_id = p.user_id
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM insta_likes l WHERE l.post_id = p.id) lc ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM insta_comments c WHERE c.post_id = p.id) cc ON true
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM insta_views v WHERE v.post_id = p.id) vc ON true
  LEFT JOIN LATERAL (SELECT 1 AS liked FROM insta_likes l WHERE l.post_id = p.id AND l.user_id = $1) my ON true`;

/**
 * GET /api/instagram/feed?before=<id>&limit=10
 * Все посты всех пользователей, от самых новых к самым старым (без рекомендаций).
 */
router.get('/feed', requireAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 10, 30);
  const before = req.query.before ? parseInt(req.query.before, 10) : null;
  try {
    const params = [req.user.uid];
    let where = '';
    if (before) {
      params.push(before);
      where = ` WHERE p.id < $${params.length}`;
    }
    params.push(limit);
    const { rows } = await query(
      `${POST_SELECT}${where} ORDER BY p.id DESC LIMIT $${params.length}`,
      params
    );
    return res.json({ posts: rows });
  } catch (e) {
    console.error('[instagram/feed] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/instagram/posts/:id — один пост (экран комментариев) */
router.get('/posts/:id', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const { rows } = await query(`${POST_SELECT} WHERE p.id = $2`, [req.user.uid, postId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ post: rows[0] });
  } catch (e) {
    console.error('[instagram/post GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/instagram/posts
 * body: { imageUrl?: string, caption?: string } — нужно хотя бы что-то одно.
 */
router.post('/posts', requireAuth, async (req, res) => {
  const caption = (req.body?.caption || '').trim().slice(0, 2200);
  const imageUrl = req.body?.imageUrl || null;

  if (!caption && !imageUrl) return res.status(400).json({ error: 'empty_post' });
  if (imageUrl && !isValidUploadUrl(imageUrl)) {
    return res.status(400).json({ error: 'invalid_image_url' });
  }

  try {
    const profile = await ensureProfile(req.user.uid);
    if (!profile.onboarded) return res.status(403).json({ error: 'not_onboarded' });

    const { rows } = await query(
      `INSERT INTO insta_posts (user_id, image_url, caption) VALUES ($1, $2, $3)
       RETURNING id, user_id, image_url, caption, created_at`,
      [req.user.uid, imageUrl, caption || null]
    );
    const post = rows[0];
    post.display_name = profile.display_name;
    post.handle = profile.handle;
    post.avatar_url = profile.avatar_url;
    post.like_count = '0';
    post.comment_count = '0';
    post.view_count = '0';
    post.liked_by_me = false;
    return res.status(201).json({ post });
  } catch (e) {
    console.error('[instagram/posts POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/instagram/posts/:id — удалить свой пост (вместе с лайками/комментами) */
router.delete('/posts/:id', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const { rows } = await query(
      'DELETE FROM insta_posts WHERE id = $1 AND user_id = $2 RETURNING id',
      [postId, req.user.uid]
    );
    if (rows.length === 0) {
      const exists = await query('SELECT id FROM insta_posts WHERE id = $1', [postId]);
      if (exists.rows.length > 0) return res.status(403).json({ error: 'not_your_post' });
      return res.status(404).json({ error: 'not_found' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[instagram/posts DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/instagram/posts/:id/view — засчитать просмотр (один раз на пользователя) */
router.post('/posts/:id/view', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const exists = await query('SELECT id FROM insta_posts WHERE id = $1', [postId]);
    if (exists.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    await query(
      `INSERT INTO insta_views (post_id, user_id) VALUES ($1, $2)
       ON CONFLICT (post_id, user_id) DO NOTHING`,
      [postId, req.user.uid]
    );
    const { rows } = await query('SELECT count(*) AS n FROM insta_views WHERE post_id = $1', [postId]);
    return res.json({ viewCount: rows[0].n });
  } catch (e) {
    console.error('[instagram/view] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/instagram/posts/:id/like — поставить/снять лайк (toggle) */
/**
 * Уведомление автору поста о лайке/комментарии (телефон + бот).
 * Себе не шлём; лайк от того же человека на тот же пост — не чаще раза в 6 часов,
 * чтобы «лайк-снял-лайк» не спамил.
 */
async function notifyPostOwner(postId, fromUserId, kind, commentText) {
  try {
    const { rows } = await query(
      `SELECT p.user_id AS owner_id, pr.display_name, pr.handle
       FROM insta_posts p
       LEFT JOIN insta_profiles pr ON pr.user_id = $2
       WHERE p.id = $1`,
      [postId, fromUserId]
    );
    const r = rows[0];
    if (!r || r.owner_id === fromUserId) return;
    if (kind === 'like') {
      const dup = await query(
        `SELECT 1 FROM phone_notifications
         WHERE user_id = $1 AND app = 'instagram' AND data->>'kind' = 'like'
           AND data->>'postId' = $2 AND data->>'fromUserId' = $3
           AND created_at > now() - interval '6 hours' LIMIT 1`,
        [r.owner_id, String(postId), String(fromUserId)]
      );
      if (dup.rows.length) return;
    }
    const who = r.display_name || (r.handle ? '@' + r.handle : 'Кто-то');
    const safe = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const isLike = kind === 'like';
    await deliver({
      userId: r.owner_id,
      category: 'instagram',
      app: 'instagram',
      title: 'Instagram',
      body: isLike ? `${who} нравится ваша публикация` : `${who} прокомментировал(а): ${String(commentText || '').slice(0, 150)}`,
      data: { kind, postId: String(postId), fromUserId: String(fromUserId) },
      botText: isLike
        ? `<b>Instagram</b>\n\n${safe(who)} нравится ваша публикация.`
        : `<b>Instagram</b>\n\n${safe(who)} прокомментировал(а) вашу публикацию:\n<i>${safe(String(commentText || '').slice(0, 300))}</i>`,
    });
  } catch (e) {
    console.error('[instagram] notifyPostOwner failed:', e.message);
  }
}

router.post('/posts/:id/like', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const exists = await query('SELECT id FROM insta_posts WHERE id = $1', [postId]);
    if (exists.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    const liked = await query(
      'SELECT 1 FROM insta_likes WHERE post_id = $1 AND user_id = $2',
      [postId, req.user.uid]
    );

    let isLiked;
    if (liked.rows.length > 0) {
      await query('DELETE FROM insta_likes WHERE post_id = $1 AND user_id = $2', [postId, req.user.uid]);
      isLiked = false;
    } else {
      try {
        await query('INSERT INTO insta_likes (post_id, user_id) VALUES ($1, $2)', [postId, req.user.uid]);
        isLiked = true;
      } catch (e) {
        if (e.code === '23505') isLiked = true; // гонка: лайк уже успел поставиться
        else throw e;
      }
    }

    const { rows } = await query('SELECT count(*) AS n FROM insta_likes WHERE post_id = $1', [postId]);
    if (isLiked && liked.rows.length === 0) setImmediate(() => notifyPostOwner(postId, req.user.uid, 'like'));
    return res.json({ liked: isLiked, likeCount: rows[0].n });
  } catch (e) {
    console.error('[instagram/like] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// КОММЕНТАРИИ
// ────────────────────────────────────────────────────────────────

/** GET /api/instagram/posts/:id/comments — все комментарии поста (старые сверху) */
router.get('/posts/:id/comments', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const { rows } = await query(
      `SELECT c.id, c.text, c.created_at,
              pr.user_id, pr.handle, pr.display_name, pr.avatar_url
       FROM insta_comments c
       JOIN insta_profiles pr ON pr.user_id = c.user_id
       WHERE c.post_id = $1
       ORDER BY c.id ASC
       LIMIT 500`,
      [postId]
    );
    return res.json({ comments: rows });
  } catch (e) {
    console.error('[instagram/comments GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/instagram/posts/:id/comments — body: { text } */
router.post('/posts/:id/comments', requireAuth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  const text = (req.body?.text || '').trim().slice(0, 1000);
  if (!postId) return res.status(400).json({ error: 'invalid_post_id' });
  if (!text) return res.status(400).json({ error: 'empty_comment' });

  try {
    const profile = await ensureProfile(req.user.uid);
    if (!profile.onboarded) return res.status(403).json({ error: 'not_onboarded' });

    const exists = await query('SELECT id FROM insta_posts WHERE id = $1', [postId]);
    if (exists.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    const { rows } = await query(
      `INSERT INTO insta_comments (post_id, user_id, text) VALUES ($1, $2, $3)
       RETURNING id, text, created_at`,
      [postId, req.user.uid, text]
    );
    const comment = rows[0];
    comment.user_id = req.user.uid;
    comment.handle = profile.handle;
    comment.display_name = profile.display_name;
    comment.avatar_url = profile.avatar_url;
    setImmediate(() => notifyPostOwner(postId, req.user.uid, 'comment', text));
    return res.status(201).json({ comment });
  } catch (e) {
    console.error('[instagram/comments POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/instagram/comments/:id — удалить свой комментарий */
router.delete('/comments/:id', requireAuth, async (req, res) => {
  const commentId = parseInt(req.params.id, 10);
  if (!commentId) return res.status(400).json({ error: 'invalid_comment_id' });
  try {
    const { rows } = await query(
      'DELETE FROM insta_comments WHERE id = $1 AND user_id = $2 RETURNING id, post_id',
      [commentId, req.user.uid]
    );
    if (rows.length === 0) {
      const exists = await query('SELECT id FROM insta_comments WHERE id = $1', [commentId]);
      if (exists.rows.length > 0) return res.status(403).json({ error: 'not_your_comment' });
      return res.status(404).json({ error: 'not_found' });
    }
    return res.json({ ok: true, postId: rows[0].post_id });
  } catch (e) {
    console.error('[instagram/comments DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});


// ════════════════════════════════════════════════════════════════
// DIRECT — личные сообщения (как в Instagram): треды, сообщения,
// «поделиться публикацией». Удалённые сообщения остаются для админов.
// ════════════════════════════════════════════════════════════════
async function igThreadFor(a, b) {
  const x = Math.min(a, b), y = Math.max(a, b);
  const ex = await query('SELECT id FROM insta_dm_threads WHERE user_a = $1 AND user_b = $2', [x, y]);
  if (ex.rows.length) return Number(ex.rows[0].id);
  const ins = await query('INSERT INTO insta_dm_threads (user_a, user_b) VALUES ($1, $2) ON CONFLICT (user_a, user_b) DO UPDATE SET user_a = EXCLUDED.user_a RETURNING id', [x, y]);
  return Number(ins.rows[0].id);
}
async function igThreadMember(threadId, uid) {
  const { rows } = await query('SELECT * FROM insta_dm_threads WHERE id = $1 AND (user_a = $2 OR user_b = $2)', [threadId, uid]);
  return rows[0] || null;
}
const IG_MSG_SELECT = `SELECT m.id, m.thread_id, m.sender_id, m.text, m.post_id, m.created_at, m.read_at,
    p.image_url AS post_image, p.caption AS post_caption, pp.handle AS post_handle
  FROM insta_dm_messages m
  LEFT JOIN insta_posts p ON p.id = m.post_id
  LEFT JOIN insta_profiles pp ON pp.user_id = p.user_id`;

/** GET /api/instagram/dm — список диалогов */
router.get('/dm', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT t.id AS thread_id, o.user_id AS other_id, o.handle AS other_handle, o.display_name AS other_name, o.avatar_url AS other_avatar,
              lm.text AS last_text, lm.post_id AS last_post, lm.sender_id AS last_sender, lm.created_at AS last_at,
              (SELECT count(*)::int FROM insta_dm_messages x WHERE x.thread_id = t.id AND x.sender_id <> $1 AND x.read_at IS NULL AND x.deleted_at IS NULL) AS unread
       FROM insta_dm_threads t
       JOIN insta_profiles o ON o.user_id = CASE WHEN t.user_a = $1 THEN t.user_b ELSE t.user_a END
       LEFT JOIN LATERAL (SELECT * FROM insta_dm_messages m WHERE m.thread_id = t.id AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 1) lm ON true
       WHERE (t.user_a = $1 OR t.user_b = $1) AND lm.id IS NOT NULL
       ORDER BY lm.created_at DESC`,
      [req.user.uid]
    );
    return res.json({ threads: rows });
  } catch (e) {
    console.error('[instagram/dm] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/instagram/dm/open { userId } — найти/создать диалог */
router.post('/dm/open', requireAuth, async (req, res) => {
  const other = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(other) || other === Number(req.user.uid)) return res.status(400).json({ error: 'invalid_user' });
  try {
    const ex = await query('SELECT user_id, handle, display_name, avatar_url FROM insta_profiles WHERE user_id = $1', [other]);
    if (!ex.rows.length) return res.status(404).json({ error: 'user_not_found' });
    const threadId = await igThreadFor(Number(req.user.uid), other);
    return res.json({ threadId, other: ex.rows[0] });
  } catch (e) {
    console.error('[instagram/dm/open] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/instagram/dm/:threadId/messages?before= */
router.get('/dm/:threadId(\\d+)/messages', requireAuth, async (req, res) => {
  const threadId = parseInt(req.params.threadId, 10);
  const before = parseInt(req.query.before, 10) || null;
  try {
    const t = await igThreadMember(threadId, req.user.uid);
    if (!t) return res.status(403).json({ error: 'not_a_member' });
    const params = [threadId];
    let sql = `${IG_MSG_SELECT} WHERE m.thread_id = $1 AND m.deleted_at IS NULL`;
    if (before) { params.push(before); sql += ` AND m.id < $2`; }
    sql += ' ORDER BY m.id DESC LIMIT 60';
    const { rows } = await query(sql, params);
    await query('UPDATE insta_dm_messages SET read_at = now() WHERE thread_id = $1 AND sender_id <> $2 AND read_at IS NULL', [threadId, req.user.uid]);
    const otherId = Number(t.user_a) === Number(req.user.uid) ? t.user_b : t.user_a;
    const o = await query('SELECT user_id, handle, display_name, avatar_url FROM insta_profiles WHERE user_id = $1', [otherId]);
    return res.json({ messages: rows.reverse(), other: o.rows[0] || null });
  } catch (e) {
    console.error('[instagram/dm/messages] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/instagram/dm/:threadId/messages { text?, postId? } */
router.post('/dm/:threadId(\\d+)/messages', requireAuth, async (req, res) => {
  const threadId = parseInt(req.params.threadId, 10);
  const text = String(req.body?.text || '').trim().slice(0, 2000);
  const postId = req.body?.postId ? parseInt(req.body.postId, 10) : null;
  if (!text && !postId) return res.status(400).json({ error: 'empty_message' });
  try {
    const t = await igThreadMember(threadId, req.user.uid);
    if (!t) return res.status(403).json({ error: 'not_a_member' });
    if (postId) {
      const p = await query('SELECT id FROM insta_posts WHERE id = $1', [postId]);
      if (!p.rows.length) return res.status(404).json({ error: 'post_not_found' });
    }
    const ins = await query('INSERT INTO insta_dm_messages (thread_id, sender_id, text, post_id) VALUES ($1, $2, $3, $4) RETURNING id', [threadId, req.user.uid, text || null, postId]);
    const { rows } = await query(`${IG_MSG_SELECT} WHERE m.id = $1`, [ins.rows[0].id]);
    const message = rows[0];
    const otherId = Number(t.user_a) === Number(req.user.uid) ? Number(t.user_b) : Number(t.user_a);
    try { require('../ws/hub').sendTo(otherId, { type: 'ig-dm', threadId, message }); } catch (e) { /* noop */ }
    const me = await query('SELECT handle FROM insta_profiles WHERE user_id = $1', [req.user.uid]);
    const handle = me.rows[0] ? me.rows[0].handle : 'пользователь';
    deliver({
      userId: otherId, category: 'instagram', app: 'instagram', group: 'igdm:' + threadId,
      title: handle, body: text || 'Поделился(-ась) публикацией', data: { threadId },
      botText: `<b>Instagram · ${handle}</b>\n${(text || 'Поделился(-ась) публикацией').replace(/</g, '&lt;')}`,
    }).catch(() => {});
    return res.status(201).json({ message });
  } catch (e) {
    console.error('[instagram/dm/send] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/instagram/dm/messages/:id — удалить своё сообщение */
router.delete('/dm/messages/:id(\\d+)', requireAuth, async (req, res) => {
  try {
    const { rows } = await query('UPDATE insta_dm_messages SET deleted_at = now() WHERE id = $1 AND sender_id = $2 AND deleted_at IS NULL RETURNING thread_id', [parseInt(req.params.id, 10), req.user.uid]);
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    const t = await query('SELECT user_a, user_b FROM insta_dm_threads WHERE id = $1', [rows[0].thread_id]);
    const tt = t.rows[0];
    if (tt) {
      const otherId = Number(tt.user_a) === Number(req.user.uid) ? Number(tt.user_b) : Number(tt.user_a);
      try { require('../ws/hub').sendTo(otherId, { type: 'ig-dm-deleted', threadId: Number(rows[0].thread_id), messageId: parseInt(req.params.id, 10) }); } catch (e) { /* noop */ }
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[instagram/dm/delete] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
