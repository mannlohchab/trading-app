import { ProviderUnavailableError } from '../../application/errors';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export type DhanCredentials = { clientId: string; accessToken: string };

/** Dhan's published limits: Market Quote 1 request/second, other Data APIs 5/second. */
type Bucket = 'quote' | 'data';
const GAP_MS: Record<Bucket, number> = { quote: 1_050, data: 210 };

const AUTH_CODES = new Set(['DH-901', '807', '808', '809', '810']);
const NOT_SUBSCRIBED = new Set(['DH-902', '806']);
const RATE_LIMITED = new Set(['DH-904', '805', 'RL001']);

/** Small JSON client for api.dhan.co/v2 with per-endpoint pacing and a cooldown after rate limits. */
export class DhanHttp {
  private nextSlot: Record<Bucket, number> = { quote: 0, data: 0 };
  private blockedUntil = 0;

  constructor(private readonly options: DhanCredentials & {
    baseUrl?: string;
    fetch?: Fetcher;
    timeoutMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {}

  async post<T>(path: string, body: unknown, bucket: Bucket): Promise<T> {
    await this.slot(bucket);
    const now = this.now();
    if (now < this.blockedUntil) throw new ProviderUnavailableError('Dhan cooldown after an error', this.blockedUntil - now);

    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? 'https://api.dhan.co/v2'}${path}`, {
        method: 'POST',
        headers: {
          'access-token': this.options.accessToken,
          'client-id': this.options.clientId,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError(`Dhan request failed: ${error instanceof Error ? error.message : error}`);
    }

    let json: any;
    try { json = await response.json(); } catch (error) {
      if (response.ok) throw new ProviderUnavailableError(`Dhan response could not be read: ${error instanceof Error ? error.message : error}`);
      json = null;
    }
    const failed = json?.status === 'failure' || json?.status === 'failed';
    if (response.ok && !failed) return json as T;

    // Two error shapes: {errorCode, errorMessage} and, from the market quote API, {data: {"808": "message"}, status: "failed"}.
    const dataError = failed && json?.data && typeof json.data === 'object' ? Object.entries(json.data).find(([k]) => /^\d{3}$/.test(k)) : undefined;
    const code = String(json?.errorCode ?? json?.data?.errorCode ?? dataError?.[0] ?? response.status);
    const message = String(json?.errorMessage ?? json?.remarks ?? json?.data?.errorMessage ?? dataError?.[1] ?? '').slice(0, 200);
    if (response.status === 429 || RATE_LIMITED.has(code)) {
      this.blockedUntil = this.now() + 2_000;
      throw new ProviderUnavailableError(`Dhan rate limited (${code})`, 2_000);
    }
    if (response.status === 401 || AUTH_CODES.has(code)) {
      this.blockedUntil = this.now() + 60_000; // a bad token stays bad: don't hammer Dhan with it
      throw new ProviderUnavailableError(`Dhan rejected the access token (${code}${message ? `: ${message}` : ''}). Generate a new one on web.dhan.co and update DHAN_ACCESS_TOKEN.`, 60_000);
    }
    if (NOT_SUBSCRIBED.has(code)) {
      this.blockedUntil = this.now() + 60_000;
      throw new ProviderUnavailableError(`This Dhan account has no Data API subscription (${code}).`, 60_000);
    }
    throw new ProviderUnavailableError(`Dhan rejected the request (${response.status} ${code}${message ? `: ${message}` : ''})`);
  }

  /** Reserves the next free slot for `bucket` and waits for it, so callers queue rather than trip the limit. */
  private async slot(bucket: Bucket) {
    const now = this.now();
    const at = Math.max(now, this.nextSlot[bucket]);
    this.nextSlot[bucket] = at + GAP_MS[bucket];
    if (at > now) await (this.options.sleep ?? Bun.sleep)(at - now);
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

/** The client id is also inside Dhan's access token (a JWT); used when DHAN_CLIENT_ID is not set. */
export function clientIdFromToken(token: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return typeof payload?.dhanClientId === 'string' && payload.dhanClientId ? payload.dhanClientId : undefined;
  } catch {
    return undefined;
  }
}

/** Expiry (Unix ms) of a Dhan access token, if it carries one. */
export function tokenExpiry(token: string): number | undefined {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'))?.exp;
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}
