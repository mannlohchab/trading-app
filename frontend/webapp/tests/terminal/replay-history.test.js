// What the terminal reports for the history pages: entry types, cancelled orders and active time.
import { describe, expect, test } from 'bun:test';
import { ActivityMeter, IDLE_MS, MAX_REPORT_MS } from '../../public/terminal/js/app/replay-activity.js';
import { SessionAccount } from '../../public/terminal/js/app/replay-session-account.js';
import { mapTrade, pendingCancelled, resendCancelled } from '../../public/terminal/js/app/replay-session.js';

const INS = { key: 'FX:EURUSD', display: 'EURUSD', exch: 'MT5', tick: 0.00001, contract: 1, lot: 0.01, step: 0.01 };
const SESSION = { range_start: 0, range_end: 1_000_000_000 };
const book = () => { const a = new SessionAccount({ capital: 10_000 }); return { a, b: a.bookFor(INS) }; };
const bar = (t, px) => ({ t, o: px, h: px, l: px, c: px });

describe('entry type', () => {
  test.each([
    [{ otype: 'MARKET' }, 'market', null],
    [{ otype: 'LIMIT', price: 1.09 }, 'limit', 1.08],
    [{ otype: 'STOP', trigger: 1.11 }, 'stop', 1.12],
    [{ otype: 'SL', trigger: 1.11, price: 1.13 }, 'stop_limit', 1.12],
  ])('%o is recorded as %s', (order, expected, fillAt) => {
    const { a, b } = book();
    b.onEntry(bar(100, 1.1));
    b.place({ side: 'BUY', qty: 1, ...order }, 1.1, 100);
    if (fillAt) b.onEntry(bar(101, fillAt));
    b.closePosition(b.last, 102);
    expect(mapTrade(a.roundTrips()[0]).entry_type).toBe(expected);
  });
});

describe('cancelled orders', () => {
  test('entry orders only, until marked saved', () => {
    const { a, b } = book();
    b.onEntry(bar(100, 1.1));
    const limit = b.place({ side: 'BUY', qty: 2, otype: 'LIMIT', price: 1.05 }, 1.1, 100);
    b.onEntry(bar(160, 1.1));
    b.cancel(limit.id, 'cancelled');
    // A position with a stop: its bracket cancels itself when the position closes, and is not reported.
    b.place({ side: 'BUY', qty: 1, otype: 'MARKET', sl: 1.0 }, 1.1, 160);
    b.closePosition(1.1, 160);
    const pending = pendingCancelled(a, SESSION);
    expect(pending.map(p => p.row)).toEqual([{
      order_id: limit.id, symbol_key: 'FX:EURUSD', side: 'BUY', order_type: 'limit', qty: 2, price: 1.05,
      placed_time: 100_000, cancelled_time: 160_000,
    }]);
    pending[0].order.saved = true;
    expect(pendingCancelled(a, SESSION)).toEqual([]);
    resendCancelled(a, 161);
    expect(pendingCancelled(a, SESSION)).toEqual([]);
    resendCancelled(a, 160);
    expect(pendingCancelled(a, SESSION)).toHaveLength(1);
  });

  test('the saved mark survives a snapshot; old states without cancel times are left alone', () => {
    const { a, b } = book();
    const x = b.place({ side: 'SELL', qty: 1, otype: 'LIMIT', price: 1.2 }, 1.1, 100);
    b.cancel(x.id);
    pendingCancelled(a, SESSION)[0].order.saved = true;
    const restored = new SessionAccount({ capital: 10_000 }).load(structuredClone(a.toJSON()));
    expect(pendingCancelled(restored, SESSION)).toEqual([]);
    delete x.saved;
    delete x.cancelled;
    expect(pendingCancelled(a, SESSION)).toEqual([]);
  });
});

describe('ActivityMeter', () => {
  test('counts while playing or recently used, in a visible tab', () => {
    const m = new ActivityMeter(0);
    m.tick({}, 5000);
    expect(m.take()).toBe(5000);
    m.tick({ visible: false }, 10_000);
    expect(m.take()).toBe(0);
    m.last = IDLE_MS + 5000;
    m.tick({}, IDLE_MS + 10_000);                    // idle and paused
    expect(m.take()).toBe(0);
    m.tick({ playing: true }, IDLE_MS + 15_000);
    expect(m.take()).toBe(5000);
    m.touch(IDLE_MS + 15_000);
    m.tick({}, IDLE_MS + 20_000);
    expect(m.take()).toBe(5000);
  });

  test('a long gap is ignored and reports are capped', () => {
    const m = new ActivityMeter(0);
    m.tick({ playing: true }, 3_600_000);
    expect(m.take()).toBe(0);
    m.putBack(MAX_REPORT_MS + 7);
    expect(m.take()).toBe(MAX_REPORT_MS);
    expect(m.take()).toBe(7);
  });
});
