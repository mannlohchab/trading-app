import { test, expect } from 'bun:test';
import { ReplayTicket } from '../../public/terminal/js/app/replay-ticket.js';
import { ReplayBook } from '../../public/terminal/js/app/replay-account.js';

function ticketFor(type, entry, tool = 'long') {
  const ins = { key: 'FX:EURUSD', exch: 'FX', tick: 0.00001, step: 0.01 };
  const drawing = { tool, pts: [1.1334, 1.13251, 1.1346].map(p => ({ p })) };
  const ticket = Object.create(ReplayTicket.prototype);
  ticket.r = {
    price: 1.13341, ins, account: { capital: 10000, balance: 8000 },
    book: new ReplayBook({ ins, capital: 10000, ccy: 'USD' }),
    cell: { drawings: { selected: () => drawing }, chart: {}, trading: { setDraft(p) { ticket.preview = p; } } },
  };
  ticket.s = { side: 'BUY', type, entry, basis: 'initial', slOn: false, tpOn: true, tp: 1.1347, units: 7 };
  ticket.refresh = () => ticket._draft(ticket.plan());
  return ticket;
}

for (const [type, entry] of [['MARKET', null], ['LIMIT', 1.1332], ['STOP', 1.1336]]) {
  test(type + ' risk uses the selected Long stop and preserves ticket prices', () => {
    const t = ticketFor(type, entry);
    const price = entry ?? t.r.price;
    t.setRisk(1);
    expect(t.preview).toMatchObject({ type, entry: price, sl: 1.13251, tp: 1.1347 });
    expect(t.preview.qty * (price - t.preview.sl)).toBeCloseTo(100, 2);
    expect(t._order()).toMatchObject({ price: type === 'LIMIT' ? entry : null, trigger: type === 'STOP' ? entry : null, qty: t.preview.qty, sl: 1.13251 });
    t.move('sl', 1.1328);
    t.set({ basis: 'current' });
    t.setRisk(2);
    expect(t.preview).toMatchObject({ type, entry: price, sl: 1.1328, tp: 1.1347 });
    expect(t.preview.qty * (price - t.preview.sl)).toBeCloseTo(160, 2);
  });
}

test('unrelated selection keeps the default stop distance', () => {
  const t = ticketFor('MARKET', null, 'rect');
  t.setRisk(1);
  expect(t.preview.sl).toBe(1.13331);
});

test('Trade from a drawing keeps all imported levels across presets', () => {
  const t = ticketFor('MARKET', null);
  t.visible = true;
  t.fillPlan({ side: 'buy', type: 'limit', price: '1.1334', stopLoss: '1.13251', takeProfit: '1.1346' });
  t.setRisk(1);
  const { qty, ...levels } = t.preview;
  t.setRisk(0.5);
  expect(t.preview).toMatchObject(levels);
  expect(t.preview.qty).toBeCloseTo(qty / 2, 1);
});

test('a Buy / Sell button fills the order with exits for review and places nothing', () => {
  const t = ticketFor('MARKET', null, 'rect');
  let placed = 0;
  t.r.order = () => placed++;
  t.visible = true;
  t.s.tpOn = false; t.s.tp = null;
  t.fill({ side: 'SELL' });
  expect(t.s).toMatchObject({ side: 'SELL', type: 'MARKET', slOn: true, tpOn: true });
  expect(t.s.sl).toBeGreaterThan(t.r.price);
  expect(t.s.tp).toBeLessThan(t.r.price);
  expect(placed).toBe(0);
});

test('the side that closes the open position gets no exits', () => {
  const t = ticketFor('MARKET', null, 'rect');
  t.r.book.pos.qty = 2;
  t.visible = true;
  t.fill({ side: 'SELL' });
  expect(t.s).toMatchObject({ slOn: false, tpOn: false, sl: null, tp: null });
});
