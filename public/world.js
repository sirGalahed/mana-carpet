/* Mana Carpet — shared world module (browser + Node).
   The land is generated procedurally on demand, tile by tile, from one seed, so the same
   height comes out on the server and on every client. Only the changes players make
   (flattened castle sites) are stored and sent over the network, as sparse height deltas. */
(function (root) {
'use strict';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t, smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* ---------- noise ---------- */
const perm = new Uint8Array(512);
{ const r = mulberry(1994), p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = r() * (i + 1) | 0; [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) perm[i] = p[i & 255]; }
const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
function grad(h, x, y) { const g = h & 7, u = g < 4 ? x : y, v = g < 4 ? y : x; return ((g & 1) ? -u : u) + ((g & 2) ? -v : v); }
function noise(x, y) {
  let X = Math.floor(x), Y = Math.floor(y); x -= X; y -= Y; X &= 255; Y &= 255;
  const u = fade(x), v = fade(y), a = perm[X] + Y, b = perm[X + 1] + Y;
  return lerp(lerp(grad(perm[a], x, y), grad(perm[b], x - 1, y), u), lerp(grad(perm[a + 1], x, y - 1), grad(perm[b + 1], x - 1, y - 1), u), v);
}
function fbm(x, y, o) { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < o; i++) { s += noise(x * f, y * f) * a; n += a; a *= .5; f *= 2.03; } return s / n; }
function ridge(x, y) { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < 4; i++) { s += (1 - Math.abs(noise(x * f, y * f))) ** 2 * a; n += a; a *= .5; f *= 2.1; } return s / n; }

/* ---------- size ---------- */
const WORLD_VER = 5;
const CELL = 8, TILE = 160, NT = 32, G = NT * TILE, HALF = G * CELL / 2, VN = G + 1, TS = TILE * CELL, TV = TILE + 1;
/* castle: keep, then rings of towers and walls (ring 1 towers, ring 1 walls, ring 2 towers, ...) */
const CASTLE_MAX = 7, RINGS = [42, 72, 102], LEVEL_COST = 40;
const castleR = level => [12, 47, 47, 77, 77, 107, 107][Math.max(1, Math.min(7, level)) - 1];
const castleZone = level => castleR(level) + 45;
const CASTLE_GAP = 2 * 107 + 60; // castles keep this far apart, so even fully grown ones never touch
const LV = [0, 80, 220, 450, 800, 1300];
const levelFor = stored => { let l = 1; for (let i = 0; i < LV.length; i++) if (stored >= LV[i]) l = i + 1; return l; };

/* ---------- features: oases, roads, mountain ridges, canyons ---------- */
const OASES = [], ROADS = [], MOUNTAINS = [], CANYONS = [];
const BK = 512, NB = Math.ceil(2 * HALF / BK);
const SEG = { m: [], c: [], r: [] }, IDX = { m: new Map(), c: new Map(), r: new Map() }, OIDX = new Map();
const bkey = (bx, bz) => bz * NB + bx;
function addSeg(type, ax, az, bx, bz, poly, t0, t1, rad) {
  const arr = SEG[type], id = arr.length / 7; arr.push(ax, az, bx, bz, poly, t0, t1);
  const x0 = Math.floor((Math.min(ax, bx) - rad + HALF) / BK), x1 = Math.floor((Math.max(ax, bx) + rad + HALF) / BK),
    z0 = Math.floor((Math.min(az, bz) - rad + HALF) / BK), z1 = Math.floor((Math.max(az, bz) + rad + HALF) / BK);
  for (let j = Math.max(0, z0); j <= Math.min(NB - 1, z1); j++) for (let i = Math.max(0, x0); i <= Math.min(NB - 1, x1); i++) {
    const k = bkey(i, j); let l = IDX[type].get(k); if (!l) IDX[type].set(k, l = []); l.push(id);
  }
}
function addPoly(type, pts, rad) { const poly = type === 'm' ? MOUNTAINS.length : type === 'c' ? CANYONS.length : ROADS.length; (type === 'm' ? MOUNTAINS : type === 'c' ? CANYONS : ROADS).push(pts);
  let L = 0; const cum = [0]; for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); cum.push(L); }
  for (let i = 0; i < pts.length - 1; i++) addSeg(type, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], poly, cum[i] / L, cum[i + 1] / L, rad); }
{
  const R = mulberry(2027), lim = HALF * .8;
  OASES.push([140, 120]);
  for (let tries = 0; OASES.length < 230 && tries < 30000; tries++) {
    const x = (R() * 2 - 1) * lim, z = (R() * 2 - 1) * lim; if (Math.hypot(x, z) > lim) continue;
    if (OASES.every(o => (o[0] - x) ** 2 + (o[1] - z) ** 2 > 950 * 950)) OASES.push([x, z]);
  }
  for (let i = 0; i < OASES.length; i++) { const [x, z] = OASES[i];
    for (let j = Math.floor((z - 140 + HALF) / BK); j <= Math.floor((z + 140 + HALF) / BK); j++) for (let k = Math.floor((x - 140 + HALF) / BK); k <= Math.floor((x + 140 + HALF) / BK); k++) {
      const key = bkey(k, j); let l = OIDX.get(key); if (!l) OIDX.set(key, l = []); l.push(i); } }
  // roads: minimum spanning tree over the oases (Prim) plus a few loops
  const n = OASES.length, inT = new Uint8Array(n), best = new Float64Array(n).fill(1e18), from = new Int32Array(n).fill(-1), edges = [];
  best[0] = 0;
  for (let it = 0; it < n; it++) {
    let u = -1; for (let i = 0; i < n; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
    inT[u] = 1; if (from[u] >= 0) edges.push([from[u], u]);
    for (let v = 0; v < n; v++) if (!inT[v]) { const d = (OASES[u][0] - OASES[v][0]) ** 2 + (OASES[u][1] - OASES[v][1]) ** 2; if (d < best[v]) { best[v] = d; from[v] = u; } }
  }
  const has = (i, j) => edges.some(e => (e[0] === i && e[1] === j) || (e[0] === j && e[1] === i));
  for (let i = 0; i < n; i += 7) { let bj = -1, bd = 1e18; for (let j = 0; j < n; j++) if (j !== i && !has(i, j)) { const d = (OASES[i][0] - OASES[j][0]) ** 2 + (OASES[i][1] - OASES[j][1]) ** 2; if (d < bd) { bd = d; bj = j; } } if (bj >= 0 && bd < 1700 * 1700) edges.push([i, bj]); }
  for (const [i, j] of edges) {
    const A = OASES[i], B = OASES[j], dx = B[0] - A[0], dz = B[1] - A[1], L = Math.hypot(dx, dz), nx = -dz / L, nz = dx / L, m = Math.ceil(L / 8), bend = (R() - .5) * L * .3, pts = [];
    for (let k = 0; k <= m; k++) { const t = k / m, w = Math.sin(t * Math.PI) * bend + Math.sin(t * Math.PI * 3 + i) * 14 * Math.sin(t * Math.PI); pts.push([A[0] + dx * t + nx * w, A[1] + dz * t + nz * w]); }
    addPoly('r', pts, 16);
  }
  const walk = (minR, segs, len, jit) => { let x, z; do { x = (R() * 2 - 1) * HALF * .74; z = (R() * 2 - 1) * HALF * .74; } while (Math.hypot(x, z) < minR);
    let a = R() * 6.2832; const pts = [[x, z]]; for (let i = 0; i < segs; i++) { a += (R() - .5) * jit; const l = len[0] + R() * (len[1] - len[0]); x += Math.cos(a) * l; z += Math.sin(a) * l; pts.push([x, z]); } return pts; };
  for (let i = 0; i < 26; i++) addPoly('m', walk(2200, 4 + (R() * 4 | 0), [550, 950], 1), 560);
  for (let i = 0; i < 42; i++) addPoly('c', walk(900, 6 + (R() * 6 | 0), [450, 850], .8), 470);
}
const scratchP = new Int32Array(16), scratchD = new Float64Array(16), scratchT = new Float64Array(16);
function nearest(type, x, z) { // per polyline: distance and position along it (0..1), for segments in this bucket
  const bx = Math.floor((x + HALF) / BK), bz = Math.floor((z + HALF) / BK); if (bx < 0 || bz < 0 || bx >= NB || bz >= NB) return 0;
  const l = IDX[type].get(bkey(bx, bz)); if (!l) return 0; const S = SEG[type]; let n = 0;
  for (const id of l) {
    const o = id * 7, ax = S[o], az = S[o + 1], dx = S[o + 2] - ax, dz = S[o + 3] - az, L2 = dx * dx + dz * dz || 1;
    let t = ((x - ax) * dx + (z - az) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; const d = Math.hypot(x - ax - dx * t, z - az - dz * t), poly = S[o + 4], tt = S[o + 5] + (S[o + 6] - S[o + 5]) * t;
    let q = 0; while (q < n && scratchP[q] !== poly) q++;
    if (q === n) { if (n >= 16) continue; scratchP[n] = poly; scratchD[n] = d; scratchT[n] = tt; n++; } else if (d < scratchD[q]) { scratchD[q] = d; scratchT[q] = tt; }
  }
  return n;
}

/* ---------- procedural height ---------- */
function baseH(x, z) {
  const n1 = fbm(x * .005, z * .005, 4), n2 = fbm(x * .02 + 50, z * .02, 3);
  const dir = (x * .8 + z * .35) * .05 + n1 * 3.2;
  const dune = 5.5 * Math.sin(dir) * (.55 + .45 * n2) + 2.2 * Math.sin(dir * 2.3 + 1) * (.5 + .5 * n1);
  const m = noise(x * .0045 + 20.3, z * .0045 - 11.7), tp = clamp((m - .3) / .07, 0, 1);
  let low = 7 + 7 * n1 + 1.5 * n2 + tp * tp * (3 - 2 * tp) * (24 + 8 * noise(x * .03, z * .03));
  let h = low + dune;
  const wx = x + noise(x * .003 + 5, z * .003) * 90, wz = z + noise(x * .003, z * .003 + 9) * 90;
  // mountain ridges with snowy peaks
  let n = nearest('m', wx, wz);
  for (let q = 0; q < n; q++) { const d = scratchD[q], t = scratchT[q]; if (d > 520) continue; const env = Math.sin(clamp(t, 0, 1) * Math.PI) ** .35;
    const body = Math.exp(-((d / 240) ** 2)) * env; if (body < .004) continue; const peaks = ridge(x * .0045 + 3, z * .0045 - 7);
    const add = body * (100 + 80 * peaks) + Math.exp(-((d / 95) ** 2)) * env * 28 * peaks; h += add; low += add; }
  // caravan roads: a gentle causeway over the dunes
  n = nearest('r', x, z); let rd = 1e9; for (let q = 0; q < n; q++) rd = Math.min(rd, scratchD[q]);
  if (rd < 14) { const k = rd / 14, w = k < .5 ? 1 : 1 - (k - .5) / .5; h = lerp(h, Math.max(1.4, low), clamp(w, 0, 1) * .85); }
  // canyons: raised rims, sheer walls, a dry floor and a deep stream down the middle
  n = nearest('c', wx, wz);
  for (let q = 0; q < n; q++) { const d = scratchD[q], t = scratchT[q]; const end = Math.min(1, Math.min(t, 1 - t) * 9); if (end <= 0) continue;
    const w = 105 + 30 * noise(x * .006, z * .006), k = d / w; if (k >= 2.4) continue;
    const rim = h + 30 * (k < 1 ? 1 : 1 - smooth((k - 1) / 1.4));
    let p;
    if (k >= 1) p = rim;
    else if (k < .1) p = -5.5;
    else if (k < .17) p = lerp(-5.5, 1.6, smooth((k - .1) / .07));
    else if (k < .42) p = 1.6 + (k - .17) * 6 + 1.2 * noise(x * .05, z * .05);
    else { const s = Math.sqrt((k - .42) / .58); p = lerp(3.1, rim, s) + Math.sin(k * 42) * 2.2 * s * (1 - s) * 4; }
    h = lerp(h, p, end); }
  // oases: a lake with a gentle shore
  const bx = Math.floor((x + HALF) / BK), bz = Math.floor((z + HALF) / BK), ol = OIDX.get(bkey(bx, bz));
  if (ol) for (const i of ol) { const d = Math.hypot(x - OASES[i][0], z - OASES[i][1]); if (d >= 46) continue; const t = d / 46, w = t < .45 ? 1 : 1 - (t - .45) / .55, sm = w * w * (3 - 2 * w); h = lerp(h, t < .45 ? -3 + t * 4 : 1.2 + (t - .45) * 6, sm); }
  // the sea around the world
  const rad = Math.hypot(x, z) + noise(x * .001, z * .001) * 600; h -= Math.max(0, rad - HALF * .86) * .32;
  return h;
}

/* ---------- tiles: cached heights + sparse player edits ---------- */
const DELTA = new Map(), SCORCH = new Map(), TC = new Map();
const tkey = (ti, tj) => tj * NT + ti;
const vbase = (gi, gj) => baseH(-HALF + gi * CELL, -HALF + gj * CELL);
function tileNew(ti, tj) { const t = { ti, tj, key: tkey(ti, tj), h: new Float32Array(TV * TV), sc: new Uint8Array(TV * TV), row: 0, ready: false, min: 1e9, max: -1e9 }; return t; }
function stepTile(t, rows) {
  const gi0 = t.ti * TILE, gj0 = t.tj * TILE;
  for (let r = 0; r < rows && t.row < TV; r++, t.row++) { const j = t.row, gj = gj0 + j;
    for (let i = 0; i < TV; i++) { const gi = gi0 + i, g = gj * VN + gi; const h = vbase(gi, gj) + (DELTA.get(g) || 0); t.h[j * TV + i] = h; t.sc[j * TV + i] = SCORCH.get(g) || 0; if (h < t.min) t.min = h; if (h > t.max) t.max = h; } }
  if (t.row >= TV) { t.ready = true; TC.set(t.key, t); }
  return t.ready;
}
let tileCap = 0; // 0 = no automatic eviction (the client manages its tiles)
function tileSync(ti, tj) {
  ti = clamp(ti, 0, NT - 1); tj = clamp(tj, 0, NT - 1); const k = tkey(ti, tj); let t = TC.get(k); if (t) return t;
  t = tileNew(ti, tj); stepTile(t, TV);
  if (tileCap && TC.size > tileCap) { const first = TC.keys().next().value; if (first !== k) TC.delete(first); }
  return t;
}
const getTile = (ti, tj) => TC.get(tkey(ti, tj)) || null;
const dropTile = (ti, tj) => TC.delete(tkey(ti, tj));
function vH(gi, gj) { gi = clamp(gi, 0, G); gj = clamp(gj, 0, G);
  const ti = Math.min(NT - 1, (gi / TILE) | 0), tj = Math.min(NT - 1, (gj / TILE) | 0), t = TC.get(tkey(ti, tj));
  if (t) return t.h[(gj - tj * TILE) * TV + (gi - ti * TILE)];
  return vbase(gi, gj) + (DELTA.get(gj * VN + gi) || 0);
}
function heightAt(x, z) {
  const fx = clamp((x + HALF) / CELL, 0, G - .001), fz = clamp((z + HALF) / CELL, 0, G - .001), i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j;
  const ti = Math.min(NT - 1, (i / TILE) | 0), tj = Math.min(NT - 1, (j / TILE) | 0), t = TC.get(tkey(ti, tj));
  if (t) { const k = (j - tj * TILE) * TV + (i - ti * TILE), h = t.h; return lerp(lerp(h[k], h[k + 1], tx), lerp(h[k + TV], h[k + TV + 1], tx), tz); }
  return lerp(lerp(vH(i, j), vH(i + 1, j), tx), lerp(vH(i, j + 1), vH(i + 1, j + 1), tx), tz);
}
const groundAt = (x, z) => Math.max(heightAt(x, z), 0);
function eachTileOf(gi, gj, f) { // a vertex on a tile border belongs to up to four tiles
  const tis = [Math.min(NT - 1, (gi / TILE) | 0)], tjs = [Math.min(NT - 1, (gj / TILE) | 0)];
  if (gi % TILE === 0 && gi > 0 && gi < G) tis.push(gi / TILE - 1); if (gj % TILE === 0 && gj > 0 && gj < G) tjs.push(gj / TILE - 1);
  for (const ti of tis) for (const tj of tjs) { const t = TC.get(tkey(ti, tj)); if (t) f(t, (gj - tj * TILE) * TV + (gi - ti * TILE)); }
}
function setV(gi, gj, v) { const g = gj * VN + gi, old = vH(gi, gj), d = (DELTA.get(g) || 0) + (v - old);
  if (Math.abs(d) < .01) DELTA.delete(g); else DELTA.set(g, d); eachTileOf(gi, gj, (t, k) => { t.h[k] = v; }); }
function setS(gi, gj, s) { const g = gj * VN + gi; s = clamp(Math.round(s), 0, 255); if (s) SCORCH.set(g, s); else SCORCH.delete(g); eachTileOf(gi, gj, (t, k) => { t.sc[k] = s; }); }
const getS = (gi, gj) => SCORCH.get(gj * VN + gi) || 0;

/* ---------- terrain operations (deterministic) ---------- */
const W = {};
function deform(x, z, r, f, kind) {
  const i0 = clamp(Math.floor((x - r + HALF) / CELL), 0, G), i1 = clamp(Math.ceil((x + r + HALF) / CELL), 0, G),
    j0 = clamp(Math.floor((z - r + HALF) / CELL), 0, G), j1 = clamp(Math.ceil((z + r + HALF) / CELL), 0, G);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const vx = -HALF + i * CELL, vz = -HALF + j * CELL, d = Math.hypot(vx - x, vz - z);
    if (d <= r) f(i, j, d / r, vx, vz);
  }
  if (W.onDeform) W.onDeform(x, z, r, kind || 'h');
}
const scorchAt = (x, z, r, a) => deform(x, z, r, (i, j, t) => setS(i, j, Math.min(120, getS(i, j) + a * 120 * (1 - t))), 'sc');
// a fireball chips the ground: a shallow dent, never deeper than 4 m below the original land
function crater(x, z, r = 9, depth = 1.1) { deform(x, z, r, (i, j, t) => { const old = vH(i, j), floor = vbase(i, j) - 4; if (old <= floor) return; setV(i, j, Math.max(floor, old - depth * (1 - t * t))); }, 'cr'); }
function flatten(x, z, y, R) { const e = R / (R + 10); deform(x, z, R + 10, (i, j, t) => { const w = t < e ? 1 : 1 - (t - e) / (1 - e); setV(i, j, lerp(vH(i, j), y, clamp(w, 0, 1))); if (getS(i, j)) setS(i, j, 0); }); }

/* ---------- state encoding: only the edits ---------- */
function toB64(u8) { if (typeof Buffer !== 'undefined') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64'); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(str) { if (typeof Buffer !== 'undefined') { const b = Buffer.from(str, 'base64'); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); } const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function encode() {
  const keys = [], vals = []; for (const [g, d] of DELTA) { const v = Math.round(d * 20); if (v) { keys.push(g); vals.push(clamp(v, -32000, 32000)); } }
  return { v: WORLD_VER, k: toB64(new Uint8Array(new Int32Array(keys).buffer)), d: toB64(new Uint8Array(new Int16Array(vals).buffer)) };
}
function decode(t) {
  if (!t || t.v !== WORLD_VER) throw new Error('bad terrain');
  const k = new Int32Array(fromB64(t.k).buffer), d = new Int16Array(fromB64(t.d).buffer); if (k.length !== d.length) throw new Error('bad terrain');
  const old = new Map(DELTA); DELTA.clear(); for (let i = 0; i < k.length; i++) DELTA.set(k[i], d[i] / 20);
  // patch the cached tiles by the difference
  for (const t2 of TC.values()) { const gi0 = t2.ti * TILE, gj0 = t2.tj * TILE;
    for (let j = 0; j < TV; j++) for (let i = 0; i < TV; i++) { const g = (gj0 + j) * VN + gi0 + i, a = old.get(g) || 0, b = DELTA.get(g) || 0; if (a !== b) t2.h[j * TV + i] += b - a; } }
}
function genWorld() { } // kept for compatibility: the land is generated on demand


/* ---------- mana balls: roll down steep slopes, drift together and merge into bigger balls ---------- */
const manaR = v => 1.15 * Math.cbrt(Math.max(1, v) / 10);
function manaStep(list, active) { // list items: {x,z,v,o}; mutates them; returns {moved:Set, gone:Set}
  const moved = new Set(), gone = new Set(), C = 30, grid = new Map(), key = (x, z) => Math.floor(x / C) * 100003 + Math.floor(z / C);
  for (const a of list) { const k = key(a.x, a.z); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(a); }
  for (const a of list) {
    if (gone.has(a) || (active && !active(a))) continue;
    const h = heightAt(a.x, a.z), gx = heightAt(a.x + 2, a.z) - heightAt(a.x - 2, a.z), gz = heightAt(a.x, a.z + 2) - heightAt(a.x, a.z - 2), sl = Math.hypot(gx, gz) / 4;
    if (sl > .16 && h > .3) { const step = Math.min(7, (sl - .16) * 30), nx = a.x - gx / (sl * 4) * step, nz = a.z - gz / (sl * 4) * step; if (heightAt(nx, nz) > .15) { a.x = nx; a.z = nz; moved.add(a); } }
    const ra = manaR(a.v), cx = Math.floor(a.x / C), cz = Math.floor(a.z / C);
    for (let j = cz - 1; j <= cz + 1; j++) for (let i = cx - 1; i <= cx + 1; i++) { const l = grid.get(i * 100003 + j); if (!l) continue;
      for (const b of l) { if (b === a || gone.has(b) || gone.has(a) || b.o !== a.o) continue; const d = Math.hypot(b.x - a.x, b.z - a.z), rb = manaR(b.v);
        if (d < ra + rb + .6) { const big = a.v >= b.v ? a : b, small = big === a ? b : a; big.x = (big.x * big.v + small.x * small.v) / (big.v + small.v); big.z = (big.z * big.v + small.z * small.v) / (big.v + small.v); big.v = Math.min(5000, +(big.v + small.v).toFixed(1)); gone.add(small); moved.add(big); moved.delete(small); }
        else if (d < 16) { const k = Math.min(1.5, (d - ra - rb) * .5) / d; a.x += (b.x - a.x) * k; a.z += (b.z - a.z) * k; moved.add(a); } } }
  }
  return { moved, gone };
}

/* road and oasis queries for drawing and planning */
function roadSegsIn(x0, z0, x1, z1) {
  const out = new Set(); for (let j = Math.floor((z0 + HALF) / BK); j <= Math.floor((z1 + HALF) / BK); j++) for (let i = Math.floor((x0 + HALF) / BK); i <= Math.floor((x1 + HALF) / BK); i++) {
    const l = IDX.r.get(bkey(i, j)); if (l) for (const id of l) out.add(id); }
  const S = SEG.r, res = []; for (const id of out) { const o = id * 7; res.push([S[o], S[o + 1], S[o + 2], S[o + 3]]); } return res;
}
const oasesIn = (x0, z0, x1, z1, pad = 0) => OASES.filter(o => o[0] >= x0 - pad && o[0] < x1 + pad && o[1] >= z0 - pad && o[1] < z1 + pad);

Object.assign(W, { clamp, lerp, smooth, mulberry, noise, fbm, G, CELL, HALF, VN, TILE, NT, TS, TV, LV, castleR, castleZone, levelFor, CASTLE_MAX, RINGS, LEVEL_COST,
  MOUNTAINS, CANYONS, OASES, ROADS, WORLD_VER, genWorld, baseH, heightAt, groundAt, vH, deform, scorchAt, flatten, crater, CASTLE_GAP, encode, decode,
  manaStep, manaR, tileNew, stepTile, tileSync, getTile, dropTile, TC, DELTA, roadSegsIn, oasesIn, setTileCap: n => { tileCap = n; } });
if (typeof module !== 'undefined' && module.exports) module.exports = W; else root.World = W;
})(typeof self !== 'undefined' ? self : this);
