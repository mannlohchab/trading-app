// Liquidity heatmap: paints the order book under the candles as it streams, so resting bids (green) and asks
// (red) leave a trail behind the price. The web app's Chart page feeds the books (app/lib/terminal-bridge/
// liquidity.ts): this terminal's own feed has only the best bid and ask. History starts when it is switched on,
// since exchanges do not serve past books. Crypto only: forex and NSE pairs have no public order book here.
const MAX_BOOKS = 900;   // ~15 minutes, one a second
const PREF = 'terminal.heatmap';

/** The pair whose book is wanted, or null: switched off, no public book, or a replay (its "now" is in the past). */
export const bookKey = (on, ins, replaying) => (on && !replaying && ins?.exch === 'BINANCE' ? ins.key : null);

/** Books to draw as [{book, x0, x1}]: one per pixel column (the newest in it); the last reaches the right edge. */
export function columns(books, xAt, left, right) {
  const out = [];
  for (const book of books) {
    const x = xAt(book.time), last = out[out.length - 1];
    if (x > right) break;
    if (last && x - last.x0 < 1) last.book = book;
    else { if (last) last.x1 = x; out.push({ book, x0: x, x1: right }); }
  }
  return out.filter(k => k.x1 > left);
}

export class Liquidity {
  constructor(app) {
    this.app = app; this.key = null; this.books = [];
    let on = false; try { on = localStorage.getItem(PREF) === '1'; } catch (_) { /* storage blocked */ }
    this.on = on;
  }
  available(cell = this.app.activeCell) { return !!bookKey(true, cell?.ins, this.app.replay); }
  toggle() {
    this.on = !this.on;
    try { localStorage.setItem(PREF, this.on ? '1' : '0'); } catch (_) { /* storage blocked */ }
    this.app.renderTop();
  }
  /** After anything that may change the pair on the active chart (called with the toolbar's refresh). */
  sync() {
    const key = bookKey(this.on, this.app.activeCell?.ins, this.app.replay);
    if (key === this.key) return;
    this.key = key; this.books = [];
    for (const c of this.app.cells) c.chart.invalidate();
    this.app.emit('liquidity', key);
  }
  /** A book from the page: {time (ms), bids: [[price, qty]], asks}. */
  push(key, book) {
    if (key !== this.key) return;
    this.books.push(book); if (this.books.length > MAX_BOOKS) this.books.shift();
    for (const c of this.app.cells) if (c.ins?.key === key) c.chart.invalidate();
  }
  render(cell, c, p) {
    const ch = cell.chart;
    if (!this.books.length || cell.ins?.key !== this.key || ch.disp?.synthetic || !ch.n) return;
    const left = ch.plotX0, right = left + ch.plotW;
    const cols = columns(this.books, ms => ch.xOf(ch.timeToIndex(ms / 1000)) - ch.view.spacing / 2, left, right);
    let max = 0;
    for (const { book } of cols) for (const side of [book.bids, book.asks]) for (const l of side) if (l[1] > max) max = l[1];
    if (!max) return;
    c.save();
    for (const { book, x0, x1 } of cols) for (const [side, color] of [[book.bids, ch.theme.up], [book.asks, ch.theme.down]]) {
      c.fillStyle = color;
      for (let i = 0; i < side.length; i++) {
        const [price, qty] = side[i], y = ch.yOf(p, price);
        if (!(y > p.top - 4 && y < p.top + p.height + 4)) continue;
        const near = side[i + 1] || side[i - 1];   // a band as high as this book's level spacing
        const h = near ? Math.max(1.5, Math.min(8, Math.abs(ch.yOf(p, near[0]) - y))) : 1.5;
        c.globalAlpha = Math.min(0.85, 0.1 + Math.sqrt(qty / max) * 0.75);
        c.fillRect(x0, y - h / 2, Math.max(1, x1 - x0), h);
      }
    }
    c.restore();
  }
}
