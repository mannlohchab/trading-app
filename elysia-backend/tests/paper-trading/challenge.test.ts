import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { judge, startChallenge } from '../../src/modules/paper-trading/accounts/challenge';
import { activeUser } from '../helpers/users';
import { order, reconciled, setup, tick, type App, type Http } from './fixtures';

const rules = { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10 };
const NOON = Date.parse('2026-12-15T12:00:00Z');
const at = (cash: string, equity = cash, openPositions = 0) => ({ initialBalance: '10000', cash, equity, openPositions });

describe('challenge rules', () => {
  const c = startChallenge(rules, '10000', NOON);

  test('the target counts banked profit only', () => {
    expect(judge(c, at('11000'), NOON).status).toBe('PASSED');
    expect(judge(c, at('10999'), NOON).status).toBe('ACTIVE');
    expect(judge(c, at('10000', '11500', 1), NOON).status).toBe('ACTIVE');
  });

  test('loss limits count open positions', () => {
    expect(judge(c, at('10000', '9500', 1), NOON)).toMatchObject({ status: 'FAILED', reason: 'DAILY_LOSS' });
    expect(judge(c, at('10000', '9000', 1), NOON)).toMatchObject({ status: 'FAILED', reason: 'MAX_LOSS' });
    expect(judge(c, at('10000', '9501', 1), NOON).status).toBe('ACTIVE');
  });

  test('the daily limit restarts from the equity of the new trading day; the maximum does not', () => {
    const next = judge(c, at('9600'), c.dayEnd);
    expect(next).toMatchObject({ status: 'ACTIVE', dayStartEquity: '9600' });
    expect(judge(next, at('9200'), c.dayEnd + 1).status).toBe('ACTIVE');
    expect(judge(next, at('9100'), c.dayEnd + 1)).toMatchObject({ status: 'FAILED', reason: 'DAILY_LOSS' });
    expect(judge(next, at('9000'), c.dayEnd + 1)).toMatchObject({ reason: 'MAX_LOSS' });
  });
});

describe('challenge accounts', () => {
  let t: App, c: Http;
  beforeAll(async () => { ({ t } = await setup()); });
  afterAll(() => t.close());

  const challengeAccount = async () => {
    c = (await activeUser(t)).c;
    return (await c.post('/api/v1/paper/accounts', { name: 'Prop', initialBalance: '10000', challenge: rules })).body;
  };
  const get = async (id: string) => (await c.get(`/api/v1/paper/accounts/${id}`)).body;
  const price = (p: number) => tick(t, 'BTCUSDT', String(p), { bid: String(p), ask: String(p) });
  const buy = (id: string, quantity: string, extra = {}) => c.post('/api/v1/paper/orders', order(id, { side: 'BUY', type: 'MARKET', quantity, ...extra }));

  test('a demo account has no challenge and a challenge starts active with its levels', async () => {
    const account = await challengeAccount();
    expect(account.challenge).toMatchObject({ status: 'ACTIVE', targetBalance: '11000', maxLossEquity: '9000', dailyLossEquity: '9500' });
    expect((await c.post('/api/v1/paper/accounts', { name: 'Demo' })).body.challenge).toBeNull();
    expect((await c.post('/api/v1/paper/accounts', { name: 'Bad', challenge: { ...rules, maxDailyLossPct: 20 } })).status).toBe(400);
  });

  test('breaking the daily loss limit closes everything and stops new orders', async () => {
    const { id } = await challengeAccount();
    price(50000);
    await buy(id, '0.1');
    await c.post('/api/v1/paper/orders', order(id, { side: 'BUY', type: 'LIMIT', quantity: '0.01', price: '40000' }));
    await t.paperTrading.services.challenges.sweep();
    expect((await get(id)).challenge.status).toBe('ACTIVE');
    t.clock.advance(1000);
    price(44000);
    await t.paperTrading.services.challenges.sweep();
    expect((await get(id)).challenge).toMatchObject({ status: 'FAILED', reason: 'DAILY_LOSS' });
    expect((await c.get(`/api/v1/paper/positions?accountId=${id}&status=OPEN`)).body.total).toBe(0);
    expect((await c.get(`/api/v1/paper/orders?accountId=${id}&status=OPEN`)).body.total).toBe(0);
    expect((await buy(id, '0.01')).body.code).toBe('CHALLENGE_ENDED');
    await reconciled(t, id);
  });

  test('banking the target passes it', async () => {
    const { id } = await challengeAccount();
    t.clock.advance(1000);
    price(50000);
    await buy(id, '0.1');
    t.clock.advance(1000);
    price(62000);
    await t.paperTrading.services.challenges.sweep();
    expect((await get(id)).challenge.status).toBe('ACTIVE');
    const [p] = (await c.get(`/api/v1/paper/positions?accountId=${id}&status=OPEN`)).body.positions;
    await c.post(`/api/v1/paper/positions/${p.id}/close`);
    await t.paperTrading.services.challenges.sweep();
    expect((await get(id)).challenge).toMatchObject({ status: 'PASSED', reason: 'PROFIT_TARGET' });
    expect((await buy(id, '0.01')).body.code).toBe('CHALLENGE_ENDED');
  });
});
