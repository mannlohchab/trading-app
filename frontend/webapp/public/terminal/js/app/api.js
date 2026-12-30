// REST + WebSocket client. Session cookie is HttpOnly; mutating calls carry X-Requested-With.
import { Emitter } from '../core/util.js';

export class ApiError extends Error { constructor(msg, status, code) { super(msg); this.status = status; this.code = code; } }

// Our backend owns /api, so the terminal API is mounted under /api/v1/terminal (the terminal module):
// '/api/history' → '/api/v1/terminal/history'. The live feed is /api/v1/terminal/ws.
export const API_BASE = '/api/v1/terminal';

/** Backend URL for a terminal path. */
export const apiUrl = (path) => (path.startsWith('/api/') ? API_BASE + path.slice(4) : path);

export const log = new Emitter();
const LOG = [];
export function logLine(level, msg, data) {
  const e = { ts: Date.now(), level, msg: String(msg), data };
  LOG.push(e); if (LOG.length > 1000) LOG.shift();
  log.emit('line', e);
}
export function logLines() { return LOG.slice(); }

/** Inside the web app, the app answers some requests itself (its price alerts and paper account): the function gets
 *  (method, path, body) and returns undefined for what is the server's. Set through app.setHostApi. */
let hostApi = null;
export const setHostApi = (fn) => { hostApi = fn; };

export async function api(path, opts = {}) {
  const own = hostApi?.(opts.method || 'GET', path, opts.body);
  if (own !== undefined) return own;
  const url = apiUrl(path);
  const init = { method: opts.method || 'GET', headers: { 'X-Requested-With': 'terminal' }, credentials: 'same-origin' };
  if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
  const t0 = performance.now();
  // keepalive: the request outlives the page (a reload right after a change). The browser caps such bodies at 64 KB.
  if (opts.keepalive && new TextEncoder().encode(init.body || '').length < 60000) init.keepalive = true;
  let r;
  try { r = await fetch(url, init).catch(e => { if (!init.keepalive) throw e; delete init.keepalive; return fetch(url, init); }); } catch (e) { logLine('error', `${init.method} ${url} network error`); throw new ApiError('Server unreachable', 0); }
  const ms = Math.round(performance.now() - t0);
  let j = null; try { j = await r.json(); } catch (_) { /* */ }
  if (!r.ok) {
    const msg = j?.detail ? (typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)) : `HTTP ${r.status}`;
    logLine('error', `${init.method} ${url.split('?')[0]} → ${r.status} ${msg} (${ms} ms)`);
    if (r.status === 401) log.emit('unauth');
    throw new ApiError(msg, r.status, j?.code);
  }
  logLine('info', `${init.method} ${url.split('?')[0]} → ${r.status} (${ms} ms)`);
  return j;
}
export const get = (p) => api(p);
export const post = (p, body, opts) => api(p, { ...opts, method: 'POST', body: body ?? {} });
export const put = (p, body, opts) => api(p, { ...opts, method: 'PUT', body });
export const del = (p) => api(p, { method: 'DELETE' });

// ------------------------------------------------------------------ live ticks
class Live extends Emitter {
  constructor() {
    super();
    this.refs = new Map();   // key -> count
    this.depth = new Map();
    this.ticks = new Map();  // key -> last tick
    this.state = 'disconnected'; this.feed = null; this.lastMsg = 0; this.retry = 1000;
  }
  connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${API_BASE}/ws`);
    this.ws = ws; this._set('connecting');
    ws.onopen = () => {
      this._set('connected'); this.retry = 1000;
      const keys = [...this.refs.keys()]; if (keys.length) ws.send(JSON.stringify({ op: 'sub', keys }));
      const dk = [...this.depth.keys()]; if (dk.length) ws.send(JSON.stringify({ op: 'sub', keys: dk, depth: true }));
      clearInterval(this._pi); this._pi = setInterval(() => this.send({ op: 'ping' }), 15000);
    };
    ws.onmessage = ev => {
      this.lastMsg = Date.now();
      const m = JSON.parse(ev.data);
      if (m.type === 'ticks') { for (const [k, t] of Object.entries(m.data)) { this.ticks.set(k, t); this.emit('tick:' + k, t); } this.emit('ticks', m.data); }
      else if (m.type === 'hello') { this.feed = m.state; this.stream = m.stream; this.emit('status'); }
      else if (m.type === 'pong') { this.feed = m.feed; this.lastTick = m.last_tick; this.emit('status'); }
      else this.emit(m.type, m);
    };
    ws.onclose = (e) => {
      clearInterval(this._pi); this._set('disconnected');
      if (e.code === 4401) { this._set('unauthorized'); return; }
      setTimeout(() => this.connect(), this.retry); this.retry = Math.min(this.retry * 2, 15000);
      logLine('warn', `live connection closed (${e.code}); reconnecting`);
    };
  }
  close() { this.ws?.close(); }
  _set(s) { this.state = s; this.emit('status'); }
  send(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  sub(keys, depth = false) {
    const map = depth ? this.depth : this.refs, add = [];
    for (const k of keys) { const n = (map.get(k) || 0) + 1; map.set(k, n); if (n === 1) add.push(k); }
    if (add.length) this.send({ op: 'sub', keys: add, depth });
  }
  unsub(keys, depth = false) {
    const map = depth ? this.depth : this.refs, rm = [];
    for (const k of keys) { const n = (map.get(k) || 0) - 1; if (n <= 0) { map.delete(k); rm.push(k); } else map.set(k, n); }
    if (rm.length) this.send({ op: 'unsub', keys: rm });
  }
  stale() { return this.ticks.size && Date.now() - this.lastMsg > 60000; }
}
export const live = new Live();
