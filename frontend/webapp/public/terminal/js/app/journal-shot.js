// The camera button's "to journal" screenshots: one picture of the chart, or one per chosen timeframe, saved into a
// row of the journal the user picks. Other timeframes are drawn on a hidden chart with the same indicators, drawings
// and trades, so the chart on screen stays where it is. In a replay nothing after the replay moment is ever drawn.
import { get } from './api.js';
import { ICON, modal, toast } from './ui.js';
import { Chart } from '../core/chart.js';
import { DrawingManager } from '../drawings/manager.js';
import { TradingOverlay } from './trading-overlay.js';
import { esc, isoDate } from '../core/util.js';
import { tfLabel, tfSeconds, toArrays } from './feed.js';
import { cutBars, formingBar, lastClosed, maxSpan, pinPrice, rowChoices, saveShots, shotChoices, shotPrefs, tfShort } from './journal-shot-math.js';

const BASE = '/api/v1/journals';
const MAX_SIDE = 1800, MAX_BYTES = 2_400_000;      // as the journal page's own uploads; the server takes 2.5 MB
const MIN_W = 960, MIN_H = 540;                    // a small chart in a grid still gives a readable picture
const FIELDS = ['open', 'high', 'low', 'close', 'volume'];
const copy = x => JSON.parse(JSON.stringify(x ?? null));

async function call(method, path, body) {
  let r;
  try {
    r = await fetch(BASE + path, { method, credentials: 'same-origin', ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch (_) { throw new Error('The server cannot be reached. Check your connection and try again.'); }
  const j = await r.json().catch(() => null);
  if (r.ok) return j;
  if (r.status === 401) throw new Error('You are signed out. Sign in again to use your journals.');
  throw new Error((j?.fields && Object.values(j.fields)[0]) || j?.error || `The journal did not answer (${r.status}).`);
}

/** The timeframes remembered from last time, for the camera menu's hint. */
export const rememberedTfs = app => shotPrefs(app.prefs.shot).tfs.map(tfShort).join(' · ');

// ------------------------------------------------------------------ taking the pictures
/** The chart on screen; its legend is always drawn, since it names the symbol and the timeframe. */
function screenShot(chart) {
  const s = chart.settings, was = { showLegend: s.showLegend, lgTitle: s.lgTitle };
  Object.assign(s, { showLegend: true, lgTitle: true });
  try { return chart.snapshotCanvas(); } finally { Object.assign(s, was); chart.invalidate(); }
}

/** What every picture of one set shares: the moment it is taken at and the part of history in view. */
function moment(app, cell) {
  const ch = cell.chart, replay = ch.replayCut != null, n = ch.bars.time.length;
  const T = replay ? ch.replayNow ?? app.replay?.T ?? app.anchorTime() : null;
  const lastTime = n ? ch.bars.time[n - 1] : null, close = n ? ch.bars.close[n - 1] : null;
  // in a replay another symbol's running candle stays hidden: its last close is then older than T
  const price = !replay || ch.replayBar || (lastTime != null && lastTime + tfSeconds(cell.tf) >= T) ? close : null;
  return { replay, T, price, lastTime, until: ch.follow || !n ? null : Math.min(ch.indexToTime(ch.view.end), T ?? Infinity) };
}

function historyLoader() {
  const cache = new Map();
  const ask = async url => {
    for (let attempt = 0; ; attempt++) {
      try { return await get(url); }
      catch (e) { if (e.status !== 429 || attempt >= 4) throw e; }        // the shared rate limit: wait and ask again
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
    }
  };
  return (key, tf, start, end) => {
    const url = `/api/history?key=${encodeURIComponent(key)}&tf=${tf}${start == null ? '' : '&start=' + Math.floor(start)}${end == null ? '' : '&end=' + Math.floor(end)}`;
    if (!cache.has(url)) { const p = ask(url); cache.set(url, p); p.catch(() => cache.delete(url)); }
    return cache.get(url);
  };
}

/** A picture of the cell's symbol on another timeframe, drawn on a hidden chart. */
async function offscreenShot(app, cell, tf, at, history) {
  const src = cell.chart, ins = cell.ins, { replay, T } = at;
  if (replay && !Number.isFinite(T)) throw new Error('The replay has not started yet');
  let end = at.until == null ? null : at.until + 30 * tfSeconds(tf);
  if (replay) end = Math.min(end ?? Infinity, T);
  const r = await history(ins.key, tf, null, end), bars = toArrays(r.bars);
  let cut = null, partial = null;
  if (replay) {
    cut = lastClosed(bars.time, tf, T);
    if (end === T) partial = await formingBar({ tf, bars, T, price: at.price, exch: ins.exch, tzoff: r.tz_offset || 0, load: async (f, a, b) => toArrays((await history(ins.key, f, a, b)).bars) });
  } else if (end == null && bars.time.length && at.price != null) {
    const i = bars.time.length - 1, t = bars.time[i];                    // the live price may be newer than the history
    if (at.lastTime >= t && at.lastTime < t + maxSpan(tf)) { const b = pinPrice(Object.fromEntries(FIELDS.map(f => [f, bars[f][i]])), at.price); for (const f of FIELDS) bars[f][i] = b[f]; }
  }
  const compares = await Promise.all(src.compares.map(async c => {
    const b = toArrays((await history(c.key, tf, null, end)).bars);
    return { ...c, bars: replay ? cutBars(b, lastClosed(b.time, tf, T)) : b };
  }));

  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${Math.max(src.W, MIN_W)}px;height:${Math.max(src.H, MIN_H)}px;pointer-events:none`;
  document.body.append(host);
  let ch, drawings;
  try {
    ch = new Chart(host, { id: 'shot', settings: { ...copy(src.settings), theme: app.theme, showLegend: true, lgTitle: true } });
    ch.computeFn = src.computeFn;
    Object.assign(ch.meta, { source: src.meta.source, prevClose: src.meta.prevClose });
    ch.setData(bars, { tf, tfSec: tfSeconds(tf), instrument: ins, reset: true });
    if (replay) ch.setReplay(cut, partial, T);
    if (!ch.bars.time.length) throw new Error('No history on this timeframe');
    ch.panes = src.panes.map(p => ({ id: p.id, h: p.h, auto: true, min: 0, max: 1, ind: [] }));
    for (const x of src.indicators.values()) {
      const id = ch.addIndicator(x.def, copy(x.inputs), copy(x.style), { id: x.id, visible: x.visible, pane: x.pane, newPane: x.pane !== 'main' });
      if (x.vis) ch.indicators.get(id).vis = x.vis;
    }
    for (const c of compares) ch.addCompare(c.key, c.label, c.bars, c.color);
    drawings = new DrawingManager(ch, app.drawingStore);
    const trading = new TradingOverlay(ch, { ins, feed: cell.feed }, {});
    Object.assign(trading, { mode: cell.trading.mode, data: cell.trading.data, draft: cell.trading.draft });
    Object.assign(ch, { live: replay ? null : src.live, alertLines: src.alertLines, hiddenDrawings: src.hiddenDrawings, hiddenIndicators: src.hiddenIndicators, hiddenTrading: src.hiddenTrading });
    ch.fit();
    if (at.until != null) { ch.view.end = Math.min(ch.view.end, ch.timeToIndex(at.until) + 3); ch.follow = false; }
    return ch.snapshotCanvas();
  } finally { drawings?.destroy(); ch?.destroy(); host.remove(); }
}

/** The picture as a data URL, shrunk to what the journal keeps. */
function encode(canvas) {
  const k = Math.min(1, MAX_SIDE / Math.max(canvas.width, canvas.height));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(canvas.width * k)); out.height = Math.max(1, Math.round(canvas.height * k));
  const x = out.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, 0, 0, out.width, out.height);
  const webp = out.toDataURL('image/webp', 0.9), isWebp = webp.startsWith('data:image/webp');   // Safari cannot write WebP
  for (const url of [isWebp ? webp : null, out.toDataURL('image/jpeg', 0.88), out.toDataURL('image/jpeg', 0.7)]) if (url && url.length * 0.75 < MAX_BYTES) return url;
  throw new Error('The picture is too large to save.');
}

// ------------------------------------------------------------------ the dialog
/** Opens "Save to journal". `multi`: start with one picture per remembered timeframe. */
export async function journalShot(app, { multi = false } = {}) {
  const cell = app.activeCell;
  if (!cell?.ins || !cell.chart.bars.time.length) return toast('Wait for the chart to load, then take the screenshot', 'warn');
  if (app.inSession() && cell.chart.replayCut == null && !app.replay?.realtime) return toast('Wait for the session to load, then take the screenshot', 'warn');
  const replay = app.replay, playing = !!replay?.playing;
  if (playing) replay.pause();                                            // every picture shows the same moment
  try { await dialog(app, cell, multi); }
  finally { if (playing && app.replay === replay && !replay.playing) replay.play(); }
}

function dialog(app, cell, startMulti) {
  const at = moment(app, cell), history = historyLoader(), prefs = shotPrefs(app.prefs.shot);
  const cells = app.cells.filter(c => c.chart.W && c.el.isConnected), chartTf = cell.tf, symbol = cell.ins.display;
  const shot = { symbol, date: isoDate(at.T ?? Date.now() / 1000) };
  const S = { multi: startMulti, tfs: new Set(prefs.tfs), journals: null, listError: null, journal: null, row: '', saving: false };
  const shots = new Map();                                                 // 'screen' or a timeframe -> { canvas } | { error } | {}
  let queue = Promise.resolve(), closed = false, m = null;

  // the screen is pictured first: the live chart moves on while the dialog is open
  const take = fn => { try { return { canvas: fn() }; } catch (e) { return { error: e.message }; } };
  shots.set('screen', take(() => cells.length > 1 ? app.snapshotCanvas() : screenShot(cell.chart)));
  shots.set(chartTf, take(() => screenShot(cell.chart)));

  const remember = patch => { app.prefs.shot = { ...shotPrefs(app.prefs.shot), ...patch }; app.savePrefs(); };
  const wanted = () => S.multi ? shotChoices(chartTf).filter(tf => S.tfs.has(tf)) : ['screen'];
  const ready = () => wanted().filter(k => shots.get(k)?.canvas);
  const capture = tf => {
    if (shots.has(tf)) return;
    const slot = {}; shots.set(tf, slot);
    queue = queue.then(async () => {
      if (closed || !S.multi || !S.tfs.has(tf)) { shots.delete(tf); return; }   // unticked before its turn
      try { slot.canvas = await offscreenShot(app, cell, tf, at, history); } catch (e) { slot.error = e.message || 'Could not draw this chart'; }
      if (!closed) drawShots();
    });
  };

  const body = `<div class="js-body">
    <div class="js-seg no-enter" role="group" aria-label="What to picture"><button data-multi="0">${cells.length > 1 ? 'Current layout' : 'Current chart'}</button><button data-multi="1">Multiple timeframes</button></div>
    <div class="js-tfs no-enter"><div class="js-lab">Timeframes <span class="muted">Your choice is remembered for next time</span></div><div class="js-chips"></div></div>
    <div class="js-shots no-enter" aria-live="polite"></div>
    <div class="js-lab">Save to</div><div class="js-list no-enter" role="radiogroup" aria-label="Journal"></div>
    <label class="js-new"><span class="js-lab">Name of the new journal</span><input class="input" maxlength="120" placeholder="For example: Swing trades"></label>
    <label class="js-row"><span class="js-lab">Add to</span><select class="select"></select></label>
    <div class="js-err down" role="alert"></div></div>`;
  const $ = s => m.querySelector(s);

  function drawButton() {
    const b = m.querySelector('.modal-f .btn.primary'), keys = wanted(), n = ready().length;
    const busy = keys.some(k => !shots.get(k)?.canvas && !shots.get(k)?.error);
    b.textContent = S.saving ? 'Saving…' : !keys.length ? 'Choose a timeframe' : busy ? 'Taking screenshots…' : n > 1 ? `Save ${n} screenshots` : 'Save screenshot';
    b.disabled = S.saving || busy || !n || !S.journals || !S.journal;
  }
  function drawShots() {
    for (const b of m.querySelectorAll('.js-seg button')) { const on = (b.dataset.multi === '1') === S.multi; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    $('.js-tfs').classList.toggle('hidden', !S.multi);
    for (const b of m.querySelectorAll('.js-chips button')) { const on = S.tfs.has(b.dataset.tf); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    const box = $('.js-shots'); box.replaceChildren(); box.classList.toggle('one', !S.multi);
    for (const key of wanted()) {
      const s = shots.get(key) || {}, name = key === 'screen' ? (cells.length > 1 ? `${cells.length} charts` : `${symbol} · ${tfLabel(chartTf)}`) : tfLabel(key);
      const el = document.createElement('figure');
      if (s.canvas) {
        const t = document.createElement('canvas'), w = S.multi ? 480 : 960;
        t.width = Math.min(w, s.canvas.width); t.height = Math.max(1, Math.round(s.canvas.height * t.width / s.canvas.width));
        const x = t.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(s.canvas, 0, 0, t.width, t.height);
        t.setAttribute('role', 'img'); t.setAttribute('aria-label', `Screenshot: ${name}`); el.append(t);
      } else if (s.error) {
        el.className = 'bad'; el.innerHTML = `<div class="ph"><span>${esc(s.error)}</span>${key === 'screen' ? '' : '<button class="btn sm">Try again</button>'}</div>`;
        const again = el.querySelector('button'); if (again) again.onclick = () => { shots.delete(key); if (key === chartTf) shots.set(key, take(() => screenShot(cell.chart))); else capture(key); drawShots(); };
      } else el.innerHTML = '<div class="ph"><i class="js-spin"></i></div>';
      const cap = document.createElement('figcaption'); cap.textContent = name; el.append(cap); box.append(el);
    }
    drawButton();
  }
  function drawJournals() {
    const box = $('.js-list');
    if (S.listError) { box.innerHTML = `<div class="js-note"><span>${esc(S.listError)}</span><button class="btn sm">Try again</button></div>`; box.querySelector('button').onclick = loadJournals; }
    else if (!S.journals) box.innerHTML = '<div class="js-note"><i class="js-spin"></i><span>Loading your journals…</span></div>';
    else {
      box.innerHTML = S.journals.map(j => `<button role="radio" data-id="${esc(j.id)}"><span class="ic">${esc(j.icon || '📓')}</span><span class="nm">${esc(j.title)}${j.isMain ? ' <i>Main</i>' : ''}</span><span class="muted">${j.entryCount} row${j.entryCount === 1 ? '' : 's'}</span></button>`).join('')
        + `<button role="radio" data-id="new"><span class="ic">${ICON.plus}</span><span class="nm">New journal</span></button>`;
      for (const b of box.children) { const on = b.dataset.id === S.journal; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); b.onclick = () => pick(b.dataset.id); if (on) box.scrollTop = b.offsetTop - box.offsetTop - 60; }   // the list only: the dialog stays where it is
    }
    $('.js-new').classList.toggle('hidden', !S.journals || S.journal !== 'new');
    $('.js-row').classList.toggle('hidden', !S.journals || !S.journal || S.journal === 'new');
    drawButton();
  }
  async function loadJournals() {
    S.listError = null; S.journals = null; drawJournals();
    try {
      await call('POST', '/main').catch(() => { });                       // the main journal, made if there is none yet
      S.journals = (await call('GET', '')).journals.sort((a, b) => !!b.isMain - !!a.isMain);
    } catch (e) { S.listError = e.message; }
    if (closed) return;
    if (S.journals) return pick(S.journals[0]?.id ?? 'new');             // the main journal comes first
    drawJournals();
  }
  async function pick(id) {
    if (S.saving) return;
    S.journal = id; S.row = ''; $('.js-err').textContent = '';
    const sel = $('.js-row select'); sel.innerHTML = '<option value="">A new row</option>';
    drawJournals();
    if (id === 'new') return $('.js-new input').focus();
    try {
      const { journal, entries } = await call('GET', '/' + id);
      if (closed || S.journal !== id) return;
      sel.innerHTML += rowChoices(journal, entries).map(r => `<option value="${esc(r.id)}">Row: ${esc(r.label)}${r.count ? ` (${r.count} picture${r.count === 1 ? '' : 's'})` : ''}</option>`).join('');
    } catch (_) { /* a new row can still be made; saving reports what is wrong */ }
  }
  async function save() {
    if (S.saving) return false;
    if (S.journal === 'new' && !$('.js-new input').value.trim()) { $('.js-err').textContent = 'Give the new journal a name.'; $('.js-new input').focus(); return false; }
    S.saving = true; $('.js-err').textContent = ''; drawButton();
    try {
      const keys = ready(), images = keys.map(k => encode(shots.get(k).canvas));
      if (S.journal === 'new') {
        const { journal } = await call('POST', '', { template: 'live', title: $('.js-new input').value.trim() });
        S.journals.unshift({ ...journal, entryCount: 0 }); S.journal = journal.id; S.row = '';      // a second try must not make a second journal
        if (!closed) drawJournals();
      }
      const id = S.journal;
      const { journal } = await saveShots(call, { journalId: id, row: S.row || null, images, shot: { ...shot, tfs: S.multi ? keys : [...new Set(cells.map(c => c.tf))] } });
      toast(`${images.length > 1 ? `${images.length} screenshots` : 'Screenshot'} saved to ${journal.title}`, 'ok', 8000, { href: '/journals/' + id, label: 'Open journal' });
      return true;
    } catch (e) {
      if (closed) toast('Screenshot not saved: ' + e.message, 'error', 7000); else $('.js-err').textContent = e.message;
      return false;
    } finally { S.saving = false; if (!closed) drawButton(); }
  }

  return modal({
    title: 'Save to journal', body, cls: 'js-modal',
    buttons: [{ label: 'Cancel', value: null }, { label: 'Save screenshot', value: true, primary: true, validate: save }],
    onOpen(el) {
      m = el;
      $('.js-chips').innerHTML = shotChoices(chartTf).map(tf => `<button data-tf="${tf}" title="${tfLabel(tf)}">${tfShort(tf)}</button>`).join('');
      const captureAll = () => { if (S.multi) for (const tf of wanted()) capture(tf); };
      $('.js-seg').onclick = e => { const b = e.target.closest('button'); if (!b || S.saving) return; S.multi = b.dataset.multi === '1'; captureAll(); drawShots(); };
      $('.js-chips').onclick = e => {
        const tf = e.target.closest('button')?.dataset.tf; if (!tf || S.saving) return;
        S.tfs.has(tf) ? S.tfs.delete(tf) : S.tfs.add(tf);
        if (S.tfs.size) remember({ tfs: [...S.tfs] });
        captureAll(); drawShots();
      };
      $('.js-row select').onchange = e => { S.row = e.target.value; };
      captureAll(); drawShots(); loadJournals();
    },
  }).finally(() => { closed = true; });
}
