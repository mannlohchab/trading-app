// Client for TrueData's historical REST API (history.truedata.in). It logs in at auth.truedata.in
// for a Bearer token (renewed before it expires, and once more if a request is refused), paces
// requests, and parses the CSV bars. The password stays server-side and is never logged.
import { ProviderUnavailableError } from '../../application/errors';
import { IST_OFFSET_MS, parseIstDateTime } from '../ist-time';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export type TrueDataLogin = { user: string; password: string };

export const TRUEDATA_AUTH_URL = 'https://auth.truedata.in/token';
export const TRUEDATA_HISTORY_URL = 'https://history.truedata.in';

/** A bar as TrueData serves it: `time` is the bar's start (Unix ms), prices as numbers. */
export type TrueDataBar = { time: number; open: number; high: number; low: number; close: number; volume: number };

const GAP_MS = 200;
/** Renew the token this long before TrueData says it expires. */
const TOKEN_MARGIN_MS = 60_000;

/** "yyMMddTHH:mm:ss" in IST, the request format of getbars. */
export function trueDataTime(ms: number): string {
  const iso = new Date(ms + IST_OFFSET_MS).toISOString();
  return `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 19)}`;
}

/** Splits CSV bars ("timestamp,open,high,low,close,volume,oi" plus rows) into bars, oldest first. */
export function parseBarsCsv(text: string): TrueDataBar[] {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0]!.toLowerCase().split(',').map(h => h.trim());
  const col = (name: string, fallback: number) => {
    const i = header.indexOf(name);
    return i === -1 ? fallback : i;
  };
  const at = { time: col('timestamp', 0), open: col('open', 1), high: col('high', 2), low: col('low', 3), close: col('close', 4), volume: col('volume', 5) };
  const bars: TrueDataBar[] = [];
  for (const line of lines.slice(1)) {
    const f = line.split(',');
    const time = parseIstDateTime(f[at.time] ?? '');
    const [open, high, low, close] = [at.open, at.high, at.low, at.close].map(i => Number(f[i]));
    const volume = Number(f[at.volume] || 0);
    if (time === null || ![open, high, low, close, volume].every(Number.isFinite)) continue;
    bars.push({ time, open: open!, high: high!, low: low!, close: close!, volume: Math.max(0, volume) });
  }
  return bars.sort((a, b) => a.time - b.time);
}

export class TrueDataHttp {
  private token: { value: string; expiresAt: number } | null = null;
  private pendingLogin: Promise<string> | null = null;
  private nextSlot = 0;
  private blockedUntil = 0;
  private blockReason = '';

  constructor(private readonly options: TrueDataLogin & {
    authUrl?: string;
    historyUrl?: string;
    fetch?: Fetcher;
    timeoutMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    /** Normal events (a successful login). */
    info?: (message: string) => void;
  }) {}

  /** Bars for `tdSymbol` between `from` and `to` (Unix ms). `interval` is "1min", "5min", …, "60min" or "eod". */
  async bars(tdSymbol: string, interval: string, from: number, to: number): Promise<TrueDataBar[]> {
    // from/to are sent as TrueData's own clients send them (digits, T and colons, unencoded).
    const query = `symbol=${encodeURIComponent(tdSymbol)}&from=${trueDataTime(from)}&to=${trueDataTime(to)}&response=csv&interval=${encodeURIComponent(interval)}`;
    const text = await this.get(`/getbars?${query}`);
    if (/^(No data exists|Symbol does not exist)/i.test(text.trim())) return [];
    if (/^Invalid parameter/i.test(text.trim())) throw new ProviderUnavailableError(`TrueData rejected the request: ${text.trim().slice(0, 200)}`);
    return parseBarsCsv(text);
  }

  private async get(path: string, retried = false): Promise<string> {
    this.assertNotBlocked();
    const token = await this.accessToken();
    await this.slot();
    let response: Response;
    try {
      response = await this.fetcher()(`${this.options.historyUrl ?? TRUEDATA_HISTORY_URL}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError(`TrueData request failed: ${error instanceof Error ? error.message : error}`);
    }
    const text = await response.text().catch(() => '');
    if (response.status === 429 || /quota exceeded/i.test(text)) {
      this.block(2_000, 'TrueData rate limit');
      throw new ProviderUnavailableError('TrueData rate limited', 2_000);
    }
    if (response.status === 401 || /Authorization has been denied/i.test(text)) {
      // The token may have been revoked early (e.g. a login elsewhere): log in again once.
      this.token = null;
      if (!retried) return this.get(path, true);
      this.block(60_000, 'TrueData refused the access token');
      throw new ProviderUnavailableError('TrueData refused the access token. Check TRUEDATA_USER, TRUEDATA_PASSWORD and the historical-data subscription.', 60_000);
    }
    if (!response.ok) throw new ProviderUnavailableError(`TrueData HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    return text;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now()) return this.token.value;
    this.pendingLogin ??= this.login().finally(() => { this.pendingLogin = null; });
    return this.pendingLogin;
  }

  private async login(): Promise<string> {
    const body = new URLSearchParams({ username: this.options.user, password: this.options.password, grant_type: 'password' });
    let response: Response;
    try {
      response = await this.fetcher()(this.options.authUrl ?? TRUEDATA_AUTH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError(`TrueData login failed: ${error instanceof Error ? error.message : error}`);
    }
    const json = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
    if (!response.ok || !json?.access_token) {
      const reason = String(json?.error_description ?? json?.error ?? `HTTP ${response.status}`).slice(0, 200);
      // Wrong credentials stay wrong: don't send them again for a minute.
      this.block(60_000, `TrueData login refused (${reason})`);
      throw new ProviderUnavailableError(`TrueData login refused (${reason}). Check TRUEDATA_USER and TRUEDATA_PASSWORD.`, 60_000);
    }
    const lifetimeMs = Math.max(60_000, (Number(json.expires_in) || 3_600) * 1000);
    this.token = { value: json.access_token, expiresAt: this.now() + lifetimeMs - TOKEN_MARGIN_MS };
    this.options.info?.(`Historical API login succeeded (token valid for ${Math.round(lifetimeMs / 60_000)} min)`);
    return json.access_token;
  }

  private assertNotBlocked() {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new ProviderUnavailableError(`${this.blockReason}; retrying later`, wait);
  }

  private block(ms: number, reason: string) {
    this.blockedUntil = this.now() + ms;
    this.blockReason = reason;
  }

  /** Reserves the next free slot and waits for it, so concurrent callers queue instead of tripping the limit. */
  private async slot() {
    const now = this.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + GAP_MS;
    if (at > now) await (this.options.sleep ?? Bun.sleep)(at - now);
  }

  private fetcher(): Fetcher { return this.options.fetch ?? fetch; }
  private now() { return (this.options.now ?? Date.now)(); }
}
