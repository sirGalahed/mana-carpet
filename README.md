# Mana Carpet

Play: **https://mana-carpet.galahed.workers.dev** (Cloudflare Workers).
The old address https://mana-carpet.onrender.com still runs the Node version with its own separate world.

## How it runs on Cloudflare
- `public/` is served as static assets.
- `src/worker.js` routes `/ws` and `/api/status` to one Durable Object, `World`, which holds every player's WebSocket, runs the world tick once a second and keeps the world gzipped in its own storage.
- `src/game.js` holds the world's rules; the Node server (`server.js`, for Render or local play) uses the same module.
- Every push to `main` is tested (`npm test`) and deployed by Cloudflare Workers Builds.

Local: `npm run dev` (Cloudflare runtime) or `npm start` (Node).

# Mana Carpet

Многопользовательская игра на PlayCanvas по мотивам Magic Carpet (1994): общий сохраняемый мир с биомами, замками, маной, боссами и заклинаниями, которые меняют рельеф и погоду.

## Запуск локально
```
npm install
npm start          # http://localhost:3000
```
Без `DATABASE_URL` мир сохраняется в `data/world.json.gz` (или в папку из `DATA_DIR`).

## Render
В репозитории есть `render.yaml`: веб-сервис Node и база Render Postgres.
Dashboard → New → Blueprint → выбрать репозиторий → Apply.
Мир хранится в Postgres (таблица `mc_world`), сохраняется каждые 20 секунд и при остановке сервиса.

## Что хранит сервер
Рельеф (высоты, выжженная земля, иней), замки (уровень, мана, прочность), мана и её владельцы,
кувшины с заклинаниями, таймеры боссов, игроки (имя, цвет, заклинания, позиция).
Игрок узнаётся по токену в localStorage браузера.

Сейчас в мире только пустыня, полёт, мана и крепости: монстры, боссы и погода временно убраны.

`/api/status` — сколько игроков онлайн, замков и маны; `/healthz` — проверка для Render.
