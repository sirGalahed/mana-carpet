/* Mana Carpet — shared world module (browser + Node).
   Terrain generation and every terrain-changing operation live here,
   so the server and all clients change the land in exactly the same way. */
(function (root) {
'use strict';
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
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

/* ---------- biomes ---------- */
const BIOMES = [
  { id: 'desert', name: 'Пустыня', c: [0, 0], col: [.86, .73, .47], snow: 999, sand: 1, tree: 'palm', td: .12, fog: [.93, .82, .64] }
];
const WORLD_VER = 4;
const G = 640, CELL = 8, HALF = G * CELL / 2, VN = G + 1, NV = VN * VN;
const H = new Float32Array(NV), BC = new Float32Array(NV * 3), SNOW = new Float32Array(NV), SAND = new Float32Array(NV),
  SCORCH = new Float32Array(NV), FROST = new Float32Array(NV), BIO = new Uint8Array(NV);
/* castle levels: mana stored needed for level 1..6 */
const LV = [0, 80, 220, 450, 800, 1300];
/* fortress footprint by level: keep, ring 1 towers, ring 1 walls, ring 2 towers, ring 2 walls, ring 3 towers, ring 3 walls */
const CASTLE_MAX = 7, RINGS = [14, 24, 34];
const castleR = level => [9, 17, 17, 27, 27, 37, 37][Math.max(1, Math.min(7, level)) - 1];
const levelFor = stored => { let l = 1; for (let i = 0; i < LV.length; i++) if (stored >= LV[i]) l = i + 1; return l; };

function bweights() { return [1]; }
function desertH(x, z) {
  const n1 = fbm(x * .005, z * .005, 4), n2 = fbm(x * .02 + 50, z * .02, 3);
  const dir = (x * .8 + z * .35) * .05 + n1 * 3.2;
  let h = 7 + 5.5 * Math.sin(dir) * (.55 + .45 * n2) + 2.2 * Math.sin(dir * 2.3 + 1) * (.5 + .5 * n1) + 7 * n1 + 1.5 * n2;
  const m = noise(x * .0045 + 20.3, z * .0045 - 11.7), t = clamp((m - .3) / .07, 0, 1);
  h += t * t * (3 - 2 * t) * (24 + 8 * noise(x * .03, z * .03));
  return h;
}
function biomeAt() { return 0; }
/* long mountain ridges with snow caps and deep canyons with streams (polylines) */
const MOUNTAINS = [[[-2050, -1250], [-1300, -1450], [-500, -1650], [350, -1950], [1250, -1700], [1800, -1350]], [[1300, 500], [1650, 1050], [1950, 1600], [2150, 2150]], [[-2150, 450], [-1800, 1100], [-1350, 1700], [-1000, 2200]]];
const CANYONS = [[[-450, -320], [-900, 120], [-1400, 450], [-1900, 620], [-2350, 900]], [[380, 520], [850, 330], [1300, -180], [1750, -560], [2250, -760]], [[-160, -950], [180, -1300], [-60, -1750], [260, -2300]]];
function segDist(x, z, pts) { let best = 1e9, bt = 0; for (let i = 0; i < pts.length - 1; i++) { const [ax, az] = pts[i], [bx, bz] = pts[i + 1], dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz; let t = ((x - ax) * dx + (z - az) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; const d = Math.hypot(x - ax - dx * t, z - az - dz * t); if (d < best) { best = d; bt = i + t; } } return [best, bt / (pts.length - 1)]; }
function reliefAdd(x, z, h) {
  const wx = x + noise(x * .003 + 5, z * .003) * 90, wz = z + noise(x * .003, z * .003 + 9) * 90;
  for (const m of MOUNTAINS) { const [d, t] = segDist(wx, wz, m); if (d > 420) continue; const env = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI) ** .35;
    const body = Math.exp(-((d / 230) ** 2)) * env, peaks = ridge(x * .0045 + 3, z * .0045 - 7);
    h += body * (95 + 75 * peaks) + Math.exp(-((d / 90) ** 2)) * env * 25 * peaks; }
  for (const c of CANYONS) { const [d, t] = segDist(wx, wz, c); const end = Math.min(1, Math.min(t, 1 - t) * 12); if (d > 75 || end <= 0) continue;
    const w = 46 + 14 * noise(x * .01, z * .01), k = d / w; if (k >= 1) continue; const floor = -1.6;
    const wall = k < .22 ? 0 : Math.min(1, ((k - .22) / .78) ** .45 + .06 * Math.sin(k * 40));
    h = lerp(h, lerp(floor, h, wall), end); }
  return h;
}
/* oases and the caravan roads between them (deterministic, shared by server and clients) */
const OASES = [], ROADS = [];
{
  const R = mulberry(31); OASES.push([140, 120]);
  for (let tries = 0; OASES.length < 24 && tries < 4000; tries++) {
    const a = R() * 6.2832, d = 200 + R() * (HALF * .78), x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (OASES.every(o => Math.hypot(o[0] - x, o[1] - z) > 520)) OASES.push([x, z]);
  }
  // minimum spanning tree + one extra loop road
  const inT = [0], edges = [];
  while (inT.length < OASES.length) {
    let best = null;
    for (const i of inT) for (let j = 0; j < OASES.length; j++) if (!inT.includes(j)) { const d = Math.hypot(OASES[i][0] - OASES[j][0], OASES[i][1] - OASES[j][1]); if (!best || d < best[2]) best = [i, j, d]; }
    edges.push(best); inT.push(best[1]);
  }
  let far = null; for (let i = 1; i < OASES.length; i++) for (let j = i + 1; j < OASES.length; j++) { const d = Math.hypot(OASES[i][0] - OASES[j][0], OASES[i][1] - OASES[j][1]); if (d < 1100 && !edges.some(e => (e[0] === i && e[1] === j) || (e[0] === j && e[1] === i)) && (!far || d < far[2])) far = [i, j, d]; }
  if (far) edges.push(far);
  for (const [i, j] of edges) {
    const A = OASES[i], B = OASES[j], dx = B[0] - A[0], dz = B[1] - A[1], L = Math.hypot(dx, dz), nx = -dz / L, nz = dx / L, n = Math.ceil(L / 6), bend = (R() - .5) * L * .35, pts = [];
    for (let k = 0; k <= n; k++) { const t = k / n, w = Math.sin(t * Math.PI) * bend + Math.sin(t * Math.PI * 3 + i) * 12 * Math.sin(t * Math.PI); pts.push([A[0] + dx * t + nx * w, A[1] + dz * t + nz * w]); }
    ROADS.push(pts);
  }
}
function genWorld() {
  const B = BIOMES[0];
  for (let j = 0; j < VN; j++) for (let i = 0; i < VN; i++) {
    const x = -HALF + i * CELL, z = -HALF + j * CELL, k = j * VN + i;
    let h = reliefAdd(x, z, desertH(x, z));
    const rad = Math.hypot(x, z) + noise(x * .01, z * .01) * 40; h -= Math.max(0, rad - HALF * .86) * .32;
    const v = .9 + .2 * noise(x * .05, z * .05);
    H[k] = h; BC[k * 3] = B.col[0] * v; BC[k * 3 + 1] = B.col[1] * v; BC[k * 3 + 2] = B.col[2] * v; SNOW[k] = 999; SAND[k] = 1; BIO[k] = 0; SCORCH[k] = 0; FROST[k] = 0;
  }
  const hook = W.onDeform; W.onDeform = null;
  // roads: smooth the dunes along each road into a gentle causeway
  for (const pts of ROADS) {
    const raw = pts.map(p => Math.max(1.4, heightAt(p[0], p[1])));
    const prof = raw.map((_, k) => { let s = 0, c = 0; for (let q = -8; q <= 8; q++) { const v = raw[k + q]; if (v !== undefined) { s += v; c++; } } return s / c; });
    pts.forEach((p, k) => deform(p[0], p[1], 13, (kk, t) => { const w = t < .5 ? 1 : 1 - (t - .5) / .5; H[kk] = lerp(H[kk], prof[k], clamp(w, 0, 1) * .85); }));
  }
  // oases: a lake with a gentle shore
  for (const [x, z] of OASES) deform(x, z, 46, (kk, t) => { const w = t < .45 ? 1 : 1 - (t - .45) / .55, sm = w * w * (3 - 2 * w); H[kk] = lerp(H[kk], t < .45 ? -3 + t * 4 : 1.2 + (t - .45) * 6, sm); });
  W.onDeform = hook;
}
const gidx = (x, z) => { const i = clamp(Math.round((x + HALF) / CELL), 0, G), j = clamp(Math.round((z + HALF) / CELL), 0, G); return j * VN + i; };
function heightAt(x, z) {
  const fx = clamp((x + HALF) / CELL, 0, G - .001), fz = clamp((z + HALF) / CELL, 0, G - .001), i = fx | 0, j = fz | 0, tx = fx - i, tz = fz - j, k = j * VN + i;
  return lerp(lerp(H[k], H[k + 1], tx), lerp(H[k + VN], H[k + VN + 1], tx), tz);
}
const groundAt = (x, z) => Math.max(heightAt(x, z), 0);

/* ---------- terrain operations (deterministic) ---------- */
const W = {};
function deform(x, z, r, f) {
  const i0 = clamp(Math.floor((x - r + HALF) / CELL), 0, G), i1 = clamp(Math.ceil((x + r + HALF) / CELL), 0, G),
    j0 = clamp(Math.floor((z - r + HALF) / CELL), 0, G), j1 = clamp(Math.ceil((z + r + HALF) / CELL), 0, G);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const vx = -HALF + i * CELL, vz = -HALF + j * CELL, d = Math.hypot(vx - x, vz - z);
    if (d <= r) f(j * VN + i, d / r, vx, vz);
  }
  if (W.onDeform) W.onDeform(x, z, r);
}
const scorchAt = (x, z, r, a) => deform(x, z, r, (k, t) => { SCORCH[k] = Math.min(1, SCORCH[k] + a * (1 - t)); });
function stormStrikes(seed, x, z) { const R = mulberry(seed | 0); const a = []; for (let i = 0; i < 50; i++) { const an = R() * 6.2832, r = Math.sqrt(R()) * 60; a.push([x + Math.cos(an) * r, z + Math.sin(an) * r]); } return a; }
const strike = (x, z) => scorchAt(x, z, 6, .5);
const blizStart = (x, z) => deform(x, z, 75, (k, t) => { FROST[k] = Math.max(FROST[k], 1 - t * t); });
const blizEnd = (x, z) => deform(x, z, 75, k => { FROST[k] *= .4; });
function quake(x, z, seed) { const R = mulberry(seed | 0); deform(x, z, 85, (k, t, vx, vz) => { H[k] += (noise(vx * .08 + (seed | 0) % 97, vz * .08) * 9 + (R() - .5) * 3) * (1 - t); }); }
function crater(x, z, r, depth) { deform(x, z, r * 1.25, (k, t) => { const rim = t > .8 ? (1 - t) / .2 * depth * .25 : 0; H[k] += t < .8 ? -depth * (1 - (t / .8) ** 2) : rim; SCORCH[k] = Math.min(1, SCORCH[k] + (1 - t) * .8); }); }
const VOLC_STEPS = 35;
function volcanoStep(x, z) { deform(x, z, 46, (k, t) => { const c = t < .18 ? -.6 : 1; H[k] += 1.4 * c * Math.max(0, 1 - t) ** 1.4; SCORCH[k] = Math.min(t < .25 ? 2 : 1, SCORCH[k] + .1 * (t < .25 ? .9 : .3)); }); }
const volcanoEnd = (x, z) => deform(x, z, 12, k => { if (SCORCH[k] > 1) SCORCH[k] = 1.3; });
function flatten(x, z, y, R) { const e = R / (R + 10); deform(x, z, R + 10, (k, t) => { const w = t < e ? 1 : 1 - (t - e) / (1 - e); H[k] = lerp(H[k], y, clamp(w, 0, 1)); SCORCH[k] = 0; }); }
/* the whole, final effect of an area spell — what the server stores */
function applySpell(k, x, z, seed) {
  if (k === 'storm') for (const s of stormStrikes(seed, x, z)) strike(s[0], s[1]);
  else if (k === 'blizzard') { blizStart(x, z); blizEnd(x, z); }
  else if (k === 'quake') quake(x, z, seed);
  else if (k === 'meteor') crater(x, z, 30, 24);
  else if (k === 'volcano') { for (let i = 0; i < VOLC_STEPS; i++) volcanoStep(x, z); volcanoEnd(x, z); }
}

/* ---------- state encoding ---------- */
function toB64(u8) { if (typeof Buffer !== 'undefined') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64'); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(str) { if (typeof Buffer !== 'undefined') { const b = Buffer.from(str, 'base64'); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); } const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function encode() {
  const h = new Int16Array(NV), sc = new Uint8Array(NV), fr = new Uint8Array(NV);
  for (let k = 0; k < NV; k++) { h[k] = clamp(Math.round(H[k] * 20), -32000, 32000); sc[k] = clamp(Math.round(SCORCH[k] * 120), 0, 255); fr[k] = clamp(Math.round(FROST[k] * 255), 0, 255); }
  return { h: toB64(new Uint8Array(h.buffer)), sc: toB64(sc), fr: toB64(fr) };
}
function decode(t) {
  const hb = fromB64(t.h), h = new Int16Array(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.byteLength)), sc = fromB64(t.sc), fr = fromB64(t.fr);
  if (h.length !== NV || sc.length !== NV || fr.length !== NV) throw new Error('bad terrain');
  for (let k = 0; k < NV; k++) { H[k] = h[k] / 20; SCORCH[k] = sc[k] / 120; FROST[k] = fr[k] / 255; }
}

Object.assign(W, { clamp, lerp, mulberry, noise, fbm, BIOMES, G, CELL, HALF, VN, NV, H, BC, SNOW, SAND, SCORCH, FROST, BIO, LV, castleR, levelFor, CASTLE_MAX, RINGS, MOUNTAINS, CANYONS,
  bweights, biomeAt, genWorld, OASES, ROADS, WORLD_VER, gidx, heightAt, groundAt, deform, scorchAt, stormStrikes, strike, blizStart, blizEnd, quake, crater, VOLC_STEPS,
  volcanoStep, volcanoEnd, flatten, applySpell, encode, decode, AREA: ['storm', 'blizzard', 'quake', 'meteor', 'volcano'] });
if (typeof module !== 'undefined' && module.exports) module.exports = W; else root.World = W;
})(typeof self !== 'undefined' ? self : this);
