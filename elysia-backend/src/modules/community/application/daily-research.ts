// Writes the research note that tradinggurukul.ai posts in the community every day. Every number in it
// comes straight from the market data; the model (when one is configured) only writes the short
// desk note at the top, from those same numbers, and a plain summary stands in when it can't.
import type { Clock } from './ports';

export type ResearchTicker = { symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string };
export type ResearchHeadline = { title: string; publisher: string };

export type ResearchNote = {
  day: string;
  /** The lead post first, then the replies that continue the thread. */
  parts: string[];
  /** Instrument the lead post is tagged with. */
  symbol: string | null;
  exchange: string | null;
  /** Which model wrote the desk note; null when the plain summary was used. */
  model: string | null;
};

export interface ResearchScriptLlm {
  complete(input: { system: string; user: string; signal?: AbortSignal }): Promise<{ text: string; model: string }>;
}

export type ResearchDeps = {
  /** The most traded pairs of the exchange the note covers, by 24h quote volume. */
  tickers: (limit: number) => Promise<ResearchTicker[]>;
  exchange: string;
  /** Quote asset of those pairs, cut from symbols for display ("BTCUSDT" → "BTC"). */
  quoteAsset: string;
  headlines?: (limit: number) => Promise<ResearchHeadline[]>;
  script?: ResearchScriptLlm;
  clock?: Clock;
};

const UNIVERSE = 60;
/** Fewer liquid pairs than this is not a market view worth posting. */
const MIN_PAIRS = 5;

export const RESEARCH_SYSTEM = [
  'You are the research desk of TradingGurukul, a trading app. Write the opening note of today\'s market research post.',
  'Use ONLY the facts provided. Never invent or estimate a price, percentage, level, event or headline that is not in them.',
  'Plain prose, 60 to 110 words, one or two short paragraphs. No markdown, no bullet points, no emojis, no title, no greeting, no sign-off.',
  'Say what the market did, what stands out, and one thing to watch. No investment advice and no calls to buy or sell.',
].join(' ');

const number = (value: string) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export function formatPrice(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 8;
  return value.toLocaleString('en-US', { minimumFractionDigits: digits === 0 ? 0 : 2, maximumFractionDigits: digits });
}

export function formatPercent(value: number): string {
  const fixed = value.toFixed(2);
  if (Number(fixed) === 0) return '0.00%';
  // A real minus sign, so "+1.20%" and "−1.20%" are the same width.
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}%`;
}

export function formatVolume(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(0)}K`;
  return `$${value.toFixed(0)}`;
}

type Row = { symbol: string; base: string; price: number; change: number; volume: number };

/** Dollar- and euro-pegged tokens trade heavily and never move: they say nothing about the market. */
const STABLECOINS = new Set(['USDC', 'USDT', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'BUSD', 'USD1', 'USDE', 'USDS', 'PYUSD', 'XUSD', 'BFUSD', 'RLUSD', 'EUR', 'EURI', 'AEUR', 'EURC']);
const isPegged = (r: Row) => STABLECOINS.has(r.base) || (Math.abs(r.price - 1) < 0.01 && Math.abs(r.change) < 0.3);

/** The facts every part of the note is built from. Null when there are too few pairs to say anything. */
export function researchFacts(tickers: ResearchTicker[], quoteAsset: string) {
  const rows: Row[] = tickers
    .map(t => ({
      symbol: t.symbol, base: t.symbol.endsWith(quoteAsset) ? t.symbol.slice(0, -quoteAsset.length) : t.symbol,
      price: number(t.lastPrice), change: number(t.priceChangePercent), volume: number(t.quoteVolume),
    }))
    .filter(r => r.price > 0 && r.volume > 0 && !isPegged(r))
    .sort((a, b) => b.volume - a.volume)
    .slice(0, UNIVERSE);
  if (rows.length < MIN_PAIRS) return null;
  const byChange = [...rows].sort((a, b) => b.change - a.change);
  const up = rows.filter(r => r.change > 0).length;
  return {
    rows,
    up,
    majors: ['BTC', 'ETH', 'SOL'].flatMap(base => rows.find(r => r.base === base) ?? []),
    gainers: byChange.filter(r => r.change > 0).slice(0, 5),
    losers: byChange.filter(r => r.change < 0).slice(-5).reverse(),
    leaders: rows.slice(0, 6),
    tone: up / rows.length >= 0.6 ? 'firm' : up / rows.length <= 0.4 ? 'soft' : 'mixed',
  } as const;
}

type Facts = NonNullable<ReturnType<typeof researchFacts>>;

const line = (r: Row) => `${r.base} ${formatPrice(r.price)} (${formatPercent(r.change)})`;

/** The opening paragraph when no model writes one. */
export function plainSummary(facts: Facts): string {
  const lead = facts.majors[0] ?? facts.leaders[0]!;
  const sentences = [
    `Risk appetite is ${facts.tone}: ${facts.up} of the ${facts.rows.length} most traded pairs are higher over 24 hours.`,
    `${lead.base} trades at ${formatPrice(lead.price)}, ${lead.change >= 0 ? 'up' : 'down'} ${Math.abs(lead.change).toFixed(2)}% on the day.`,
  ];
  const best = facts.gainers[0];
  const worst = facts.losers[0];
  if (best && worst) sentences.push(`${best.base} leads the liquid names (${formatPercent(best.change)}) while ${worst.base} lags (${formatPercent(worst.change)}).`);
  else if (best) sentences.push(`${best.base} leads the liquid names (${formatPercent(best.change)}).`);
  else if (worst) sentences.push(`${worst.base} is the weakest of the liquid names (${formatPercent(worst.change)}).`);
  return sentences.join(' ');
}

function factsForModel(day: string, facts: Facts, headlines: ResearchHeadline[]): string {
  return [
    `Date (UTC): ${day}`,
    `Breadth: ${facts.up} of the ${facts.rows.length} most traded pairs are up over 24h.`,
    `Majors: ${facts.majors.map(line).join('; ') || 'unavailable'}`,
    `Biggest 24h gainers among the most traded: ${facts.gainers.map(line).join('; ') || 'none'}`,
    `Biggest 24h losers among the most traded: ${facts.losers.map(line).join('; ') || 'none'}`,
    `Most traded by 24h volume: ${facts.leaders.map(r => `${r.base} ${formatVolume(r.volume)}`).join('; ')}`,
    headlines.length ? `Recent headlines:\n${headlines.map(h => `- ${h.title} (${h.publisher})`).join('\n')}` : 'Recent headlines: none available',
  ].join('\n');
}

/** A model's answer is used only if it reads like the note that was asked for. */
export function acceptDeskNote(text: string): string | null {
  const note = text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().replace(/^["“]|["”]$/g, '').trim();
  const words = note.split(/\s+/).filter(Boolean).length;
  if (words < 30 || words > 170) return null;
  if (/[*#`_]{2}|^\s*[-•*] /m.test(note)) return null;
  return note;
}

function title(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return `Daily Research · ${date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
}

export class DailyResearchWriter {
  /** A day's note is written once; the community service may ask again after a restart. */
  private readonly written = new Map<string, Promise<ResearchNote | null>>();

  constructor(private readonly deps: ResearchDeps) {}

  /** The note for a UTC day (YYYY-MM-DD), or null when there is not enough market data yet. */
  write(day: string): Promise<ResearchNote | null> {
    let pending = this.written.get(day);
    if (!pending) {
      pending = this.compose(day);
      this.written.set(day, pending);
      // "No data yet" and failures are not remembered: the next request tries again.
      void pending.then(note => { if (!note) this.written.delete(day); }, () => this.written.delete(day));
      for (const key of [...this.written.keys()].slice(0, -4)) this.written.delete(key);
    }
    return pending;
  }

  private async compose(day: string): Promise<ResearchNote | null> {
    const [tickers, headlines] = await Promise.all([
      this.deps.tickers(UNIVERSE).catch(() => [] as ResearchTicker[]),
      this.deps.headlines?.(6).catch(() => [] as ResearchHeadline[]) ?? Promise.resolve([] as ResearchHeadline[]),
    ]);
    const facts = researchFacts(tickers, this.deps.quoteAsset);
    if (!facts) return null;

    let deskNote: string | null = null;
    let model: string | null = null;
    if (this.deps.script) {
      try {
        const result = await this.deps.script.complete({ system: RESEARCH_SYSTEM, user: `Write today's note from these facts only:\n\n${factsForModel(day, facts, headlines)}` });
        deskNote = acceptDeskNote(result.text);
        if (deskNote) model = result.model;
        else console.warn('[community] daily research: the model answer was not usable; using the plain summary');
      } catch (error) {
        console.warn('[community] daily research: the model did not answer; using the plain summary:', error instanceof Error ? error.message : error);
      }
    }

    const at = (this.deps.clock?.now() ?? new Date()).toISOString().slice(11, 16);
    const lead = [
      title(day),
      '',
      deskNote ?? plainSummary(facts),
      '',
      facts.majors.length ? facts.majors.map(line).join(' · ') : facts.leaders.slice(0, 3).map(line).join(' · '),
      `Breadth: ${facts.up} of ${facts.rows.length} most traded ${this.deps.quoteAsset} pairs are up over 24h.`,
      '',
      `Research, not advice. Data: ${this.deps.exchange} spot, ${at} UTC.`,
    ].join('\n');

    const parts = [lead];
    const mover = (arrow: string) => (r: Row) => `${arrow} ${r.base}  ${formatPercent(r.change)}  at ${formatPrice(r.price)}`;
    if (facts.gainers.length || facts.losers.length) {
      parts.push(['Movers among the most traded pairs (24h)', '', ...facts.gainers.map(mover('▲')), ...(facts.gainers.length && facts.losers.length ? [''] : []), ...facts.losers.map(mover('▼'))].join('\n'));
    }
    parts.push(['Where the volume is (24h)', '', ...facts.leaders.map((r, i) => `${i + 1}. ${r.base}  ${formatVolume(r.volume)}  ·  ${formatPrice(r.price)} (${formatPercent(r.change)})`)].join('\n'));
    if (headlines.length) {
      parts.push(['Headlines on the desk', '', ...headlines.map(h => `• ${h.title.trim().slice(0, 220)} — ${h.publisher}`)].join('\n'));
    }

    const tagged = facts.majors[0] ?? facts.leaders[0]!;
    return { day, parts, symbol: tagged.symbol, exchange: this.deps.exchange, model };
  }
}
