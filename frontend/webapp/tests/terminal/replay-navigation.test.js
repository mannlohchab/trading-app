import { afterEach, expect, test } from 'bun:test';
import { Replay } from '../../public/terminal/js/app/replay.js';
import { SessionAccount, SnapshotRing } from '../../public/terminal/js/app/replay-session-account.js';
import { setHostApi } from '../../public/terminal/js/app/api.js';

const noop = () => {};
const messages = [];
const globals = new Map();
function provide(key, value) {
  globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
afterEach(() => {
  setHostApi(null);
  for (const [key, d] of globals) if (d) Object.defineProperty(globalThis, key, d); else delete globalThis[key];
  globals.clear();
  messages.length = 0;
});

function replay() {
  provide('document', {
    createElement: () => ({ remove: noop }), getElementById: () => ({ append: el => messages.push(el.textContent) }),
    removeEventListener: noop, body: { classList: { remove: noop } },
  });
  const ins = { key: 'BINANCE:BTCUSDT', exch: 'BINANCE', tick: 1, lot: 1 };
  const chart = {
    raw: { time: [0, 60, 120] }, replayCut: 0, replayTrading: true, invalidate: noop,
    scrollToEnd() { this.follow = true; }, setReplay(cut, partial, now) { this.replayCut = cut; this.now = now; },
  };
  const cell = { chart, ins, feed: {} };
  const app = { cells: [cell], renderTop: noop, renderStrip: noop, refreshTrading: noop, fillNotice: noop };
  const prices = [100, 101, 110, 90];
  const r = Object.assign(Object.create(Replay.prototype), {
    app, cell, ins, session: { id: 'test', range_start: 0, range_end: 180000, symbols: [ins.key] },
    account: new SessionAccount({ capital: 10000 }), snaps: new SnapshotRing(), tracks: new Map(),
    T: 59, T0: 59, tfSec: 60, started: true, gen: 1, noMore: true, loadedTo: 180, pos: -1, speed: 1,
    S: { t: [60, 61, 62, 119], o: prices, h: prices, l: prices, c: prices, v: prices },
    _lastSeq: 0, _offs: [], _scheduleSave: noop, renderAll: noop, renderPanel: noop, syncOverlay: noop,
    apply() { chart.setReplay(this.pos, null, this.T); },
  });
  app.replay = r;
  setHostApi(() => ({}));
  return r;
}

test('a release within the current candle seeks to the release and follows the cursor', async () => {
  const r = replay();
  setHostApi(() => ({ events: [{ event_time: 61000, currency: 'USD', title: 'Jobs' }] }));
  await r._navigate(() => r.gotoNews());
  expect(r.T).toBe(61);
  expect(r.cell.chart.now).toBe(61);
  expect(r.cell.chart.follow).toBe(true);
  expect(r._seeking).toBe(false);
});

test('no upcoming news or open trade leaves the clock alone', async () => {
  const r = replay();
  setHostApi(() => ({ events: [] }));
  await r.gotoNews();
  r.gotoTradeClose();
  expect(messages).toEqual([expect.stringContaining('No upcoming'), 'No open trade']);
  expect(r.T).toBe(59);
});

test('trade search stops on the exit tick and rewind restores the bracket and position', async () => {
  const r = replay();
  r.book.place({ side: 'BUY', qty: 1, otype: 'MARKET', tp: 110 }, 100, 59);
  await r.gotoTradeClose();
  expect(r.T).toBe(62);
  expect(r.book.pos.qty).toBe(0);
  r._reposition = async t => { r.T = t; r.apply(); };
  const saves = [];
  setHostApi((_, path, body) => {
    if (path.endsWith('/state')) saves.push([body.clock_time, body.state.account.books[r.ins.key].book.pos.qty]);
    return {};
  });
  await r.rewindTo(59);
  expect(saves).toEqual([[62000, 0], [59000, 1]]);
  expect(r.cell.chart.now).toBe(59);
  expect(r.book.pos.qty).toBe(1);
  expect(r.book.working()[0].price).toBe(110);
  expect(r.account.roundTrips()).toHaveLength(0);
});

test('failed rewind preserves the current account and checkpoint history', async () => {
  const r = replay();
  r._snap();
  r.T = 62;
  r.book.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 110, 62);
  r._snap();
  setHostApi((_, path) => { if (path.endsWith('/rewind')) throw Error('offline'); return {}; });
  await r.rewindTo(59);
  expect(r.T).toBe(62);
  expect(r.book.pos.qty).toBe(1);
  expect(r.snaps.size).toBe(2);
});

test('unreachable targets never finish the session or loop on an empty feed', async () => {
  const r = replay();
  r.finish = () => { throw Error('unexpected finish'); };
  await r.gotoSessionOpen();
  expect(r.T).toBe(59);
  r.cell.feed = { windowed: true, loadNewer: async () => 0 };
  r.noMore = false;
  await r.fastForward(t => t >= 150, 'test', 150);
  expect(messages.at(-1)).toContain('Could not reach');
  expect(r._loading).toBeNull();
  expect(r._ff).toBe(false);
});

test('Finish saves before locking, removes replay controls, listeners and cut, then opens results once', async () => {
  const r = replay(), calls = [];
  provide('location', { href: 'https://example.test/chart?session=test' });
  provide('history', { replaceState: (_, __, url) => calls.push(url.search) });
  provide('window', { removeEventListener: name => calls.push(name) });
  r._unload = noop;
  r._offs.push(() => calls.push('unsubscribed'));
  r._toResults = () => calls.push('results');
  r.bar = { remove: () => calls.push('bar removed') };
  r.renderBar = noop;
  r.price = 100;
  r.book.place({ side: 'BUY', qty: 1, otype: 'MARKET', tp: 110 }, 100, 59);
  setHostApi((_, path) => { calls.push(path.split('/').pop()); return {}; });
  await r.finish({ auto: true });
  r.destroy();
  expect(r.book.pos.qty).toBe(0);
  expect(r.book.working()).toHaveLength(0);
  expect(r.cell.chart.replayCut).toBeNull();
  expect(r.cell.chart.replayTrading).toBe(false);
  expect(r.app.replay).toBeNull();
  expect(calls).toEqual(['trades', 'state', 'finish', 'beforeunload', 'unsubscribed', 'bar removed', '', 'results']);
});

/** One step over the whole stream (100, 101, 110, 90) with a long open from 100. */
function stepped(review = false) {
  const r = replay();
  r.review = review;
  r.book.place({ side: 'BUY', qty: 1, otype: 'MARKET' }, 100, 59);
  r._stepUnit = () => ({ sec: 3600, bucketOf: () => 0 });
  r.stepOnce();
  return r.account;
}

test('playing records the highest equity passed inside a step', () => {
  const account = stepped();
  expect(account.peakEquity).toBeCloseTo(10_010, 0);                    // 110, on the way to 90
  expect(account.equity).toBeCloseTo(9990, 0);
});

test('review mode records no equity', () => {
  expect(stepped(true).equitySince).toBeNull();
});
