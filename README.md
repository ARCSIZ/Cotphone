# Cotphone — USA.gov Suite (бэкенд + фронтенд Telegram Mini App)

Бэкенд Telegram Mini App для Roblox RP: кошелёк и крипта, NFT, госанкеты
(USA.gov), фракции, бизнесы, даркнет, клоны Telegram и Instagram, админка,
API для Lua-бота игрового сервера.

- **Бэкенд:** Node.js + Express + WebSocket, деплой на **Fly.io** (`cotphone.fly.dev`).
- **База:** Postgres (Supabase), схема создаётся/дополняется автоматически при старте (`src/db/schema.sql`).
- **Фронтенд:** папка `frontend/` (статика, деплой на Vercel), ходит в API по `https://cotphone.fly.dev`.

## Переменные окружения

Задаются на Fly командой `fly secrets set KEY=value` (локально — в файле `.env`, см. `.env.example`).

| Переменная | Обязательна | Описание |
|---|---|---|
| `DATABASE_URL` | да | строка подключения к Postgres |
| `DATABASE_CA` | нет | CA-сертификат БД для полной проверки SSL (Supabase) |
| `BOT_TOKEN` | да | токен бота из @BotFather |
| `JWT_SECRET` | **да** | длинная случайная строка. **Без неё сервер не запустится** (кроме `NODE_ENV=development`) |
| `ADMIN_TG_ID` | да | Telegram ID главного админа (`tech_admin`), можно несколько через запятую. При старте сервера роль снимается со всех остальных и выдаётся указанным. Без переменной главного админа нет |
| `SERVER_API_KEY` | для Roblox | ключ Lua-бота (заголовок `x-server-key`); без него `/api/server` выключен |
| `MINI_APP_URL` | да | URL фронтенда для кнопки бота |
| `ADMIN_LOG_CHAT_ID`, `ADMIN_LOG_THREAD_ID` | нет | чат/топик для лога действий админов |
| `ENABLE_TELEGRAM_DB_BACKUP` | нет | `true` — бэкап всей БД в личку тех-админу каждые 6 часов |
| `REQUIRED_CHANNEL` | нет | канал обязательной подписки, по умолчанию `@cottaven`; пустая строка — не проверять |
| `REQUIRED_GROUP_ID` | нет | числовой id группы для обязательного участия, по умолчанию `-1002160927264` (группа COTTAVEN), пустая строка — не проверять; ссылка-приглашение — `REQUIRED_GROUP_URL` (по умолчанию `https://t.me/+XoGHqmwBkHNmZjNi`). **Бот должен быть администратором и в канале, и в группе.** Проверка строгая: если Telegram не подтвердил участие (в том числе потому, что бот не видит чат), игрока не пускают. Пропускают только при сбое сети или Telegram |
| `SUBSCRIPTION_CHECK` | нет | `off` — выключить обязательную подписку целиком |
| `PERSONA_START_USD` | нет | стартовый капитал нового персонажа, по умолчанию `4500` |
| `PROMO_MAX_USD`, `PROMO_MAX_STARS` | нет | потолок награды промокода для обычных админов (по умолчанию 100000 и 10000); тех-админа не ограничивает |

Сгенерировать секрет: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

## Деплой на Fly.io

```bash
fly secrets set JWT_SECRET=... BOT_TOKEN=... DATABASE_URL=... ADMIN_TG_ID=... SERVER_API_KEY=... MINI_APP_URL=...
fly deploy
fly scale count 1      # ровно одна машина — см. ниже
```

⚠️ **Приложение должно работать ровно на одной машине и не засыпать** (`fly.toml`
уже настроен: `auto_stop_machines = 'off'`, `min_machines_running = 1`). Внутри
процесса работают таймеры зарплат, бот (long polling), курсы крипты и бэкапы, а
WebSocket-чаты и лимиты запросов хранятся в памяти — на двух машинах сообщения
терялись бы, а бот получал бы `409 Conflict` от Telegram.

Проверка: `https://cotphone.fly.dev/health` → `{"ok":true,...}`.

Файлы (фото, аватарки) хранятся в Postgres (таблица `uploads`), а не на диске,
поэтому переживают любой редеплой.

## Защита экономики и API

- Все суммы в USD округляются до центов **до** списания; всё, что начисляется
  игроку при покупке/продаже/обмене крипты, округляется **вниз**. Минимальная
  операция — $0.01. (Раньше округление позволяло бесконечно накручивать деньги.)
- Изменяющие запросы ограничены по частоте (`src/middleware/rateLimit.js`):
  60/мин на денежные разделы, 120/мин на остальное, 30/мин на вход. IP берётся
  из `Fly-Client-IP`, подделать его нельзя. `/api/server` (Roblox) из лимита исключён.

## Главный админ не выдаётся — что проверить

1. `fly logs` после перезапуска: строка `[admin] main admin (tech_admin) Telegram ID(s): ...`
   должна показывать твой ID. Если там предупреждение `ADMIN_TG_ID is not set` —
   секрет не задан именно в этом приложении (`fly secrets list -a cotphone`).
2. Если в логе `role_locked=TRUE` — сработала защита от массового удаления
   персонажей. Сними её в БД (Supabase → SQL Editor):
   `UPDATE users SET role_locked = FALSE WHERE tg_id = '<ID>';` и перезапусти сервер.
3. Секрет действует только на сервер, на котором задан, и только после деплоя
   кода, где он читается (`fly deploy`).

## Настройка бота в @BotFather

`/mybots` → бот → **Bot Settings** → **Menu Button** → **Configure Menu Button** →
URL фронтенда (тот же, что в `MINI_APP_URL`).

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

## Как фронтенд будет работать с этим бэкендом

Внутри Telegram Mini App глобально доступен объект `window.Telegram.WebApp`.
У него есть `window.Telegram.WebApp.initData` — это та самая подписанная строка.

Порядок действий на фронте при загрузке приложения:

```js
const initData = window.Telegram.WebApp.initData;

const res = await fetch('https://cotphone.fly.dev/api/auth/telegram', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ initData })
});
const { token, user } = await res.json();

// Сохранить token (например в localStorage) и слать его в каждом следующем запросе:
// headers: { Authorization: `Bearer ${token}` }
```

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

## WebSocket

### WebSocket (реалтайм) — `wss://cotphone.fly.dev/ws`

Подключение и протокол:
```js
const ws = new WebSocket('wss://cotphone.fly.dev/ws');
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

## Телефон: настройки, остров, кнопки (фронтенд)

- `frontend/phone-settings.js` — модель настроек (обои, темы, оформление, громкость), хранится в `localStorage` устройства.
- `frontend/phone-ui.js` — главный экран: остров, боковые кнопки, режим настройки по долгому нажатию на пустое место.
- `frontend/settings-app.html` + `settings-app.js` — приложение «Настройки».

**Динамический остров для будущих обновлений.** Любое приложение (iframe) может показать уведомление:

```js
window.parent.postMessage({ type: 'island-notify', title: 'Новый перевод', text: '+$500 от John', icon: '💸' }, location.origin);
// «живая активность» в свёрнутом острове:
window.parent.postMessage({ type: 'island-activity', activity: { left: '⏱', right: '02:15' } }, location.origin);
window.parent.postMessage({ type: 'island-activity', activity: null }, location.origin); // убрать
```

На главном экране то же доступно напрямую: `Island.notify({...})`, `Island.setActivity({...})`.
Громкость (0–1) приходит в приложения сообщением `{ type: 'phone-volume', volume }`.

## Персонажи: свой телефон у каждого (до 3 на аккаунт)

- У каждого **одобренного** персонажа свой «телефон»: кошелёк (деньги, крипта, звёзды, NFT), Telegram и Instagram внутри телефона, уведомления, бизнесы и фракции, рабочий стол (обои, тема, порядок иконок).
- Технически это отдельный ряд `users` («персона»), ссылка — `gov_applications.persona_user_id`. Первый персонаж аккаунта живёт на самом аккаунте, поэтому **все старые данные игрока остаются у его первого персонажа**. Остальные получают ряд с `owner_user_id` = аккаунт и `tg_id` = −id (бот всё равно пишет владельцу; если персонажей несколько — с подписью `[Имя]`).
- Персона создаётся при одобрении анкеты (и бэкфиллом при старте сервера). Стартовый баланс нового персонажа — `PERSONA_START_USD` (по умолчанию 4500).
- Переключение: «Настройки → Cotphone ID → Персонажи» (`PATCH /api/phone/profile { activeCharacterId }`), телефон перезапускается. Активный персонаж хранится на сервере, поэтому все приложения сразу работают от его имени.
- Если анкета активного персонажа на рассмотрении или отклонена — телефон заблокирован: открываются только USA.gov и Настройки, API приложений отвечает `403 character_locked`. После одобрения телефон разблокируется сам.
- От имени персонажа работают `/api/wallet`, `/api/telegram`, `/api/instagram`, `/api/business`, `/api/factions`, `/api/crime-factions`, `/api/darknet`, уведомления `/api/phone` и WebSocket. От имени аккаунта — `/api/gov`, `/api/admin`, `/api/auth`, `/api/treasury`, загрузки.
- Персонажи одного игрока могут переводить друг другу деньги и переписываться, как разные люди.
- `/api/server/pay` по номеру паспорта платит в кошелёк именно этого персонажа.

## Новое в этом обновлении

- **Права (USA.gov → Водительские права):** категории M, A, B, BE, C, CE, D. Для BE/C/D нужна B, для CE — C. Экзамен 10 вопросов за 15 минут, сдача от 8 верных, пересдача через 5 минут. Права выдаются сразу и бессрочно, номер `DL-XXXX-XXXX`; админ может отозвать с причиной.
- **Лимиты:** до 2 бизнесов на персонажа (обычные + криминальные + поданные заявки), открытие бесплатно; владелец фракции может состоять и в других фракциях (до 3 членств на персонажа, до 2 своих фракций на аккаунт).
- **Промокоды:** фраза (`PROMO2027`), сумма и срок задаёт админ в разделе «Промокоды». Активация — «Настройки → Промокод» или `/promo КОД` в боте. Один раз на аккаунт, защита от перебора (10 попыток в минуту, 20 ошибок — блок на час).
- **Почта CotCloud** (приложение «Почта»): адрес `имя@cotcloud` из «Настройки → Cotphone ID», занятый адрес взять нельзя. Админка → «Почта»: все письма, включая удалённые пользователями, удаление у обоих.
- **Инвентарь:** 24 ячейки у персонажа, 48 у бизнеса и фракции. Перетаскивание (мышь — сразу, палец — удержание), передача в бизнес/фракцию или другому персонажу по паспорту. Предметы создаются в админке → «Предметы» (название, иконка, цвет, размер стопки, можно ли передавать) и выдаются по паспорту.
- **Telegram:** как в iOS — «Изм.»/«Готово», «Прочитать все» / «В архив» / «Удалить», вкладки-таблетка, группы, голосовые, ответ, пересылка, правка (48 ч), удаление у себя / у всех. Всё пишется в журнал; админка → «Переписки» показывает и удалённое.
- **Instagram:** удаление своих постов, Direct (переписка, поделиться постом).
- **Даркнет:** анонимный форум (постоянный ник `Ghost-XXXX` на персонажа, админы видят настоящего автора, могут закрыть/удалить тему или закрыть доступ к форуму) и криминальные бизнесы (только для участников банды, одобряет админ, касса и участники).
- **Forbes:** вкладки «Люди» (персонажи и @владелец аккаунта), «Фракции», «Бизнесы» с балансами.
- **Бот:** меню команд по «/» (у администрации — с /queue, /approve, /reject); `/register` — анкета персонажа в чате, первым шагом фото (нужно хотя бы раз открыть Mini App), `/promo КОД`, `/sub` — проверка подписки, `/cancel`. Для администрации: `/queue` (анкеты с кнопками «Одобрить» / «Отклонить», причина — следующим сообщением), `/approve НОМЕР`, `/reject НОМЕР причина`.

## Уведомления телефона и бот

Все события игрока (переводы, зарплаты, сообщения в Telegram-клоне, решения по анкетам/фракциям/бандам/бизнесам/лицензиям,
приглашения, лайки и комментарии Instagram, объявления администрации) идут через `src/phoneNotify.js`:
запись в `phone_notifications` → мгновенно на телефон по WebSocket → дубль в Telegram-бота, если игрок не выключил
категорию в «Настройки → Уведомления» (там же режим «без звука» для бота).

Чтобы добавить новое уведомление на сервере:

```js
const { deliver } = require('./phoneNotify');
await deliver({ userId, category: 'money', app: 'wallet', title: 'Зарплата', body: '+$500', botText: '<b>Зарплата</b>\n\n+$500' });
// категории: messages | money | admin | instagram | system; app — какое приложение откроется по тапу
```

API телефона (`/api/phone`, нужен Bearer-токен): `GET /notifications`, `POST /notifications/read`, `POST /notifications/clear`,
`GET/PATCH /profile` (Cotphone ID: активный персонаж, почта `@cotcloud`, настройки бота).

## Локальный запуск

```bash
cp .env.example .env   # заполни значения (для теста можно NODE_ENV=development без JWT_SECRET)
npm install
npm start
```

Сервис поднимется на `http://localhost:3000`, `/health` должен ответить `{"ok":true}`.

## Структура проекта

```
├── Dockerfile, fly.toml      ← деплой на Fly.io
├── frontend/                 ← Mini App (main.js + отдельные HTML-приложения)
├── data/                     ← манифест апгрейдов NFT
└── src/
    ├── server.js             ← точка входа: HTTP + WebSocket + таймеры
    ├── telegramAuth.js       ← проверка подписи Telegram initData
    ├── roles.js              ← роли администрации и права
    ├── *Payroll.js           ← зарплаты фракций, синдикатов, бизнесов
    ├── cryptoPrices.js, tradingPrices.js ← живые курсы
    ├── dbBackup.js           ← бэкап БД в Telegram
    ├── db/                   ← подключение и схема Postgres
    ├── middleware/           ← JWT-авторизация, лимит запросов
    ├── ws/hub.js             ← WebSocket: presence, typing, сообщения
    └── routes/               ← все API-роуты
```
