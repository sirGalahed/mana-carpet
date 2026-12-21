/* Mana Carpet — shared world server.
   Serves the game, relays players over WebSocket and keeps the world:
   terrain, castles, mana, spell urns, boss timers and each player's progress.
   Storage: Postgres when DATABASE_URL is set, otherwise a file in DATA_DIR. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const W = require('./public/world.js');
W.setTileCap(48);

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SAVE_EVERY = 20000;
const BOSS_RESPAWN = 600000;
const BOSSES = { djinn: { b: 0, spell: 'storm' }, wyvern: { b: 1, spell: 'rapid' }, hydra: { b: 2, spell: 'blizzard' }, colossus: { b: 3, spell: 'quake' }, crabqueen: { b: 4, spell: 'meteor' }, firewyrm: { b: 5, spell: 'volcano' } };
const SPELLS = new Set(['rapid', 'storm', 'blizzard', 'quake', 'meteor', 'volcano']);
const PALETTE = ['#3d7bff', '#ffd21f', '#00c2c7', '#ff7ab6', '#f4f4f4', '#e53935', '#2bb34a', '#a64dff', '#ff9f43', '#7bed9f'];
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------------- state ---------------- */
let S = null;          // persistent world state
let dirty = false;
const newId = p => p + (S.next++).toString(36);

function freshWorld() {
  W.genWorld();
  S = { ver: W.WORLD_VER, next: 1, created: Date.now(), castles: {}, players: {}, mana: {}, urns: {}, bossDead: {}, ruins: {}, stats: { spells: 0 } };
  const r = W.mulberry(7);
  for (let c = 0; c < 40; c++) { const a = r() * 6.28, d = 80 + r() * 1500, x = Math.cos(a) * d, z = Math.sin(a) * d; if (W.heightAt(x, z) > 1.5) spill(x, z, 50 + r() * 40, null, 16); }
  dirty = true;
}
function spill(x, z, total, owner, spread) {
  const out = []; const n = Math.min(14, Math.max(1, Math.round(total / 12))), v = total / n;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.28, r = Math.random() * (spread || 14), px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
    if (Math.abs(px) > W.HALF - 15 || Math.abs(pz) > W.HALF - 15 || W.heightAt(px, pz) < -6) continue;
    if (manaCount() > 4000) break;
    const m = { id: newId('m'), x: +px.toFixed(1), z: +pz.toFixed(1), v: +v.toFixed(1), o: owner || null };
    S.mana[m.id] = m; out.push(m);
  }
  if (out.length) { dirty = true; broadcast({ t: 'ma', l: out }); }
  return out;
}
let _mc = 0, _mcT = 0; function manaCount() { const now = Date.now(); if (now - _mcT > 1000) { _mc = Object.keys(S.mana).length; _mcT = now; } return _mc; }
function snapshot() {
  return { terrain: W.encode(), castles: Object.values(S.castles), mana: Object.values(S.mana), urns: Object.values(S.urns), bossDead: S.bossDead, ruins: Object.keys(S.ruins || {}), players: publicPlayers() };
}
function publicPlayers() { const o = {}; for (const p of Object.values(S.players)) o[p.id] = { id: p.id, n: p.name, c: p.color }; return o; }

/* ---------------- storage ---------------- */
let pool = null;
async function initDb() {
  if (!process.env.DATABASE_URL) return;
  const { Pool } = require('pg');
  for (const ssl of [{ rejectUnauthorized: false }, false]) {
    const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 2 });
    try { await p.query('CREATE TABLE IF NOT EXISTS mc_world (id int PRIMARY KEY, data bytea NOT NULL, updated timestamptz NOT NULL DEFAULT now())'); pool = p; log('storage: postgres', ssl ? '(ssl)' : '(no ssl)'); return; }
    catch (e) { log('postgres connect failed', ssl ? 'with ssl' : 'without ssl', e.message); await p.end().catch(() => {}); }
  }
  throw new Error('DATABASE_URL is set but Postgres is unreachable');
}
function pack() { return zlib.gzipSync(JSON.stringify({ ...S, terrain: W.encode() })); }
function unpack(buf) {
  const o = JSON.parse(zlib.gunzipSync(buf).toString());
  if (!o.terrain || o.terrain.v !== W.WORLD_VER) { S = o; S.ver = -1; } else { W.decode(o.terrain); delete o.terrain; S = o; }
  S.ruins = S.ruins || {};
  if (S.ver !== W.WORLD_VER) { // the world's shape changed: start a new map, keep who the players are
    const keep = S.players || {}; freshWorld();
    for (const t in keep) S.players[t] = { ...keep[t], acq: [], pos: null };
    log('world reset to version', W.WORLD_VER);
  }
}
async function load() {
  try {
    if (pool) { const r = await pool.query('SELECT data FROM mc_world WHERE id=1'); if (r.rows[0]) { unpack(r.rows[0].data); log('world loaded from postgres'); return; } }
    else { const f = path.join(DATA_DIR, 'world.json.gz'); if (fs.existsSync(f)) { unpack(fs.readFileSync(f)); log('world loaded from', f); return; } }
  } catch (e) { log('load failed, starting a new world:', e.message); }
  freshWorld(); log('new world created'); await save();
}
let saving = false;
async function save() {
  if (saving) return; saving = true;
  try {
    const buf = pack(); dirty = false;
    if (pool) await pool.query('INSERT INTO mc_world (id,data,updated) VALUES (1,$1,now()) ON CONFLICT (id) DO UPDATE SET data=$1, updated=now()', [buf]);
    else { fs.mkdirSync(DATA_DIR, { recursive: true }); const f = path.join(DATA_DIR, 'world.json.gz'); fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); }
  } catch (e) { dirty = true; log('save failed:', e.message); }
  saving = false;
}

/* ---------------- http ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const PUB = path.join(__dirname, 'public');
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (url === '/api/status') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ online: clients.size, players: Object.keys(S.players).length, castles: Object.keys(S.castles).length, mana: Object.keys(S.mana).length, storage: pool ? 'postgres' : 'file' })); }
  const f = path.normalize(path.join(PUB, url === '/' ? 'index.html' : url));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(data);
  });
});

/* ---------------- websocket ---------------- */
const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: { threshold: 1024 }, maxPayload: 64 * 1024 });
const clients = new Set();
function send(c, o) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); }
function broadcast(o, except) { const s = JSON.stringify(o); for (const c of clients) if (c !== except && c.player && c.ws.readyState === 1) c.ws.send(s); }
const num = (v, lim = 25000) => { v = +v; return Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0; };
const vec = a => Array.isArray(a) ? a.slice(0, 3).map(v => +num(v).toFixed(1)) : null;

wss.on('connection', ws => {
  const c = { ws, player: null, bucket: 120, last: Date.now(), spillAt: 0, alive: true };
  clients.add(c);
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', raw => {
    const now = Date.now(); c.bucket = Math.min(120, c.bucket + (now - c.last) * .08); c.last = now;
    if (--c.bucket < 0) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(c, m); } catch (e) { log('handler error', m.t, e.message); }
  });
  ws.on('close', () => {
    clients.delete(c);
    if (c.player && ![...clients].some(o => o.player === c.player)) broadcast({ t: 'leave', id: c.player.id });
  });
});
setInterval(() => { for (const c of clients) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; try { c.ws.ping(); } catch { } } }, 30000);

function castleOf(p) { return Object.values(S.castles).find(k => k.owner === p.id); }
function castleMsg(k) { return { t: 'castle', c: k }; }

function handle(c, m) {
  if (m.t === 'hello') {
    let p = typeof m.token === 'string' && S.players[m.token];
    const name = String(m.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20) || 'Маг';
    if (!p) {
      const token = crypto.randomBytes(16).toString('hex');
      const used = new Set(Object.values(S.players).map(q => q.color));
      const color = /^#[0-9a-f]{6}$/i.test(m.color) && !used.has(m.color) ? m.color : (PALETTE.find(x => !used.has(x)) || PALETTE[Math.random() * PALETTE.length | 0]);
      p = S.players[token] = { token, id: newId('p'), name, color, acq: [], pos: null, created: Date.now() };
      dirty = true; log('new player', p.id, name);
    } else if (name !== p.name && m.name) { p.name = name; dirty = true; const k = castleOf(p); if (k) { k.name = name; broadcast(castleMsg(k)); } }
    for (const o of clients) if (o !== c && o.player === p) { send(o, { t: 'kicked' }); o.ws.close(); }
    c.player = p; p.seen = Date.now();
    const online = {}; for (const o of clients) if (o.player && o !== c) online[o.player.id] = { id: o.player.id, n: o.player.name, c: o.player.color, p: o.state && o.state.p };
    send(c, { t: 'welcome', token: p.token, you: { id: p.id, name: p.name, color: p.color, acq: p.acq, pos: p.pos }, world: snapshot(), online });
    broadcast({ t: 'join', id: p.id, n: p.name, c: p.color }, c);
    return;
  }
  const p = c.player; if (!p) return;
  switch (m.t) {
    case 'st': { // position at ~10 Hz
      const pos = vec(m.p); if (!pos) return; c.state = { p: pos };
      p.pos = pos;
      broadcast({ t: 'ps', id: p.id, p: pos, y: Math.round(num(m.y, 1e6)) % 360, hp: Math.round(num(m.hp, 9999)), b: vec(m.b) }, c);
      break;
    }
    case 'fb': { const o = vec(m.o), v = vec(m.v); if (o && v) broadcast({ t: 'fb', id: p.id, k: m.k ? 1 : 0, o, v }, c); break; }
    case 'build': {
      const x = num(m.x, W.HALF - 20), z = num(m.z, W.HALF - 20);
      if (W.heightAt(x, z) < 1.5) return send(c, { t: 'err', m: 'Нельзя строить над водой' });
      for (const k of Object.values(S.castles)) if (k.owner !== p.id && Math.max(Math.abs(k.x - x), Math.abs(k.z - z)) < W.CASTLE_GAP) return send(c, { t: 'err', m: 'Слишком близко к другой крепости' });
      const old = castleOf(p); if (old) { delete S.castles[old.id]; broadcast({ t: 'cr', id: old.id, moved: 1 }); }
      const k = { id: newId('c'), owner: p.id, name: p.name, color: p.color, x: +x.toFixed(1), z: +z.toFixed(1), y: +Math.max(W.heightAt(x, z), 1.5).toFixed(2), level: 1, stored: 0, hp: 160 };
      W.flatten(k.x, k.z, k.y, W.castleR(1) + 6); S.castles[k.id] = k; dirty = true;
      broadcast(castleMsg(k)); break;
    }
    case 'upgrade': {
      const k = S.castles[m.id]; if (!k || k.owner !== p.id || k.level >= W.CASTLE_MAX) return;
      k.level++; k.hp = Math.min(160 * k.level, k.hp + 160); W.flatten(k.x, k.z, k.y, W.castleR(k.level) + 6); dirty = true; broadcast(castleMsg(k)); break;
    }
    case 'possess': { const b = S.mana[m.id]; if (b && b.o !== p.id) { b.o = p.id; dirty = true; broadcast({ t: 'mo', id: b.id, o: p.id }); } break; }
    case 'collect': {
      const b = S.mana[m.id], k = castleOf(p); if (!b || !k || b.o !== p.id) return;
      delete S.mana[b.id]; k.stored = +(k.stored + b.v).toFixed(1);
      dirty = true; broadcast({ t: 'mr', l: [b.id] }); broadcast(castleMsg(k)); break;
    }
    case 'spill': {
      const now = Date.now(); if (now - c.spillAt < 400) return; c.spillAt = now;
      spill(num(m.x, W.HALF), num(m.z, W.HALF), Math.min(200, Math.max(0, num(m.v, 200))), null, Math.min(30, num(m.r, 30)) || 8); break;
    }
    case 'crt': { // a fireball chipped the ground
      const now = Date.now(); p.crT = p.crT || 0; if (now - p.crT < 150) return; p.crT = now;
      const x = num(m.x), z = num(m.z); W.crater(x, z); dirty = true; broadcast({ t: 'crt', x, z }, c); break;
    }
    case 'mhit': { // a monster (simulated by this player) hit a castle; rate-limited per player
      const k = S.castles[m.id]; if (!k) return; const now = Date.now();
      p.mhB = Math.min(60, (p.mhB ?? 60) + (now - (p.mhT || now)) / 1000 * 30); p.mhT = now;
      const d = Math.min(p.mhB, Math.max(0, num(m.d, 60))); if (d <= 0) return; p.mhB -= d;
      damageCastle(k, d, null); break;
    }
    case 'hitc': {
      const k = S.castles[m.id]; if (!k || k.owner === p.id) return;
      damageCastle(k, Math.min(300, Math.max(0, num(m.d, 300))), p); break;
    }
    case 'bossk': {
      const B = BOSSES[m.k]; if (!B || (S.bossDead[m.k] && S.bossDead[m.k] > Date.now())) return;
      S.bossDead[m.k] = Date.now() + BOSS_RESPAWN;
      const x = num(m.x, W.HALF), z = num(m.z, W.HALF);
      const u = { id: newId('u'), sp: B.spell, x: +x.toFixed(1), z: +z.toFixed(1) }; S.urns[u.id] = u; dirty = true;
      broadcast({ t: 'bd', k: m.k, by: p.id, n: p.name });
      broadcast({ t: 'ua', u }); spill(x, z, 160, null, 20); break;
    }
    case 'take': {
      const u = S.urns[m.id]; if (!u) return;
      if (p.pos && Math.hypot(p.pos[0] - u.x, p.pos[2] - u.z) > 60) return;
      delete S.urns[u.id]; const fresh = !p.acq.includes(u.sp); if (fresh) p.acq.push(u.sp); dirty = true;
      broadcast({ t: 'ur', id: u.id }); send(c, { t: 'acq', acq: p.acq, sp: u.sp, fresh }); break;
    }
    case 'house': {
      const id = String(m.id || '').slice(0, 24); if (!/^\d+:\d+$/.test(id) || S.ruins[id]) return;
      const x = num(m.x), z = num(m.z); if (p.pos && Math.hypot(p.pos[0] - x, p.pos[2] - z) > 700) return;
      S.ruins[id] = Date.now() + 10 * 60000; dirty = true; broadcast({ t: 'hd', id, x, z });
      spill(x, z, Math.min(60, Math.max(10, num(m.v, 60))), null, 8); break;
    }
    case 'name': { const n = String(m.n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20); if (n) { p.name = n; dirty = true; } break; }
  }
}
function areaCastleDamage(p, k, x, z) {
  const r = k === 'quake' ? 85 : k === 'volcano' ? 46 : 38, d = k === 'quake' ? 140 : k === 'volcano' ? 240 : 300;
  for (const c of Object.values(S.castles)) if (c.owner !== p.id && Math.hypot(c.x - x, c.z - z) < r + W.castleR(c.level)) {
    c.hp -= d; dirty = true; if (c.hp <= 0) destroyCastle(c, p); else broadcast({ t: 'ch', id: c.id, hp: Math.round(c.hp) });
  }
}
function damageCastle(k, d, p) {
  k.hp -= d; dirty = true; let down = false;
  while (k.level > 1 && k.hp <= 160 * (k.level - 1)) { spill(k.x + (Math.random() - .5) * 40, k.z + (Math.random() - .5) * 40, W.LEVEL_COST, null, W.castleR(k.level) * .6); k.level--; down = true; }
  if (k.hp <= 0) destroyCastle(k, p); else if (down) broadcast(castleMsg(k)); else broadcast({ t: 'ch', id: k.id, hp: Math.round(k.hp) });
}
function destroyCastle(k, by) {
  delete S.castles[k.id]; dirty = true;
  broadcast({ t: 'cr', id: k.id, by: by && by.id, n: by && by.name });
  spill(k.x, k.z, W.LEVEL_COST + k.stored * .5, null, W.castleR(k.level) + 12);
  log('castle destroyed', k.id, 'owner', k.owner, 'by', by && by.id);
}

/* ---------------- world tick ---------------- */
let tick = 0;
setInterval(() => {
  if (!S) return; tick++;
  const now = Date.now();
  for (const k in S.bossDead) if (S.bossDead[k] <= now) { delete S.bossDead[k]; dirty = true; broadcast({ t: 'ba', k }); }
  for (const k of Object.values(S.castles)) { const max = 160 * k.level; if (k.hp < max) { k.hp = Math.min(max, k.hp + k.level * 2); if (tick % 5 === 0) broadcast({ t: 'ch', id: k.id, hp: Math.round(k.hp) }); } }
  for (const id in S.ruins) if (S.ruins[id] <= now) { delete S.ruins[id]; dirty = true; broadcast({ t: 'hr', id }); }
  const players = [...clients].filter(c => c.player && c.state && c.state.p).map(c => c.state.p);
  if (players.length) {
    const near = (o, R) => players.some(q => Math.abs(q[0] - o.x) < R && Math.abs(q[2] - o.z) < R);
    // mana balls roll down slopes and gather into bigger balls
    const L = Object.values(S.mana), res = W.manaStep(L, o => near(o, 2600));
    if (res.gone.size) { const ids = []; for (const o of res.gone) { delete S.mana[o.id]; ids.push(o.id); } broadcast({ t: 'mr', l: ids }); }
    if (res.moved.size) { const l = []; for (const o of res.moved) { o.x = +o.x.toFixed(1); o.z = +o.z.toFixed(1); l.push([o.id, o.x, o.z, o.v]); } broadcast({ t: 'mv', l }); }
    if (res.gone.size || res.moved.size) dirty = true;
    // fresh neutral mana appears around the players
    if (tick % 4 === 0) for (const q of players) {
      let n = 0; for (const o of L) if (!o.o && Math.abs(o.x - q[0]) < 1600 && Math.abs(o.z - q[2]) < 1600) n++;
      if (n >= 45) continue;
      for (let t = 0; t < 10; t++) { const a = Math.random() * 6.28, d = 250 + Math.random() * 1250, x = q[0] + Math.cos(a) * d, z = q[2] + Math.sin(a) * d; if (Math.abs(x) < W.HALF * .85 && Math.abs(z) < W.HALF * .85 && W.heightAt(x, z) > 1.5) { spill(x, z, 40 + Math.random() * 50, null, 14); break; } }
    }
    // keep the world from filling up: forget the neutral mana farthest from everyone
    if (tick % 30 === 0 && manaCount() > 3500) { const far = L.filter(o => !o.o && !near(o, 4000)).slice(0, 300).map(o => o.id); for (const id of far) delete S.mana[id]; if (far.length) broadcast({ t: 'mr', l: far }); }
  }
}, 1000);
setInterval(() => { if (dirty) save(); }, SAVE_EVERY);

async function shutdown(sig) { log('shutdown', sig); try { await save(); } catch { } process.exit(0); }
process.on('SIGTERM', () => shutdown('SIGTERM')); process.on('SIGINT', () => shutdown('SIGINT'));

(async () => {
  await initDb();
  await load();
  server.listen(PORT, () => log('Mana Carpet server on port', PORT));
})().catch(e => { console.error(e); process.exit(1); });
