// The order panel of a backtesting session, docked beside the chart: side, risk %, order type, units, entry, stop
// loss, take profit, auto breakeven. The same plan is drawn on the chart (trading-overlay.js "draft" lines), where
// entry, SL and TP can be dragged. Only the panel's own button places the order.
import { esc, fmtPrice } from '../core/util.js';
import { fmtQty, roundTick, qtyStep } from './paper-math.js';
import { planOrder, protectionIssue } from './trade-line-math.js';
import { RISK_PRESETS, defaultStopDistance, levelFor, mirror, typeForEntry, planNumbers } from './ticket-math.js';

const TYPES = [['MARKET', 'Market'], ['LIMIT', 'Limit'], ['STOP', 'Stop']];

export class ReplayTicket {
  constructor(replay) {
    this.r = replay;
    const risk = Number(replay.session.risk?.defaultRiskPct);
    this.s = { side: 'BUY', type: 'MARKET', entry: null, slOn: false, tpOn: false, sl: null, tp: null, riskPct: risk > 0 ? risk : null, basis: 'initial', units: null };
    this.visible = false;
    this.el = document.createElement('aside'); this.el.id = 'bt-ticket';
    document.getElementById('app').append(this.el);
    this.build(); this.show(this.visible);
  }

  destroy() { this._draft(null); this.el.remove(); document.body.classList.remove('bt-ticket-on'); }

  show(on) {
    this.visible = on;
    document.body.classList.toggle('bt-ticket-on', on);
    this.el.hidden = !on;
    this.refresh();
    this.r.app.renderStrip();
    for (const c of this.r.app.cells) c.chart.resize();
  }

  // ---------------------------------------------------------------- the plan
  get tick() { return this.r.ins.tick || 0.05; }
  get entry() { const s = this.s; return s.type === 'MARKET' || s.entry == null ? this.r.price : s.entry; }
  balance() { return this.s.basis === 'initial' ? this.r.account.capital : this.r.account.balance; }
  /** Units from the risk % when there is a stop to measure it against, else what was typed. */
  qty() {
    const s = this.s, entry = this.entry;
    if (s.riskPct && s.slOn && s.sl > 0 && entry > 0) {
      const q = this.r.book.sizeForRisk(this.balance(), s.riskPct, entry, s.sl);
      if (q > 0) return q;
    }
    return s.units ?? this.r.qty;
  }
  plan() {
    const s = this.s;
    return { side: s.side, type: s.type, entry: this.entry, sl: s.slOn ? s.sl : null, tp: s.tpOn ? s.tp : null, qty: this.qty() };
  }
  _order() {
    const p = this.plan();
    return { side: p.side, qty: p.qty, otype: p.type === 'STOP' ? 'SL-M' : p.type, price: p.type === 'LIMIT' ? p.entry : null, trigger: p.type === 'STOP' ? p.entry : null, sl: p.sl, tp: p.tp };
  }
  /** Why the order would be refused, in the book's own words; null when it can be placed. */
  problem() {
    if (this.r.price == null) return 'Waiting for the replay price';
    const o = this._order();
    return this.r.book._validate({ ...o, parent_id: null }, this.r.price);
  }

  set(changes) { Object.assign(this.s, changes); this.refresh(); }
  _level(kind) {
    const entry = this.entry, other = kind === 'tp' && this.s.slOn && this.s.sl ? Math.abs(entry - this.s.sl) * 2 : null;
    // Selecting an existing drawing doesn't fire "placed". Borrow only its stop
    // when enabling risk sizing, keeping the ticket's entry, type and target.
    if (kind === 'sl') {
      const drawing = this.r.cell.drawings.selected();
      const plan = drawing && planOrder(drawing, this.tick, this.r.price);
      if (plan && plan.side.toUpperCase() === this.s.side && !protectionIssue('sl', this.s.side, +plan.stopLoss, entry)) {
        return +plan.stopLoss;
      }
    }
    const dist = other ?? defaultStopDistance(this.r.cell.chart.bars, this.tick) * (kind === 'tp' ? 2 : 1);
    return levelFor(this.s.side, kind, entry, dist, this.tick);
  }
  toggle(kind, on) {
    if (this.r.price == null) return;
    this.set({ [kind + 'On']: on, [kind]: on ? this._level(kind) : null });
  }
  setSide(side) {
    if (side === this.s.side) return;
    const e = this.entry;
    this.set({ side, sl: mirror(this.s.sl, e, this.tick), tp: mirror(this.s.tp, e, this.tick),
      entry: this.s.type === 'MARKET' || this.s.entry == null ? null : mirror(this.s.entry, this.r.price, this.tick) });
  }
  setType(type) {
    if (type === this.s.type || this.r.price == null) return;
    let entry = null;
    if (type !== 'MARKET') {                       // start a little on the side of the price that this type waits on
      const dist = defaultStopDistance(this.r.cell.chart.bars, this.tick) / 2;
      const up = (this.s.side === 'BUY') === (type === 'STOP');
      entry = roundTick(this.r.price + (up ? dist : -dist), this.tick);
    }
    const was = this.entry, next = entry ?? this.r.price, move = v => (v == null ? null : roundTick(v + next - was, this.tick));
    this.set({ type, entry, sl: move(this.s.sl), tp: move(this.s.tp) });
  }
  setRisk(pct) {
    this.s.riskPct = pct; this.s.units = null;
    if (!this.s.slOn) this.toggle('sl', true); else this.refresh();   // risk % needs a stop to size against
  }

  // ---------------------------------------------------------------- chart lines
  move(field, price) {
    if (field === 'entry') {
      const s = this.s, from = this.entry;
      const type = s.type === 'MARKET' ? typeForEntry(s.side, price, this.r.price) : s.type;
      this.set({ type, entry: price, sl: s.sl == null ? null : roundTick(s.sl + price - from, this.tick), tp: s.tp == null ? null : roundTick(s.tp + price - from, this.tick) });
    } else this.set({ [field]: price });
  }
  clear(field) {
    if (field === 'entry') this.set({ type: 'MARKET', entry: null, slOn: false, tpOn: false, sl: null, tp: null });
    else this.set({ [field + 'On']: false, [field]: null });
  }
  _draft(plan) {
    const t = this.r.cell.trading;
    if (this._drawnOn && this._drawnOn !== t) { this._drawnOn.setDraft(null); this._drawnOn = null; }
    if (!t) return;
    t.setDraft(plan, this); this._drawnOn = plan ? t : null;
  }

  place() {
    if (!this.r.canTrade()) return;
    const bad = this.problem();
    if (bad) { this.refresh(); return; }
    const o = this._order(), x = this.r.order(o);
    if (x && x.status !== 'REJECTED') { this.r.qty = o.qty; this.clear('entry'); }
  }

  /** Auto breakeven: every book of the session moves its initial stop to entry once price has gone 1R (or the session's R). */
  setBreakeven(on) {
    const be = on ? { atR: Number(this.r.session.risk?.autoBreakevenR) || 1 } : null;
    this.r.account.autoBreakeven = be;
    for (const b of this.r.account.books.values()) b.autoBE = be;
    this.r._scheduleSave(); this.refresh();
  }

  /** Fill in the panel from a Buy / Sell button or a price picked on the chart ("+" menu), for review. */
  fill({ side, price }) {
    if (side) this.setSide(side);
    if (price != null && this.r.price != null) { this.setType(typeForEntry(this.s.side, price, this.r.price)); this.move('entry', roundTick(price, this.tick)); }
    else if (side) this.setType('MARKET');
    this._suggestExits();
    this._open();
  }
  /** Stop loss and take profit on the filled order; none when it closes the open position. */
  _suggestExits() {
    const open = this.r.book.pos?.qty || 0;
    if (open && (open > 0) !== (this.s.side === 'BUY')) return this.set({ slOn: false, tpOn: false, sl: null, tp: null });
    if (!this.s.slOn) this.toggle('sl', true);
    if (!this.s.tpOn) this.toggle('tp', true);
  }
  _open() {
    if (this.visible) return;
    if (this.r.app.rightOpen) this.r.app.openRight(null);                 // one side panel at a time
    this.show(true);
  }

  /** Fill in the panel from a Long / Short position drawn on the chart (planOrder). `follow`: only while it is open. */
  fillPlan(o, follow) {
    if (this.r.price == null || (follow && !this.visible)) return;
    if (!this.s.riskPct && this.s.units == null) this.s.riskPct = 1;   // the stop makes sizing by risk possible; a typed size stays
    this.set({ side: o.side.toUpperCase(), type: o.type.toUpperCase(), entry: +o.price, slOn: true, sl: +o.stopLoss, tpOn: true, tp: +o.takeProfit });
    this._open();
  }

  // ---------------------------------------------------------------- DOM
  build() {
    const num = (name, step) => `<input class="input" type="number" name="${name}" step="${step}" min="0">`;
    const exit = (kind, label) => `<div class="tk-card">
        <label class="tk-switch"><input type="checkbox" class="sw" name="${kind}On"><span>${label}</span></label>
        <div class="tk-sub" data-v="${kind}Box"><small>${label} price</small>${num(kind, this.tick)}</div></div>`;
    this.el.innerHTML = `
      <div class="tk-head"><b data-v="sym"></b><span data-v="px" class="muted"></span><button class="icon-btn" data-a="close" title="Hide the order panel">×</button></div>
      <div class="tk-body">
        <div class="tk-seg tk-sides"><button data-side="SELL">Sell</button><button data-side="BUY">Buy</button></div>
        <div class="tk-basis"><label><input type="radio" name="basis" value="initial">Initial balance</label><label><input type="radio" name="basis" value="current">Current balance</label></div>
        <div><small>Set risk percentage</small><div class="tk-chips">${RISK_PRESETS.map(p => `<button data-risk="${p}">${p}%</button>`).join('')}</div></div>
        <div class="tk-est"><div><small>Est. loss</small><b class="down" data-v="loss"></b></div><div><small>Est. profit</small><b class="up" data-v="profit"></b></div><div><small>R:R ratio</small><b data-v="rr"></b></div></div>
        <div><small>Type</small><div class="tk-seg">${TYPES.map(([v, l]) => `<button data-type="${v}">${l}</button>`).join('')}</div></div>
        <div class="tk-two"><label><small>Units</small>${num('units', qtyStep(this.r.ins))}</label><label><small>Entry price</small>${num('entry', this.tick)}</label></div>
        <div><small>Exits</small>${exit('sl', 'Stop loss')}${exit('tp', 'Take profit')}
          <div class="tk-card"><label class="tk-switch"><input type="checkbox" class="sw" name="be"><span data-v="beLabel">Auto breakeven</span></label></div></div>
      </div>
      <div class="tk-foot"><p class="tk-err" data-v="err"></p><button class="tk-place" data-a="place">Place order</button></div>`;
    this.el.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.side) return this.setSide(b.dataset.side);
      if (b.dataset.type) return this.setType(b.dataset.type);
      if (b.dataset.risk) return this.setRisk(+b.dataset.risk);
      if (b.dataset.a === 'close') return this.show(false);
      if (b.dataset.a === 'place' && !(e.detail > 1)) { b.blur(); return this.place(); }   // not twice from a double click, nor again from Space
    };
    this.el.onkeydown = e => {
      // A held Enter must not press Place again and again.
      if (e.key === 'Enter' && e.repeat) return e.preventDefault();
      // Enter / Escape finish a field and give the arrows back to the chart. Neither places the order.
      if ((e.key === 'Enter' || e.key === 'Escape') && e.target.matches('input[type="number"]')) {
        e.preventDefault(); e.target.blur(); this.refresh();
      }
    };
    this.el.onchange = e => {
      const { name, value, checked } = e.target;
      if (name === 'basis') return this.set({ basis: value });
      if (name === 'slOn' || name === 'tpOn') return this.toggle(name.slice(0, 2), checked);
      if (name === 'be') return this.setBreakeven(checked);
    };
    this.el.oninput = e => {
      const { name, value } = e.target, v = +value;
      if (!(v > 0)) return;
      if (name === 'units') this.set({ units: v, riskPct: null });
      else if (name === 'sl' || name === 'tp') this.set({ [name]: v });
      else if (name === 'entry') this.set({ entry: v });
    };
  }

  /** New replay price or new plan: update what is shown, leaving the field being typed in alone. */
  refresh() {
    const r = this.r, s = this.s, el = this.el;
    if (!el.firstElementChild) return;
    const active = this.visible && r.started && r.price != null && (s.type !== 'MARKET' || s.slOn || s.tpOn);
    const p = r.price == null ? null : this.plan();
    this._draft(active ? p : null);
    if (!this.visible) return;
    const q = sel => el.querySelector(sel), put = (name, text) => { q(`[data-v="${name}"]`).textContent = text; };
    const input = (name, v) => { const i = q(`[name="${name}"]`); if (i !== document.activeElement) i.value = v ?? ''; };
    const dec = r.dec, px = v => (v == null ? '' : v.toFixed(dec));
    put('sym', r.ins.display); put('px', r.price == null ? '' : fmtPrice(r.price, dec));
    for (const b of el.querySelectorAll('[data-side]')) b.classList.toggle('on', b.dataset.side === s.side);
    for (const b of el.querySelectorAll('[data-type]')) b.classList.toggle('on', b.dataset.type === s.type);
    for (const b of el.querySelectorAll('[data-risk]')) b.classList.toggle('on', +b.dataset.risk === s.riskPct);
    for (const i of el.querySelectorAll('[name="basis"]')) i.checked = i.value === s.basis;
    const n = p ? planNumbers({ ...p, k: r.book.k }) : { loss: null, profit: null, rr: null };
    put('loss', n.loss == null ? '—' : r.money(n.loss, true)); put('profit', n.profit == null ? '—' : r.money(n.profit, true));
    put('rr', n.rr == null ? '—' : '1:' + n.rr.toFixed(2));
    input('units', p ? p.qty : r.qty); input('entry', p ? px(p.entry) : '');
    q('[name="entry"]').disabled = s.type === 'MARKET';
    for (const k of ['sl', 'tp']) {
      q(`[name="${k}On"]`).checked = s[k + 'On'];
      q(`[data-v="${k}Box"]`).hidden = !s[k + 'On'];
      input(k, px(s[k]));
    }
    const be = r.account.autoBreakeven;
    q('[name="be"]').checked = !!be;
    put('beLabel', be ? `Auto breakeven at ${be.atR}R` : 'Auto breakeven');
    const bad = r.started && p ? this.problem() : null;
    put('err', bad || '');
    const place = q('[data-a="place"]');
    place.disabled = !r.started || !!bad;
    place.className = 'tk-place ' + (s.side === 'BUY' ? 'buy' : 'sell');
    place.textContent = p ? `${s.side === 'BUY' ? 'Buy' : 'Sell'} ${fmtQty(p.qty)} ${esc(r.ins.display)}` : 'Place order';
  }
}
