// Dialogs: symbol search, indicators, settings, drawings, alerts, compare, go-to-date, shortcuts, command palette.
import { modal, form, toast, menu, promptText, confirm, toHex, ICON } from './ui.js';
import { get, post, put, del, api } from './api.js';
import { INDICATORS, INDICATOR_GROUPS } from '../indicators/registry.js';
import { CHART_TYPES } from '../core/series.js';
import { TOOLS, FIB_LEVELS, textPlace } from '../drawings/tools.js';
import { DEFAULT_STYLE } from '../drawings/manager.js';
import { esc, fmtPrice, debounce, setTimezone, getTimezone, fmtDateTime } from '../core/util.js';
import { TF_LIST, tfLabel, tfSeconds } from './feed.js';

/** Backtesting session lifecycle, as the replay API reports it. */
const PHASE_LABEL = { ready: 'Not started', running: 'In progress', finished: 'Finished' };
import { ALERT_SOUNDS, playAlertSound } from './sound.js';

export function makeDialogs(app) {
  const D = {};

  // ---------------------------------------------------------------- symbol search
  D.symbolSearch = (initial = '', opts = {}) => new Promise(resolve => {
    const CATS = [['', 'All'], ['EQ', 'Stocks'], ['INDEX', 'Indices'], ['FUT', 'Futures'], ['OPT', 'Options'], ['FOREX', 'Forex'], ['COMMODITY', 'Commodities'], ['CRYPTO', 'Crypto']];
    const box = document.createElement('div'); box.className = 'ss';
    box.innerHTML = `<div class="ss-top">${ICON.search}<input id="ss-q" placeholder="Search" autocomplete="off" spellcheck="false"><button class="ss-clear" id="ss-clr">Clear</button></div>
      <div class="ss-pills">${CATS.map(([v, l]) => `<button class="ss-pill${v === (opts.type || '') ? ' on' : ''}" data-ty="${v}">${l}</button>`).join('')}
      <select class="ss-pill ss-ex" id="ss-ex"><option value="">All exchanges</option><option>NSE</option><option>BSE</option><option>NFO</option><option>BFO</option><option>MCX</option><option>CDS</option><option>FX</option><option>MT5</option><option>BINANCE</option><option>KRAKEN</option></select></div>
      <div class="ss-list" id="ss-list"></div><div class="ss-foot">Simply start typing while on the chart to pull up this search box · Markets: crypto, forex and NSE</div>`;
    let rows = [], sel = 0, type = opts.type || '';
    const q = box.querySelector('#ss-q'), list = box.querySelector('#ss-list');
    q.value = initial;
    const hl = (text, term) => { const t = esc(text); if (!term) return t; const i = text.toUpperCase().indexOf(term.toUpperCase()); return i < 0 ? t : esc(text.slice(0, i)) + `<mark>${esc(text.slice(i, i + term.length))}</mark>` + esc(text.slice(i + term.length)); };
    const badge = r => `<span class="ss-ico" style="background:${['#2962ff', '#089981', '#f23645', '#ff9800', '#9c27b0', '#00bcd4'][(r.display.charCodeAt(0) || 0) % 6]}">${esc(r.display[0] || '?')}</span>`;
    const tname = { EQ: 'stock', INDEX: 'index', FUT: 'futures', OPT: 'option', SPOT: 'spot', FOREX: 'forex', COMMODITY: 'commodity', CRYPTO: 'crypto' };
    const render = () => {
      const term = q.value.trim().split(/\s+/)[0] || '';
      list.innerHTML = rows.map((r, i) => `<div class="ss-row${i === sel ? ' on' : ''}" data-i="${i}">${badge(r)}<div class="ss-sym">${hl(r.display, term)}</div>
        <div class="ss-desc">${hl(['EQ', 'INDEX', 'FOREX', 'COMMODITY', 'CRYPTO'].includes(r.type) ? r.name : r.symbol, term)} <span class="ss-tag">${esc(tname[r.type] || r.type.toLowerCase())}</span>${r.expiry ? ` <span class="ss-tag">${esc(r.expiry)}</span>` : ''}</div>
        <div class="ss-ex2">${esc(r.exch)}</div></div>`).join('') || '<div class="ss-empty">No symbols match your criteria</div>';
      list.querySelector('.ss-row.on')?.scrollIntoView({ block: 'nearest' });
    };
    const run = debounce(async () => {
      const p = new URLSearchParams({ q: q.value, limit: 60 });
      const ex = box.querySelector('#ss-ex').value; if (ex) p.set('exch', ex); if (type) p.set('type', type);
      try { rows = await get('/api/instruments/search?' + p); sel = 0; render(); } catch (e) { list.innerHTML = `<div class="ss-empty">${esc(e.message)}</div>`; }
    }, 120);
    q.oninput = run; box.querySelector('#ss-ex').onchange = run;
    box.querySelector('#ss-clr').onclick = () => { q.value = ''; q.focus(); run(); };
    box.querySelector('.ss-pills').addEventListener('click', e => { const b = e.target.closest('[data-ty]'); if (!b) return; type = b.dataset.ty; box.querySelectorAll('[data-ty]').forEach(x => x.classList.toggle('on', x === b)); run(); });
    let finish = () => { };
    q.onkeydown = e => {
      if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); render(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(rows[sel] || null); }
    };
    list.onclick = e => { const r = e.target.closest('.ss-row'); if (r) finish(rows[+r.dataset.i]); };
    modal({ title: opts.title || 'Symbol Search', body: box, wide: true, cls: 'ss-modal no-enter', buttons: [], onOpen: (m, d) => { finish = d; } }).then(resolve);
    run();
  });

  // ---------------------------------------------------------------- indicators
  D.indicators = (cell) => {
    const box = document.createElement('div'); box.className = 'id';
    const favs = new Set(app.prefs.favIndicators || []);
    const all = Object.values(INDICATORS);
    let nav = favs.size ? 'Favorites' : 'Technicals', pill = 'All', lib = null;
    const NAV = [['Personal', [['Favorites', ICON.star], ['My scripts', ICON.console]]], ['Built-in', [['Technicals', ICON.indicators]]], ['Community', [['Public library', ICON.watchlist]]]];
    box.innerHTML = `<div class="id-search">${ICON.search}<input id="id-q" placeholder="Search" autocomplete="off"></div><div class="id-main"><div class="id-nav"></div><div class="id-right"><div class="id-pills"></div><div class="id-head"><span>Script name</span><span>Group</span></div><div class="id-list"></div></div></div>`;
    const q = box.querySelector('#id-q');
    const row = d => `<div class="id-row" data-id="${esc(d.id)}"><span class="id-star${favs.has(d.id) ? ' on' : ''}" data-star="${esc(d.id)}">${ICON.star}</span><span class="id-name">${esc(d.name)}${d.repaint ? ' <span class="ss-tag" title="' + esc(d.repaint) + '">delayed</span>' : ''}</span><span class="id-grp">${esc(d.group || d.author || '')}</span></div>`;
    const draw = async () => {
      const term = q.value.trim().toLowerCase();
      box.querySelector('.id-nav').innerHTML = NAV.map(([h, items]) => `<div class="id-sec">${esc(h)}</div>` + items.map(([n, ic]) => `<button class="id-navi${nav === n && !term ? ' on' : ''}" data-nav="${esc(n)}">${ic}<span>${esc(n)}</span></button>`).join('')).join('');
      const pills = nav === 'Technicals' && !term ? ['All', ...INDICATOR_GROUPS] : [];
      box.querySelector('.id-pills').innerHTML = pills.map(p => `<button class="ss-pill${p === pill ? ' on' : ''}" data-pill="${esc(p)}">${esc(p === 'All' ? 'All' : p)}</button>`).join('');
      let list;
      if (term) list = all.filter(d => (d.name + ' ' + d.id).toLowerCase().includes(term)).concat((app.scriptDefs?.() || []).filter(d => d.name.toLowerCase().includes(term)));
      else if (nav === 'Favorites') list = all.filter(d => favs.has(d.id));
      else if (nav === 'My scripts') list = app.scriptDefs?.() || [];
      else if (nav === 'Public library') {
        if (!lib) { box.querySelector('.id-list').innerHTML = '<div class="ss-empty">Loading…</div>'; lib = await get('/api/library/scripts').catch(() => []); }
        box.querySelector('.id-list').innerHTML = lib.length ? lib.map(x => `<div class="id-row" data-lib="${x.id}"><span class="id-star"></span><span class="id-name">${esc(x.name)}${x.visibility === 'protected' ? ' <span class="ss-tag">protected</span>' : ''}</span><span class="id-grp">${esc(x.author || '')}</span></div>`).join('') : '<div class="ss-empty">No published scripts yet. Publish from the Script editor (visibility: public).</div>';
        return;
      }
      else list = pill === 'All' ? all : all.filter(d => d.group === pill);
      box.querySelector('.id-list').innerHTML = list.map(row).join('') || `<div class="ss-empty">${nav === 'Favorites' ? 'Click the star next to an indicator to add it to favorites.' : nav === 'My scripts' ? 'Your saved Scripts appear here (open the Script editor once to load them).' : 'Nothing found'}</div>`;
    };
    q.oninput = draw;
    box.addEventListener('click', async e => {
      const st = e.target.closest('[data-star]'); if (st) { const id = st.dataset.star; favs.has(id) ? favs.delete(id) : favs.add(id); app.prefs.favIndicators = [...favs]; app.savePrefs(); draw(); return; }
      const n = e.target.closest('[data-nav]'); if (n) { nav = n.dataset.nav; q.value = ''; draw(); return; }
      const p = e.target.closest('[data-pill]'); if (p) { pill = p.dataset.pill; draw(); return; }
      const lr = e.target.closest('[data-lib]'); if (lr) { try { const r = await get(`/api/library/scripts/${lr.dataset.lib}/use`); const { scriptToIndicatorDef } = await import('../quant/script/interp.js'); const def = scriptToIndicatorDef(r.source, { id: 'lib:' + lr.dataset.lib }); app.addIndicator(cell, def); toast(`Added ${r.name}`, 'ok', 1500); } catch (err) { toast(err.message, 'error'); } return; }
      const it = e.target.closest('[data-id]'); if (it) { const def = INDICATORS[it.dataset.id] || (app.scriptDefs?.() || []).find(x => x.id === it.dataset.id); if (def) { app.addIndicator(cell, def); it.classList.add('added'); setTimeout(() => it.classList.remove('added'), 500); } }
    });
    draw();
    modal({ title: 'Indicators, metrics, and strategies', body: box, wide: true, cls: 'id-modal', buttons: [] });
  };


  const TF_UNITS = [['s', 'Seconds', 1, 59], ['m', 'Minutes', 1, 59], ['H', 'Hours', 1, 24], ['D', 'Days', 1, 366], ['W', 'Weeks', 1, 52], ['M', 'Months', 1, 12]];
  const visHtml = (vis = {}) => TF_UNITS.map(([u, l, a, b]) => { const v = vis[u] || { on: true, min: a, max: b }; return `<div class="cs-row"><label class="row" style="width:150px;gap:8px"><input type="checkbox" data-vu="${u}" ${v.on ? 'checked' : ''}>${l}</label><input class="input cs-num" type="number" data-vmin="${u}" value="${v.min}" min="${a}" max="${b}"><span class="muted">–</span><input class="input cs-num" type="number" data-vmax="${u}" value="${v.max}" min="${a}" max="${b}"></div>`; }).join('');
  const visRead = box => Object.fromEntries(TF_UNITS.map(([u]) => [u, { on: box.querySelector(`[data-vu="${u}"]`).checked, min: +box.querySelector(`[data-vmin="${u}"]`).value, max: +box.querySelector(`[data-vmax="${u}"]`).value }]));
  const tabbed = (tabs) => { const box = document.createElement('div'); box.className = 'tb-dlg'; box.innerHTML = `<div class="al-tabs">${tabs.map(([k, l], i) => `<button class="al-tab${i ? '' : ' on'}" data-t="${k}">${l}</button>`).join('')}</div>` + tabs.map(([k, , html], i) => `<div class="tb-pane${i ? ' hidden' : ''}" data-p="${k}">${html}</div>`).join('');
    box.addEventListener('click', e => { const t = e.target.closest('.al-tab'); if (!t) return; box.querySelectorAll('.al-tab').forEach(x => x.classList.toggle('on', x === t)); box.querySelectorAll('.tb-pane').forEach(p => p.classList.toggle('hidden', p.dataset.p !== t.dataset.t)); }); return box; };
  D.indicatorSettings = async (cell, id) => {
    const inst = cell.chart.indicators.get(id); if (!inst) return;
    const def = inst.def, before = JSON.stringify({ i: inst.inputs, s: inst.style, v: inst.vis });
    const inField = i => { const v = inst.inputs[i.key];
      if (i.type === 'bool') return `<label class="cs-row"><input type="checkbox" data-in="${i.key}" ${v ? 'checked' : ''}><span>${esc(i.label)}</span></label>`;
      const ctrl = i.type === 'source' || i.type === 'select' ? `<select class="select cs-sel" data-in="${i.key}">${(i.type === 'source' ? ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] : i.options).map(o => `<option ${String(o) === String(v) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
        : i.type === 'color' ? `<input type="color" class="swatch" data-in="${i.key}" value="${toHex(v)}">`
        : i.type === 'string' ? `<input class="input" style="width:${i.width || 140}px" type="text" data-in="${i.key}" value="${esc(v)}" ${i.placeholder ? `placeholder="${esc(i.placeholder)}"` : ''} title="${esc(i.label)}">${i.suffix ? `<span class="muted" style="font-size:11px;width:84px">${esc(i.suffix)}</span>` : ''}` : `<input class="input cs-num" style="width:110px" type="number" data-in="${i.key}" value="${esc(v)}" ${i.min != null ? `min="${i.min}"` : ''} ${i.max != null ? `max="${i.max}"` : ''} step="${i.step || (i.type === 'int' ? 1 : 'any')}">`;
      if (i.inline) return ctrl;   // drawn inside the row of the checkbox before it (inputsHtml)
      return `<div class="cs-row"><span class="cs-l">${esc(i.label)}</span><span class="cs-c">${ctrl}</span></div>`; };
    // A checkbox followed by inputs marked `inline` is one row: Trading Sessions' "London  08:00-17:00  colour".
    const inputsHtml = (inputs) => inputs.map((i, k) => {
      if (i.inline) return '';
      const tail = []; for (let j = k + 1; j < inputs.length && inputs[j].inline; j++) tail.push(inField(inputs[j]));
      if (!tail.length) return inField(i);
      return `<div class="cs-row"><label class="row cs-l" style="gap:8px"><input type="checkbox" data-in="${i.key}" ${inst.inputs[i.key] ? 'checked' : ''}>${esc(i.label)}</label><span class="cs-c" style="gap:8px">${tail.join('')}</span></div>`;
    }).join('');
    const styleRow = p => { const st = inst.style[p.key] || {}; return `<div class="cs-row"><label class="row" style="width:190px;gap:8px"><input type="checkbox" data-sv="${p.key}" ${st.visible !== false ? 'checked' : ''}>${esc(p.title || p.key)}</label>
      <input type="color" class="swatch" data-sc="${p.key}" value="${toHex(st.color || p.color)}">${['histogram', 'columns', 'dots', 'cross'].includes(p.type) ? '' : `<select class="select" data-sw="${p.key}" style="width:80px">${[1, 1.5, 2, 3, 4].map(w => `<option ${w === (st.lineWidth || p.lineWidth || 1.5) ? 'selected' : ''}>${w}</option>`).join('')}</select>`}
      <select class="select" data-st="${p.key}" style="width:120px">${['line', 'step', 'area', 'histogram', 'columns', 'dots', 'cross'].map(t => `<option ${t === (st.type || p.type || 'line') ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`; };
    const box = tabbed([['in', 'Inputs', inputsHtml(def.inputs || []) || '<p class="cs-note">This indicator has no inputs.</p>'],
      ['st', 'Style', (def.plots || []).map(styleRow).join('') + (def.levels?.length ? `<div class="cs-h">Levels</div>` + def.levels.map(l => `<div class="cs-row"><span class="cs-l">${l.value}</span></div>`).join('') : '') + (def.repaint ? `<p class="cs-note warn">${esc(def.repaint)}</p>` : '') + (def.notes ? `<p class="cs-note">${esc(def.notes)}</p>` : '')],
      ['vis', 'Visibility', visHtml(inst.vis)]]);
    const live = () => {
      const inputs = {}; for (const i of def.inputs || []) { const e = box.querySelector(`[data-in="${i.key}"]`); inputs[i.key] = i.type === 'bool' ? e.checked : ['int', 'float'].includes(i.type) ? +e.value : e.value; }
      const style = {}; for (const p of def.plots || []) style[p.key] = { visible: box.querySelector(`[data-sv="${p.key}"]`).checked, color: box.querySelector(`[data-sc="${p.key}"]`).value, lineWidth: +(box.querySelector(`[data-sw="${p.key}"]`)?.value || 0) || undefined, type: box.querySelector(`[data-st="${p.key}"]`).value };
      inst.vis = visRead(box); cell.chart.updateIndicator(id, inputs, style);
    };
    box.addEventListener('input', live); box.addEventListener('change', live);
    const v = await modal({ title: def.name, body: box, cls: 'tbd-modal', footLeft: `<button class="btn" data-def="1">Defaults ${ICON.chevron}</button>`,
      onOpen: m => m.querySelector('[data-def]').onclick = e => menu(e.currentTarget, [{ label: 'Reset settings', action: () => { const d0 = {}; for (const i of def.inputs || []) d0[i.key] = i.default; inst.style = {}; inst.vis = null; cell.chart.updateIndicator(id, d0, {}); } },
        { label: 'Save as default', action: () => { app.prefs.indDefaults = app.prefs.indDefaults || {}; app.prefs.indDefaults[def.id] = { inputs: inst.inputs, style: inst.style }; app.savePrefs(); toast('Saved as default', 'ok'); } }]),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Ok', contrast: true, value: 'ok' }] });
    if (!v) { const b0 = JSON.parse(before); inst.inputs = b0.i; inst.style = b0.s; inst.vis = b0.v; cell.chart.updateIndicator(id); return; }
    app.history(cell); app.dirty(cell);
  };

  // ---------------------------------------------------------------- chart settings
  D.chartSettings = async (cell, startTab = 'Symbol') => {
    const ch = cell.chart, s = ch.settings;
    const before = JSON.parse(JSON.stringify(s));
    const th = () => ch.theme;
    const TABS = [['Symbol', ICON.candles], ['Status line', ICON.tLine], ['Scales and lines', ICON.Measure], ['Canvas', ICON.palette], ['Trading', ICON.trade], ['Alerts', ICON.alert], ['Events', ICON.calendar]];
    const box = document.createElement('div'); box.className = 'cs';
    let tab = startTab;
    const chk = (k, label, sub = '') => `<label class="cs-row"><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></label>`;
    const col = (k, val) => `<input type="color" class="swatch" data-c="${k}" value="${toHex(val)}">`;
    const sel = (k, opts, val = s[k]) => `<select class="select cs-sel" data-k="${k}">${opts.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
    const num = (k, min, max, unit = '') => `<span class="row" style="gap:6px"><input class="input cs-num" type="number" data-k="${k}" min="${min}" max="${max}" value="${s[k]}">${unit ? `<span class="muted">${unit}</span>` : ''}</span>`;
    const H = t => `<div class="cs-h">${esc(t)}</div>`;
    const R = (label, ctrl) => `<div class="cs-row"><span class="cs-l">${esc(label)}</span><span class="cs-c">${ctrl}</span></div>`;
    const body = () => {
      const t = th();
      switch (tab) {
        case 'Symbol': return H('Candles') + chk('colorByPrev', 'Color bars based on previous close')
          + R('Body', col('up', t.up) + col('down', t.down)) + R('Borders', col('borderUp', t.borderUp) + col('borderDown', t.borderDown)) + R('Wick', col('wickUp', t.wickUp) + col('wickDown', t.wickDown))
          + R('Candle width', `<input type="range" min="0.2" max="1" step="0.02" data-k="candleWidth" value="${s.candleWidth}">`)
          + H('Data modification') + R('Session', sel('_session', ['Regular trading hours'], 'Regular trading hours'))
          + R('Precision', sel('precision', [['default', 'Default'], ['0', '1'], ['1', '1/10'], ['2', '1/100'], ['3', '1/1000'], ['4', '1/10000']]))
          + R('Timezone', sel('_tz', [['Asia/Kolkata', '(UTC+5:30) Kolkata'], ['UTC', 'UTC'], ['Asia/Dubai', '(UTC+4) Dubai'], ['Asia/Singapore', '(UTC+8) Singapore'], ['Europe/London', 'London'], ['America/New_York', 'New York']], getTimezone()))
          + `<p class="cs-note">Candles are shown as delivered; dividend / split adjustment is not available from the provider.</p>`;
        case 'Status line': return H('Instrument') + chk('lgTitle', 'Title') + chk('lgOHLC', 'Chart values') + chk('lgChange', 'Bar change values') + chk('lgVolume', 'Volume')
          + chk('buySell', 'Buy/sell buttons', 'Displays paper buy and sell buttons directly on the chart')
          + H('Indicators') + chk('lgIndTitles', 'Titles') + chk('lgIndInputs', 'Inputs') + chk('lgIndValues', 'Values')
          + H('Watermark') + chk('watermark', 'Symbol watermark', 'Large text in the middle of the chart, also in snapshots')
          + R('Content', sel('wmContent', [['symbol', 'Symbol'], ['symbol_tf', 'Symbol and timeframe'], ['symbol_desc', 'Symbol and description'], ['custom', 'Custom text']], s.wmContent || 'symbol'))
          + (s.wmContent === 'custom' ? R('Text', `<input class="input" data-k="wmText" maxlength="60" placeholder="Your text" value="${esc(s.wmText || '')}" style="width:200px">`) : '')
          + R('Color', `<input type="color" class="swatch" data-k="wmColor" value="${toHex(s.wmColor || (s.theme === 'light' ? '#131722' : '#b2b5be'))}"><input type="range" min="0.02" max="0.6" step="0.01" data-k="wmOpacity" value="${s.wmOpacity ?? 0.08}" title="Opacity" style="width:120px"><span class="muted cs-wmop">${Math.round((s.wmOpacity ?? 0.08) * 100)}%</span>`);
        case 'Scales and lines': return H('Price scale') + R('Scale mode', sel('scaleMode', [['normal', 'Regular'], ['log', 'Logarithmic'], ['percent', 'Percent'], ['indexed', 'Indexed to 100']]))
          + chk('inverted', 'Invert scale') + chk('lockScale', 'Lock price scale') + R('Scales placement', sel('leftAxis', [['false', 'Right'], ['true', 'Left and right']], String(s.leftAxis)))
          + H('Price labels & lines') + chk('countdown', 'Countdown to bar close') + chk('priceLine', 'Symbol last price line') + chk('prevClose', 'Previous day close')
          + chk('hiLo', 'High and low') + chk('bidAsk', 'Bid and ask') + chk('showVolume', 'Volume (overlay)')
          + H('Time scale') + R('Right margin', num('rightOffset', 0, 300, 'bars')) + chk('autoScroll', 'Auto-scroll to the latest bar') + chk('sessionBreaks', 'Session breaks');
        case 'Canvas': return H('Chart basic styles') + R('Background', col('bg', t.bg)) + R('Vertical grid lines', `<input type="checkbox" data-k="gridV" ${s.gridV ? 'checked' : ''}>` + col('grid', t.grid))
          + R('Horizontal grid lines', `<input type="checkbox" data-k="grid" ${s.grid ? 'checked' : ''}>`) + R('Crosshair', col('_cross', t.cross) + sel('crosshair', [['cross', 'Dashed'], ['dot', 'Dotted'], ['none', 'Hidden']]))
          + H('Scales') + R('Text', col('_text', t.text)) + H('Margins') + R('Top', num('marginTop', 0, 40, '%')) + R('Bottom', num('marginBottom', 0, 40, '%')) + R('Right', num('rightOffset', 0, 300, 'bars'))
          + R('Volume height', num('_volh', 5, 60, '%'));
        case 'Trading': return H('General') + chk('buySell', 'Buy/sell buttons', 'Paper trading buttons on the chart (no real orders)')
          + H('Appearance') + chk('tradePositions', 'Positions', 'Average price line with quantity and live P&L; drag TP/SL out of it')
          + chk('tradeOrders', 'Orders', 'Working orders and TP/SL brackets; drag to modify, X to cancel')
          + `<p class="cs-note">Real-order routing is disabled on this server. Paper orders and positions are managed in the Order ticket and Paper trading panels.</p>`;
        case 'Alerts': return H('Chart line visibility') + chk('alertLines', 'Alert lines', 'Shows active price alerts as dashed lines') + H('Notifications')
          + `<p class="cs-note">Alerts run on the server. Browser notifications: ${'Notification' in window ? Notification.permission : 'unsupported'}.</p>`;
        case 'Events': return H('Events') + chk('newsEvents', 'Show news & events on chart', 'Results, dividend, split, bonus, rights, buyback, board meeting and news icons above the time axis, plus the headlines badge')
          + chk('sessionBreaks', 'Session breaks')
          + `<p class="cs-note">NSE stocks only. Source: TradingGurukul news. Fetched when the chart opens a symbol (news cached 5 min, events 6 h). Sentiment chips are a rule-based reading of the headline, not a prediction.</p>`;
      }
    };
    const draw = () => {
      box.innerHTML = `<div class="cs-nav">${TABS.map(([t, ic]) => `<button class="cs-tab${t === tab ? ' on' : ''}" data-t="${esc(t)}">${ic}<span>${esc(t)}</span></button>`).join('')}</div><div class="cs-body">${body()}</div>`;
    };
    const apply = (e) => {
      const el = e.target, k = el.dataset.k, ck = el.dataset.c;
      if (ck) { s.colors = { ...(s.colors || {}) };
        if (ck === '_cross') s.crossColor = el.value; else if (ck === '_text') s.textColor = el.value;
        else { s.colors[ck] = el.value; if (ck === 'bg') s.colors.axisBg = el.value; } }
      else if (k === '_tz') { setTimezone(el.value); app.prefs.tz = el.value; app.savePrefs(); }
      else if (k === '_volh') s.volumeHeight = (+el.value || 18) / 100;
      else if (k === '_session') { }
      else if (k) {
        if (el.type === 'checkbox') s[k] = el.checked;
        else if (el.type === 'number' || el.type === 'range') s[k] = +el.value;
        else s[k] = el.value === 'true' ? true : el.value === 'false' ? false : el.value;
      }
      if (k === 'wmContent') draw();
      if (k === 'wmOpacity') { const o = box.querySelector('.cs-wmop'); if (o) o.textContent = Math.round(el.value * 100) + '%'; }
      ch.invalidate(); ch._legend();
    };
    box.addEventListener('input', apply); box.addEventListener('change', apply);
    box.addEventListener('click', e => { const t = e.target.closest('.cs-tab'); if (t) { tab = t.dataset.t; draw(); } });
    draw();
    const v = await modal({ title: 'Settings', body: box, wide: true, cls: 'cs-modal',
      footLeft: `<button class="btn cs-tpl">Template ${ICON.chevron}</button>`,
      onOpen: (m) => m.querySelector('.cs-tpl')?.addEventListener('click', e => menu(e.currentTarget, [
        { label: 'Save as…', action: async () => { const n = await promptText('Save chart template', 'Template name', 'My template'); if (n) { await post('/api/docs/template', { name: n, data: { settings: s } }); toast('Template saved', 'ok'); } } },
        { label: 'Apply template…', action: () => D.templates(cell) }, { label: 'Apply defaults', action: () => { Object.assign(s, { colors: {}, textColor: null, crossColor: null, marginTop: 8, marginBottom: 8, candleWidth: 0.72, grid: true, gridV: true, crosshair: 'cross', colorByPrev: false, precision: 'default' }); draw(); ch.invalidate(); } }])),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Ok', contrast: true, value: 'ok' }] });
    if (!v) { for (const k of Object.keys(s)) delete s[k]; Object.assign(s, before); if (before.tz) setTimezone(before.tz); ch.invalidate(); ch._legend(); return; }
    app.cells.forEach(c => c.chart.invalidate());
    app.dirty(cell);
  };

  D.templates = async (cell) => {
    const list = await get('/api/docs/template');
    if (!list.length) return toast('No saved chart templates yet (Chart settings → Save as template)', 'info');
    const id = await modal({ title: 'Apply chart template', body: `<div class="col">${list.map(t => `<label class="row"><input type="radio" name="tpl" value="${t.id}"> ${esc(t.name)}</label>`).join('')}</div>`, buttons: [{ label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: m => m.querySelector('input:checked')?.value }] });
    if (!id) return;
    const t = await get('/api/docs/template/' + id);
    app.history(cell); Object.assign(cell.chart.settings, t.data.settings, 'volumeV' in t.data.settings ? {} : { showVolume: false, lgVolume: false }, { theme: app.theme });   // templates saved while volume was on by default
    cell.chart.setType(cell.chart.settings.type, cell.chart.settings.typeParams);
  };

  // ---------------------------------------------------------------- drawings
  D.drawingSettings = async (cell, d) => {
    const T = TOOLS[d.tool], st = d.style, before = JSON.stringify({ s: d.style, p: d.pts, v: d.vis });
    const col = (k, v) => `<input type="color" class="swatch" data-k="${k}" value="${toHex(v)}">`;
    const fibRows = T.fib && !['fibtime', 'fibspiral'].includes(d.tool);   // those two have fixed steps
    const fibRow = l => `<div class="cs-row fib-row"><input type="checkbox" data-lv="on" title="Show this level" ${l.on !== false ? 'checked' : ''}><input class="input cs-num" type="number" step="any" data-lv="v" value="${l.v}"><input type="color" class="swatch" data-lv="c" value="${toHex(l.c)}"><button type="button" class="icon-btn" data-fib-del title="Remove level">✕</button></div>`;
    const styleHtml = `<div class="cs-row"><span class="cs-l">${T.border ? 'Border' : 'Line'}</span><span class="cs-c">${T.border ? `<input type="checkbox" data-k="border" title="Show the border" ${st.border !== false ? 'checked' : ''}>` : ''}${col('color', st.color)}<select class="select" data-k="width" style="width:80px">${[1, 2, 3, 4].map(w => `<option ${w === st.width ? 'selected' : ''}>${w}</option>`).join('')}</select><select class="select" data-k="dash" style="width:110px">${['solid', 'dashed', 'dotted'].map(x => `<option ${x === st.dash ? 'selected' : ''}>${x}</option>`).join('')}</select></span></div>
      <div class="cs-row"><span class="cs-l">Background</span><span class="cs-c">${col('fill', st.fill || st.color)}<input type="range" min="0" max="1" step="0.05" data-k="fillOpacity" value="${st.fillOpacity ?? 0.12}"></span></div>
      <div class="cs-row"><span class="cs-l">Opacity</span><span class="cs-c"><input type="range" min="0.1" max="1" step="0.05" data-k="opacity" value="${st.opacity ?? 1}"></span></div>
      <label class="cs-row"><input type="checkbox" data-k="extendL" ${st.extendL ? 'checked' : ''}><span>Extend left</span></label><label class="cs-row"><input type="checkbox" data-k="extendR" ${st.extendR ? 'checked' : ''}><span>Extend right</span></label>
      ${d.tool === 'regression' ? `<div class="cs-row"><span class="cs-l">Std. deviations</span><input class="input cs-num" type="number" step="0.5" data-k="devs" value="${st.devs || 2}"></div>` : ''}
      ${T.fib ? `${d.tool === 'fibret' ? `<label class="cs-row"><input type="checkbox" data-k="showExt" ${st.showExt !== false ? 'checked' : ''}><span>Show extension levels (&gt;1)</span></label>` : ''}${['fibret', 'fibext', 'fibtrend', 'fibchannel'].includes(d.tool) ? `<label class="cs-row"><input type="checkbox" data-k="reverse" ${st.reverse ? 'checked' : ''}><span>Reverse</span></label>` : ''}${fibRows ? `<div class="fib-rows">${(st.levels || FIB_LEVELS).map(fibRow).join('')}</div><button type="button" class="btn sm" data-fib-add>Add level</button>` : ''}` : ''}
      ${T.position ? `<div class="cs-row"><span class="cs-l">Quantity</span><input class="input cs-num" type="number" data-k="qty" value="${st.qty || 1}"></div><div class="cs-row"><span class="cs-l">Risk amount ₹ (sets qty)</span><input class="input cs-num" type="number" data-k="riskAmount" value="${st.riskAmount || ''}"></div>` : ''}`;
    const sizes = `<select class="select" data-k="fontSize" title="Font size" style="width:90px">${[10, 11, 12, 14, 16, 20, 24, 28, 32, 40].map(f => `<option ${f === (st.fontSize || 14) ? 'selected' : ''}>${f}</option>`).join('')}</select>`;
    const words = `<textarea class="input" data-k="text" rows="5" style="width:100%;margin:6px 0" placeholder="Add text">${esc(st.text || '')}</textarea>`;
    const toggle = (k, title, mark) => `<label class="txt-toggle" title="${title}"><input type="checkbox" data-k="${k}" aria-label="${title}" ${st[k] ? 'checked' : ''}>${mark}</label>`;
    const place = textPlace(d), pick = (k, title, now, opts) => `<select class="select" data-k="${k}" title="${title}" style="width:100px">${opts.map(o => `<option value="${o.toLowerCase()}" ${o.toLowerCase() === now ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    const textHtml = T.label
      ? `<div class="cs-row"><span class="cs-c">${col('textColor', st.textColor || st.color)}${sizes}${toggle('bold', 'Bold', '<b>B</b>')}${toggle('italic', 'Italic', '<i>I</i>')}</span></div>${words}<div class="cs-row"><span class="cs-l">Text alignment</span><span class="cs-c">${pick('alignV', 'Vertical alignment', place.v, ['Top', 'Middle', 'Bottom'])}${pick('alignH', 'Horizontal alignment', place.h, ['Left', 'Center', 'Right'])}</span></div><label class="cs-row"><input type="checkbox" data-k="textOnSelect" ${st.textOnSelect ? 'checked' : ''}><span>Show the text only while the drawing is selected</span></label>`
      : `${words}<div class="cs-row"><span class="cs-l">Font size</span>${sizes}</div>`;
    const coordHtml = d.pts.map((p, k) => p.t != null ? `<div class="cs-row"><span class="cs-l">#${k + 1} (price, bar)</span><span class="cs-c"><input class="input cs-num" style="width:120px" type="number" step="any" data-pp="${k}" value="${(+p.p).toFixed(cell.chart.priceDec)}"><input class="input" style="width:170px" type="datetime-local" data-pt="${k}" value="${new Date((p.t + 19800) * 1000).toISOString().slice(0, 16)}"></span></div>` : '').join('');
    const box = tabbed([['s', 'Style', styleHtml], ...(T.text || T.label || d.style.text ? [['t', 'Text', textHtml]] : []), ['c', 'Coordinates', coordHtml || '<p class="cs-note">Screen-anchored drawing.</p>'], ['v', 'Visibility', visHtml(d.vis)]]);
    const read = () => {
      const x = {};
      box.querySelectorAll('[data-k]').forEach(e => { const k = e.dataset.k; x[k] = e.type === 'checkbox' ? e.checked : ['width', 'fontSize', 'qty', 'devs'].includes(k) ? +e.value : ['fillOpacity', 'opacity'].includes(k) ? +e.value : e.value; });
      if (fibRows) x.levels = [...box.querySelectorAll('.fib-row')].map(r => { const q = n => r.querySelector(`[data-lv=${n}]`); return { v: parseFloat(q('v').value), c: q('c').value, on: q('on').checked }; }).filter(l => isFinite(l.v));
      return x;
    };
    const opened = read();
    let whole = false;   // a default was applied: its whole look is what was last used
    /** Puts `look` on the drawing and into the fields (which would otherwise write the old values back). */
    const applyLook = look => {
      d.style = JSON.parse(JSON.stringify({ ...look, text: d.style.text, qty: d.style.qty, riskAmount: d.style.riskAmount })); whole = true;
      const s = d.style, at = textPlace(d);
      const shown = { color: s.color, width: s.width, dash: s.dash, fill: s.fill || s.color, fillOpacity: s.fillOpacity ?? 0.12, opacity: s.opacity ?? 1, border: s.border !== false, extendL: !!s.extendL, extendR: !!s.extendR, devs: s.devs || 2, showExt: s.showExt !== false, reverse: !!s.reverse, textColor: s.textColor || s.color, fontSize: s.fontSize || 14, bold: !!s.bold, italic: !!s.italic, alignV: at.v, alignH: at.h, textOnSelect: !!s.textOnSelect };
      for (const e of box.querySelectorAll('[data-k]')) { const v = shown[e.dataset.k]; if (v === undefined) continue; if (e.type === 'checkbox') e.checked = v; else e.value = e.type === 'color' ? toHex(v) : v; }
      if (fibRows) box.querySelector('.fib-rows').innerHTML = (s.levels || FIB_LEVELS).map(fibRow).join('');
      cell.chart.invalidate();
    };
    const live = ev => {
      const x = read();
      if (x.riskAmount === '') delete x.riskAmount; else if (x.riskAmount != null) x.riskAmount = +x.riskAmount;
      if (x.textColor != null && !d.style.textColor && ev?.target?.dataset.k !== 'textColor') { delete x.textColor; box.querySelector('[data-k=textColor]').value = toHex(x.color); }   // not picked: it follows the line
      Object.assign(d.style, x);
      const at = ev?.target?.dataset || {};   // only an edited coordinate moves the drawing (the fields are rounded)
      if (at.pp != null && ev.target.value !== '') d.pts[+at.pp].p = +ev.target.value;
      if (at.pt && ev.target.value) d.pts[+at.pt].t = Date.parse(ev.target.value + ':00+05:30') / 1000;
      d.vis = visRead(box); cell.chart.invalidate();
    };
    box.addEventListener('input', live); box.addEventListener('change', live);
    box.addEventListener('click', e => {
      if (e.target.closest('[data-fib-del]')) { e.target.closest('.fib-row').remove(); live(); }
      else if (e.target.closest('[data-fib-add]')) { box.querySelector('.fib-rows').insertAdjacentHTML('beforeend', fibRow({ v: '', c: d.style.color })); box.querySelector('.fib-rows').lastElementChild.querySelector('[data-lv=v]').focus(); }
    });
    const v = await modal({ title: T.name, body: box, cls: 'tbd-modal', footLeft: `<button class="btn" data-tpl="1">Template ${ICON.chevron}</button>`,
      onOpen: m => m.querySelector('[data-tpl]').onclick = e => menu(e.currentTarget, [{ label: 'Save as default for ' + T.name, action: () => { cell.drawings.saveDefault(d); toast('Default saved', 'ok'); } },
        { label: 'Apply saved default', disabled: !cell.drawings.styleDefaults[d.tool], action: () => applyLook({ ...DEFAULT_STYLE, ...(T.defColor ? { color: T.defColor } : {}), ...cell.drawings.styleDefaults[d.tool] }) },
        { label: 'Reset to original style', action: () => applyLook({ ...DEFAULT_STYLE, ...(T.defColor ? { color: T.defColor } : {}) }) }]),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Ok', contrast: true, value: 'ok' }] });
    if (!v) { const b0 = JSON.parse(before); d.style = b0.s; d.pts = b0.p; d.vis = b0.v; cell.chart.invalidate(); return; }
    if (!String(d.style.text || '').trim() && d.style.text != null) d.style.text = '';
    // only what was changed here is carried to the next drawing
    if (whole) cell.drawings.remember(d.tool, d.style, true);
    else {
      const now = read(), changed = Object.keys(now).filter(k => JSON.stringify(now[k]) !== JSON.stringify(opened[k]) && (k !== 'textColor' || d.style.textColor));
      cell.drawings.remember(d.tool, Object.fromEntries(changed.map(k => [k, d.style[k]])));
    }
    cell.drawings.store.update(d, 'style'); cell.drawings.emit('commit');
  };
  D.drawingText = async (cell, d) => {
    // a just-created text drawing is committed here (one undo step); cancelling an empty one removes it
    const fresh = !!d._fresh; delete d._fresh;
    const t = await promptText(TOOLS[d.tool].name, 'Text', d.style.text || '', true);
    const dm = cell.drawings;
    if (t != null && (t.trim() || !fresh || d.tool === 'note')) dm.setStyle(d, { text: t });
    else if (fresh && !d.style.text && d.tool !== 'note') { dm.store.remove(d.id); if (dm.sel === d.id) { dm.sel = null; dm.emit('select', null); } }
    else if (fresh) dm.emit('commit');
  };

  // ---------------------------------------------------------------- chart type / interval
  D.chartType = (cell, anchor) => {
    const favs = new Set(app.prefs.favTypes || []);
    menu(anchor, CHART_TYPES.map(t => ({ label: t.name, on: cell.chart.settings.type === t.id, disabled: !!t.disabled, title: t.disabled, star: favs.has(t.id), onStar: () => { favs.has(t.id) ? favs.delete(t.id) : favs.add(t.id); app.prefs.favTypes = [...favs]; app.savePrefs(); app.renderTop(); },
      action: async () => {
        let params = {};
        if (t.params) {
          const prev = cell.chart.settings.type === t.id ? cell.chart.settings.typeParams : {};
          const f = form(t.params.map(p => ({ key: p, label: { boxSize: 'Box size (blank = ATR 14)', atrLength: 'ATR length', lines: 'Lines', reversal: 'Reversal amount (blank = auto)', percent: 'Reversal in %', range: 'Range (blank = ATR)' }[p] || p, type: p === 'percent' ? 'bool' : 'float', value: prev[p] ?? (p === 'lines' ? 3 : '') })));
          f.el.insertAdjacentHTML('beforeend', '<p class="muted" style="font-size:12px">Synthetic chart: prices shown are constructed, not traded prices. A blank (ATR) box size is fixed when the chart loads, so the history does not redraw while you watch.</p>');
          const ok = await modal({ title: t.name, body: f.el, buttons: [{ label: 'Cancel', value: false }, { label: 'Apply', primary: true, value: true }] });
          if (!ok) return; params = f.values();
        }
        app.history(cell); cell.chart.setType(t.id, params); app.dirty(cell); app.renderTop();
      } })));
  };
  D.interval = (cell, anchor) => {
    const favs = new Set(app.prefs.favTfs || ['1m', '5m', '15m', '1H', '1D']);
    const items = [{ label: 'Add custom interval…', icon: 'plus', action: () => D.customTf(cell) }, { sep: 1 }];
    const groups = [['Seconds', 's'], ['Minutes', 'm'], ['Hours', 'H'], ['Days', 'D'], ['Weeks', 'W'], ['Months', 'M']];
    const all = [...new Set([...TF_LIST, ...favs, ...(cell.tf ? [cell.tf] : [])])].filter(x => /^\d+[smHDWM]$/.test(x)).sort((a, b) => tfSeconds(a) - tfSeconds(b));   // custom intervals join their section, ascending
    for (const [g, u] of groups) {
      items.push({ head: g });
      for (const tf of all.filter(x => x.endsWith(u))) items.push({ label: tfLabel(tf), on: cell.tf === tf, star: favs.has(tf), onStar: () => { favs.has(tf) ? favs.delete(tf) : favs.add(tf); app.prefs.favTfs = [...favs]; app.savePrefs(); app.renderTop(); }, action: () => app.setTf(cell, tf) });
    }
    menu(anchor, items);
  };
  D.customTf = async (cell, initial = '') => {
    const v = await promptText('Interval', 'Type an interval: 7m, 90m, 2H, 5D, 4W, 2M, 20s', initial);
    if (!v) return;
    const m = String(v).trim().match(/^(\d+)\s*([smhdwM]|min|hr|day|week|mon)?$/i);
    if (!m) return toast('Interval not understood', 'warn');
    let u = (m[2] || 'm'); const n = +m[1];
    u = { s: 's', m: 'm', min: 'm', h: 'H', hr: 'H', d: 'D', day: 'D', w: 'W', week: 'W', M: 'M', mon: 'M' }[u] || (u === 'H' ? 'H' : u === 'D' ? 'D' : u === 'W' ? 'W' : 'm');
    if (m[2] === 'M') u = 'M';
    app.setTf(cell, n + u);
  };

  // ---------------------------------------------------------------- compare
  D.compare = async (cell) => {
    const box = document.createElement('div');
    const drawList = () => cell.chart.compares.length ? cell.chart.compares.map(c => `<div class="ss-row" style="grid-template-columns:24px 1fr auto auto"><span class="ss-ico" style="background:${c.color}"></span><b>${esc(c.label)}</b><span class="muted">Overlay (%)</span><button class="icon-btn" data-rm="${esc(c.key)}">${ICON.close}</button></div>`).join('') : '<div class="ss-empty" style="padding:16px">No symbols compared yet</div>';
    box.innerHTML = `<div class="ss-top" style="padding:0 4px">${ICON.search}<input id="cp-q" placeholder="Search a symbol to compare" autocomplete="off"></div><div class="ss-list" id="cp-res" style="max-height:260px"></div><div class="cs-h">Compared</div><div id="cp-list">${drawList()}</div>`;
    let rows = [];
    const q = box.querySelector('#cp-q');
    const run = debounce(async () => { rows = q.value.trim() ? await get('/api/instruments/search?limit=12&q=' + encodeURIComponent(q.value)).catch(() => []) : []; box.querySelector('#cp-res').innerHTML = rows.map((r, i) => `<div class="ss-row" style="grid-template-columns:150px 1fr auto auto"><b>${esc(r.display)}</b><span class="ss-desc">${esc(r.name)} · ${esc(r.exch)}</span><button class="btn sm" data-ov="${i}">Overlay</button><button class="btn sm" data-np="${i}">New pane</button></div>`).join(''); }, 150);
    q.oninput = run;
    box.onclick = async e => {
      const ov = e.target.closest('[data-ov]'), np = e.target.closest('[data-np]'), rm = e.target.closest('[data-rm]');
      if (ov) { await app.addCompare(cell, rows[+ov.dataset.ov].key); box.querySelector('#cp-list').innerHTML = drawList(); }
      if (np) { const ins = rows[+np.dataset.np]; const r = await get(`/api/history?key=${encodeURIComponent(ins.key)}&tf=${cell.tf}`); const bars = { time: r.bars.map(x => x[0]), close: r.bars.map(x => x[4]) };
        const def = { id: 'cmp:' + ins.key, name: ins.display + ' (compare)', short: ins.display, overlay: false, inputs: [], plots: [{ key: 'c', title: ins.display, type: 'line', color: '#ff9800' }],
          calc: (b) => { const out = new Float64Array(b.time.length).fill(NaN); let j = 0; for (let i = 0; i < b.time.length; i++) { while (j < bars.time.length - 1 && bars.time[j + 1] <= b.time[i]) j++; if (bars.time[j] <= b.time[i]) out[i] = bars.close[j]; } return { plots: { c: out } }; } };
        app.addIndicator(cell, def); toast(`${ins.display} added in a new pane`, 'ok'); }
      if (rm) { cell.chart.removeCompare(rm.dataset.rm); box.querySelector('#cp-list').innerHTML = drawList(); app.dirty(cell); }
    };
    modal({ title: 'Compare symbol', body: box, buttons: [] });
  };

  D.goToDate = async (cell) => {
    const f = form([{ key: 'd', label: 'Date', type: 'date', value: new Date().toISOString().slice(0, 10) }, { key: 't', label: 'Time (IST)', type: 'time', value: '09:15' },
      { key: 'r', label: 'Or range end date', type: 'date', value: '' }]);
    const v = await modal({ title: 'Go to date', body: f.el, buttons: [{ label: 'Cancel', value: null }, { label: 'Go', primary: true, value: 1 }] });
    if (!v) return;
    const x = f.values(); const t = Date.parse(`${x.d}T${x.t || '09:15'}:00+05:30`) / 1000;
    if (!isFinite(t)) return;
    while (cell.chart.raw.time.length && cell.chart.raw.time[0] > t && !cell.feed.noMore) { if (!(await cell.feed.loadMore())) break; }
    if (x.r) cell.chart.setVisibleRange(t, Date.parse(`${x.r}T15:30:00+05:30`) / 1000); else cell.chart.goToTime(t);
  };

  // ---------------------------------------------------------------- alerts
  /** Inside the web app: a price alert, which the app watches while it is open (no server-side or indicator alerts). */
  D.priceAlert = async (cell, preset) => {
    const ins = preset.ins || cell?.ins; if (!ins) return;
    const dec = cell?.chart.priceDec ?? 2, last = cell?.ins?.key === ins.key ? cell.chart.raw.close[cell.chart.raw.close.length - 1] : null;
    const box = document.createElement('div'); box.className = 'al';
    box.innerHTML = `<div class="al-p"><div class="al-l">Symbol</div><div class="al-box">${esc(ins.display + ' · ' + ins.exch)}</div>
      <div class="al-l">Alert me when the price</div>
      <div class="al-cond"><select class="select" id="a-op">${[['cross', 'Crosses'], ['above', 'Rises to or above'], ['below', 'Falls to or below']].map(([v, l]) => `<option value="${v}" ${v === (preset.op || 'cross') ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input class="input" id="a-val" type="number" step="any" aria-label="Price" value="${preset.value ?? (last ? +last.toFixed(dec) : '')}"></div>
      <p class="cs-note">It goes off once, and only while the Chart page is open.</p></div>`;
    const ok = await modal({ title: preset.edit ? `Edit alert on ${ins.display}` : `Create alert on ${ins.display}`, body: box, cls: 'al-modal', buttons: [{ label: 'Cancel', value: null }, { label: preset.edit ? 'Save' : 'Create', primary: true, value: 1 }] });
    if (!ok) return;
    const params = { op: box.querySelector('#a-op').value, value: parseFloat(box.querySelector('#a-val').value) };
    try {
      if (preset.edit) await put('/api/alerts/' + preset.edit.id, { params });
      else await post('/api/alerts', { key: ins.key, kind: 'price', params });
      toast(preset.edit ? 'Alert updated' : `Alert on ${ins.display} created`, 'ok'); app.emit('alerts');
    } catch (e) { toast(e.message, 'error'); }
  };
  D.alert = async (cell, preset = {}) => {
    if (app.embedded) return D.priceAlert(cell, preset);
    const ins = preset.ins || cell?.ins; const last = cell?.chart.disp?.close?.[cell.chart.n - 1];
    const chans = await get('/api/alerts/channels').catch(() => ({}));
    const box = document.createElement('div'); box.className = 'al';
    const inds = [...(cell?.chart.indicators.values() || [])].filter(i => ['rsi', 'ema', 'sma', 'macd', 'adx', 'supertrend', 'vwap'].includes(i.def.id));
    const srcOpts = [...(preset.kind === 'line' ? [['line', `${ins?.display || ''} · ${preset.label || 'Trend line'}`]] : []), ['price', ins?.display || 'Price'], ['percent', '% change from prev close'], ['volume', 'Day volume'], ['ind:rsi', 'RSI'], ['ind:ema', 'EMA'], ['ind:sma', 'SMA'], ['ind:macd_hist', 'MACD histogram'], ['ind:adx', 'ADX'], ['ind:supertrend_dir', 'Supertrend direction'], ['ind:vwap', 'VWAP'], ['watchlist', 'Any watchlist symbol (% change)'], ['portfolio', 'Paper portfolio P&L']];
    const k0 = preset.kind === 'indicator' ? 'ind:rsi' : preset.kind || 'price';
    const name0 = `${ins?.display || ''} ${k0 === 'price' ? 'Crossing ' + (preset.value ?? (last ? +last.toFixed(2) : '')) : k0 === 'line' ? 'Crossing ' + (preset.label || 'Trend line') : ''}`.trim();
    const snd0 = Object.assign({ name: 'chime', volume: 0.7, duration: 10 }, JSON.parse(localStorage.getItem('terminal.alertSound') || '{}'), preset.sound || {});
    box.innerHTML = `<div class="al-tabs"><button class="al-tab on" data-t="s">Settings</button><button class="al-tab" data-t="m">Message</button><button class="al-tab" data-t="n">Notifications</button></div>
    <div data-p="s" class="al-p">
      <div class="al-l">Symbol</div><div class="al-box">${esc(ins ? ins.display + ' · ' + ins.exch : '—')}</div>
      <div class="al-l">Condition</div>
      <div class="al-cond"><select class="select" id="a-src">${srcOpts.map(([v, l]) => `<option value="${v}" ${v === k0 ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <div class="row" id="a-lenrow"><span class="muted">Length</span><input class="input" id="a-len" type="number" value="14" style="width:80px"><span class="muted">Timeframe</span><select class="select" id="a-tf">${['1m', '3m', '5m', '10m', '15m', '30m', '1H', '2H', '4H', '1D', '1W'].map(t => `<option ${t === (['1m', '3m', '5m', '10m', '15m', '30m', '1H', '1D'].includes(cell?.tf) ? cell.tf : '5m') ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <select class="select" id="a-op">${[['cross', 'Crossing'], ['cross_up', 'Crossing Up'], ['cross_down', 'Crossing Down'], ['above', 'Greater Than'], ['below', 'Less Than']].map(([v, l]) => `<option value="${v}" ${v === (preset.op || 'cross') ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <div class="row"><select class="select" id="a-vs"><option value="value">Value</option><option value="close">Close price</option><option value="ema">EMA</option><option value="sma">SMA</option></select>
        <input class="input grow" id="a-val" type="number" step="any" value="${preset.value ?? (last ? +last.toFixed(2) : '')}"><input class="input" id="a-len2" type="number" value="50" style="width:80px" title="Length of the comparison average"></div></div>
      <div class="al-l">Trigger</div><div class="al-seg"><button class="on" data-rep="once">Only Once</button><button data-rep="every">Every Time</button></div>
      <div class="al-l">Cooldown</div><div class="row"><input class="input" id="a-cool" type="number" value="60" style="width:90px"><span class="muted">seconds between triggers (Every Time)</span></div>
      <div class="al-l">Expiration</div><div><input class="input" id="a-exp" type="datetime-local"><span class="muted" style="margin-left:8px">blank = open-ended</span></div>
      <p class="cs-note">Indicator conditions are evaluated on the server on closed bars only, so they do not repaint and fire even when this page is closed.</p>
    </div>
    <div data-p="m" class="al-p hidden"><div class="al-l">Alert name</div><input class="input" id="a-name" value="${esc(name0)}" style="width:100%">
      <div class="al-l" style="margin-top:12px">Message</div><textarea class="input" id="a-msg" rows="6" style="width:100%">${esc(preset.edit?.message || name0)}</textarea></div>
    <div data-p="n" class="al-p hidden">
      ${[['app', 'Notify in app', true, true], ['browser', 'Show pop-up / desktop notification', true, true], ['email', 'Send email' + (chans.email ? '' : ' (server email not configured)'), false, chans.email], ['telegram', 'Send Telegram message' + (chans.telegram ? '' : ' (bot not configured)'), false, chans.telegram], ['webhook', 'Webhook URL', false, true]].map(([k, l, on, en]) => `<label class="cs-row"><input type="checkbox" data-ch="${k}" ${on ? 'checked' : ''} ${en ? '' : 'disabled'} ${k === 'app' ? 'disabled' : ''}><span>${esc(l)}</span></label>`).join('')}
      <input class="input" id="a-hook" placeholder="https://…" style="width:100%;margin:4px 0 8px"><input class="input" id="a-tg" placeholder="Telegram chat id" style="width:100%">
      <div class="al-l" style="margin-top:12px">Play sound</div>
      <div class="row"><select class="select" id="a-snd">${ALERT_SOUNDS.map(([v, l]) => `<option value="${v}" ${v === snd0.name ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <select class="select" id="a-sdur" title="How long the sound repeats until you acknowledge it">${[[0, 'Once'], [5, '5 seconds'], [10, '10 seconds'], [20, '20 seconds'], [60, '1 minute']].map(([v, l]) => `<option value="${v}" ${v === +snd0.duration ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn sm" id="a-sply" type="button">Play</button></div>
      <div class="row"><span class="muted">Volume</span><input type="range" id="a-svol" min="0" max="1" step="0.05" value="${snd0.volume}" class="grow"></div></div>`;
    let rep = 'once';
    const sync = () => { const src = box.querySelector('#a-src').value; box.querySelector('#a-lenrow').style.display = src.startsWith('ind:') ? '' : 'none'; box.querySelector('#a-vs').style.display = src.startsWith('ind:') ? '' : 'none'; box.querySelector('#a-len2').style.display = ['ema', 'sma'].includes(box.querySelector('#a-vs').value) && src.startsWith('ind:') ? '' : 'none'; };
    box.addEventListener('change', sync); sync();
    if (k0 === 'line') { box.querySelector('#a-val').disabled = true; box.querySelector('#a-val').title = 'Line value now (it moves with the line)'; [...box.querySelectorAll('#a-op option')].forEach(o => { if (['above', 'below'].includes(o.value)) o.remove(); }); }
    box.querySelector('#a-src').addEventListener('change', () => { box.querySelector('#a-val').disabled = box.querySelector('#a-src').value === 'line'; });
    box.querySelector('#a-sply').onclick = () => playAlertSound({ name: box.querySelector('#a-snd').value, volume: +box.querySelector('#a-svol').value, duration: 0 });
    box.addEventListener('click', e => {
      const t = e.target.closest('.al-tab'); if (t) { box.querySelectorAll('.al-tab').forEach(x => x.classList.toggle('on', x === t)); box.querySelectorAll('.al-p').forEach(p => p.classList.toggle('hidden', p.dataset.p !== t.dataset.t)); }
      const r = e.target.closest('[data-rep]'); if (r) { rep = r.dataset.rep; box.querySelectorAll('[data-rep]').forEach(x => x.classList.toggle('on', x === r)); }
    });
    if (preset.edit) {   // editing: show the alert's own trigger, cooldown, expiry and channels
      const E = preset.edit, rb = box.querySelector(`[data-rep="${E.repeat === 'every' ? 'every' : 'once'}"]`); rb?.click();
      if (E.cooldown) box.querySelector('#a-cool').value = E.cooldown;
      if (E.expires) { const d = new Date(E.expires * 1000 - new Date().getTimezoneOffset() * 60000); box.querySelector('#a-exp').value = d.toISOString().slice(0, 16); }
      if (Array.isArray(E.channels)) box.querySelectorAll('[data-ch]').forEach(c => { if (c.dataset.ch !== 'app' && !c.disabled) c.checked = E.channels.includes(c.dataset.ch); });
      if (E.webhook) box.querySelector('#a-hook').value = E.webhook;
    }
    const v = await modal({ title: preset.edit ? `Edit alert on ${ins?.display || preset.edit.symbol || ''}` : `Create alert on ${ins?.display || ''}`, body: box, cls: 'al-modal', buttons: [{ label: 'Cancel', value: null }, { label: preset.edit ? 'Save' : 'Create', primary: true, value: 1 }] });
    if (!v) return;
    const g = id => box.querySelector(id).value, src = g('#a-src'), op = g('#a-op'), val = parseFloat(g('#a-val'));
    const channels = [...box.querySelectorAll('[data-ch]')].filter(c => c.checked || c.dataset.ch === 'app').map(c => c.dataset.ch);
    if (g('#a-hook') && !channels.includes('webhook')) channels.push('webhook');
    // an untouched default message follows the final condition (TradingView rewrites it the same way)
    const opName = { cross: 'Crossing', cross_up: 'Crossing Up', cross_down: 'Crossing Down', above: 'Greater Than', below: 'Less Than' }[op] || 'Crossing';
    const autoMsg = `${ins?.display || ''} ${src === 'price' ? opName + ' ' + val : src === 'line' ? opName + ' ' + (preset.label || 'Trend line') : ''}`.trim();
    const msg0 = g('#a-msg'), msg = !msg0 || (msg0 === name0 && !preset.edit) ? autoMsg || g('#a-name') : msg0;
    const body = { key: ins?.key, channels, repeat: rep, cooldown: +g('#a-cool') || 60, message: msg, webhook: g('#a-hook') || null, telegram_chat: g('#a-tg') || null, expires: g('#a-exp') ? Date.parse(g('#a-exp')) / 1000 : null };
    const dir = op === 'below' || op === 'cross_down' ? 'below' : 'above';
    const sound = { name: g('#a-snd'), volume: +g('#a-svol'), duration: +g('#a-sdur') };
    try { localStorage.setItem('terminal.alertSound', JSON.stringify(sound)); } catch (_) { /* private mode */ }
    if (src === 'line') Object.assign(body, { kind: 'line', params: { ...preset.line, op: ['cross_up', 'cross_down'].includes(op) ? op : 'cross' } });
    else if (src === 'price') Object.assign(body, { kind: 'price', params: { op, value: val } });
    else if (src === 'percent' || src === 'volume') Object.assign(body, { kind: src, params: { op: dir, value: val } });
    else if (src === 'portfolio') Object.assign(body, { kind: 'portfolio', key: 'PORTFOLIO', params: { metric: 'paper_unrealized', op: dir, value: val } });
    else if (src === 'watchlist') Object.assign(body, { kind: 'watchlist', key: 'WATCHLIST', params: { keys: app.watchlistKeys?.() || [], op: dir, value: val } });
    else {
      const left = { ind: src.slice(4), params: { length: +g('#a-len') || 14 } }, vs = g('#a-vs');
      const right = vs === 'value' ? val : vs === 'close' ? { ind: 'close' } : { ind: vs, params: { length: +g('#a-len2') || 50 } };
      const o2 = { cross: 'crosses_above', cross_up: 'crosses_above', cross_down: 'crosses_below', above: '>', below: '<' }[op];
      Object.assign(body, { kind: 'indicator', params: { tf: g('#a-tf'), rule: op === 'cross' ? { any: [{ left, op: 'crosses_above', right }, { left, op: 'crosses_below', right }] } : { left, op: o2, right } } });
    }
    if (!isFinite(val) && src !== 'line' && !(src.startsWith('ind:') && g('#a-vs') !== 'value')) return toast('Enter a value', 'warn');
    if (body.params) body.params.sound = sound;
    if ('Notification' in window && Notification.permission === 'default' && channels.includes('browser')) Notification.requestPermission();
    if (preset.edit) {
      if (body.kind !== preset.edit.kind) return toast('The condition type of an existing alert cannot change; create a new alert instead', 'warn');
      try { await put('/api/alerts/' + preset.edit.id, { params: body.params, message: body.message, status: 'active', repeat: body.repeat, cooldown: body.cooldown, expires: body.expires, channels: body.channels, webhook: body.webhook }); toast('Alert updated', 'ok'); app.emit('alerts'); } catch (e) { toast(e.message, 'error'); }
      return;
    }
    try { await post('/api/alerts', body); toast(`Alert on ${ins?.display || ''} created`, 'ok'); app.emit('alerts'); } catch (e) { toast(e.message, 'error'); }
  };

  // ---------------------------------------------------------------- shortcuts / command palette
  D.shortcuts = () => modal({ title: 'Keyboard shortcuts', wide: true, body: `<table class="tbl"><tbody>${[
    ['Type letters', 'Symbol search'], ['Type digits', 'Change interval (e.g. 15 → 15m, 1h, D)'], ['Ctrl/⌘ K', 'Command palette'], ['/', 'Indicators'],
    ['Alt T / H / V / F', 'Trend line / horizontal / vertical / Fibonacci'], ['Alt Shift R', 'Rectangle'], ['Esc', 'Cursor, cancel drawing'], ['Delete / Backspace', 'Delete selected drawing'],
    ['Ctrl/⌘ Z, Ctrl/⌘ Shift Z / Y', 'Undo / redo'], ['Ctrl/⌘ S', 'Save workspace'], ['Alt A', 'Create alert'], ['Alt R', 'Reset chart scales'], ['Alt I', 'Invert scale'], ['Alt L', 'Log scale'],
    ['Shift ← / →', 'Replay: step back / forward'], ['Space (replay)', 'Play / pause'], ['Double-click price axis', 'Auto-scale'], ['Drag price / time axis', 'Zoom scale'], ['Wheel / pinch', 'Zoom; Shift+wheel scrolls'], ['F', 'Toggle fullscreen'],
  ].map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td style="text-align:left">${esc(d)}</td></tr>`).join('')}</tbody></table>` });

  D.palette = () => {
    const cmds = app.commands();
    const box = document.createElement('div');
    box.innerHTML = `<input class="input" style="width:100%" placeholder="Type a command or setting…" id="cp-q"><div class="search-list" id="cp-l"></div>`;
    let sel = 0, rows = cmds;
    const q = box.querySelector('#cp-q'), l = box.querySelector('#cp-l');
    const draw = () => { const s = q.value.toLowerCase(); rows = cmds.filter(c => (c.label + ' ' + (c.group || '')).toLowerCase().includes(s)).slice(0, 60); sel = Math.min(sel, Math.max(0, rows.length - 1)); l.innerHTML = rows.map((c, i) => `<div class="sr${i === sel ? ' on' : ''}" data-i="${i}"><span>${esc(c.label)}</span><span class="nm">${esc(c.group || '')}</span><span class="ex">${esc(c.key || '')}</span></div>`).join(''); };
    let close;
    q.oninput = () => { sel = 0; draw(); };
    q.onkeydown = e => { if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); draw(); e.preventDefault(); } if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); } if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const c = rows[sel]; close(); c?.run(); } };
    l.onclick = e => { const r = e.target.closest('.sr'); if (r) { const c = rows[+r.dataset.i]; close(); c.run(); } };
    modal({ title: 'Command palette', body: box, buttons: [], onOpen: (m, done) => { close = () => done(null); } });
    draw();
  };

  // ---------------------------------------------------------------- account
  D.account = async () => {
    const me = await get('/api/auth/me'); const sessions = await get('/api/auth/sessions').catch(() => []);
    const box = document.createElement('div');
    box.innerHTML = `<div class="tabs"><button class="tab on" data-t="p">Profile</button><button class="tab" data-t="b">Broker</button><button class="tab" data-t="s">Sessions</button></div>
    <div data-p="p" style="padding-top:12px"><div class="field"><label>Email</label><div>${esc(me.user.email)} ${me.user.verified ? '<span class="chip up">verified</span>' : '<span class="chip warn">not verified</span>'}</div></div>
      <div class="field"><label>Name</label><div class="row"><input class="input grow" id="ac-name" value="${esc(me.user.name)}"><button class="btn sm" id="ac-save">Save</button></div></div>
      <div class="field"><label>Role / plan</label><div>${esc(me.user.role)} · ${esc(me.user.plan || 'free')}</div></div>
      <div class="field"><label>Change password</label><div class="row"><input class="input grow" type="password" id="ac-old" placeholder="Current"><input class="input grow" type="password" id="ac-new" placeholder="New (8+)"><button class="btn sm" id="ac-pw">Change</button></div></div></div>
    <div data-p="b" class="hidden" style="padding-top:12px"><p><b>Coming soon</b></p><p class="muted" style="font-size:12px">Broker connections and external data sources are not available yet.</p></div>
    <div data-p="s" class="hidden" style="padding-top:12px"><table class="tbl"><thead><tr><th>Started</th><th>Expires</th><th>IP</th><th>Browser</th></tr></thead><tbody>${sessions.map(s => `<tr><td>${new Date(s.created * 1000).toLocaleString()}</td><td>${new Date(s.expires * 1000).toLocaleDateString()}</td><td>${esc(s.ip)}</td><td style="max-width:220px;overflow:hidden;text-overflow:ellipsis">${esc(s.ua)}</td></tr>`).join('')}</tbody></table></div>`;
    box.onclick = async e => {
      const t = e.target.closest('.tab'); if (t) { box.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t)); box.querySelectorAll('[data-p]').forEach(p => p.classList.toggle('hidden', p.dataset.p !== t.dataset.t)); }
      try {
        if (e.target.id === 'ac-save') { await post('/api/auth/profile', { name: box.querySelector('#ac-name').value }); toast('Saved', 'ok'); }
        if (e.target.id === 'ac-pw') { await post('/api/auth/password', { old: box.querySelector('#ac-old').value, new: box.querySelector('#ac-new').value }); toast('Password changed', 'ok'); }
      } catch (err) { toast(err.message, 'error'); }
    };
    modal({ title: 'Account', body: box, wide: true });
  };

  // ---------------------------------------------------------------- backtesting sessions
  /** The session list: Start / Continue / Replay, Archive, Delete. New sessions are set up in the web app (/backtests/new). */
  D.openBacktestSession = async () => {
    const box = document.createElement('div');
    let close = () => { }, list = [];
    const draw = () => {
      box.innerHTML = list.length
        ? `<table class="tbl"><thead><tr><th>Name</th><th>Symbols</th><th>Mode</th><th>Progress</th><th>Balance</th><th>Updated</th><th></th></tr></thead><tbody>${list.map(s => `
          <tr><td style="text-align:left">${esc(s.name)}</td>
            <td style="text-align:left">${s.symbols.map(k => `<span class="chip" style="margin-right:4px">${esc(k)}</span>`).join('')}</td>
            <td>${esc(s.mode)}</td><td>${esc(PHASE_LABEL[s.phase] || s.phase)}${s.attempt_no > 1 ? ` · attempt ${s.attempt_no}` : ''}${s.status === 'ARCHIVED' ? ' · archived' : ''}</td>
            <td>${esc(String(s.starting_balance))} ${esc(s.currency)}</td>
            <td>${esc(fmtDateTime((s.updated_at || 0) / 1000))}</td>
            <td style="white-space:nowrap"><button class="btn sm primary" data-act="open" data-id="${esc(s.id)}">${s.phase === 'finished' ? 'Replay' : s.phase === 'ready' ? 'Start' : 'Continue'}</button>
              ${s.status === 'ARCHIVED' ? '' : `<button class="btn sm" data-act="archive" data-id="${esc(s.id)}">Archive</button>`}
              <button class="btn sm danger" data-act="delete" data-id="${esc(s.id)}">Delete</button></td></tr>`).join('')}</tbody></table>`
        : `<div class="empty">No backtesting sessions yet.<br><button class="btn sm primary" data-act="new" style="margin-top:10px">New backtesting session</button></div>`;
    };
    const reload = async () => { list = await get('/api/replay/sessions'); draw(); };
    try { await reload(); } catch (e) { return toast(e.message, 'error'); }
    box.onclick = async e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const act = b.dataset.act, id = b.dataset.id;
      if (act === 'new') { close(); (window.top || window).location.href = '/backtests/new'; return; }
      if (act === 'open') {
        (window.top || window).location.assign('/terminal/?session=' + encodeURIComponent(id));
        return;
      }
      if (act === 'archive') {
        if (!(await confirm('Archive session', 'Archive this session? It stays in the list, marked ARCHIVED.'))) return;
        try { await api('/api/replay/sessions/' + id, { method: 'PATCH', body: { status: 'ARCHIVED' } }); toast('Session archived', 'ok'); await reload(); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (act === 'delete') {
        if (!(await confirm('Delete session', 'Delete this session and its trades? This cannot be undone.', true))) return;
        try { await del('/api/replay/sessions/' + id); toast('Session deleted', 'ok'); await reload(); }
        catch (err) { toast(err.message, 'error'); }
      }
    };
    await modal({ title: 'Open backtesting session', body: box, wide: true, buttons: [{ label: 'Close', value: null }], onOpen: (m, done) => { close = done; } });
  };

  return D;
}
