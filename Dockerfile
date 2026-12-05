FROM node:20-slim

# sharp (обработка изображений в upload.js) требует нативные системные библиотеки
# для рендеринга форматов на Debian/slim-образах — без них npm install либо не
# соберёт нативные биндинги, либо соберёт без части форматов.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libvips-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Back4app Containers ожидает, что сервис слушает порт из переменной PORT,
# которую платформа сама прокидывает в контейнер во время рантайма.
EXPOSE 3000

CMD ["node", "src/server.js"]
