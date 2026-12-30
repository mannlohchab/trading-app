// A sell limit above the market must stay unfilled, with no position and no floating P&L, until the bid reaches it.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { forexSetup, fx, fxAndProcess, reconciled, type App, type Http } from './fixtures';

let t: App, c: Http, accountId: string;
beforeAll(async () => { ({ t, c, account: { id: accountId } } = await forexSetup()); });
afterAll(async () => { await t.paperTrading.engine.stop(); await t.close(); });

const orders = async () => (await c.get(`/api/v1/paper/orders?accountId=${accountId}`)).body.orders;
const portfolio = async () => (await c.get(`/api/v1/paper/accounts/${accountId}/portfolio`)).body;

test('a sell limit above the market does not fill on ticks below it, and fills once the bid reaches it', async () => {
  fx(t, 'EURUSD', '1.27124', '1.27132');
  const placed = await c.post('/api/v1/paper/orders', {
    accountId, exchange: 'FOREX', symbol: 'EURUSD', side: 'SELL', type: 'LIMIT', quantity: '10000',
    price: '1.27150', stopLoss: '1.27218', takeProfit: '1.27015',
  });
  expect(placed.status).toBeLessThan(300);
  const id = placed.body.id;

  // Up to a tenth of a pip short of the limit, with the ask already beyond it: a sell is decided by the bid.
  for (const [bid, ask] of [['1.27124', '1.27132'], ['1.27080', '1.27088'], ['1.27149', '1.27157'], ['1.27010', '1.27018']]) {
    await fxAndProcess(t, 'EURUSD', bid!, ask!);
    expect((await orders()).find((o: { id: string }) => o.id === id)).toMatchObject({ status: 'OPEN', filledQuantity: expect.stringMatching(/^0(\.0+)?$/), filledAt: null, averageFillPrice: null });
    const book = await portfolio();
    expect(book.openPositions).toEqual([]);
    expect(Number(book.unrealizedPnl)).toBe(0);
  }

  await fxAndProcess(t, 'EURUSD', '1.27150', '1.27158');
  const filled = (await orders()).find((o: { id: string }) => o.id === id);
  expect(filled.status).toBe('FILLED');
  expect(Number(filled.averageFillPrice)).toBe(1.2715);
  expect(filled.filledAt).not.toBeNull();
  expect((await portfolio()).openPositions).toHaveLength(1);
  await reconciled(t, accountId);
});
