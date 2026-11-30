// Which NSE currency futures contract stands behind each forex symbol. Dhan has no spot forex: the
// app's "USDINR" is the front-month NSE USDINR future, rolled to the next month on expiry day.
import { ProviderUnavailableError } from '../../application/errors';
import { decimalPlaces, normalizeDecimal } from '../../domain/rules';
import type { Instrument } from '../../domain/types';
import { istDate } from './dhan-time';

export const FOREX = 'FOREX';
export const DHAN_SEGMENT = 'NSE_CURRENCY';
/** Numeric code of NSE_CURRENCY in the binary live feed. */
export const DHAN_SEGMENT_CODE = 3;

/** Pairs listed on NSE's currency derivatives segment. JPYINR is quoted in rupees per 100 yen. */
export const DHAN_PAIRS = ['USDINR', 'EURINR', 'GBPINR', 'JPYINR', 'EURUSD', 'GBPUSD', 'USDJPY'] as const;

export type DhanContract = {
  symbol: string;
  securityId: string;
  tradingSymbol: string;
  displayName: string;
  /** YYYY-MM-DD (IST). */
  expiry: string;
  tickSize: string;
  pricePrecision: number;
  lotSize: string;
};

/** Minimal RFC 4180 line splitter (the scrip master has no embedded newlines). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(field); field = ''; }
    else field += c;
  }
  out.push(field);
  return out;
}

/**
 * Picks, per pair, the monthly future with the nearest expiry after `today` (IST date). The contract
 * is dropped on its expiry day, when NSE stops trading it at noon and liquidity has already moved on.
 */
export function frontMonthContracts(csv: string, today: string): Map<string, DhanContract> {
  const lines = csv.split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? '').map(h => h.trim());
  const col = (name: string) => header.indexOf(name);
  const idx = {
    exch: col('EXCH_ID'), segment: col('SEGMENT'), id: col('SECURITY_ID'), instrument: col('INSTRUMENT'),
    underlying: col('UNDERLYING_SYMBOL'), symbolName: col('SYMBOL_NAME'), display: col('DISPLAY_NAME'),
    lot: col('LOT_SIZE'), expiry: col('SM_EXPIRY_DATE'), tick: col('TICK_SIZE'), flag: col('EXPIRY_FLAG'),
  };
  if (Object.values(idx).some(i => i < 0)) throw new ProviderUnavailableError('Dhan instrument list has an unexpected header');

  const pairs = new Set<string>(DHAN_PAIRS);
  const best = new Map<string, DhanContract>();
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const f = splitCsvLine(line);
    const underlying = f[idx.underlying]?.trim() ?? '';
    if (f[idx.exch] !== 'NSE' || f[idx.segment] !== 'C' || f[idx.instrument] !== 'FUTCUR' || f[idx.flag] !== 'M' || !pairs.has(underlying)) continue;
    const expiry = f[idx.expiry]?.slice(0, 10) ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || expiry <= today) continue;
    const current = best.get(underlying);
    if (current && current.expiry <= expiry) continue;
    // Dhan publishes currency tick sizes in hundredths of the quote unit: 0.25 → 0.0025 rupees.
    let tickSize: string;
    try { tickSize = normalizeDecimal((Number(f[idx.tick]) / 100).toFixed(8)); } catch { continue; }
    if (!(Number(tickSize) > 0)) continue;
    best.set(underlying, {
      symbol: underlying,
      securityId: f[idx.id]!.trim(),
      tradingSymbol: f[idx.symbolName]?.trim() ?? '',
      displayName: f[idx.display]?.trim() ?? '',
      expiry,
      tickSize,
      pricePrecision: decimalPlaces(tickSize),
      lotSize: normalizeDecimal(String(Number(f[idx.lot]) || 1)),
    });
  }
  return best;
}

export function contractToInstrument(c: DhanContract): Instrument {
  return {
    exchange: FOREX,
    symbol: c.symbol,
    baseAsset: c.symbol.slice(0, 3),
    quoteAsset: c.symbol.slice(3),
    marketType: 'FUTURES',
    pricePrecision: c.pricePrecision,
    quantityPrecision: 0,
    tickSize: c.tickSize,
    stepSize: '1',
    isActive: true,
    metadata: {
      source: 'DHAN',
      venue: 'NSE',
      exchangeSegment: DHAN_SEGMENT,
      securityId: c.securityId,
      contract: c.tradingSymbol,
      contractName: c.displayName,
      expiry: c.expiry,
      lotSize: c.lotSize,
      ...(c.symbol === 'JPYINR' && { priceUnit: 'INR per 100 JPY' }),
    },
  };
}

type Loader = () => Promise<string>;

/** Cached front-month map shared by the REST provider and the live feed. Keeps the last good map on failure. */
export class DhanContractBook {
  private map: Map<string, DhanContract> | null = null;
  private loadedAt = 0;
  private loadedFor = '';
  private inflight: Promise<Map<string, DhanContract>> | null = null;

  constructor(private readonly options: { load: Loader; now?: () => number; maxAgeMs?: number; log?: (message: string, error?: unknown) => void }) {}

  async contracts(): Promise<Map<string, DhanContract>> {
    const now = this.now();
    const fresh = this.map && now - this.loadedAt < (this.options.maxAgeMs ?? 6 * 3_600_000) && this.loadedFor === istDate(now);
    if (fresh) return this.map!;
    this.inflight ??= this.reload(now).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async contract(symbol: string): Promise<DhanContract> {
    const contract = (await this.contracts()).get(symbol);
    if (!contract) throw new ProviderUnavailableError(`Dhan lists no current ${symbol} futures contract`);
    return contract;
  }

  private async reload(now: number) {
    const today = istDate(now);
    try {
      const map = frontMonthContracts(await this.options.load(), today);
      if (!map.size) this.options.log?.(`Dhan instrument list has no unexpired NSE currency futures after ${today}`);
      this.map = map;
      this.loadedAt = now;
      this.loadedFor = today;
      return map;
    } catch (error) {
      if (this.map) {
        this.options.log?.('Refreshing Dhan contracts failed; keeping the unexpired ones', error);
        this.map = new Map([...this.map].filter(([, c]) => c.expiry > today));
        this.loadedAt = now - (this.options.maxAgeMs ?? 6 * 3_600_000) + 300_000; // retry in 5 minutes, not on every call
        this.loadedFor = today;
        return this.map;
      }
      throw error instanceof ProviderUnavailableError ? error : new ProviderUnavailableError(`Dhan instrument list unavailable: ${error instanceof Error ? error.message : error}`);
    }
  }

  private now() { return (this.options.now ?? Date.now)(); }
}
