// On-chart paper-trading objects (TradingView "Trading" layer): execution arrows, the position line with live P&L,
// working order lines and TP/SL bracket lines. Lines are dragged to change price, TP/SL handles are dragged out of a
// position or entry-order line, the X closes / cancels. Drawn on the chart's base canvas through chart.trading hooks.
import { pipSize } from '../drawings/tools.js';
import { focusBars, focusViewEnd, placeFocusLabels, protectionIssue, snapTradePrice, stackLabels, stopOrderIssue, tradeDecimal, tradePreview } from './trade-line-math.js';
import { fmtPrice, decimalsFor } from '../core/util.js';
import { pnl, projected, fmtMoney as fmtMoneyINR, fmtQty, typeLabel, orderPrice, roundTick } from './paper-math.js';

const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
const C = { buy: '#2962ff', sell: '#f23645', tp: '#089981', sl: '#f23645', up: '#089981', down: '#f23645' };
const REPLAY_BUY = '#ff9800';       // buy lines and markers during Bar Replay
const H = 20;                      // label height
const LABEL_ROOM = 250;            // px kept right of a trade opened with "View on chart" for its labels

function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

export class TradingOverlay {
  constructor(chart, cell, actions) {
    this.chart = chart; this.cell = cell; this.actions = actions;
    this.data = { pos: null, orders: [], fills: [], meta: null };
    this.hits = []; this.lines = []; this.drag = null; this.hot = null;
    this._centred = null;              // the opening of the focused trade the chart has already gone to
    chart.trading = this;
    const s = chart.settings;
    for (const k of ['tradePositions', 'tradeOrders', 'tradeExecutions']) if (s[k] === undefined) s[k] = true;
  }
  /** The order being planned in the session's order panel: {side, type, entry, sl, tp, qty}. `actions`: move, clear, place. */
  setDraft(draft, actions) { this.draft = draft; if (actions) this.draftActions = actions; this.chart.invalidate(); }
  setData(d) {
    if (this.mode === 'replay') { this._saved = d; return; }
    if (d.key !== this.data.key) { this.drag = null; this.pending = null; }
    const pending = this.pending;
    if (pending?.saved) {
      const { line, kind, field, price } = pending.drag;
      const row = line.p ? d.positions?.find(p => p.id === line.p.id) : d.orders.find(o => o.id === line.o?.id);
      const current = row?.[kind === 'handle' ? field : line.field];
      if (!row || (kind === 'click' ? current == null : Math.abs(current - price) < this.tick / 2)) this.pending = null;
    }
    this.data = d;
    this._centre();
    this.chart.invalidate();
  }
  /** Bar Replay: draw the replay account instead of the paper account (d = {pos, orders, fills, meta, fmtMoney}); null restores paper. */
  setReplayData(d, actions) {
    if (d == null) { if (this.mode === 'replay') { this.mode = null; this.data = this._saved || { pos: null, orders: [], fills: [], meta: null }; this.actions = this._savedActions || this.actions; } this.drag = null; this.chart.invalidate(); return; }
    if (this.mode !== 'replay') { this.pending = null; if (this.hosted) this.drag = null; this._saved = this.data; this._savedActions = this.actions; this.mode = 'replay'; }
    this.data = d; this.actions = actions || this.actions; this.chart.invalidate();
  }
  get on() { const ch = this.chart; if (this.mode === 'replay') return ch.replayCut != null && ch.n > 0; return ch.replayCut == null && !!this.cell.ins && this.data.key === this.cell.ins.key && ch.n > 0; }
  get buyColor() { return this.mode === 'replay' ? REPLAY_BUY : C.buy; }
  /** The one trade to show ("View on chart"): {id, hidden, past}. Null shows them all. */
  get focus() { return this.on && this.hosted ? this.data.focus || null : null; }
  /** The candles the focused trade is drawn over: from the one it was executed in, or the latest while it waits.
   *  Null when that candle is older than the loaded history. */
  focusSpan() {
    const F = this.focus, ch = this.chart;
    if (!F) return null;
    const barOf = t => Math.min(ch.n - 1, Math.floor(ch.timeToIndex(t) + 1e-6));
    const from = F.at == null ? ch.n - 1 : barOf(F.at);
    return from < 0 ? null : focusBars(from, F.exitAt == null ? null : barOf(F.exitAt));
  }
  /** Its left and right edge in pixels, or null when it is scrolled out of view. */
  _focusBox() {
    const span = this.focusSpan(), ch = this.chart;
    if (!span) return null;
    const x = ch.xOf(span.from), end = Math.max(x + 24, ch.xOf(span.to));
    const x0 = Math.max(ch.plotX0, x), x1 = Math.min(ch.plotX0 + ch.plotW, end);
    return x1 - x0 < 2 ? null : { x0, x1 };
  }
  /** New candles (another timeframe or pair) reset the view: go back to the focused trade. */
  recentre() { this._centred = null; this._centre(); }
  /** Takes the chart to the focused trade, once each time it is opened or shown again. After that the user is free to scroll. */
  async _centre() {
    const F = this.focus, ch = this.chart, feed = this.cell.feed;
    if (!F || F.hidden || F.view === this._centred) return;
    this._centred = F.view;
    const job = this._centring = (this._centring || 0) + 1;
    if (F.at != null) for (let k = 0; k < 25 && ch.raw.time[0] > F.at && !feed.noMore; k++) {
      if (!(await feed.loadMore()) && !feed.noMore) await new Promise(r => setTimeout(r, 1500));
      if (job !== this._centring || this.focus?.view !== F.view || this.focus.hidden) return;
    }
    const span = this.focusSpan();
    if (!span) return this.actions.hostError?.('This trade is older than the candles available on this timeframe. Choose a longer timeframe to see it.');
    const v = ch.view;
    v.spacing = Math.max(6, Math.min(v.spacing, 16));
    v.end = focusViewEnd(span, { visible: ch.plotW / v.spacing, latest: ch.n - 1 + ch.settings.rightOffset, labelBars: LABEL_ROOM / v.spacing });
    ch.mainPane.auto = true;                                  // its levels fit, also on a price scale dragged by hand
    ch._userView(); ch.invalidate();
    if (ch.visibleRange().from < 40) feed.loadMore();
  }
  /** Prices the automatic price scale has to keep on screen, while the trade itself is. */
  scaleLevels() {
    const F = this.focus;
    if (!F || F.hidden || !this._focusBox()) return [];
    const { positions, orders } = this.data;
    const x = F.past || positions.find(p => 'position:' + p.id === F.id) || orders.find(o => 'order:' + o.id === F.id);
    return x ? [x.avg, x.price, x.trigger, x.sl, x.tp].filter(v => v > 0) : [];
  }
  get hosted() { return this.mode !== 'replay' && !!this.data.hosted; }
  get tick() { return (this.hosted && this.data.meta?.tickSize) || this.cell.ins?.tick || 0.05; }
  get dec() { return this.hosted ? (tradeDecimal(this.tick).split('.')[1]?.length ?? 0) : this.chart.priceDec ?? decimalsFor(this.tick); }
  ltp() { const ch = this.chart, r = ch.raw; if (this.mode === 'replay') { const b = ch.bars; return b.close.length ? b.close[b.close.length - 1] : null; } return ch.live?.ltp ?? (r.close.length ? r.close[r.close.length - 1] : null); }
  k() { const m = this.data.meta, p = this.data.pos; return p ? (p.mult || 1) * (p.fx || 1) : m ? (m.mult || 1) * (m.fx || 1) : 1; }

  // ---------------------------------------------------------------- model -> lines
  _buildHosted() {
    const out = [], { positions, orders, meta, focus: F } = this.data, S = this.chart.settings;
    if (F?.hidden) return out;
    const usdRate = meta?.conversionRate ?? (meta?.contractSize && !this.cell.ins.symbol.endsWith('USD') ? null : 1);
    for (const p of positions) {
      if (F ? F.id !== 'position:' + p.id : S.tradePositions === false) continue;
      const side = p.qty > 0 ? 'BUY' : 'SELL', qty = Math.abs(p.qty), ref = { side, qty, entry: p.avg, rate: p.fx, p };
      const base = 'position:' + p.id;
      out.push({ ...ref, id: base, kind: 'pos', price: p.avg, name: side === 'BUY' ? 'Long' : 'Short',
        color: side === 'BUY' ? C.buy : C.sell, solid: true, canSL: !p.sl, canTP: !p.tp });
      for (const field of ['sl', 'tp']) if (p[field] > 0) {
        out.push({ ...ref, id: base + ':' + field, kind: field, field, price: p[field], drag: true,
          name: field.toUpperCase(), color: C[field] });
      }
      if (p.trailingDistance > 0) {
        const mark = this._mark(side, p);
        const estimate = mark > 0 ? snapTradePrice(mark + (side === 'BUY' ? -1 : 1) * p.trailingDistance, this.tick) : null;
        const price = p.trail ?? (estimate && p.sl ? (side === 'BUY' ? Math.max(estimate, p.sl) : Math.min(estimate, p.sl)) : estimate);
        if (price > 0) out.push({ ...ref, id: base + ':trail', kind: 'trail', field: 'trail', price,
          name: p.trail == null ? 'Trail est.' : 'Trail', drag: true, color: C.sl });
      }
    }
    for (const o of orders) {
      if (F ? F.id !== 'order:' + o.id : S.tradeOrders === false) continue;
      if (!(o.qty > 0)) continue;
      const live = this.chart.live;
      const market = (o.side === 'BUY' ? live?.bid : live?.ask) ?? this.ltp();
      const orderMark = (o.side === 'BUY' ? live?.ask : live?.bid) ?? this.ltp();
      const entry = o.price ?? o.trigger ?? orderMark;
      const reducing = o.reduceOnly && positions.find(p => (p.qty > 0) !== (o.side === 'BUY'));
      const rate = usdRate;
      const type = { limit: 'limit', stop: 'stop', 'stop-limit': 'stop-limit', market: 'market' }[o.kind];
      const side = o.side === 'BUY' ? 'Buy' : 'Sell';
      const fields = o.kind === 'stop-limit' ? ['trigger', 'price'] : [o.kind === 'stop' ? 'trigger' : 'price'];
      for (const [i, field] of fields.entries()) {
        const price = o.kind === 'market' ? orderMark : o[field];
        if (!(price > 0)) continue;
        const name = o.kind === 'stop-limit' ? (field === 'trigger' ? 'stop trigger' : 'stop-limit') : type;
        out.push({ id: 'order:' + o.id + ':' + field, kind: 'order', field, o, side: o.side, qty: o.qty, rate,
          entry: market ?? entry, reducing, price, name: side + ' ' + name, drag: o.editable && o.kind !== 'market', color: o.side === 'BUY' ? C.buy : C.sell,
          canSL: o.editable && i === 0 && !o.sl, canTP: o.editable && i === 0 && !o.tp });
      }
      for (const field of ['sl', 'tp']) if (o[field] > 0) {
        out.push({ id: 'order:' + o.id + ':' + field, kind: field, field, o, side: o.side,
          entry, qty: o.qty, rate, price: o[field], name: field.toUpperCase(), drag: o.editable, color: C[field] });
      }
    }
    if (F?.past) {
      const { side, name, qty, price: entry, sl, tp } = F.past, ref = { side, qty, entry, rate: usdRate, fixed: true };
      out.push({ ...ref, id: F.id, kind: 'past', price: entry, name, solid: true, color: side === 'BUY' ? C.buy : C.sell });
      for (const [field, price] of [['sl', sl], ['tp', tp]]) if (price > 0) {
        out.push({ ...ref, id: F.id + ':' + field, kind: field, field, price, name: field.toUpperCase(), color: C[field] });
      }
    }
    const preview = this.drag || this.pending?.drag;
    if (preview?.moved && preview.kind === 'move') {
      const line = out.find(L => L.id === preview.line.id);
      if (line) line.price = preview.price;
    }
    if (preview?.moved && preview.kind === 'handle') {
      out.push({ ...preview.line, id: 'new', kind: 'n' + preview.field, field: preview.field, price: preview.price,
        entry: preview.line.o ? preview.line.o.price ?? preview.line.o.trigger ?? preview.line.price : preview.line.entry,
        name: preview.field.toUpperCase(), color: C[preview.field], solid: false, canSL: false, canTP: false, drag: false });
    }
    return out;
  }
  _mark(side, position) {
    const live = this.chart.live;
    // A short closes at the ask, which is never closer to the bid than the account's typical spread.
    const spread = this.data.meta?.typicalSpread ?? 0;
    const quote = side === 'BUY' ? live?.bid : spread > 0 && live?.bid > 0 ? Math.max(live.ask ?? 0, live.bid + spread) : live?.ask;
    return quote > 0 ? quote : position?.mark ?? this.ltp();
  }
  _build() {
    if (this.hosted) return this._buildHosted();
    const S = this.chart.settings, out = [], { pos, orders } = this.data, d = this.drag;
    const live = o => d && d.line && d.line.id === o ? d.price : null;
    const kids = orders.filter(o => o.parent_id && pos && pos.qty);
    if (S.tradePositions !== false && pos && pos.qty) {
      out.push({ id: 'pos', kind: 'pos', price: pos.avg, color: pos.qty > 0 ? this.buyColor : C.sell, solid: true, qty: pos.qty,
        canTP: !kids.some(o => o.otype === 'LIMIT'), canSL: !kids.some(o => o.otype !== 'LIMIT') });
    }
    if (S.tradeOrders !== false) for (const o of orders) {
      const isKid = !!o.parent_id, p = live(o) ?? orderPrice(o);
      if (isKid && !(pos && pos.qty)) continue;
      out.push({ id: o, kind: isKid ? (o.otype === 'LIMIT' ? 'tp' : 'sl') : 'order', o, price: p, qty: o.qty, drag: !this.data.fixed,
        color: isKid ? (o.otype === 'LIMIT' ? C.tp : C.sl) : (o.side === 'BUY' ? this.buyColor : C.sell), canTP: !isKid && !o.tp, canSL: !isKid && !o.sl });
      if (!isKid) for (const f of ['tp', 'sl']) if (o[f]) {
        const ghost = { id: o.id + ':' + f, kind: 'p' + f, o, field: f, qty: o.qty, drag: true, color: f === 'tp' ? C.tp : C.sl };
        ghost.price = d && d.line && d.line.id === ghost.id ? d.price : o[f];
        out.push(ghost);
      }
    }
    const P = this.draft;
    if (P) {
      const line = (field, price, color) => price > 0 && out.push({ id: 'draft:' + field, kind: 'draft', field, price, color, qty: P.qty, drag: true });
      line('entry', P.entry, P.side === 'BUY' ? C.buy : C.sell); line('sl', P.sl, C.sl); line('tp', P.tp, C.tp);
    }
    if (d && d.kind === 'handle') out.push({ id: 'new', kind: 'n' + d.field, from: d.line, field: d.field, price: d.price, qty: d.line.qty, color: d.field === 'tp' ? C.tp : C.sl });
    for (const L of out) if (L.id === (d?.line?.id) && d.kind === 'move') L.price = d.price;
    return out;
  }
  _entryFor(L) {            // entry price/side a TP/SL is measured against
    const { pos } = this.data;
    if (L.kind === 'tp' || L.kind === 'sl') return pos ? { side: pos.qty > 0 ? 'BUY' : 'SELL', entry: pos.avg } : null;
    if (L.kind === 'ptp' || L.kind === 'psl') return { side: L.o.side, entry: orderPrice(L.o) || this.ltp() };
    if (L.kind === 'ntp' || L.kind === 'nsl') { const f = L.from; return f.kind === 'pos' ? { side: pos.qty > 0 ? 'BUY' : 'SELL', entry: pos.avg } : { side: f.o.side, entry: orderPrice(f.o) || this.ltp() }; }
    return null;
  }
  _size(qty) { const contract = this.data.meta?.contractSize; return contract ? `${fmtQty(Math.abs(qty) / contract)} lots` : tradeDecimal(Math.abs(qty)); }
  _text(L) {
    const fmtMoney = this.data.fmtMoney || fmtMoneyINR;
    if (L.kind === 'past') return { t: `${L.name} ${this._size(L.qty)} @ ${fmtPrice(L.price, this.dec)} · ${this.data.focus.past.status}` };
    if (this.hosted) {
      const dragging = (this.drag || this.pending?.drag);
      // An unfilled order is a hypothetical entry, so its P&L is marked back to the market.
      const opening = L.kind === 'order' && !L.reducing;
      const entry = opening ? L.price : L.reducing?.avg ?? L.entry;
      // The entry line shows what the position makes now; the other lines, what they would make when reached.
      const price = opening ? L.entry : L.kind === 'pos' ? this._mark(L.side, L.p) : L.price;
      const side = L.reducing ? (L.reducing.qty > 0 ? 'BUY' : 'SELL') : L.side;
      const { distance, money } = tradePreview({ side, entry, price, quantity: L.qty, rate: L.reducing?.fx ?? L.rate,
        pip: this.data.meta?.pipSize ?? pipSize(this.cell.ins) });
      const active = L.id === 'new' || (dragging?.moved && dragging.line.id === L.id);
      if (this.data.focus && !active) {
        // An order that has not filled has made nothing yet, so its entry shows no money.
        const entryLine = L.kind === 'pos' || L.kind === 'order';
        return { t: `${L.name} ${entryLine ? this._size(L.qty) + ' @ ' : ''}${fmtPrice(L.price, this.dec)}${opening ? '' : ' · ' + fmtMoney(money)}`, col: opening ? null : money > 0 ? C.up : money < 0 ? C.down : null };
      }
      const suffix = active ? ` · ${fmtPrice(L.price, this.dec)} · ${distance}` : '';
      return { t: `${L.name} ${fmtMoney(money)}${suffix}`, col: money > 0 ? C.up : money < 0 ? C.down : null };
    }
    if (L.kind === 'draft') {
      const P = this.draft;
      if (L.field === 'entry') return { t: `${P.side === 'BUY' ? 'Buy' : 'Sell'} ${P.type === 'MARKET' ? 'market' : P.type.toLowerCase()} ${fmtPrice(L.price, this.dec)}` };
      const v = projected(P.side, P.entry, L.price, Math.abs(P.qty), this.k());
      return { t: `${L.field.toUpperCase()} ${fmtMoney(v)} · ${fmtPrice(L.price, this.dec)}`, col: v > 0 ? C.up : v < 0 ? C.down : null };
    }
    if (L.kind === 'pos') {
      const v = pnl(this.data.pos, this.ltp()), cost = Math.abs(L.qty) * L.price * this.k();
      return { t: `${fmtMoney(v)}${cost ? ` (${v >= 0 ? '+' : ''}${(v / cost * 100).toFixed(2)}%)` : ''}`, col: v > 0 ? C.up : v < 0 ? C.down : null };
    }
    if (L.kind === 'order') return { t: typeLabel(L.o) + (this.drag?.line === L || this.drag?.line?.id === L.id ? ' ' + fmtPrice(L.price, this.dec) : '') };
    const e = this._entryFor(L); if (!e) return { t: '' };
    const v = projected(e.side, e.entry, L.price, Math.abs(L.qty), this.k()), pct = e.entry ? (L.price - e.entry) / e.entry * 100 * (e.side === 'BUY' ? 1 : -1) : 0;
    const name = L.kind.endsWith('tp') ? 'TP' : 'SL';
    return { t: `${name} ${fmtMoney(v)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, col: v > 0 ? C.up : v < 0 ? C.down : null };
  }

  // ---------------------------------------------------------------- render
  render(c, p) {
    this.hits = []; this.lines = []; this._marks = [];
    if (!this.on) return;
    const ch = this.chart, x0 = ch.plotX0, w = ch.plotW;
    c.save(); c.font = '11px ' + FONT; c.textBaseline = 'middle';
    if (ch.settings.tradeExecutions !== false && !ch.disp?.synthetic) this._renderFills(c, p);
    if (this.draft) this._renderZones(c, p);
    const lines = this.lines = this._build(), placed = [];
    if (this.focus) { this._renderFocus(c, p, lines); c.restore(); return; }
    const onScreen = y => y >= p.top - 2 && y <= p.top + p.height + 2;
    const labels = this.hosted
      ? stackLabels(lines.map(L => [L, Math.round(ch.yOf(p, L.price)) + 0.5]).filter(([, y]) => onScreen(y)), H + 2, p.top + H / 2, p.top + p.height - H / 2) : null;
    for (const L of lines) {
      const y = Math.round(ch.yOf(p, L.price)) + 0.5; L.y = y;
      if (!onScreen(y)) continue;
      c.strokeStyle = L.color; c.lineWidth = 1; c.setLineDash(L.solid ? [] : [5, 4]); c.globalAlpha = L.kind.startsWith('n') ? 0.8 : 1;
      c.beginPath(); c.moveTo(x0, y); c.lineTo(x0 + w, y); c.stroke(); c.setLineDash([]);
      if (this.hosted) {
        const right = x0 + w - 6, labelY = labels.get(L);
        if (labelY == null) continue;
        if (Math.abs(labelY - y) > 1) { c.beginPath(); c.moveTo(right, y); c.lineTo(right, labelY); c.stroke(); }
        this._label(c, L, right, labelY);
        continue;
      }
      let right = x0 + w - 30;                                  // labels sit left of the price scale; overlapping ones step left
      for (let moved = true; moved;) { moved = false; for (const q of placed) if (Math.abs(q.y - y) < H && right > q.left - 4 && right - 40 < q.right) { right = q.left - 4; moved = true; } }
      placed.push({ y, right, left: this._label(c, L, right, y) });
      c.globalAlpha = 1;
    }
    c.restore();
  }
  /** Risk and reward of the planned order, shaded to the right of the last candle. */
  _renderZones(c, p) {
    const ch = this.chart, P = this.draft, edge = ch.plotX0 + ch.plotW;
    const x = Math.min(edge - 60, Math.max(ch.plotX0, ch.xOf(ch.n - 1))), w = Math.min(160, edge - x);
    const y = ch.yOf(p, P.entry);
    for (const [level, fill] of [[P.sl, 'rgba(242, 54, 69, .14)'], [P.tp, 'rgba(8, 153, 129, .16)']]) {
      if (!(level > 0)) continue;
      const y2 = ch.yOf(p, level);
      c.fillStyle = fill; c.fillRect(x, Math.min(y, y2), w, Math.abs(y2 - y));
    }
  }
  /** The trade opened with "View on chart": zones, lines and labels in a compact window at its own candles. */
  _renderFocus(c, p, lines) {
    const ch = this.chart, box = this._focusBox();
    if (!box) { this.lines = []; return; }
    this._renderFocusZones(c, p, lines, box);
    const shown = [];
    for (const L of lines) {
      const y = L.y = Math.round(ch.yOf(p, L.price)) + 0.5;
      L.x0 = box.x0; L.x1 = box.x1;
      if (y < p.top - 2 || y > p.top + p.height + 2) continue;
      shown.push(L);
      c.strokeStyle = L.color; c.lineWidth = L.solid ? 1.5 : 1; c.setLineDash(L.solid ? [] : [5, 4]);
      c.beginPath(); c.moveTo(box.x0, y); c.lineTo(box.x1, y); c.stroke(); c.setLineDash([]);
    }
    const area = { left: ch.plotX0 + 4, right: ch.plotX0 + ch.plotW - 6, top: p.top + 2, bottom: p.top + p.height - 2 };
    const entry = lines.find(L => L.kind === 'pos' || L.kind === 'order' || L.kind === 'past');
    const covers = this._coverRects();
    const labels = shown.map(L => ({ L, y: L.y, out: entry && L.price < entry.price ? 1 : -1,
      w: this._segments(c, L, area.right - area.left).reduce((a, s) => a + s.w, 0) }));
    const at = placeFocusLabels(labels, box, area, H, r => this._covered(p, r, covers));
    for (const [i, { L, y, w }] of labels.entries()) {
      const { x, y: ly } = at[i];
      // A short leader ties a label that had to move to its line.
      const from = Math.max(box.x0, Math.min(x + w / 2, box.x1)), to = Math.max(x, Math.min(from, x + w));
      if (Math.abs(to - from) > 1 || Math.abs(ly - y) > H / 2) { c.strokeStyle = L.color; c.lineWidth = 1; c.beginPath(); c.moveTo(from, y); c.lineTo(to, ly); c.stroke(); }
      this._label(c, L, x + w, ly, area.right - area.left);
    }
  }
  /** The page's controls float over the chart (trade pill, assistant button): where they are on this chart. */
  _coverRects() {
    const covers = this.data.focus?.covers, at = covers?.length && this.chart.cv?.getBoundingClientRect();
    return at ? covers.map(c => ({ x: c.x - at.left, y: c.y - at.top, w: c.w, h: c.h })) : [];
  }
  /** How many candles and execution marks a rectangle would hide; behind a control it could not be read at all. */
  _covered(p, r, covers = []) {
    const ch = this.chart, d = ch.disp, half = ch.view.spacing / 2;
    const a = Math.max(0, Math.ceil(ch.indexAtX(r.x - half))), b = Math.min(ch.n - 1, Math.floor(ch.indexAtX(r.x + r.w + half)));
    let n = 200 * covers.filter(c => r.x < c.x + c.w && c.x < r.x + r.w && r.y < c.y + c.h && c.y < r.y + r.h).length;
    for (let i = a; i <= b; i++) if (ch.yOf(p, d.high[i]) < r.y + r.h && ch.yOf(p, d.low[i]) > r.y) n++;
    for (const f of this._marks || []) if (f.x + 30 > r.x && f.x - 30 < r.x + r.w && f.top < r.y + r.h && f.bottom > r.y) n += 2;
    return n;
  }
  /** Risk (red) and reward (green) of that trade. */
  _renderFocusZones(c, p, lines, box) {
    const ch = this.chart, entry = lines.findLast(L => L.kind === 'pos' || L.kind === 'order' || L.kind === 'past');
    if (!entry) return;
    const y = ch.yOf(p, entry.price);
    for (const L of lines) {
      const target = L.kind === 'tp' || L.kind === 'ntp';
      if (!target && L.kind !== 'sl' && L.kind !== 'nsl') continue;
      // A stop already past the entry locks in profit: there is no risk left to shade.
      if ((L.price > entry.price) !== (target === (L.side === 'BUY'))) continue;
      const y2 = ch.yOf(p, L.price);
      c.fillStyle = target ? 'rgba(8, 153, 129, .10)' : 'rgba(242, 54, 69, .10)';
      c.fillRect(box.x0, Math.min(y, y2), box.x1 - box.x0, Math.abs(y2 - y));
    }
  }
  /** A label's parts with their widths, within `room` pixels. */
  _segments(c, L, room) {
    c.font = '11px ' + FONT;                                  // the execution marks leave a smaller one behind
    const segs = [], tx = this._text(L), ro = !!this.data.readonly || !!L.fixed;   // readonly: a session review, nothing to edit
    const fixed = ro || !!this.data.fixed || (this.hosted && !!this.pending);   // fixed: lines close and cancel, but orders cannot be changed
    if (L.canSL && !this.drag && !fixed) segs.push({ t: 'SL', act: 'sl', bg: null, fg: C.sl, border: C.sl });
    if (L.canTP && !this.drag && !fixed) segs.push({ t: 'TP', act: 'tp', bg: null, fg: C.tp, border: C.tp });
    const th = this.chart.theme;
    if (tx.t) segs.push({ t: tx.t, act: L.kind === 'pos' ? 'info' : 'body', bg: th.bg, fg: tx.col || th.textStrong, border: L.color });
    // A trade opened with "View on chart" has its size in the entry line's text.
    if (!this.focus) segs.push({ t: this.hosted ? this._size(L.qty) : fmtQty(L.qty), act: 'body', bg: L.color, fg: '#fff', border: L.color });
    if (L.kind === 'draft' && L.field === 'entry') segs.unshift({ t: 'Place order', act: 'place', bg: '#2962ff', fg: '#fff', border: '#2962ff' });
    if (!L.kind.startsWith('n') && !ro) segs.push({ t: '×', act: 'x', bg: th.bg, fg: L.color, border: L.color });
    for (const s of segs) s.w = Math.ceil(c.measureText(s.t).width) + (s.t === '×' ? 12 : 12);
    if (this.hosted) {
      const label = segs.find(s => s.act === 'info' || (s.act === 'body' && s.t === tx.t));
      if (label) {
        const controls = segs.filter(s => s !== label).reduce((width, s) => width + s.w, 0);
        label.w = Math.max(12, Math.min(label.w, room - controls));
      }
    }
    return segs;
  }
  _label(c, L, right, y, room = right - this.chart.plotX0) {
    const segs = this._segments(c, L, room);
    let x = right - segs.reduce((a, s) => a + s.w, 0); const left = x;
    const top = Math.round(y - H / 2) + 0.5;
    for (const s of segs) {
      rr(c, x, top, s.w, H, 2);
      c.fillStyle = s.bg || (this.chart.theme.bg); c.fill(); c.strokeStyle = s.border; c.lineWidth = 1; c.stroke();
      c.fillStyle = s.fg; c.textAlign = 'center'; c.font = (s.act === 'x' ? '14px ' : s.act === 'tp' || s.act === 'sl' ? '600 10px ' : '11px ') + FONT;
      if (this.hosted) c.fillText(s.t, x + s.w / 2, y + 0.5, Math.max(1, s.w - 9));
      else c.fillText(s.t, x + s.w / 2, y + 0.5);
      this.hits.push({ x, y: top, w: s.w, h: H, act: s.act, L });
      x += s.w;
    }
    c.font = '11px ' + FONT;
    return left;
  }
  _renderFills(c, p) {
    const ch = this.chart, { from, to } = ch.visibleRange(), n = ch.n;
    for (const f of this.data.fills || []) {
      const i = Math.min(n - 1, Math.floor(ch.timeToIndex(f.ts) + 1e-6));
      if (i < from - 1 || i > to + 1 || i < 0) continue;
      const x = Math.round(ch.xOf(i)), y = ch.yOf(p, f.price), buy = f.side === 'BUY', col = buy ? this.buyColor : C.sell, s = buy ? 1 : -1;
      this._marks.push({ x, top: Math.min(y, y + s * 28), bottom: Math.max(y, y + s * 28) });
      c.fillStyle = col; c.beginPath();
      c.moveTo(x, y + s * 1); c.lineTo(x - 5, y + s * 8); c.lineTo(x - 1.5, y + s * 8); c.lineTo(x - 1.5, y + s * 14); c.lineTo(x + 1.5, y + s * 14); c.lineTo(x + 1.5, y + s * 8); c.lineTo(x + 5, y + s * 8); c.closePath(); c.fill();
      c.textAlign = 'center'; c.font = '10px ' + FONT; c.fillText(`${buy ? 'Buy' : 'Sell'} ${this.hosted && this.data.meta?.contractSize ? `${fmtQty(f.qty / this.data.meta.contractSize)} lots` : fmtQty(f.qty)}`, x, y + s * 22);
    }
  }
  renderAxisLabels(c, p, x) {
    if (!this.on) return;
    const ch = this.chart;
    c.save(); c.font = '12px ' + FONT; c.textBaseline = 'middle'; c.textAlign = 'left';
    for (const L of this.lines) {
      const y = ch.yOf(p, L.price); if (y < p.top || y > p.top + p.height) continue;
      c.fillStyle = L.color; rr(c, x + 1, y - 8.5, 68, 17, 2); c.fill();
      c.fillStyle = '#fff';
      if (this.hosted) c.fillText(fmtPrice(L.price, this.dec), x + 6, y, 60);
      else c.fillText(ch.fmtAxis(p, L.price), x + 6, y);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- pointer
  _hitAt(h) {
    for (let k = this.hits.length - 1; k >= 0; k--) { const b = this.hits[k]; if (h.x >= b.x && h.x <= b.x + b.w && h.y >= b.y && h.y <= b.y + b.h) return b; }
    for (const L of this.lines) if (L.drag && L.y != null && Math.abs(h.y - L.y) <= 3 && !(h.x < L.x0 || h.x > L.x1)) return { act: 'line', L };
    return null;
  }
  cursor(h) {
    if (!this.on) return null;
    if (this.drag) return 'ns-resize';
    const b = this._hitAt(h); if (!b) return null;
    return b.act === 'x' || b.act === 'info' || b.act === 'place' ? 'pointer' : (b.act === 'tp' || b.act === 'sl' || b.L.drag) ? 'ns-resize' : 'default';
  }
  cancelHostedDrag() {
    if (!this.hosted || !this.drag) return false;
    this.drag = null;
    this.chart.invalidate();
    return true;
  }
  pointerDown(h) {
    if (this.hosted && this.pending) return false;
    if (!this.on || h.pane?.id !== 'main') return false;
    const b = this._hitAt(h); if (!b) return false;
    const L = b.L;
    if (b.act === 'tp' || b.act === 'sl') this.drag = { kind: 'handle', field: b.act, line: L, price: L.price, y0: h.y, moved: false, b };
    else if (L.drag && (b.act === 'body' || b.act === 'line')) this.drag = { kind: 'move', line: L, price: L.price, y0: h.y, moved: false, b };
    else this.drag = { kind: 'click', line: L, b, y0: h.y, moved: false };
    return true;
  }
  pointerMove(h) {
    const d = this.drag; if (!d) return;
    if (this.hosted && h.pane?.id !== 'main') h = { ...h, pane: this.chart.panes[0], price: this.chart.priceAt(this.chart.panes[0], h.y) };
    if (Math.abs(h.y - d.y0) > 2) d.moved = true;
    if ((d.kind === 'move' || d.kind === 'handle') && d.moved && h.pane?.id === 'main' && h.price != null) {
      d.price = this.hosted ? snapTradePrice(h.price, this.tick) ?? d.price : roundTick(h.price, this.tick);
      if (d.line.kind === 'draft') this.draftActions.move(d.line.field, d.price);   // the panel's figures follow the drag
      this.chart.invalidate();
    }
  }
  async _saveHosted(d, run) {
    const reportError = this.actions.hostError;
    const pending = this.pending = { drag: d, saved: false };
    this.chart.invalidate();
    try {
      await run();
      pending.saved = true;
      setTimeout(() => {
        if (this.pending === pending) { this.pending = null; this.chart.invalidate(); }
      }, 3000);
    } catch (error) {
      if (this.pending === pending) this.pending = null;
      reportError(error.message);
      this.chart.invalidate();
    }
  }
  _releaseHosted(d) {
    const L = d.line, A = this.actions;
    if (!d.moved) {
      if (d.b.act === 'x') {
        if (L.kind === 'pos') A.closePosition(this.cell, L.p.id);
        else if (L.kind === 'order') A.cancelOrder(this.cell, L.o);
        else this._saveHosted(d, () => this._editHosted(L, L.field, null));
      } else if (d.b.act === 'info' || (d.b.act === 'body' && L.kind === 'pos')) A.openAccount?.(L);
      return;
    }
    if (d.kind !== 'move' && d.kind !== 'handle') return;
    const field = d.kind === 'handle' ? d.field : L.field;
    if (d.kind === 'move' && d.price === L.price) return;
    const mark = this._mark(L.side, L.p);
    const orderEntry = L.o?.price ?? L.o?.trigger ?? L.price;
    let price = d.price;
    let issue = price > 0 ? null : 'Enter a price above zero.';
    if (field === 'sl' || field === 'tp') {
      issue = protectionIssue(field, L.side, price, L.p ? mark : orderEntry, L.p ? 'current price' : 'order price');
    } else if (field === 'trigger' && !L.o.triggered) {
      issue = stopOrderIssue(L.side, price, this.ltp());
    } else if (field === 'trail' && !issue) {
      issue = protectionIssue('sl', L.side, price, mark);
      const direction = L.side === 'BUY' ? 1 : -1;
      price = snapTradePrice(direction * ((this.ltp() ?? mark) - price), this.tick);
    }
    if (issue) return A.hostError(issue);
    if (!(price > 0)) return A.hostError('Enter a distance above zero.');
    this._saveHosted(d, () => this._editHosted(L, field, tradeDecimal(price)));
  }
  _editHosted(L, field, value) {
    const name = { sl: 'stopLoss', tp: 'takeProfit', trail: 'trailingDistance', trigger: 'stopPrice', price: 'price' }[field];
    return L.p ? this.actions.editProtection(L.p.id, { [name]: value }) : this.actions.editHostOrder(L.o.id, { [name]: value });
  }
  pointerUp(h) {
    if (this.hosted && this.drag?.kind !== 'click' && h?.pane?.id === 'main') this.pointerMove(h);
    const d = this.drag; this.drag = null; if (!d) return;
    if (this.hosted) { this._releaseHosted(d); this.chart.invalidate(); return; }
    const L = d.line, A = this.actions;
    if (L.kind === 'draft') {
      if (!d.moved && d.b.act === 'x') this.draftActions.clear(L.field);
      else if (!d.moved && d.b.act === 'place') this.draftActions.place();
      this.chart.invalidate(); return;
    }
    if (!d.moved) {
      if (d.b.act === 'x') {
        if (L.kind === 'pos') A.closePosition(this.cell);
        else if (L.kind === 'ptp' || L.kind === 'psl') A.modifyOrder(this.cell, L.o, { [L.field]: null });
        else A.cancelOrder(this.cell, L.o);
      } else if (d.b.act === 'info' || d.b.act === 'body') A.openAccount?.(L);
      this.chart.invalidate(); return;
    }
    if (d.kind === 'move') {
      if (L.kind === 'ptp' || L.kind === 'psl') A.modifyOrder(this.cell, L.o, { [L.field]: d.price });
      else A.modifyOrder(this.cell, L.o, { [L.o.otype === 'LIMIT' ? 'price' : 'trigger']: d.price });
    } else if (d.kind === 'handle') {
      if (L.kind === 'pos') A.setBrackets(this.cell, { [d.field]: d.price });
      else A.modifyOrder(this.cell, L.o, { [d.field]: d.price });
    }
    // keep the dragged price on screen until the server answers (refresh replaces it)
    if (d.kind === 'move' && L.o) { if (L.kind === 'ptp' || L.kind === 'psl') L.o[L.field] = d.price; else L.o[L.o.otype === 'LIMIT' ? 'price' : 'trigger'] = d.price; }
    this.chart.invalidate();
  }
}
