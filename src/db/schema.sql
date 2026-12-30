-- ============================================================
-- USA.gov Suite — единая схема БД (Postgres)
-- Покрывает: Auth, USA.gov (анкеты), Admin, Wallet, Telegram-clone
-- ============================================================

-- Пользователи. Один пользователь = один Telegram-аккаунт (реальный, из Mini App).
-- tg_id — настоящий Telegram user ID (BIGINT, из initData).
CREATE TABLE IF NOT EXISTS users (
  id             BIGSERIAL PRIMARY KEY,
  tg_id          BIGINT UNIQUE NOT NULL,
  tg_first_name  TEXT,
  tg_last_name   TEXT,
  tg_username    TEXT,              -- реальный @username из Telegram (может быть NULL)
  is_admin       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- РОЛИ АДМИНИСТРАЦИИ (иерархия)
-- role: 'user' | 'admin' | 'owner' | 'tech_admin'
-- is_admin (выше) остаётся для обратной совместимости со старым кодом
-- (означает "role != user"), но реальные права проверяются по role.
-- Иерархия прав (кто кому может выдавать роли) реализована в коде
-- (см. backend-etap3/src/roles.js), а не в БД.
-- banned_until: если не NULL и в будущем — пользователь забанен бессрочно
-- (используем NULL = не забанен, а не отдельный BOOLEAN, чтобы в будущем
-- было легко сделать временные баны без миграции).
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role) WHERE role != 'user';

-- Единственный источник "жёстко прошитого" тех-админа: конкретный tg_id получает
-- role='tech_admin' автоматически при каждом логине (см. routes/auth.js), поэтому
-- эту роль нельзя "потерять", даже если её случайно снимут в БД напрямую.
-- Существующие is_admin=true пользователи (старые данные) один раз мигрируются в role='admin',
-- если у них ещё не проставлена никакая роль.
UPDATE users SET role = 'admin' WHERE is_admin = TRUE AND role = 'user';

-- ============================================================
-- АНТИ-МАССОВЫЙ-СНОС ЗАЩИТА (auto-demotion safeguard)
-- Если owner/admin/tech_admin удаляет 10+ ОДОБРЕННЫХ персонажей за 60 секунд —
-- это похоже либо на взлом аккаунта, либо на злонамеренный/ошибочный массовый
-- снос анкет игроков, а не на обычную модерацию. См. подробности в
-- routes/admin.js (checkMassDeleteSafeguard). role_locked=TRUE полностью
-- отключает автоматическое присвоение роли при логине (в т.ч. жёстко
-- прошитому tech_admin из routes/auth.js) — снять блокировку можно
-- ТОЛЬКО вручную, прямым SQL из консоли Railway, никакого API-эндпоинта
-- для этого нет и не будет:
--   UPDATE users SET role = 'tech_admin', role_locked = FALSE, role_locked_at = NULL,
--                     role_locked_reason = NULL WHERE tg_id = <tg_id>;
-- (для owner/admin — тем же UPDATE, но с нужной ролью, например 'owner').
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS role_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS role_locked_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS role_locked_reason TEXT;

-- Журнал изменений ролей/банов — для истории "кто кому что выдал/забрал"
CREATE TABLE IF NOT EXISTS admin_action_log (
  id             BIGSERIAL PRIMARY KEY,
  actor_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  target_id      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action         TEXT NOT NULL,   -- 'grant_role' | 'revoke_role' | 'ban' | 'unban' | 'balance_add' | 'balance_remove' | 'delete_character'
  details        JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_log_created ON admin_action_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_log_target ON admin_action_log(target_id, created_at DESC);

-- ============================================================
-- TELEGRAM-CLONE (фейковый мессенджер внутри приложения)
-- Отдельный "аккаунт" со своим никнеймом/юзернеймом — НЕ настоящий telegram username.
-- ============================================================
CREATE TABLE IF NOT EXISTS tg_profiles (
  user_id        BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name   TEXT NOT NULL,                 -- никнейм (видимое имя)
  handle         TEXT UNIQUE NOT NULL,           -- придуманный @юз, 3-10 букв/цифр/подчёркиваний
  avatar_url     TEXT,                           -- ссылка на загруженный аватар
  bio            TEXT DEFAULT '',                -- "о себе" (заменяет номер телефона)
  onboarded      BOOLEAN NOT NULL DEFAULT FALSE, -- прошёл ли экран "Добро пожаловать"
  is_online      BOOLEAN NOT NULL DEFAULT FALSE,
  last_online_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tg_chats (
  id             BIGSERIAL PRIMARY KEY,
  user_a         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_a, user_b)
);
-- Инвариант: user_a < user_b всегда (упорядочиваем в коде), чтобы не было дублей чата в обе стороны.

CREATE TABLE IF NOT EXISTS tg_messages (
  id             BIGSERIAL PRIMARY KEY,
  chat_id        BIGINT NOT NULL REFERENCES tg_chats(id) ON DELETE CASCADE,
  sender_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text           TEXT,
  photo_url      TEXT,                -- если сообщение — фото (или фото+подпись через text)
  system         BOOLEAN NOT NULL DEFAULT FALSE, -- системное сообщение типа "Ваш аккаунт создан"
  sent_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at        TIMESTAMPTZ          -- NULL пока не прочитано получателем
);
CREATE INDEX IF NOT EXISTS idx_tg_messages_chat ON tg_messages(chat_id, sent_at);

CREATE TABLE IF NOT EXISTS tg_typing (
  chat_id        BIGINT NOT NULL,
  user_id        BIGINT NOT NULL,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, user_id)
);

-- ============================================================
-- INSTAGRAM-CLONE (фейковая соцсеть: посты, лайки, комментарии, просмотры)
-- Отдельный профиль со своим @юзернеймом — НЕ настоящий telegram username
-- и НЕ handle из tg_profiles (это два разных "приложения" со своими аккаунтами).
-- ============================================================
CREATE TABLE IF NOT EXISTS insta_profiles (
  user_id        BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name   TEXT NOT NULL,                 -- имя (видимое)
  handle         TEXT UNIQUE NOT NULL,           -- придуманный @юзернейм, 3-20 букв/цифр/._
  avatar_url     TEXT,                           -- ссылка на загруженный аватар
  bio            TEXT DEFAULT '',                -- "о себе"
  onboarded      BOOLEAN NOT NULL DEFAULT FALSE, -- прошёл ли экран создания аккаунта
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS insta_posts (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  image_url      TEXT,                           -- фото поста (пост может быть и без фото)
  caption        TEXT,                           -- подпись к посту
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_insta_posts_created ON insta_posts(id DESC);
CREATE INDEX IF NOT EXISTS idx_insta_posts_user ON insta_posts(user_id, id DESC);

CREATE TABLE IF NOT EXISTS insta_likes (
  post_id        BIGINT NOT NULL REFERENCES insta_posts(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_insta_likes_user ON insta_likes(user_id);

CREATE TABLE IF NOT EXISTS insta_comments (
  id             BIGSERIAL PRIMARY KEY,
  post_id        BIGINT NOT NULL REFERENCES insta_posts(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text           TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_insta_comments_post ON insta_comments(post_id, id);

-- Просмотры: одна строка = один уникальный пользователь посмотрел пост.
-- Счётчик просмотров поста = количество строк (повторные просмотры не накручиваются).
CREATE TABLE IF NOT EXISTS insta_views (
  post_id        BIGINT NOT NULL REFERENCES insta_posts(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

-- Подписки: follower_id подписан на followee_id (односторонняя связь, как в Instagram).
CREATE TABLE IF NOT EXISTS insta_follows (
  follower_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, followee_id),
  CONSTRAINT insta_follows_no_self CHECK (follower_id != followee_id)
);
-- Быстрый подсчёт/список "на кого Х подписан" уже покрыт PK (follower_id, followee_id).
-- Отдельный индекс нужен для обратного направления — "кто подписан на Х".
CREATE INDEX IF NOT EXISTS idx_insta_follows_followee ON insta_follows(followee_id, follower_id);

-- ============================================================
-- WALLET
-- ============================================================
CREATE TABLE IF NOT EXISTS wallets (
  user_id        BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  usd_balance    NUMERIC(18,2) NOT NULL DEFAULT 4500.00,  -- стартовый капитал персонажа $4500
  stars_balance  BIGINT NOT NULL DEFAULT 0,               -- баланс Telegram Stars (для покупки подарков/NFT)
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS stars_balance BIGINT NOT NULL DEFAULT 0;

-- Крипто-холдинги пользователя (сколько монет какой валюты у него есть)
CREATE TABLE IF NOT EXISTS crypto_holdings (
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol         TEXT NOT NULL,        -- 'BTC', 'ETH', 'USDT', 'SOL', ...
  amount         NUMERIC(28,10) NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, symbol)
);

-- Единая лента транзакций (для истории в UI): переводы USD, крипто-приём, swap
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- чья лента (запись дублируется для обеих сторон перевода)
  kind           TEXT NOT NULL,        -- 'transfer_out' | 'transfer_in' | 'crypto_receive' | 'swap' | 'admin_adjust'
  counterparty_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  asset          TEXT NOT NULL,        -- 'USD' or symbol like 'BTC'
  amount         NUMERIC(28,10) NOT NULL,   -- всегда положительное число; знак определяется kind
  note           TEXT,
  tx_hash        TEXT,                 -- внутриигровой "хэш транзакции" для антуража (см. routes/wallet.js genTxHash)
  status         TEXT NOT NULL DEFAULT 'completed', -- 'completed' | 'pending' | 'failed' — сейчас всегда completed, задел на будущее
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Миграция для существующих БД (initSchema выполняется при каждом старте, но
-- CREATE TABLE IF NOT EXISTS не добавляет колонки в уже существующую таблицу).
-- ВАЖНО: эти ALTER-ы должны идти до CREATE INDEX ниже — на старых БД, где таблица
-- уже существовала без этих колонок, CREATE TABLE IF NOT EXISTS их не создаст,
-- и индекс на tx_hash упадёт с "column does not exist", если колонки ещё нет.
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS tx_hash TEXT;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed';

CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON wallet_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_hash ON wallet_transactions(tx_hash);

-- Бэкфилл: у транзакций, созданных до появления tx_hash, генерируем хэш из id/created_at,
-- чтобы старые записи в Activity тоже открывались с корректным хэшем, а не оставались пустыми.
UPDATE wallet_transactions
SET tx_hash = '0x' || encode(sha256((id::text || created_at::text)::bytea), 'hex')
WHERE tx_hash IS NULL;

-- ============================================================
-- NFT (подарки в стиле Telegram Gifts — покупаются за Telegram Stars,
-- отображаются в разделе "Подарки" профиля Telegram-clone и списком в кошельке)
-- ============================================================

-- Каталог доступных NFT-моделей. Пока только Plush Pepe, но таблица
-- сделана универсальной, чтобы позже добавить другие подарки без миграций кода.
CREATE TABLE IF NOT EXISTS nft_catalog (
  id             TEXT PRIMARY KEY,           -- слаг модели, напр. 'plush_pepe'
  name           TEXT NOT NULL,               -- отображаемое имя, напр. 'Plush Pepe'
  price_usd      NUMERIC(18,2) NOT NULL,      -- цена в USD (устарело, оставлено для совместимости)
  price_stars    BIGINT NOT NULL DEFAULT 0,   -- цена в Telegram Stars
  max_supply     INTEGER,                     -- лимит выпуска (NULL = без лимита)
  image_url      TEXT,                        -- статичная превью-картинка
  animation_url  TEXT,                        -- ссылка на Lottie/TGS-анимацию (если есть)
  is_active      BOOLEAN NOT NULL DEFAULT TRUE -- можно ли купить прямо сейчас
);
ALTER TABLE nft_catalog ADD COLUMN IF NOT EXISTS price_stars BIGINT NOT NULL DEFAULT 0;
ALTER TABLE nft_catalog ADD COLUMN IF NOT EXISTS max_supply INTEGER;

INSERT INTO nft_catalog (id, name, price_usd, price_stars, max_supply, image_url, animation_url)
VALUES ('plush_pepe', 'Plush Pepe', 100.00, 2000, 20, NULL, NULL)
ON CONFLICT (id) DO NOTHING;
UPDATE nft_catalog SET price_stars = 2000, max_supply = 20 WHERE id = 'plush_pepe' AND (price_stars = 0 OR max_supply IS NULL);

-- Экземпляры NFT, купленные пользователями. Каждая строка = один купленный подарок
-- (в реальном Telegram у каждого подарка есть номер вида "Plush Pepe #123").
CREATE TABLE IF NOT EXISTS user_nfts (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nft_id         TEXT NOT NULL REFERENCES nft_catalog(id),
  edition_number INTEGER NOT NULL,            -- порядковый номер экземпляра этой модели (#1, #2, ...)
  is_worn        BOOLEAN NOT NULL DEFAULT FALSE, -- "надет" ли подарок — показывается ли в профиле рядом с именем
  purchased_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_nfts_user ON user_nfts(user_id, purchased_at DESC);

-- Апгрейд (превращение обычного подарка в коллекционный NFT со случайными
-- атрибутами Модель/Узор/Фон — как "upgrade" в настоящем Telegram Gifts).
-- Слаги (model_slug/pattern_slug/background_slug) ссылаются на записи
-- nft_upgrade_models/nft_upgrade_patterns/nft_upgrade_backgrounds ниже.
ALTER TABLE user_nfts ADD COLUMN IF NOT EXISTS is_upgraded     BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_nfts ADD COLUMN IF NOT EXISTS model_slug      TEXT;
ALTER TABLE user_nfts ADD COLUMN IF NOT EXISTS pattern_slug    TEXT;
ALTER TABLE user_nfts ADD COLUMN IF NOT EXISTS background_slug TEXT;
ALTER TABLE user_nfts ADD COLUMN IF NOT EXISTS upgraded_at     TIMESTAMPTZ;

-- Справочники атрибутов апгрейда. Заполняются из assets/nft-upgrade-manifest.json
-- при старте сервера (см. src/nftUpgradeManifest.js) — таблица тут только чтобы
-- шансы/названия были видны и запрашиваемы напрямую из БД при желании.
-- Сами картинки (узоры/модели) НЕ хранятся отдельными файлами на диске — они
-- зашиты как base64 data:URL прямо в nft-upgrade-manifest.json (см. dataUrl
-- в JS-манифесте), поэтому здесь колонки file нет: изображение приходит на
-- фронтенд вместе с остальными данными манифеста одним запросом.
CREATE TABLE IF NOT EXISTS nft_upgrade_models (
  slug            TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  rarity_percent  NUMERIC(8,4) NOT NULL
);

CREATE TABLE IF NOT EXISTS nft_upgrade_backgrounds (
  slug            TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  color1          TEXT NOT NULL,       -- rgb(...) — внутренний/светлый цвет радиального градиента
  color2          TEXT NOT NULL,       -- rgb(...) — внешний/тёмный цвет
  rarity_percent  NUMERIC(8,4) NOT NULL
);

CREATE TABLE IF NOT EXISTS nft_upgrade_patterns (
  slug            TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  rarity_percent  NUMERIC(8,4) NOT NULL
);

-- ============================================================
-- USA.GOV (анкеты персонажей)
-- ============================================================
CREATE TABLE IF NOT EXISTS gov_applications (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  case_number    TEXT UNIQUE NOT NULL,      -- формат A123-456-789
  full_name      TEXT NOT NULL,
  form_data      JSONB NOT NULL,            -- вся анкета целиком (все поля state)
  status         TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  reviewed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gov_apps_user ON gov_applications(user_id);
CREATE INDEX IF NOT EXISTS idx_gov_apps_status ON gov_applications(status);

-- ============================================================
-- МНОЖЕСТВО ПЕРСОНАЖЕЙ НА АККАУНТ (максимум 3 на tg-аккаунт)
-- slot: 1, 2 или 3 — какой из "слотов" персонажа занимает эта анкета.
-- Раньше "переподача" анкеты создавала новую строку в той же безлимитной
-- цепочке на user_id, и по факту у аккаунта мог быть только один активный
-- персонаж одновременно (все анкеты считались версиями одного и того же
-- персонажа). Теперь slot явно разделяет до 3 независимых персонажей одного
-- аккаунта; deleted_at помечает персонажа, которого удалил админ/тех-админ/
-- владелец — слот освобождается для новой анкеты, но история не стирается.
-- ============================================================
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS slot SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS deleted_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_gov_apps_user_slot ON gov_applications(user_id, slot);

-- Причина отказа: заполняется админом при переводе анкеты в статус 'rejected',
-- чтобы игрок понимал, что не так (а не просто видел "отклонено" без объяснений).
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS reject_reason TEXT;

-- Номер паспорта (#1, #2, ...) — выдаётся при создании анкеты (кто раньше создал,
-- у того меньше номер). Используется для /pay <сумма> <айди паспорта> с игрового
-- сервера и как публичный ID персонажа.
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS passport_number BIGINT;
-- passport_number может быть NULL только у анкет, созданных до появления колонки
-- (бэкфилл ниже сразу их нумерует), поэтому уникальный частичный индекс.
CREATE UNIQUE INDEX IF NOT EXISTS idx_gov_apps_passport
  ON gov_applications(passport_number) WHERE passport_number IS NOT NULL;

-- Бэкфилл: нумеруем все существующие анкеты по порядку создания (самая старая = #1).
-- При обычных запусках анкет без номера уже нет — statement становится no-op.
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY submitted_at ASC, id ASC) AS rn
  FROM gov_applications
  WHERE passport_number IS NULL
),
base AS (
  SELECT COALESCE(MAX(passport_number), 0)::bigint AS maxp FROM gov_applications
)
UPDATE gov_applications g
SET passport_number = b.maxp + n.rn
FROM numbered n CROSS JOIN base b
WHERE g.id = n.id;

-- ============================================================
-- Служебный системный аккаунт "Telegram" — отправитель приветственного сообщения.
-- tg_id = 0 зарезервирован и не может принадлежать настоящему Telegram-пользователю.
-- ============================================================
INSERT INTO users (id, tg_id, tg_first_name, is_admin)
VALUES (0, 0, 'Telegram', false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO tg_profiles (user_id, display_name, handle, bio, onboarded)
VALUES (0, 'Telegram', 'telegram', 'Официальный аккаунт', true)
ON CONFLICT (user_id) DO NOTHING;

-- ============================================================
-- НАСТРОЙКИ УВЕДОМЛЕНИЙ (Telegram-бот → личка пользователя)
-- ============================================================
CREATE TABLE IF NOT EXISTS user_notification_settings (
  user_id          BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  notify_transfer_in  BOOLEAN NOT NULL DEFAULT TRUE,   -- уведомлять о входящих переводах
  notify_price_alert  BOOLEAN NOT NULL DEFAULT FALSE,  -- уведомлять при резком изменении курса
  notify_telegram_dm  BOOLEAN NOT NULL DEFAULT TRUE,   -- уведомлять о новых сообщениях в клоне-телеграме
  price_alert_threshold NUMERIC(5,2) NOT NULL DEFAULT 5.00, -- % изменения за интервал для срабатывания
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE user_notification_settings ADD COLUMN IF NOT EXISTS notify_telegram_dm BOOLEAN NOT NULL DEFAULT TRUE;

-- ────────────────────────────────────────────────────────────────
-- Индекс для GET /api/telegram/chats: подсчёт непрочитанных сообщений
-- (WHERE chat_id = ? AND sender_id != ? AND read_at IS NULL) сканировал
-- всю историю чата без индекса — на длинных перепискax список чатов
-- заметно тормозил. Частичный индекс по непрочитанным резко сужает
-- объём сканирования (в большинстве чатов непрочитанных мало).
-- ────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_tg_messages_unread
  ON tg_messages(chat_id, sender_id)
  WHERE read_at IS NULL;

-- ────────────────────────────────────────────────────────────────
-- Индексы для агрегатов ленты Instagram (лайки/просмотры по post_id).
-- PK покрывает (post_id, user_id), но отдельный индекс только по
-- post_id даёт планировщику более компактный путь для COUNT(*)/EXISTS,
-- когда пост уже имеет тысячи лайков/просмотров.
-- ────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_insta_likes_post ON insta_likes(post_id);
CREATE INDEX IF NOT EXISTS idx_insta_views_post ON insta_views(post_id);

-- Содержимое файла хранится прямо в БД (колонка data), а не на диске контейнера —
-- Render Free (и подобные ephemeral-хостинги) не дают постоянный диск: локальная
-- папка uploads/ очищается при каждом редеплое/рестарте, и все ссылки на файлы
-- ломались бы. Postgres переживает редеплои, поэтому файл хранится там же, где
-- и всё остальное состояние приложения.
-- ============================================================
CREATE TABLE IF NOT EXISTS uploads (
  id             BIGSERIAL PRIMARY KEY,
  owner_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  filename       TEXT NOT NULL,
  mime_type      TEXT NOT NULL,
  data           BYTEA,             -- содержимое файла; NULL для строк, созданных до миграции
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Миграция для существующих БД, где таблица uploads уже была создана без колонки data
-- (initSchema выполняется при каждом старте сервера, но CREATE TABLE IF NOT EXISTS не
-- добавляет новые колонки в уже существующую таблицу).
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS data BYTEA;

-- ────────────────────────────────────────────────────────────────
-- Поиск получателя перевода (Wallet → Send) по реальному Telegram
-- @username и/или ФИО персонажа (gov_applications). lower(...) индексы
-- под ILIKE-префиксный поиск — набор пользователей небольшой, полноценный
-- pg_trgm тут избыточен.
-- ────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_users_tg_username_lower ON users(lower(tg_username));
CREATE INDEX IF NOT EXISTS idx_gov_apps_full_name_lower ON gov_applications(lower(full_name));

-- ============================================================
-- ФРАКЦИИ (заявка на создание → рассмотрение админами → управление)
-- Заявку может подать только пользователь с одобренным персонажем.
-- После одобрения админом владелец (owner) приглашает игроков, задаёт
-- им зарплату, пополняет казну; зарплата выплачивается из казны.
-- ============================================================
CREATE TABLE IF NOT EXISTS factions (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  group_url      TEXT,                          -- ссылка на группу фракции
  avatar_url     TEXT,                          -- /api/upload/<id>.<ext> (та же валидация, что у photo)
  owner_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  balance        NUMERIC(18,2) NOT NULL DEFAULT 0, -- казна фракции (из неё платится зп)
  reviewed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Одно имя среди живых (не отклонённых) заявок/фракций: rejected освобождает имя.
CREATE UNIQUE INDEX IF NOT EXISTS idx_factions_name_live ON factions(lower(name)) WHERE status IN ('pending', 'approved');
-- Один владелец не держит больше одной живой заявки/фракции одновременно.
CREATE UNIQUE INDEX IF NOT EXISTS idx_factions_owner_live ON factions(owner_id) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_factions_status ON factions(status);

-- Причина отказа при отклонении заявки на фракцию (аналогично gov_applications.reject_reason).
ALTER TABLE factions ADD COLUMN IF NOT EXISTS reject_reason TEXT;

-- Участники фракции. role: 'owner' | 'member'.
-- Настройки зарплаты заполняет владелец: salary_amount > 0 и интервал 1..7 дней.
-- salary_debt — накопленный долг по зп, который не удалось выплатить из-за пустой
-- казны; гасится автоматически при ближайшем пополнении баланса фракции.
-- next_pay_at — когда в следующий раз пытаться выплатить зп этому участнику.
CREATE TABLE IF NOT EXISTS faction_members (
  id                   BIGSERIAL PRIMARY KEY,
  faction_id           BIGINT NOT NULL REFERENCES factions(id) ON DELETE CASCADE,
  user_id              BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                 TEXT NOT NULL DEFAULT 'member', -- 'owner' | 'member'
  salary_amount        NUMERIC(18,2),          -- NULL = зп не настроена
  salary_interval_days SMALLINT,               -- 1..7
  salary_debt          NUMERIC(18,2) NOT NULL DEFAULT 0,
  next_pay_at          TIMESTAMPTZ,
  last_paid_at         TIMESTAMPTZ,
  joined_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (faction_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_faction_members_user ON faction_members(user_id);
-- Игрок не может состоять в двух фракциях одновременно (страховка на уровне
-- БД от гонок — код тоже проверяет это заранее, но индекс закрывает случай,
-- когда два запроса проскакивают проверки параллельно).

-- Приглашения в фракцию. status: 'pending' | 'accepted' | 'declined'.
-- Частичный уникальный индекс запрещает два активных приглашения одной
-- паре (фракция, игрок), но после decline/kick можно пригласить снова.
CREATE TABLE IF NOT EXISTS faction_invites (
  id             BIGSERIAL PRIMARY KEY,
  faction_id     BIGINT NOT NULL REFERENCES factions(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_faction_invites_pending
  ON faction_invites(faction_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_faction_invites_user ON faction_invites(user_id, status);

-- История операций с казной фракции: deposit/withdraw/salary/salary_debt.
-- user_id — кто совершил операцию (для salary — получатель выплаты).
CREATE TABLE IF NOT EXISTS faction_transactions (
  id             BIGSERIAL PRIMARY KEY,
  faction_id     BIGINT NOT NULL REFERENCES factions(id) ON DELETE CASCADE,
  user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL,   -- 'deposit' | 'withdraw' | 'salary' | 'salary_debt'
  amount         NUMERIC(18,2) NOT NULL,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_faction_tx_faction ON faction_transactions(faction_id, created_at DESC);

-- ============================================================
-- КРИМИНАЛЬНЫЕ ФРАКЦИИ (даркнет) — полный клон структуры factions/*,
-- только это "тёмная" сторона: банды/синдикаты, создаются и управляются
-- из даркнета, а не из USA.gov. Логика 1-в-1 (заявка → одобрение админом →
-- владелец приглашает, платит зп, копит казну), но отдельные таблицы —
-- чтобы гос-фракции и крим-фракции никогда не пересекались и не мешали
-- друг другу (разные неймспейсы имён, разные лимиты на игрока и т.д.).
-- ============================================================
CREATE TABLE IF NOT EXISTS crime_factions (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  group_url      TEXT,                          -- ссылка на закрытую группу синдиката
  avatar_url     TEXT,                          -- /api/upload/<id>.<ext>
  owner_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  balance        NUMERIC(18,2) NOT NULL DEFAULT 0, -- общак синдиката
  reviewed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  reject_reason  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_crime_factions_name_live ON crime_factions(lower(name)) WHERE status IN ('pending', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS idx_crime_factions_owner_live ON crime_factions(owner_id) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_crime_factions_status ON crime_factions(status);

-- Участники синдиката. role: 'owner' | 'member'.
CREATE TABLE IF NOT EXISTS crime_faction_members (
  id                   BIGSERIAL PRIMARY KEY,
  faction_id           BIGINT NOT NULL REFERENCES crime_factions(id) ON DELETE CASCADE,
  user_id              BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                 TEXT NOT NULL DEFAULT 'member', -- 'owner' | 'member'
  salary_amount        NUMERIC(18,2),          -- NULL = доля не настроена
  salary_interval_days SMALLINT,               -- 1..7
  salary_debt          NUMERIC(18,2) NOT NULL DEFAULT 0,
  next_pay_at          TIMESTAMPTZ,
  last_paid_at         TIMESTAMPTZ,
  joined_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (faction_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_crime_faction_members_user ON crime_faction_members(user_id);
-- Игрок не может состоять в двух бандах одновременно (та же страховка, что
-- и у гос-фракций выше — см. idx_faction_members_one_per_user).
CREATE UNIQUE INDEX IF NOT EXISTS idx_crime_faction_members_one_per_user ON crime_faction_members(user_id);

-- Приглашения в синдикат. status: 'pending' | 'accepted' | 'declined'.
CREATE TABLE IF NOT EXISTS crime_faction_invites (
  id             BIGSERIAL PRIMARY KEY,
  faction_id     BIGINT NOT NULL REFERENCES crime_factions(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_crime_faction_invites_pending
  ON crime_faction_invites(faction_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_crime_faction_invites_user ON crime_faction_invites(user_id, status);

-- История операций с общаком синдиката: deposit/withdraw/salary/salary_debt.
CREATE TABLE IF NOT EXISTS crime_faction_transactions (
  id             BIGSERIAL PRIMARY KEY,
  faction_id     BIGINT NOT NULL REFERENCES crime_factions(id) ON DELETE CASCADE,
  user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL,   -- 'deposit' | 'withdraw' | 'salary' | 'salary_debt'
  amount         NUMERIC(18,2) NOT NULL,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crime_faction_tx_faction ON crime_faction_transactions(faction_id, created_at DESC);

-- ============================================================
-- БИЗНЕСЫ (приложение "Business") — структурно клон crime_factions/*:
-- анкета → одобрение админом → владелец приглашает сотрудников, платит им
-- зарплату из кассы бизнеса. Отдельные таблицы business_*, чтобы игрок мог
-- одновременно не состоять более чем в ОДНОМ бизнесе (как и с бандами/
-- гос-фракциями) — это отдельная, третья независимая система членства.
-- character_name — имя персонажа заявителя (просто текстовое поле анкеты,
-- без привязки к конкретному слоту gov_applications).
-- is_legal: TRUE = легальный бизнес, FALSE = нелегальный.
-- ============================================================
CREATE TABLE IF NOT EXISTS businesses (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  character_name TEXT NOT NULL,                 -- имя персонажа-заявителя
  description    TEXT NOT NULL DEFAULT '',       -- суть и деятельность
  is_legal       BOOLEAN NOT NULL DEFAULT TRUE,
  location_text  TEXT NOT NULL DEFAULT '',       -- описание местоположения
  group_url      TEXT,                           -- ссылка на группу
  avatar_url     TEXT,                           -- /api/upload/<id>.<ext>
  owner_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  balance        NUMERIC(18,2) NOT NULL DEFAULT 0, -- касса бизнеса
  reviewed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  reject_reason  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_businesses_name_live ON businesses(lower(name)) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_businesses_status ON businesses(status);

-- Сотрудники бизнеса. role: 'owner' | 'member'.
CREATE TABLE IF NOT EXISTS business_members (
  id                   BIGSERIAL PRIMARY KEY,
  business_id          BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id              BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                 TEXT NOT NULL DEFAULT 'member', -- 'owner' | 'member'
  salary_amount        NUMERIC(18,2),          -- NULL = зп не настроена
  salary_interval_days SMALLINT,               -- 1..7
  salary_debt          NUMERIC(18,2) NOT NULL DEFAULT 0,
  next_pay_at          TIMESTAMPTZ,
  last_paid_at         TIMESTAMPTZ,
  joined_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_business_members_user ON business_members(user_id);
-- Игрок не может состоять более чем в одном бизнесе одновременно.

-- Приглашения в бизнес. status: 'pending' | 'accepted' | 'declined'.
CREATE TABLE IF NOT EXISTS business_invites (
  id             BIGSERIAL PRIMARY KEY,
  business_id    BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_business_invites_pending
  ON business_invites(business_id, user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_business_invites_user ON business_invites(user_id, status);

-- История операций с кассой бизнеса: deposit/withdraw/salary/salary_debt.
CREATE TABLE IF NOT EXISTS business_transactions (
  id             BIGSERIAL PRIMARY KEY,
  business_id    BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL,   -- 'deposit' | 'withdraw' | 'salary' | 'salary_debt'
  amount         NUMERIC(18,2) NOT NULL,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_tx_business ON business_transactions(business_id, created_at DESC);

-- ============================================================
-- ГОСУДАРСТВЕННАЯ КАЗНА + РОЛЬ "PRESIDENT"
-- Отдельная от фракций казна: любой игрок может внести деньги, а президент —
-- снимать. "president" — игровая должность (не ступень админ-иерархии
-- user/admin/owner/tech_admin из roles.js), поэтому хранится отдельным
-- булевым флагом на пользователе, а не в колонке role.
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_president BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_president ON users((true)) WHERE is_president = TRUE;

-- Единственная строка казны (singleton, id всегда 1).
CREATE TABLE IF NOT EXISTS state_treasury (
  id             SMALLINT PRIMARY KEY DEFAULT 1,
  balance        NUMERIC(18,2) NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT state_treasury_singleton CHECK (id = 1)
);
INSERT INTO state_treasury (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

-- История операций с гос. казной: deposit (любой игрок) / withdraw (президент).
CREATE TABLE IF NOT EXISTS state_treasury_transactions (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL,   -- 'deposit' | 'withdraw'
  amount         NUMERIC(18,2) NOT NULL,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_state_treasury_tx_created ON state_treasury_transactions(created_at DESC);

-- ============================================================
-- ШАГ 1 ДОРАБОТОК АДМИНКИ: "на контроле" (watchlist), расширенный журнал,
-- поиск по Roblox-нику готов через form_data (см. routes/admin.js), доп. индексы.
-- ============================================================

-- "На контроле" — админская пометка подозрительного/проблемного игрока.
-- Не блокирует ничего сама по себе (это не бан), просто подсвечивается в
-- админке и помогает не терять из виду тех, за кем решили последить.
ALTER TABLE users ADD COLUMN IF NOT EXISTS flagged BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS flagged_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS flagged_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS flag_note TEXT;
CREATE INDEX IF NOT EXISTS idx_users_flagged ON users(flagged) WHERE flagged = TRUE;

-- Поиск по Roblox-нику (form_data->>'robloxNick') для раздела "Игроки" —
-- функциональный индекс на lower(), т.к. ник вводят с разным регистром.
CREATE INDEX IF NOT EXISTS idx_gov_apps_roblox_nick_lower
  ON gov_applications (lower(form_data->>'robloxNick'))
  WHERE deleted_at IS NULL;

-- Расширяем admin_action_log новыми типами действий описательно (без ALTER,
-- т.к. action остаётся свободным TEXT): 'reject_character' (с причиной),
-- 'flag_user', 'unflag_user', 'broadcast_message', 'delete_instagram_post'
-- добавляются кодом в routes/admin.js так же, как существующие типы.

-- Индекс по actor_id — фильтрация журнала "действия конкретного админа"
-- (нужно для /me бота и для фильтра в админке).
CREATE INDEX IF NOT EXISTS idx_admin_log_actor ON admin_action_log(actor_id, created_at DESC);
-- Индекс по action — фильтрация журнала по типу действия.
CREATE INDEX IF NOT EXISTS idx_admin_log_action ON admin_action_log(action, created_at DESC);

-- Простая KV-таблица служебных настроек рантайма (например, включён ли
-- лог-форвардинг в Telegram-группу). Не обязателен env restart, чтобы
-- переключить — но сейчас используется только для чтения дефолтов кодом.
CREATE TABLE IF NOT EXISTS app_settings (
  key            TEXT PRIMARY KEY,
  value          JSONB NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- Ускорение админ-панели ("Анкеты" грузились ~минуту при 60+ одобренных
-- персонажах). GET /api/admin/applications и /api/admin/users каждый раз
-- сканировали всю таблицу gov_applications (JOIN + сортировка по
-- submitted_at, плюс на каждого пользователя в /users ещё 2
-- коррелированных подзапроса по gov_applications) без индекса,
-- покрывающего одновременно "живые" строки (deleted_at IS NULL), статус
-- и сортировку по submitted_at. Эти частичные индексы покрывают ровно
-- те запросы, которые реально идут.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_gov_apps_live_status_submitted
  ON gov_applications (status, submitted_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_gov_apps_live_submitted
  ON gov_applications (submitted_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_gov_apps_user_live
  ON gov_applications (user_id)
  WHERE deleted_at IS NULL;

-- ============================================================
-- DARKNET MARKET — доступен только "при включённом VPN" (это чисто клиентская
-- декорация в приложении-хосте: backend не хранит и не проверяет состояние
-- VPN, у эндпоинтов ниже нет никакой особой авторизации сверх обычного
-- requireAuth — доступ определяется только тем, показывает ли index.html
-- иконку приложения). Объявления публичные, продавец виден по реальному
-- Telegram @username (как и переводы в wallet.js) — так покупатель может
-- сразу открыть диалог с продавцом.
-- ============================================================
CREATE TABLE IF NOT EXISTS darknet_listings (
  id             BIGSERIAL PRIMARY KEY,
  seller_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  price          NUMERIC(18,2) NOT NULL,
  category       TEXT NOT NULL DEFAULT 'other',
  image_url      TEXT,
  status         TEXT NOT NULL DEFAULT 'active',  -- 'active' | 'sold' | 'removed'
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_darknet_listings_active
  ON darknet_listings (created_at DESC)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_darknet_listings_seller
  ON darknet_listings (seller_id, created_at DESC);

-- ============================================================
-- ЛИЦЕНЗИИ USA.GOV (оружие / броня)
-- Заявка подаётся от лица конкретного персонажа (character_id →
-- gov_applications.id, тот же, что owner_id её пользователя), т.к. лицензия
-- юридически принадлежит персонажу, а не аккаунту. form_data хранит ответы
-- на анкету (судимости, цель получения, класс брони/вид оружия и т.д.).
-- ============================================================
CREATE TABLE IF NOT EXISTS gov_licenses (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_id   BIGINT NOT NULL REFERENCES gov_applications(id) ON DELETE CASCADE,
  license_type   TEXT NOT NULL,             -- 'weapon' | 'armor'
  form_data      JSONB NOT NULL,            -- ответы анкеты лицензии
  status         TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  reviewed_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  reject_reason  TEXT,
  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_gov_licenses_type CHECK (license_type IN ('weapon', 'armor'))
);
CREATE INDEX IF NOT EXISTS idx_gov_licenses_user ON gov_licenses(user_id);
CREATE INDEX IF NOT EXISTS idx_gov_licenses_character ON gov_licenses(character_id);
CREATE INDEX IF NOT EXISTS idx_gov_licenses_status ON gov_licenses(status, submitted_at DESC);
-- У одного персонажа не может быть двух одновременно "живых" (pending/approved)
-- заявок одного и того же типа лицензии — иначе он мог бы наплодить дубликаты
-- заявок, пока предыдущая ещё рассматривается или уже одобрена.


-- ═══════════════════════════════════════════════════════════════
-- Телефон: уведомления (баннеры, экран блокировки, центр уведомлений)
-- Пишутся единым модулем src/phoneNotify.js — он же дублирует их в бота.
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS phone_notifications (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app         TEXT NOT NULL,              -- wallet | telegram | gov | instagram | business | darknet | system ...
  category    TEXT NOT NULL,              -- messages | money | admin | instagram | system
  title       TEXT NOT NULL,
  body        TEXT,
  data        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ,
  cleared_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_phone_notifications_user ON phone_notifications(user_id, id DESC);

-- Cotphone ID: активный персонаж, адрес почты, настройки дублирования в бота
CREATE TABLE IF NOT EXISTS cotphone_accounts (
  user_id                BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  active_application_id  BIGINT REFERENCES gov_applications(id) ON DELETE SET NULL,
  email_local            TEXT UNIQUE,            -- часть до @icloud.rp
  bot_prefs              JSONB NOT NULL DEFAULT '{}'::jsonb,  -- { messages:bool, money:bool, admin:bool, instagram:bool, system:bool }
  bot_silent             BOOLEAN NOT NULL DEFAULT false,      -- присылать в бота без звука
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ═══════════════════════════════════════════════════════════════
-- Персонажи как отдельные «телефоны» (до 3 на аккаунт).
-- У каждого одобренного персонажа свой users-ряд («персона»): свой кошелёк,
-- Telegram/Instagram-профили, уведомления, бизнесы/фракции. Первый персонаж
-- аккаунта использует сам аккаунт (users.id аккаунта) — поэтому все уже
-- существующие данные игрока остаются у его первого персонажа без миграции.
-- Остальные получают «теневой» users-ряд: owner_user_id → аккаунт,
-- tg_id = -id (отрицательный, чтобы не конфликтовать с UNIQUE tg_id;
-- бот всё равно пишет в личку владельца, см. phoneNotify.resolveUser).
-- gov_applications.persona_user_id — чей «телефон» у этой анкеты.
-- Создаётся в src/personas.js (при одобрении анкеты и бэкфиллом при старте).
-- ═══════════════════════════════════════════════════════════════
ALTER TABLE users ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_users_owner ON users(owner_user_id) WHERE owner_user_id IS NOT NULL;
ALTER TABLE gov_applications ADD COLUMN IF NOT EXISTS persona_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_gov_apps_persona ON gov_applications(persona_user_id) WHERE persona_user_id IS NOT NULL;

-- ═══ Этап 2: лимиты по персонажам ═══
-- До 2 бизнесов на персонажа, владелец фракции может состоять в чужих:
-- уникальные индексы «один на игрока» заменены проверками в src/limits.js.
DROP INDEX IF EXISTS idx_business_members_one_per_user;
DROP INDEX IF EXISTS idx_businesses_owner_live;
DROP INDEX IF EXISTS idx_faction_members_one_per_user;
-- Стартовый капитал каждого персонажа — $4500.
ALTER TABLE wallets ALTER COLUMN usd_balance SET DEFAULT 4500.00;

-- ═══ Промокоды (src/routes/promo.js) ═══
-- Код — фраза в верхнем регистре («PROMO2027»). Одна активация на аккаунт.
CREATE TABLE IF NOT EXISTS promo_codes (
  id                   BIGSERIAL PRIMARY KEY,
  code                 TEXT NOT NULL UNIQUE,
  reward_usd           NUMERIC(18,2) NOT NULL DEFAULT 0,
  reward_stars         BIGINT NOT NULL DEFAULT 0,
  max_uses             INTEGER,                         -- NULL = без лимита
  used_count           INTEGER NOT NULL DEFAULT 0,
  starts_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at           TIMESTAMPTZ,                     -- NULL = бессрочно
  min_account_age_days INTEGER NOT NULL DEFAULT 0,
  active               BOOLEAN NOT NULL DEFAULT TRUE,
  created_by           BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS promo_redemptions (
  id              BIGSERIAL PRIMARY KEY,
  code_id         BIGINT NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
  account_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reward_usd      NUMERIC(18,2) NOT NULL DEFAULT 0,
  reward_stars    BIGINT NOT NULL DEFAULT 0,
  revoked_at      TIMESTAMPTZ,
  revoked_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (code_id, account_id)
);

-- ═══ Водительские права (src/driverTest.js) ═══
-- license_type 'driver' + категория (M, A, B, BE, C, CE, D); выдаются после теста, бессрочно.
ALTER TABLE gov_licenses ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE gov_licenses ADD COLUMN IF NOT EXISTS license_number TEXT;
ALTER TABLE gov_licenses DROP CONSTRAINT IF EXISTS chk_gov_licenses_type;
ALTER TABLE gov_licenses ADD CONSTRAINT chk_gov_licenses_type CHECK (license_type IN ('weapon', 'armor', 'driver'));
DROP INDEX IF EXISTS idx_gov_licenses_active_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_gov_licenses_active_unique2
  ON gov_licenses(character_id, license_type, COALESCE(category, ''))
  WHERE status IN ('pending', 'approved');
CREATE TABLE IF NOT EXISTS driver_tests (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_id  BIGINT NOT NULL REFERENCES gov_applications(id) ON DELETE CASCADE,
  category      TEXT NOT NULL,
  question_ids  JSONB NOT NULL,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ,
  score         INTEGER,
  passed        BOOLEAN
);
CREATE INDEX IF NOT EXISTS idx_driver_tests_char ON driver_tests(character_id, category, started_at DESC);

-- ═══ Telegram-клон: группы, ответы, пересылка, голосовые, правка/удаление, архив ═══
ALTER TABLE tg_chats ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'dm';   -- 'dm' | 'group'
ALTER TABLE tg_chats ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE tg_chats ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE tg_chats ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE tg_chats ALTER COLUMN user_a DROP NOT NULL;
ALTER TABLE tg_chats ALTER COLUMN user_b DROP NOT NULL;
-- Участники любого чата (у личных — двое). last_read_id — до какого сообщения прочитано,
-- archived — чат в архиве у этого участника, hidden — чат удалён из списка (вернётся с новым сообщением),
-- cleared_before_id — история до этого id очищена у участника.
CREATE TABLE IF NOT EXISTS tg_chat_members (
  chat_id           BIGINT NOT NULL REFERENCES tg_chats(id) ON DELETE CASCADE,
  user_id           BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role              TEXT NOT NULL DEFAULT 'member',  -- 'owner' | 'member'
  joined_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_read_id      BIGINT NOT NULL DEFAULT 0,
  archived          BOOLEAN NOT NULL DEFAULT FALSE,
  hidden            BOOLEAN NOT NULL DEFAULT FALSE,
  cleared_before_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_chat_members_user ON tg_chat_members(user_id);
INSERT INTO tg_chat_members (chat_id, user_id) SELECT id, user_a FROM tg_chats WHERE user_a IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO tg_chat_members (chat_id, user_id) SELECT id, user_b FROM tg_chats WHERE user_b IS NOT NULL ON CONFLICT DO NOTHING;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS reply_to_id BIGINT;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS fwd_name TEXT;        -- «Переслано от …»
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS fwd_handle TEXT;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS voice_url TEXT;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS voice_duration INTEGER;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE tg_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;  -- удалено у всех (текст остаётся в журнале для админов)
CREATE TABLE IF NOT EXISTS tg_message_hidden (       -- «удалить у себя»
  message_id BIGINT NOT NULL REFERENCES tg_messages(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);
-- Журнал для администрации: отправка, правка, удаление, пересылка (безопасность).
CREATE TABLE IF NOT EXISTS tg_message_log (
  id          BIGSERIAL PRIMARY KEY,
  chat_id     BIGINT,
  message_id  BIGINT,
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,          -- send | edit | delete_me | delete_all | forward | group_create | group_add | group_leave | chat_delete
  text_before TEXT,
  text_after  TEXT,
  meta        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tg_message_log_created ON tg_message_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_message_log_chat ON tg_message_log(chat_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_message_log_actor ON tg_message_log(actor_id, created_at DESC);

-- ═══ Instagram Direct (личные сообщения) ═══
CREATE TABLE IF NOT EXISTS insta_dm_threads (
  id         BIGSERIAL PRIMARY KEY,
  user_a     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_a, user_b)
);
CREATE TABLE IF NOT EXISTS insta_dm_messages (
  id         BIGSERIAL PRIMARY KEY,
  thread_id  BIGINT NOT NULL REFERENCES insta_dm_threads(id) ON DELETE CASCADE,
  sender_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT,
  post_id    BIGINT REFERENCES insta_posts(id) ON DELETE SET NULL,  -- поделились публикацией
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at    TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_insta_dm_messages_thread ON insta_dm_messages(thread_id, id);

-- ═══ Почта CotCloud (src/routes/mail.js) ═══
-- Адрес персонажа: cotphone_accounts.email_local@cotcloud (уникален). Письма видят админы,
-- даже удалённые пользователем (deleted_by_*).
CREATE TABLE IF NOT EXISTS mail_messages (
  id                      BIGSERIAL PRIMARY KEY,
  from_user_id            BIGINT REFERENCES users(id) ON DELETE SET NULL,
  from_addr               TEXT NOT NULL,
  to_user_id              BIGINT REFERENCES users(id) ON DELETE SET NULL,
  to_addr                 TEXT NOT NULL,
  subject                 TEXT NOT NULL DEFAULT '',
  body                    TEXT NOT NULL DEFAULT '',
  reply_to_id             BIGINT REFERENCES mail_messages(id) ON DELETE SET NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at                 TIMESTAMPTZ,
  deleted_by_sender_at    TIMESTAMPTZ,
  deleted_by_recipient_at TIMESTAMPTZ,
  deleted_by_admin_at     TIMESTAMPTZ,
  deleted_by_admin_id     BIGINT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_to ON mail_messages(to_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_mail_from ON mail_messages(from_user_id, id DESC);

-- ═══ Инвентарь (src/routes/inventory.js) ═══
-- Каталог предметов ведёт администрация; у персонажа, бизнеса и фракции — свои ячейки.
CREATE TABLE IF NOT EXISTS item_types (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category    TEXT NOT NULL DEFAULT 'misc',   -- misc | food | tool | weapon | document | resource ...
  icon        TEXT NOT NULL DEFAULT 'box',    -- ключ иконки в приложении
  color       TEXT NOT NULL DEFAULT '#5e5ce6',
  image_url   TEXT,
  stackable   BOOLEAN NOT NULL DEFAULT TRUE,
  max_stack   INTEGER NOT NULL DEFAULT 99,
  tradable    BOOLEAN NOT NULL DEFAULT TRUE,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_items (
  id           BIGSERIAL PRIMARY KEY,
  owner_kind   TEXT NOT NULL,                -- character | business | faction
  owner_id     BIGINT NOT NULL,              -- persona users.id | businesses.id | factions.id
  slot         INTEGER NOT NULL,
  item_type_id BIGINT NOT NULL REFERENCES item_types(id) ON DELETE CASCADE,
  quantity     INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  meta         JSONB,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_kind, owner_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_inventory_owner ON inventory_items(owner_kind, owner_id);
CREATE TABLE IF NOT EXISTS inventory_log (
  id           BIGSERIAL PRIMARY KEY,
  actor_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,                -- give | transfer | drop | admin_give | admin_take
  item_type_id BIGINT,
  quantity     INTEGER,
  from_kind    TEXT, from_id BIGINT,
  to_kind      TEXT, to_id BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ═══ Даркнет: форум и криминальные бизнесы (src/routes/darknetPlus.js) ═══
CREATE TABLE IF NOT EXISTS darknet_threads (
  id           BIGSERIAL PRIMARY KEY,
  author_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category     TEXT NOT NULL DEFAULT 'other',
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_post_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked       BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_darknet_threads_last ON darknet_threads(last_post_at DESC);
CREATE TABLE IF NOT EXISTS darknet_posts (
  id         BIGSERIAL PRIMARY KEY,
  thread_id  BIGINT NOT NULL REFERENCES darknet_threads(id) ON DELETE CASCADE,
  author_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_darknet_posts_thread ON darknet_posts(thread_id, id);
CREATE TABLE IF NOT EXISTS darknet_forum_bans (
  user_id    BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  banned_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS crime_businesses (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  owner_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
  balance       NUMERIC(18,2) NOT NULL DEFAULT 0,
  reject_reason TEXT,
  reviewed_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_crime_businesses_name_live ON crime_businesses(lower(name)) WHERE status IN ('pending', 'approved');
CREATE TABLE IF NOT EXISTS crime_business_members (
  business_id BIGINT NOT NULL REFERENCES crime_businesses(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'member',
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id)
);

-- ═══ Бот: пошаговые диалоги (текстовая регистрация, причина отказа) — src/botRouter.js ═══
CREATE TABLE IF NOT EXISTS bot_sessions (
  tg_id      BIGINT PRIMARY KEY,
  state      TEXT NOT NULL,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rp_posts (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('sale','service','job','event')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}',
  author_id BIGINT NOT NULL REFERENCES users(id),
  org_kind TEXT CHECK (org_kind IN ('business','faction')),
  org_id BIGINT,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  event_id BIGINT REFERENCES rp_posts(id),
  closed_at TIMESTAMPTZ,
  hidden_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rp_posts_feed ON rp_posts(kind, created_at DESC) WHERE hidden_at IS NULL AND closed_at IS NULL;

CREATE TABLE IF NOT EXISTS rp_event_participants (
  event_id BIGINT NOT NULL REFERENCES rp_posts(id),
  persona_id BIGINT NOT NULL REFERENCES users(id),
  attending BOOLEAN NOT NULL DEFAULT FALSE,
  remind BOOLEAN NOT NULL DEFAULT FALSE,
  reminded_at TIMESTAMPTZ,
  PRIMARY KEY(event_id, persona_id)
);

CREATE TABLE IF NOT EXISTS rp_requests (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('vehicle','workshop','license','equipment')),
  character_id BIGINT NOT NULL REFERENCES gov_applications(id),
  vehicle_id BIGINT REFERENCES rp_requests(id),
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by BIGINT REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rp_vehicle_plate
  ON rp_requests ((payload->>'plate')) WHERE kind = 'vehicle' AND status IN ('pending','approved');

CREATE INDEX IF NOT EXISTS idx_rp_requests_character ON rp_requests(character_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rp_org_transfers (
  id BIGSERIAL PRIMARY KEY,
  org_kind TEXT NOT NULL CHECK (org_kind IN ('business','faction','crime_faction','crime_business')),
  org_id BIGINT NOT NULL,
  sender_id BIGINT NOT NULL REFERENCES users(id),
  recipient_id BIGINT NOT NULL REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','declined','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rp_org_open_transfer ON rp_org_transfers(org_kind,org_id) WHERE state = 'pending';

CREATE TABLE IF NOT EXISTS rp_event_notices (
  id BIGSERIAL PRIMARY KEY,
  persona_id BIGINT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL
);

ALTER TABLE uploads ADD COLUMN IF NOT EXISTS private_rp BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS rp_invoices (
  id BIGSERIAL PRIMARY KEY,
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  issuer_id BIGINT NOT NULL REFERENCES users(id),
  payer_id BIGINT NOT NULL REFERENCES users(id),
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  purpose TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','paid','declined','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rp_invoices_payer ON rp_invoices(payer_id,id DESC);
CREATE INDEX IF NOT EXISTS idx_rp_invoices_issuer ON rp_invoices(issuer_id,id DESC);
