// Paper trading must never reach a real exchange's trading API. This scans the source that could:
// the paper-trading module itself and the market module it reads prices from.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const files = (dir: string): string[] => readdirSync(dir).flatMap(f => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
});
const root = new URL('../../src/modules/', import.meta.url).pathname;
const paper = files(join(root, 'paper-trading'));
const market = files(join(root, 'market'));

test('no exchange trading endpoints, signed requests or API keys anywhere in paper trading or market data', () => {
  const forbidden = [
    /\/api\/v3\/order/i, /\/api\/v3\/account/i, /\/sapi\//i, /\/fapi\//i, /\/dapi\//i, /order\/test/i, /\/myTrades/i,
    /X-MBX-APIKEY/i, /signature=/i, /createHmac/, /api\.binance\.com/i, /api\d?\.binance\.com/i, /testnet/i,
  ];
  const hits = [...paper, ...market].flatMap(f => {
    const text = readFileSync(f, 'utf8');
    return forbidden.filter(r => r.test(text)).map(r => `${f.replace(root, '')}: ${r}`);
  });
  expect(hits).toEqual([]);
});

test('the paper-trading module makes no network calls of its own', () => {
  const hits = paper.filter(f => /\bfetch\s*\(|new WebSocket|Bun\.connect|node:net|node:http/.test(readFileSync(f, 'utf8')));
  expect(hits).toEqual([]);
});

test('market data only uses known market-data hosts (Binance public data, Dhan Data APIs, the TradingView gateway, TrueData, FastForex, EODHD)', () => {
  const hosts = new Set(market.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/(?:https|wss):\/\/([a-z0-9.-]+)/gi)].map(m => m[1]!.toLowerCase())));
  expect([...hosts].sort()).toEqual([
    'api-feed.dhan.co', 'api.dhan.co', 'api.fastforex.io', 'api.tradingviewapi.com', 'auth.truedata.in', 'data-api.binance.vision', 'data-stream.binance.vision',
    'eodhd.com', 'fastforex.wsdx.io', 'history.truedata.in', 'push.truedata.in', 'ws.eodhistoricaldata.com',
  ]);
});

test('EODHD is only called for intraday and daily bars and delayed quotes (plus its live stream)', () => {
  const eodhd = market.filter(f => f.includes('/eodhd/'));
  const paths = new Set(eodhd.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/get<[\s\S]*?>\(\s*`\/([a-z-]+)\//g)].map(m => m[1]!)));
  expect([...paths].sort()).toEqual(['eod', 'intraday', 'real-time']);
});

test('FastForex is only called for quotes, OHLC history and usage', () => {
  const fastForex = market.filter(f => f.includes('/fastforex/'));
  const paths = new Set(fastForex.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/get<[\s\S]*?>\(\s*'([^']+)'/g)].map(m => m[1]!)));
  expect([...paths].sort()).toEqual(['/fx/ohlc/time-series', '/fx/quote', '/usage']);
});

test('TrueData is only called for historical bars (plus its login and live feed)', () => {
  const trueData = market.filter(f => f.includes('/truedata/'));
  const paths = new Set(trueData.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/`\/([a-z]+)\?/gi)].map(m => m[1]!)));
  expect([...paths].sort()).toEqual(['getbars']);
});

test('Dhan is only called on its market data endpoints', () => {
  const dhan = market.filter(f => f.includes('/dhan/'));
  const paths = new Set(dhan.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/\.post<[\s\S]*?>\(\s*'([^']+)'/g)].map(m => m[1]!)));
  expect([...paths].sort()).toEqual(['/charts/historical', '/charts/intraday', '/marketfeed/quote']);
  // Dhan's trading, portfolio and funds APIs share api.dhan.co with its Data APIs.
  const trading = /['"`]\/(?:orders|super|forever|positions|holdings|fundlimit|killswitch|edis|trades|margincalculator|alerts)\b/i;
  expect(dhan.filter(f => trading.test(readFileSync(f, 'utf8')))).toEqual([]);
});
