FROM node:20-slim

# sharp (обработка изображений в upload.js) требует нативные системные библиотеки
# для рендеринга форматов на Debian/slim-образах — без них npm install либо не
# соберёт нативные биндинги, либо соберёт без части форматов.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libvips-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Без этого middleware/auth.js раньше считал окружение "не production" и мог
# стартовать без JWT_SECRET. Теперь сервер в любом случае требует JWT_SECRET,
# а NODE_ENV=production дополнительно ставит express в боевой режим.
ENV NODE_ENV=production

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Сервис слушает порт из переменной PORT (по умолчанию 3000 — как в fly.toml).
EXPOSE 3000

CMD ["node", "src/server.js"]
