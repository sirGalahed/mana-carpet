'use strict';
const test = require('node:test'), assert = require('node:assert');
const W = require('../public/world.js');
const createGame = require('../src/game.js');

test('the world is the same everywhere', () => {
  assert.strictEqual(W.baseH(1234, -567), W.baseH(1234, -567));
  assert.ok(Number.isFinite(W.heightAt(0, 0)));
});

test('a player joins, builds a castle, and the world survives a save', () => {
  const g = createGame(); g.load(null);
  const out = []; const c = g.connect({ send: s => out.push(JSON.parse(s)), close() { } });
  g.message(c, JSON.stringify({ t: 'hello', name: 'Test' }));
  assert.strictEqual(out[0].t, 'welcome');
  g.message(c, JSON.stringify({ t: 'st', p: [0, 40, 0], y: 0, hp: 120 }));
  for (let i = 0; i < 3; i++) g.step();
  g.message(c, JSON.stringify({ t: 'build', x: 300, z: 200 }));
  assert.ok(out.some(m => m.t === 'castle'));
  const saved = g.pack(), g2 = createGame(); g2.load(saved);
  assert.strictEqual(g2.status().castles, 1);
});

test('the site has its page and the client', () => {
  const fs = require('fs');
  for (const f of ['public/index.html', 'public/world.js', 'public/assets/wizard.png', 'public/lib/playcanvas-2.24.3.min.js']) assert.ok(fs.existsSync(f), f);
});
