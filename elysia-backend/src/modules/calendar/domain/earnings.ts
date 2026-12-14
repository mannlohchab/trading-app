export type EarningsEvent = {
  symbol: string; name: string | null; reportDate: string; fiscalEnd: string | null;
  epsEstimate: number | null; currency: string | null;
};

export type EarningsFeed = { items: EarningsEvent[]; source: string; sourceUrl: string; fetchedAt: string; stale: boolean };

export const EARNINGS_SOURCE = 'Alpha Vantage';
export const EARNINGS_SOURCE_URL = 'https://www.alphavantage.co/documentation/#earnings-calendar';

export class EarningsUnavailableError extends Error {
  readonly code = 'EARNINGS_UNAVAILABLE';
  constructor(message = 'The earnings calendar is temporarily unavailable. Please try again shortly.') { super(message); }
}

/** Minimal CSV line split with double-quote support. */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(c => c.trim());
}

const day = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** Parses the EARNINGS_CALENDAR CSV: symbol,name,reportDate,fiscalDateEnding,estimate,currency. */
export function parseEarningsCsv(text: string): EarningsEvent[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  const header = lines[0]?.split(',').map(h => h.trim().toLowerCase());
  if (!header || header[0] !== 'symbol' || !header.includes('reportdate')) throw new EarningsUnavailableError();
  const col = (name: string) => header.indexOf(name);
  const out: EarningsEvent[] = [];
  for (const line of lines.slice(1)) {
    const c = splitCsv(line);
    const symbol = c[col('symbol')], reportDate = day(c[col('reportdate')]);
    if (!symbol || !reportDate || symbol.length > 20) continue;
    const eps = Number(c[col('estimate')]);
    out.push({
      symbol, name: c[col('name')] || null, reportDate, fiscalEnd: day(c[col('fiscaldateending')]),
      epsEstimate: c[col('estimate')] && Number.isFinite(eps) ? eps : null, currency: c[col('currency')] || null,
    });
  }
  return out.sort((a, b) => a.reportDate.localeCompare(b.reportDate) || a.symbol.localeCompare(b.symbol));
}
