// The research note tradinggurukul.ai posts: built from market data, with a model writing only the opening.
import { describe, expect, test } from 'bun:test';
import {
  acceptDeskNote, DailyResearchWriter, formatPercent, formatPrice, formatVolume, plainSummary, researchFacts, RESEARCH_SYSTEM, type ResearchTicker,
} from '../../src/modules/community/application/daily-research';

const t = (symbol: string, lastPrice: string, priceChangePercent: string, quoteVolume: string): ResearchTicker => ({ symbol, lastPrice, priceChangePercent, quoteVolume });
const MARKET = [
  t('BTCUSDT', '91240.5', '1.84', '2100000000'),
  t('ETHUSDT', '3180.25', '-0.42', '1200000000'),
  t('SOLUSDT', '212.5', '8.41', '640000000'),
  t('XRPUSDT', '2.4133', '3.1', '410000000'),
  t('DOGEUSDT', '0.31204', '-3.12', '280000000'),
  t('PEPEUSDT', '0.00002134', '-6.5', '150000000'),
  t('BNBUSDT', '705.1', '0', '120000000'),
  t('DEADUSDT', '0', '50', '0'),
];
const HEADLINES = [{ title: 'ETF inflows hit a monthly high', publisher: 'CoinDesk' }, { title: 'Fed holds rates', publisher: 'The Block' }];
const clock = { now: () => new Date('2026-12-15T06:02:30Z') };
const writer = (overrides: Partial<ConstructorParameters<typeof DailyResearchWriter>[0]> = {}) =>
  new DailyResearchWriter({ exchange: 'BINANCE', quoteAsset: 'USDT', tickers: async () => MARKET, headlines: async () => HEADLINES, clock, ...overrides });

describe('numbers', () => {
  test('prices get the decimals their size needs', () => {
    expect([91240.5, 3180.25, 212.5, 2.4133, 0.31204, 0.00002134].map(formatPrice)).toEqual(['91,241', '3,180', '212.50', '2.41', '0.312', '0.00002134']);
  });
  test('percentages are signed, zero is plain', () => {
    expect([1.84, -0.42, 0, -0.001].map(formatPercent)).toEqual(['+1.84%', '−0.42%', '0.00%', '0.00%']);
  });
  test('volumes are compact', () => {
    expect([2.1e9, 640e6, 15_300, 12].map(formatVolume)).toEqual(['$2.10B', '$640.0M', '$15K', '$12']);
  });
});

describe('facts', () => {
  test('majors, movers, volume leaders and breadth come from the most traded pairs; dead pairs are dropped', () => {
    const facts = researchFacts(MARKET, 'USDT')!;
    expect(facts.rows).toHaveLength(7);
    expect(facts.up).toBe(3);
    expect(facts.tone).toBe('mixed');
    expect(facts.majors.map(r => r.base)).toEqual(['BTC', 'ETH', 'SOL']);
    expect(facts.gainers.map(r => r.base)).toEqual(['SOL', 'XRP', 'BTC']);
    expect(facts.losers.map(r => r.base)).toEqual(['PEPE', 'DOGE', 'ETH']);
    expect(facts.leaders.map(r => r.base)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'PEPE']);
  });

  test('stablecoins are left out: heavy volume, no information', () => {
    const facts = researchFacts([t('USDCUSDT', '1.0002', '0.02', '9000000000'), t('USD1USDT', '0.9995', '0', '8000000000'), t('NEWPEGUSDT', '1.001', '-0.05', '7000000000'), ...MARKET], 'USDT')!;
    expect(facts.rows).toHaveLength(7);
    expect(facts.leaders[0]!.base).toBe('BTC');
  });

  test('too few pairs is not a market view', () => {
    expect(researchFacts(MARKET.slice(0, 4), 'USDT')).toBeNull();
    expect(researchFacts([], 'USDT')).toBeNull();
  });

  test('the plain summary states only what the data says', () => {
    expect(plainSummary(researchFacts(MARKET, 'USDT')!)).toBe(
      'Risk appetite is mixed: 3 of the 7 most traded pairs are higher over 24 hours. BTC trades at 91,241, up 1.84% on the day. SOL leads the liquid names (+8.41%) while PEPE lags (−6.50%).',
    );
  });
});

describe('the note', () => {
  test('without a model: a lead post tagged BTC and a thread of movers, volume and headlines', async () => {
    const note = (await writer().write('2026-12-15'))!;
    expect(note).toMatchObject({ day: '2026-12-15', symbol: 'BTCUSDT', exchange: 'BINANCE', model: null });
    expect(note.parts).toHaveLength(4);
    expect(note.parts[0]).toBe([
      'Daily Research · Tue, 15 Dec 2026',
      '',
      'Risk appetite is mixed: 3 of the 7 most traded pairs are higher over 24 hours. BTC trades at 91,241, up 1.84% on the day. SOL leads the liquid names (+8.41%) while PEPE lags (−6.50%).',
      '',
      'BTC 91,241 (+1.84%) · ETH 3,180 (−0.42%) · SOL 212.50 (+8.41%)',
      'Breadth: 3 of 7 most traded USDT pairs are up over 24h.',
      '',
      'Research, not advice. Data: BINANCE spot, 06:02 UTC.',
    ].join('\n'));
    expect(note.parts[1]).toBe([
      'Movers among the most traded pairs (24h)', '',
      '▲ SOL  +8.41%  at 212.50', '▲ XRP  +3.10%  at 2.41', '▲ BTC  +1.84%  at 91,241', '',
      '▼ PEPE  −6.50%  at 0.00002134', '▼ DOGE  −3.12%  at 0.312', '▼ ETH  −0.42%  at 3,180',
    ].join('\n'));
    expect(note.parts[2]).toStartWith('Where the volume is (24h)\n\n1. BTC  $2.10B  ·  91,241 (+1.84%)\n2. ETH  $1.20B  ·  3,180 (−0.42%)');
    expect(note.parts[3]).toBe('Headlines on the desk\n\n• ETF inflows hit a monthly high — CoinDesk\n• Fed holds rates — The Block');
    // Every part fits in a community post.
    expect(Math.max(...note.parts.map(p => p.length))).toBeLessThan(5000);
  });

  test('with a model: it writes the opening from the facts, and the numbers below stay ours', async () => {
    const asked: { system: string; user: string }[] = [];
    const desk = 'Bitcoin held above ninety-one thousand while the rest of the board split, with three of the seven most traded pairs higher. Solana was the standout, up more than eight percent on heavy volume, while PEPE and Dogecoin gave back ground. Watch whether Ethereum, slightly lower on the day, can follow Bitcoin, and how the market digests record ETF inflows.';
    const note = (await writer({ script: { complete: async input => { asked.push(input); return { text: `"${desk}"`, model: 'test-model' }; } } }).write('2026-12-15'))!;
    expect(note.model).toBe('test-model');
    expect(note.parts[0]!.split('\n')[2]).toBe(desk);
    expect(note.parts[0]).toContain('BTC 91,241 (+1.84%) · ETH 3,180 (−0.42%) · SOL 212.50 (+8.41%)');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.system).toBe(RESEARCH_SYSTEM);
    expect(asked[0]!.user).toContain('Majors: BTC 91,241 (+1.84%); ETH 3,180 (−0.42%); SOL 212.50 (+8.41%)');
    expect(asked[0]!.user).toContain('- ETF inflows hit a monthly high (CoinDesk)');
  });

  test('a model that fails, rambles or answers in markdown is ignored in favour of the plain summary', async () => {
    for (const script of [
      { complete: async () => { throw new Error('429 free-models-per-day'); } },
      { complete: async () => ({ text: 'Too short.', model: 'm' }) },
      { complete: async () => ({ text: `**Market note**\n\n- ${'word '.repeat(60)}`, model: 'm' }) },
      { complete: async () => ({ text: 'word '.repeat(400), model: 'm' }) },
    ]) {
      const note = (await writer({ script }).write('2026-12-15'))!;
      expect(note.model).toBeNull();
      expect(note.parts[0]).toContain('Risk appetite is mixed');
    }
    expect(acceptDeskNote('word '.repeat(80))).toBe('word '.repeat(80).trim());
  });

  test('no headlines, no headline post; a failing news source does not stop the note', async () => {
    expect((await writer({ headlines: async () => [] }).write('2026-12-15'))!.parts).toHaveLength(3);
    expect((await writer({ headlines: async () => { throw new Error('news down'); } }).write('2026-12-15'))!.parts).toHaveLength(3);
    expect((await writer({ headlines: undefined }).write('2026-12-15'))!.parts).toHaveLength(3);
  });

  test('no market data: no note, and the next request tries again', async () => {
    let market: ResearchTicker[] = [];
    let calls = 0;
    const w = writer({ tickers: async () => { calls++; return market; } });
    expect(await w.write('2026-12-15')).toBeNull();
    const failing = writer({ tickers: async () => { throw new Error('exchange down'); } });
    expect(await failing.write('2026-12-15')).toBeNull();
    market = MARKET;
    expect((await w.write('2026-12-15'))!.parts[0]).toContain('Daily Research');
    expect(calls).toBe(2);
  });

  test('a day is written once, however often it is asked for (one model call a day)', async () => {
    let modelCalls = 0;
    const w = writer({ script: { complete: async () => { modelCalls++; return { text: 'word '.repeat(80), model: 'm' }; } } });
    const [a, b] = await Promise.all([w.write('2026-12-15'), w.write('2026-12-15')]);
    expect(a).toBe(b);
    await w.write('2026-12-15');
    expect(modelCalls).toBe(1);
    await w.write('2026-12-16');
    expect(modelCalls).toBe(2);
  });
});
