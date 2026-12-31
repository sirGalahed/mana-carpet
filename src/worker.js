/* Mana Carpet on Cloudflare: static files come from ./public, the shared world lives in one
   Durable Object ("World") that holds every WebSocket, runs the 1-second world tick and saves
   the world gzipped into its own storage. */
import createGame from './game.js';

const CHUNK = 1000 * 1024; // storage values are kept under the per-value limit

export class World {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.timer = null; this.saving = false; this.lastSave = Date.now();
    this.game = createGame({ log: (...a) => console.log(...a) });
    ctx.blockConcurrencyWhile(async () => { this.game.load(await this.read()); await this.save(); });
  }
  async read() {
    const n = await this.ctx.storage.get('w:n'); if (!n) return null;
    const parts = await this.ctx.storage.get(Array.from({ length: n }, (_, i) => 'w:' + i));
    const bufs = Array.from({ length: n }, (_, i) => new Uint8Array(parts.get('w:' + i)));
    const blob = new Blob(bufs).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(blob).text();
  }
  async save() {
    if (this.saving) return; this.saving = true;
    try {
      const json = this.game.pack(); this.game.dirty = false;
      const gz = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      const n = Math.max(1, Math.ceil(gz.length / CHUNK)), put = { 'w:n': n };
      for (let i = 0; i < n; i++) put['w:' + i] = gz.slice(i * CHUNK, (i + 1) * CHUNK).buffer;
      await this.ctx.storage.put(put); this.lastSave = Date.now();
    } catch (e) { this.game.dirty = true; console.log('save failed', e.message); }
    this.saving = false;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try { this.game.step(); } catch (e) { console.log('tick error', e.message); }
      if (this.game.dirty && Date.now() - this.lastSave > 20000) this.save();
    }, 1000);
  }
  async stopIfEmpty() { if (this.game.clients.size) return; clearInterval(this.timer); this.timer = null; await this.save(); }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/api/status') return Response.json({ ...this.game.status(), storage: 'durable-object' });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const c = this.game.connect({ send: s => server.send(s), close: () => server.close(1000, 'bye') });
    server.addEventListener('message', e => this.game.message(c, typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data)));
    const gone = () => { this.game.close(c); this.ctx.waitUntil(this.stopIfEmpty()); };
    server.addEventListener('close', gone); server.addEventListener('error', gone);
    this.start();
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/healthz') return new Response('ok');
    if (url.pathname === '/ws' || url.pathname === '/api/status') return env.WORLD.get(env.WORLD.idFromName('world')).fetch(req);
    return env.ASSETS.fetch(req);
  }
};
