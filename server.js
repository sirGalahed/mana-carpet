/* Mana Carpet — Node server (Render or local). The world's rules live in src/game.js;
   this file only serves files, runs the WebSocket and saves the world
   (Postgres when DATABASE_URL is set, otherwise a file in DATA_DIR). */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const { WebSocketServer } = require('ws');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const game = require('./src/game.js')({ log });

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SAVE_EVERY = 20000;

let pool = null;
async function initDb() {
  if (!process.env.DATABASE_URL) return;
  const { Pool } = require('pg');
  for (const ssl of [{ rejectUnauthorized: false }, false]) {
    const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 2 });
    try { await p.query('CREATE TABLE IF NOT EXISTS mc_world (id int PRIMARY KEY, data bytea NOT NULL, updated timestamptz NOT NULL DEFAULT now())'); pool = p; log('storage: postgres'); return; }
    catch (e) { log('postgres connect failed', e.message); await p.end().catch(() => {}); }
  }
  throw new Error('DATABASE_URL is set but Postgres is unreachable');
}
async function load() {
  let json = null;
  try {
    if (pool) { const r = await pool.query('SELECT data FROM mc_world WHERE id=1'); if (r.rows[0]) json = zlib.gunzipSync(r.rows[0].data).toString(); }
    else { const f = path.join(DATA_DIR, 'world.json.gz'); if (fs.existsSync(f)) json = zlib.gunzipSync(fs.readFileSync(f)).toString(); }
  } catch (e) { log('load failed:', e.message); }
  game.load(json); await save();
}
let saving = false;
async function save() {
  if (saving) return; saving = true;
  try {
    const buf = zlib.gzipSync(game.pack()); game.dirty = false;
    if (pool) await pool.query('INSERT INTO mc_world (id,data,updated) VALUES (1,$1,now()) ON CONFLICT (id) DO UPDATE SET data=$1, updated=now()', [buf]);
    else { fs.mkdirSync(DATA_DIR, { recursive: true }); const f = path.join(DATA_DIR, 'world.json.gz'); fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); }
  } catch (e) { game.dirty = true; log('save failed:', e.message); }
  saving = false;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json' };
const PUB = path.join(__dirname, 'public');
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (url === '/api/status') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...game.status(), storage: pool ? 'postgres' : 'file' })); }
  const f = path.normalize(path.join(PUB, url === '/' ? 'index.html' : url));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: { threshold: 1024 }, maxPayload: 64 * 1024 });
wss.on('connection', ws => {
  const c = game.connect({ send: s => { if (ws.readyState === 1) ws.send(s); }, close: () => ws.close() });
  c.alive = true; ws.on('pong', () => { c.alive = true; });
  ws.on('message', raw => game.message(c, raw.toString()));
  ws.on('close', () => game.close(c));
  c.ping = () => { if (!c.alive) return ws.terminate(); c.alive = false; try { ws.ping(); } catch { } };
});
setInterval(() => { for (const c of game.clients) c.ping && c.ping(); }, 30000);
setInterval(() => game.step(), 1000);
setInterval(() => { if (game.dirty) save(); }, SAVE_EVERY);

async function shutdown(sig) { log('shutdown', sig); try { await save(); } catch { } process.exit(0); }
process.on('SIGTERM', () => shutdown('SIGTERM')); process.on('SIGINT', () => shutdown('SIGINT'));
(async () => { await initDb(); await load(); server.listen(PORT, () => log('Mana Carpet server on port', PORT)); })().catch(e => { console.error(e); process.exit(1); });
