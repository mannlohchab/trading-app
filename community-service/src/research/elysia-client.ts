// The Elysia API as seen from this service: it checks symbols against the market data and writes
// the daily research note. Calls carry the shared secret.
import type { InstrumentResolver } from '../service';
import type { ResearchNote, ResearchSource } from './daily-research';

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export class ElysiaClient implements InstrumentResolver, ResearchSource {
  /** Symbols that resolved, kept for a few minutes: a busy thread about one pair asks once. */
  private readonly known = new Map<string, { value: { exchange: string; symbol: string }; until: number }>();

  constructor(private readonly options: { baseUrl: string; secret: string; fetch?: Fetcher; timeoutMs?: number; now?: () => number }) {}

  private async get(path: string, timeoutMs: number): Promise<Response> {
    return (this.options.fetch ?? fetch)(`${this.options.baseUrl}${path}`, {
      headers: { 'x-internal-secret': this.options.secret, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async resolve(symbol: string, exchange?: string) {
    const now = (this.options.now ?? Date.now)();
    const key = `${exchange?.trim().toUpperCase() ?? ''}:${symbol}`;
    const hit = this.known.get(key);
    if (hit && hit.until > now) return hit.value;

    const query = new URLSearchParams({ symbol, ...(exchange && { exchange }) });
    const response = await this.get(`/internal/v1/community/instruments/resolve?${query}`, this.options.timeoutMs ?? 5000);
    if (!response.ok) throw new Error(`The TradingGurukul API answered ${response.status} to a symbol check`);
    const { instrument } = (await response.json()) as { instrument: { exchange: string; symbol: string } | null };
    if (instrument) {
      if (this.known.size > 5000) this.known.clear();
      this.known.set(key, { value: instrument, until: now + 5 * 60_000 });
    }
    return instrument;
  }

  async fetch(day: string): Promise<ResearchNote | null> {
    // Writing the note can include a model call.
    const response = await this.get(`/internal/v1/community/daily-research?day=${encodeURIComponent(day)}`, 240_000);
    if (response.status === 503) return null;
    if (!response.ok) throw new Error(`The TradingGurukul API answered ${response.status} to the daily research request`);
    const note = (await response.json()) as ResearchNote;
    return Array.isArray(note.parts) ? note : null;
  }
}
