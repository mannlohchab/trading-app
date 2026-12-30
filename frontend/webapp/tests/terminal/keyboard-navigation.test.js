// The keyboard and an open order ticket together: the real key handler, chart viewport, ticket and order book.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { bindKeys, releaseFocus } from '../../public/terminal/js/app/keys.js';
import { ReplayTicket } from '../../public/terminal/js/app/replay-ticket.js';
import { ReplayBook } from '../../public/terminal/js/app/replay-account.js';
import { Chart } from '../../public/terminal/js/core/chart.js';

let listeners, saved;
beforeEach(() => {
  listeners = {};
  saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    addEventListener: (type, fn) => { listeners[type] = fn; }, querySelector: () => null, activeElement: null,
  } });
});
afterEach(() => { if (saved) Object.defineProperty(globalThis, 'document', saved); else delete globalThis.document; });

/** An element that answers closest() / matches() for the tags it is (or sits in). */
function element(...is) {
  const has = selector => selector.split(',').some(s => is.includes(s));
  const el = { blurred: 0, closest: s => (has(s) ? el : null), matches: has, blur() { el.blurred++; } };
  return el;
}
const onChart = element('body');
const BUTTON = element('button');
const FIELD = element('input', 'input[type="number"]');

function setup(side = 'SELL') {
  const ins = { key: 'FX:GBPUSD', exch: 'FX', display: 'GBPUSD', tick: 0.00001, step: 0.01 };
  const chart = Object.assign(Object.create(Chart.prototype), {
    W: 1070, H: 528, view: { spacing: 10, end: 509 }, disp: { time: Array.from({ length: 500 }, (_, i) => i * 60) }, settings: { rightOffset: 10 }, meta: { tfSec: 60 },
    follow: true, invalidate() {}, cancelHostedTradeDrag: () => false,
  });
  const calls = { steps: 0, rewinds: 0, plays: 0, orders: 0, drafts: [] };
  const ticket = Object.create(ReplayTicket.prototype);
  ticket.r = {
    price: 1.2650, ins, qty: 1.49, account: { capital: 100000, balance: 100000 }, order: () => calls.orders++,
    book: new ReplayBook({ ins, capital: 100000, ccy: 'USD' }),
    cell: { drawings: { selected: () => null }, chart: {}, trading: { setDraft: p => calls.drafts.push(p) } },
  };
  const up = side === 'SELL' ? 1 : -1;
  ticket.s = { side, type: 'LIMIT', entry: 1.2650 + up * 0.0020, slOn: true, sl: 1.2650 + up * 0.0040,
    tpOn: true, tp: 1.2650 - up * 0.0020, units: 149000, riskPct: null, basis: 'initial' };
  ticket.refresh = () => ticket._draft(ticket.plan());
  const app = {
    activeCell: { chart, drawings: { creating: false, selected: () => null } },
    replay: { session: {}, stepForward: () => calls.steps++, rewindBar: () => calls.rewinds++, togglePlay: () => calls.plays++ },
    dialogs: {},
  };
  bindKeys(app);
  const press = (key, more = {}) => {
    let prevented = false;
    listeners.keydown({ key, target: onChart, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
      preventDefault: () => { prevented = true; }, ...more });
    return prevented;
  };
  return { chart, ticket, calls, press, app };
}

for (const side of ['SELL', 'BUY']) {
  test(`scrubbing the chart leaves an open ${side} limit ticket with SL and TP exactly as it was`, () => {
    const { chart, ticket, calls, press } = setup(side);
    const before = ticket.plan();
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      expect(press(key)).toBe(true);                    // the page does not scroll as well
      expect(press(key, { shiftKey: true })).toBe(true);
    }
    for (const price of [1.2600, 1.2668, 1.2700]) {     // candles stepping through entry, SL and TP
      ticket.r.price = price;
      ticket.refresh();
      expect(ticket.plan()).toEqual(before);
      expect(calls.drafts.at(-1)).toEqual(before);
    }
    expect(ticket.r.qty).toBe(1.49);
    expect(chart.view.spacing).toBeGreaterThan(0);
    expect(calls.orders).toBe(0);
  });
}

test('left and right scroll by bars, and a held key cannot push the candles off the chart', () => {
  const { chart, press } = setup();
  press('ArrowLeft');
  expect(chart.view.end).toBe(508);
  expect(chart.follow).toBe(true);
  for (let i = 0; i < 2000; i++) press('ArrowLeft');
  expect(chart.visibleRange().to).toBeGreaterThanOrEqual(2);
  expect(chart.follow).toBe(false);
  for (let i = 0; i < 2000; i++) press('ArrowRight');
  expect(chart.visibleRange().from).toBeLessThanOrEqual(497);
  expect(chart.follow).toBe(true);
});

test('a field with focus keeps every key; the chart does not move or step', () => {
  const { chart, calls, press } = setup();
  const view = { ...chart.view };
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter']) {
    expect(press(key, { target: FIELD })).toBe(false);
    expect(press(key, { target: FIELD, shiftKey: true })).toBe(false);
  }
  expect(chart.view).toEqual(view);
  expect(calls).toMatchObject({ steps: 0, rewinds: 0, plays: 0, orders: 0 });
});

test('replay keys step, rewind and play; Ctrl / Cmd arrows stay with the browser', () => {
  const { chart, calls, press } = setup();
  press('ArrowRight', { shiftKey: true });
  press('ArrowLeft', { shiftKey: true });
  press(' ');
  expect(calls).toMatchObject({ steps: 1, rewinds: 1, plays: 1 });
  const view = { ...chart.view };
  expect(press('ArrowLeft', { ctrlKey: true })).toBe(false);
  expect(press('ArrowUp', { metaKey: true })).toBe(false);
  expect(chart.view).toEqual(view);
});

test('a button reached with Tab keeps Space and Enter, while arrows still scroll', () => {
  const { chart, calls, press } = setup();
  expect(press(' ', { target: BUTTON })).toBe(false);
  expect(press('Enter', { target: BUTTON })).toBe(false);
  expect(calls.plays).toBe(0);
  press('ArrowLeft', { target: BUTTON });
  expect(chart.view.end).toBe(508);
});

test('a mouse click gives the keyboard back to the chart; Tab activation and dialogs keep focus', async () => {
  const later = () => new Promise(resolve => setTimeout(resolve, 5));
  for (const tag of ['button', 'input[type="checkbox"]', 'input[type="radio"]']) {
    const control = element(tag);
    releaseFocus({ detail: 1 }, { activeElement: control });
    await later();
    expect(control.blurred).toBe(1);
  }
  const tabbed = element('button'), inDialog = element('button', '.modal-back'), field = element('input');
  releaseFocus({ detail: 0 }, { activeElement: tabbed });
  releaseFocus({ detail: 1 }, { activeElement: inDialog });
  releaseFocus({ detail: 1 }, { activeElement: field });
  await later();
  expect([tabbed.blurred, inDialog.blurred, field.blurred]).toEqual([0, 0, 0]);
});

test('undo works on a Russian layout; AltGr and IME typing do nothing', () => {
  const { chart, press, app } = setup();
  let undos = 0;
  app.doUndo = () => undos++;
  press('я', { code: 'KeyZ', ctrlKey: true });
  expect(undos).toBe(1);
  press('z', { code: 'KeyW', ctrlKey: true, altKey: true, getModifierState: k => k === 'AltGraph' });
  const view = { ...chart.view };
  press('ArrowLeft', { isComposing: true });
  press(' ', { keyCode: 229 });
  expect(undos).toBe(1);
  expect(chart.view).toEqual(view);
});
