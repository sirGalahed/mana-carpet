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
  { id: 'meadow', name: 'Луга', c: [0, 0], col: [.36, .6, .25], snow: 999, sand: 1, tree: 'oak', td: .75, fog: [.62, .75, .9] },
  { id: 'peaks', name: 'Пики Виверны', c: [40, -560], col: [.47, .44, .4], snow: 58, sand: .4, tree: 'pine', td: .45, fog: [.66, .72, .82] },
  { id: 'tundra', name: 'Тундра', c: [-520, -380], col: [.86, .9, .96], snow: 999, sand: 0, tree: 'snowpine', td: .4, fog: [.85, .9, .97] },
  { id: 'desert', name: 'Пустыня', c: [520, -320], col: [.86, .73, .47], snow: 999, sand: 1, tree: 'palm', td: .12, fog: [.93, .82, .62] },
  { id: 'swamp', name: 'Болота', c: [-480, 420], col: [.31, .39, .22], snow: 999, sand: .25, tree: 'willow', td: .6, fog: [.55, .62, .5] },
  { id: 'ash', name: 'Пепельные земли', c: [470, 440], col: [.25, .21, .2], snow: 999, sand: 0, tree: 'dead', td: .22, fog: [.55, .38, .33] }
];
const G = 200, CELL = 8, HALF = G * CELL / 2, VN = G + 1, NV = VN * VN;
const H = new Float32Array(NV), BC = new Float32Array(NV * 3), SNOW = new Float32Array(NV), SAND = new Float32Array(NV),
  SCORCH = new Float32Array(NV), FROST = new Float32Array(NV), BIO = new Uint8Array(NV);
/* castle levels: mana stored needed for level 1..6 */
const LV = [0, 80, 220, 450, 800, 1300];
const castleR = level => 9 + level * 5;
const levelFor = stored => { let l = 1; for (let i = 0; i < LV.length; i++) if (stored >= LV[i]) l = i + 1; return l; };

function bweights(x, z) {
  const wx = x + noise(x * .004, z * .004) * 110, wz = z + noise(x * .004 + 31.7, z * .004 + 7.3) * 110;
  const d = BIOMES.map(b => Math.hypot(wx - b.c[0], wz - b.c[1])); const m = Math.min(...d);
  const w = d.map(v => Math.exp(-(v - m) / 40)); const s = w.reduce((a, b) => a + b, 0); return w.map(v => v / s);
}
function bheight(i, x, z) {
  const n1 = fbm(x * .006, z * .006, 4), n2 = fbm(x * .022 + 50, z * .022, 3);
  switch (i) {
    case 0: return 7 + 16 * n1 + 4 * n2;
    case 1: return 22 + 80 * ridge(x * .007, z * .007) + 8 * n2;
    case 2: return 10 + 34 * (n1 * .5 + .5) + 6 * n2;
    case 3: return 6 + 6 * Math.sin((x * .8 + z * .35) * .05 + n1 * 3) + 5 * n2 + 8 * n1;
    case 4: return 1.2 + 4 * n1 + 3.5 * n2;
    case 5: { const d = Math.hypot(x - 470, z - 440); let v = 8 + 20 * (n1 * .5 + .5) + 5 * n2 + Math.max(0, 75 - d * .42); if (d < 22) v -= (22 - d) * 1.1; return v; }
  }
  return 0;
}
function biomeAt(x, z) { const w = bweights(x, z); let b = 0; for (let i = 1; i < 6; i++) if (w[i] > w[b]) b = i; return b; }
function genWorld() {
  for (let j = 0; j < VN; j++) for (let i = 0; i < VN; i++) {
    const x = -HALF + i * CELL, z = -HALF + j * CELL, k = j * VN + i, w = bweights(x, z);
    let h = 0, r = 0, g = 0, b = 0, sn = 0, sa = 0, top = 0;
    for (let q = 0; q < 6; q++) { if (w[q] < .002) continue; const B = BIOMES[q]; h += w[q] * bheight(q, x, z); r += w[q] * B.col[0]; g += w[q] * B.col[1]; b += w[q] * B.col[2]; sn += w[q] * Math.min(B.snow, 300); sa += w[q] * B.sand; if (w[q] > w[top]) top = q; }
    const rad = Math.hypot(x, z) + noise(x * .01, z * .01) * 40; h -= Math.max(0, rad - 640) * .32;
    const sea = noise(x * .0035 + 9.1, z * .0035 - 3.3); if (sea > .32) h -= (sea - .32) * 90;
    const v = .9 + .2 * noise(x * .05, z * .05);
    H[k] = h; BC[k * 3] = r * v; BC[k * 3 + 1] = g * v; BC[k * 3 + 2] = b * v; SNOW[k] = sn; SAND[k] = sa; BIO[k] = top;
    SCORCH[k] = 0; FROST[k] = 0;
  }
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

Object.assign(W, { clamp, lerp, mulberry, noise, fbm, BIOMES, G, CELL, HALF, VN, NV, H, BC, SNOW, SAND, SCORCH, FROST, BIO, LV, castleR, levelFor,
  bweights, biomeAt, genWorld, gidx, heightAt, groundAt, deform, scorchAt, stormStrikes, strike, blizStart, blizEnd, quake, crater, VOLC_STEPS,
  volcanoStep, volcanoEnd, flatten, applySpell, encode, decode, AREA: ['storm', 'blizzard', 'quake', 'meteor', 'volcano'] });
if (typeof module !== 'undefined' && module.exports) module.exports = W; else root.World = W;
})(typeof self !== 'undefined' ? self : this);
