# USA.gov Suite — Backend (Этап 1: фундамент)

Что уже готово в этом этапе:
- Express-сервер с health-check (`/health`) — нужен, чтобы Render видел, что сервис жив.
- Подключение к Postgres, авто-создание всех таблиц при старте (файл `src/db/schema.sql`).
- Проверка подлинности Telegram (`src/telegramAuth.js`) — только реальные запросы из твоего
  Telegram Mini App смогут авторизоваться, подделать это без токена бота нельзя.
- Роут `POST /api/auth/telegram` — фронтенд шлёт сюда `initData`, получает `token` (JWT).
- Роут `GET /api/auth/me` — проверка токена + получение своих данных.
- Автоматическая выдача админ-прав пользователю с Telegram ID `5379659751` (задаётся в
  переменной `ADMIN_TG_ID`, можно сменить не трогая код).
- Автоматическое создание кошелька со стартовым балансом $1000 при первом входе.

Следующие этапы допишут сюда: чат (сообщения/фото/presence), wallet (переводы/крипта/swap),
Гов (анкеты) и Админку — это уже спроектировано в схеме БД (`src/db/schema.sql`), но роуты
будут добавлены отдельными файлами позже, не ломая то, что уже работает.

---

## 1. Что тебе нужно сделать в @BotFather

1. У тебя уже есть бот и токен — открой чат с [@BotFather](https://t.me/BotFather).
2. Отправь `/mybots` → выбери своего бота → **Bot Settings** → **Menu Button** →
   **Configure Menu Button** → укажи URL твоего будущего фронтенда (пока можно
   заглушку, поменяешь позже) — это и есть точка входа в Mini App.
3. Сохрани токен бота (`123456789:AA...`) — он понадобится в переменных окружения ниже.

## 2. Деплой на Render

### 2.1 Создай базу данных
1. В Render Dashboard → **New** → **PostgreSQL**.
2. Любое имя, регион — ближайший к тебе.
3. После создания зайди в неё → скопируй **Internal Database URL** (не External —
   Internal быстрее и бесплатный по трафику, если сервис и БД в одном регионе Render).

### 2.2 Создай Web Service
1. Render Dashboard → **New** → **Web Service**.
2. Подключи свой git-репозиторий с этой папкой `backend/` (залей код на GitHub, если
   ещё не залил — Render разворачивает именно из git).
3. **Root Directory**: `backend` (если весь проект в одном репо вместе с фронтендом).
4. **Build Command**: `npm install`
5. **Start Command**: `npm start`
6. **Instance Type**: Free (для начала хватит).

### 2.3 Переменные окружения
В настройках сервиса → **Environment** → добавь:

| Key | Value |
|---|---|
| `DATABASE_URL` | Internal Database URL из шага 2.1 |
| `BOT_TOKEN` | токен твоего бота из BotFather |
| `JWT_SECRET` | любая длинная случайная строка (см. `.env.example`, как сгенерировать) |
| `ADMIN_TG_ID` | `5379659751` |
| `SERVER_API_KEY` | любая длинная случайная строка — ключ для игрового сервера (Lua-бот шлёт его в заголовке `x-server-key`). Без этой переменной API для сервера отключено |

## API для игрового сервера (`/api/server`) — Lua-бот в Roblox

Аутентификация: заголовок `x-server-key: <SERVER_API_KEY>` в каждом запросе.

### `GET /api/server/character?nick=<никRoblox>`
Проверка персонажа для кика неодобренных:
```json
{ "registered": true, "approved": true, "applicationStatus": "approved", "passportNumber": 7, "fullName": "Имя Фамилия" }
```
Если анкеты нет или она не одобрена — `approved: false`, `applicationStatus`: `"pending"` / `"rejected"` / `null`.

### `POST /api/server/pay`
```json
{ "from": "никОтправителя", "amount": 18000, "target": "никПолучателя или айди паспорта" }
```
Ответ: `{ "ok": true, "amount": 18000, "senderBalance": 82000, "recipient": { "fullName": "...", "passportNumber": 153 } }`.
Ошибки: `insufficient_funds`, `sender_not_registered`, `recipient_not_found`, `cannot_pay_self`.
Перевод идёт между кошельками сайта, получателю приходит уведомление в личку Telegram.

Номер паспорта выдаётся при подаче анкеты (`passport_number` в таблице `gov_applications`,
#1 у самой первой анкеты).

7. Нажми **Create Web Service** — Render соберёт и задеплоит.
8. После деплоя проверь: `https://твой-сервис.onrender.com/health` должен
   вернуть `{"ok":true,...}`.

⚠️ **Free-тариф Render "засыпает"** после ~15 минут без запросов и просыпается
~30-50 секунд на первый запрос. Для теста это нормально, но учти это в UX (можно
показать "загрузка..." дольше на первом заходе).

⚠️ **Файлы (фото в чатах, аватарки, фото анкет) хранятся в базе данных Postgres,
не на диске сервера.** Это сделано специально: Render Free не даёт постоянный
диск — папка на файловой системе очищается при каждом редеплое/пересборке/
рестарте, поэтому раньше все загруженные фото пропадали после каждого деплоя.
Теперь загрузка (`POST /api/upload/image`) сразу пишет содержимое файла в таблицу
`uploads` в Postgres, а раздача (`GET /api/upload/:id`) читает его оттуда же —
это переживает любой редеплой так же надёжно, как и все остальные данные
приложения (пользователи, чаты, баланс). Единственный минус — это чуть менее
эффективно для очень больших объёмов трафика/файлов, чем объектное хранилище
(S3-совместимое, например Cloudflare R2), но для этого проекта с лихвой
достаточно и не требует заводить сторонний сервис/ключи.

## 3. Как фронтенд будет работать с этим бэкендом

Внутри Telegram Mini App глобально доступен объект `window.Telegram.WebApp`.
У него есть `window.Telegram.WebApp.initData` — это та самая подписанная строка.

Порядок действий на фронте при загрузке приложения:

```js
const initData = window.Telegram.WebApp.initData;

const res = await fetch('https://твой-бэкенд.onrender.com/api/auth/telegram', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ initData })
});
const { token, user } = await res.json();

// Сохранить token (например в localStorage) и слать его в каждом следующем запросе:
// headers: { Authorization: `Bearer ${token}` }
```

Это подключим к твоим HTML-файлам на следующих этапах (Telegram-клон, Wallet, Гов, Админка) —
каждый из них станет реальным клиентом этого API вместо localStorage-заглушек.

## API — Этап 2 (Telegram-клон)

Все запросы (кроме `/api/auth/telegram`) требуют заголовок:
`Authorization: Bearer <token>`, полученный на этапе входа.

### Онбординг и профиль
- `POST /api/telegram/onboard` — `{ displayName, handle }` — первичная настройка ника и @юза
  (3-10 символов: буквы/цифры/`_`). Присылает системное приветственное сообщение.
- `GET /api/telegram/profile` — мой профиль.
- `PATCH /api/telegram/profile` — `{ displayName?, handle?, avatarUrl?, bio? }` — обновить.

### Поиск
- `GET /api/telegram/search?q=ник` — поиск пользователей по @юзу (частичное совпадение).

### Чаты и сообщения
- `GET /api/telegram/chats` — список чатов с последним сообщением, unread-счётчиком, online-статусом.
- `POST /api/telegram/chats/open` — `{ handle }` — найти/создать чат с пользователем по его @юзу.
- `GET /api/telegram/chats/:chatId/messages?limit=50&before=<id>` — история сообщений (пагинация назад).
- `POST /api/telegram/chats/:chatId/messages` — `{ text?, photoUrl? }` — отправить сообщение.

### Загрузка фото
- `POST /api/upload/image` — `multipart/form-data`, поле `image` (до 8MB, jpg/png/webp/gif).
  Возвращает `{ url: "/api/upload/123.jpg" }` — используйте как `photoUrl` в сообщении или `avatarUrl` в профиле.
  Файл хранится в Postgres (см. предупреждение выше) и отдаётся тем же URL обратно через `GET /api/upload/:id`.

## API — Instagram-клон (`/api/instagram`)

Соцсеть с постами (фото + подпись), лайками, комментариями и просмотрами. Без личных сообщений,
без рекомендаций: лента — просто все посты от самых новых к самым старым. Все запросы требуют
`Authorization: Bearer <token>`.

### Онбординг и профиль
- `GET /api/instagram/profile` — мой профиль (+ `postsCount`). Профиль создаётся лениво при первом запросе.
- `POST /api/instagram/onboard` — `{ displayName, handle }` — создание аккаунта (handle: 3-20 символов,
  буквы/цифры/точки/`_`, первый символ — буква или цифра).
- `PATCH /api/instagram/profile` — `{ displayName?, handle?, avatarUrl?, bio? }` — редактирование профиля
  (имя, @юзернейм, аватар, описание до 150 символов).
- `GET /api/instagram/users/:userId` — публичный профиль (+ `posts_count`).
- `GET /api/instagram/users/:userId/posts` — публикации пользователя для сетки профиля.

### Посты
- `GET /api/instagram/feed?before=<id>&limit=10` — лента всех постов от новых к старым (пагинация назад по `before`).
  Каждый пост: автор (имя, @юзернейм, аватар), `like_count`, `comment_count`, `view_count`, `liked_by_me`.
- `GET /api/instagram/posts/:id` — один пост.
- `POST /api/instagram/posts` — `{ imageUrl?, caption? }` — новая публикация (нужно хотя бы что-то одно;
  `imageUrl` — ссылка вида `/api/upload/<id>.<ext>` из `POST /api/upload/image`).
- `DELETE /api/instagram/posts/:id` — удалить свой пост (каскадом удаляются его лайки/комментарии/просмотры).
- `POST /api/instagram/posts/:id/view` — засчитать просмотр (уникальный на пользователя; повторные не накручиваются).
- `POST /api/instagram/posts/:id/like` — поставить/снять лайк (toggle), возвращает `{ liked, likeCount }`.

### Комментарии
- `GET /api/instagram/posts/:id/comments` — все комментарии поста (старые сверху).
- `POST /api/instagram/posts/:id/comments` — `{ text }` — добавить комментарий (до 1000 символов).
- `DELETE /api/instagram/comments/:id` — удалить свой комментарий.

## API — Этап 2 (Telegram-клон)

### WebSocket (реалтайм) — `wss://твой-бэкенд.onrender.com/ws`

Подключение и протокол:
```js
const ws = new WebSocket('wss://твой-бэкенд.onrender.com/ws');
ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));

ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  // msg.type: 'auth_ok' | 'auth_error' | 'presence' | 'typing' | 'stop_typing' | 'message' | 'read'
};

// Пока печатаю (вызывать при каждом вводе символа, сервер сам погасит через 4с):
ws.send(JSON.stringify({ type: 'typing', chatId }));

// Когда открыл чат / прочитал сообщения:
ws.send(JSON.stringify({ type: 'read', chatId }));
```

Presence (`online: true/false`) обновляется автоматически при подключении/отключении сокета
и рассылается всем, у кого есть чат с этим пользователем.

## 4. Локальный запуск (для теста перед деплоем, если есть Node.js и Postgres локально)

```bash
cd backend
cp .env.example .env   # заполни реальными значениями
npm install
npm start
```

Сервис поднимется на `http://localhost:3000`, `/health` должен ответить `{"ok":true}`.

---

## Структура проекта

```
backend/
├── package.json
├── .env.example
├── README.md
├── uploads/                  ← больше не используется для хранения (оставлена для совместимости,
│                                см. предупреждение про хранение файлов в Postgres выше)
└── src/
    ├── server.js             ← точка входа, подключает HTTP + WebSocket
    ├── telegramAuth.js       ← проверка подписи Telegram initData
    ├── db/
    │   ├── pool.js            ← подключение к Postgres
    │   └── schema.sql         ← вся схема БД
    ├── middleware/
    │   └── auth.js             ← JWT-сессии
    ├── ws/
    │   └── hub.js              ← WebSocket: presence, typing, realtime-сообщения
    └── routes/
        ├── auth.js              ← вход через Telegram
        ├── upload.js            ← загрузка фото/аватарок
        └── telegramClone.js     ← онбординг, профиль, поиск, чаты, сообщения
```
