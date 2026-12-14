import { describe, expect, test } from 'bun:test';
import { AlphaVantageNewsSource, parseAlphaVantageTime } from '../../src/modules/news/infrastructure/alphavantage.source';
import { MarketauxSource } from '../../src/modules/news/infrastructure/marketaux.source';
import { EarningsService } from '../../src/modules/calendar/application/earnings.service';
import { parseEarningsCsv } from '../../src/modules/calendar/domain/earnings';

const json = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

describe('Alpha Vantage news', () => {
  test('maps the feed and parses UTC times', async () => {
    const source = new AlphaVantageNewsSource({ apiKey: 'k', intervalMs: 1 }, { fetch: json({ feed: [{
      title: 'Apple beats', url: 'https://x.com/a', time_published: '20240131T093000', summary: 's', source: 'Reuters',
      ticker_sentiment: [{ ticker: 'AAPL', relevance_score: '0.9' }, { ticker: 'CRYPTO:BTC', relevance_score: '0.1' }], overall_sentiment_score: 0.2,
    }] }) });
    const [item] = await source.fetchLatest();
    expect(item!.publishedAt!.toISOString()).toBe('2024-01-31T09:30:00.000Z');
    expect(item!.assets).toEqual(['AAPL']);
    expect(item!.publisher).toBe('Reuters');
  });
  test('quota message is a source failure', async () => {
    const source = new AlphaVantageNewsSource({ apiKey: 'secret', intervalMs: 1 }, { fetch: json({ Information: 'rate limit' }) });
    await expect(source.fetchLatest()).rejects.toThrow(/quota or key/);
  });
  test('bad time returns null', () => expect(parseAlphaVantageTime('nope')).toBeNull());
});

describe('Marketaux news', () => {
  test('maps articles and entity symbols', async () => {
    const source = new MarketauxSource({ apiKey: 'k', intervalMs: 1 }, { fetch: json({ data: [{
      title: 'Tesla up', description: 'd', url: 'https://x.com/t', image_url: 'https://x.com/i.png', published_at: '2024-02-01T10:00:00.000000Z', source: 'cnbc.com',
      entities: [{ symbol: 'TSLA', sentiment_score: 0.5 }, { symbol: 'TSLA', sentiment_score: 0.1 }],
    }] }) });
    const [item] = await source.fetchLatest();
    expect(item!.assets).toEqual(['TSLA', 'TSLA']);
    expect(item!.metadata).toEqual({ sentimentScore: 0.3 });
  });
  test('unexpected body throws', async () => {
    await expect(new MarketauxSource({ apiKey: 'k', intervalMs: 1 }, { fetch: json({ error: {} }) }).fetchLatest()).rejects.toThrow();
  });
});

const CSV = 'symbol,name,reportDate,fiscalDateEnding,estimate,currency\nAAPL,"Apple, Inc",2026-12-20,2026-09-30,1.52,USD\nMSFT,Microsoft,2026-12-18,2026-09-30,,USD\n';

describe('earnings calendar', () => {
  test('parses CSV sorted by date with quoted names', () => {
    const rows = parseEarningsCsv(CSV);
    expect(rows.map(r => r.symbol)).toEqual(['MSFT', 'AAPL']);
    expect(rows[1]!.name).toBe('Apple, Inc');
    expect(rows[0]!.epsEstimate).toBeNull();
  });
  test('service caches, filters and rejects JSON quota replies', async () => {
    let calls = 0;
    const service = new EarningsService({ apiKey: 'k', request: async () => { calls++; return new Response(CSV); } });
    expect((await service.get({ symbol: 'aapl' })).items).toHaveLength(1);
    expect((await service.get({ from: '2026-12-19' })).items).toHaveLength(1);
    expect(calls).toBe(1);
    const bad = new EarningsService({ apiKey: 'k', request: async () => new Response('{"Information":"limit"}') });
    await expect(bad.get()).rejects.toThrow();
  });
});

import { marketOf } from '../../src/modules/news/domain/markets';
describe('market grouping', () => {
  const a = (o: Partial<Parameters<typeof marketOf>[0]>) => ({ providers: [], title: 'x', summary: null, assets: [], ...o });
  test('feed decides when it covers one market', () => {
    expect(marketOf(a({ providers: ['economictimes'], title: 'Bitcoin rallies' }))).toBe('indian');
    expect(marketOf(a({ providers: ['fxstreet'] }))).toBe('forex');
    expect(marketOf(a({ providers: ['coindesk'] }))).toBe('crypto');
  });
  test('aggregator stories are sorted by content', () => {
    expect(marketOf(a({ providers: ['marketaux'], title: 'Sensex and Nifty close higher' }))).toBe('indian');
    expect(marketOf(a({ providers: ['marketaux'], assets: ['EURUSD'], title: 'Euro slips' }))).toBe('forex');
    expect(marketOf(a({ providers: ['marketaux'], assets: ['BTC'] }))).toBe('crypto');
    expect(marketOf(a({ providers: ['marketaux'], assets: ['AAPL'], title: 'Apple ships phones' }))).toBeNull();
  });
});
