// Mem0 as the assistant's long-term memory: the hosted Platform (https://api.mem0.ai) or a
// self-hosted Mem0 REST server (any other MEM0_BASE_URL). The two speak different paths and auth
// headers; the self-hosted key must be the server's ADMIN_API_KEY, because deleting all of a
// user's memories is an admin call there.
// Explicit saves use infer:false so the checked sentence is stored as written and the tool gets an
// id immediately. User messages are also sent with infer:true, which extracts facts in the background.
// Reads filter on user_id only: pairing it with agent_id returns nothing for extracted facts, because
// Mem0 attributes each fact to the speaker.
import type { Memory } from '../domain/memory';
import type { MemoryRepository } from '../application/ports';

export type Mem0Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_BASE_URL = 'https://api.mem0.ai';
/** True for a self-hosted Mem0 server: any base URL that is not the hosted Platform. */
export const isSelfHostedMem0 = (baseUrl?: string) => {
  const raw = baseUrl?.trim();
  if (!raw) return false;
  try { return new URL(raw).hostname !== new URL(DEFAULT_BASE_URL).hostname; } catch { return true; }
};
/** Groups this app's facts in the Mem0 dashboard. Not used as a read filter. */
const APP_ID = 'tradinggurukul';
/** How many memories settings and the remember cap see. Mem0 allows at most 200 per page. */
const LIST_PAGE_SIZE = 100;
/** Facts placed in the prompt for one message. */
const SEARCH_TOP_K = 10;
/** A chat message can be far longer than a stored fact; Mem0 only needs the opening. */
const OBSERVE_MAX_CHARS = 8_000;
/** A self-hosted server extracts facts inside the request, with an LLM call or two. */
const OBSERVE_TIMEOUT_MS = 60_000;

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);

const rowsOf = (json: unknown): Row[] => {
  if (Array.isArray(json)) return json.filter(isRow);
  if (isRow(json) && Array.isArray(json.results)) return json.results.filter(isRow);
  return [];
};

const textOf = (row: Row): string => {
  const data = isRow(row.data) ? row.data : undefined;
  const memory = data?.memory ?? row.memory;
  return typeof memory === 'string' ? memory.trim() : '';
};

const whenOf = (row: Row): Date => {
  const raw = row.created_at ?? row.createdAt;
  const time = typeof raw === 'string' || typeof raw === 'number' ? new Date(raw) : new Date(0);
  return Number.isNaN(time.getTime()) ? new Date(0) : time;
};

const memoryOf = (row: Row): Memory | undefined => {
  const content = textOf(row);
  if (typeof row.id !== 'string' || !row.id || !content) return undefined;
  return { id: row.id, content, createdAt: whenOf(row) };
};

export class Mem0MemoryRepository implements MemoryRepository {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetch: Mem0Fetcher;
  private readonly timeoutMs: number;
  private readonly selfHosted: boolean;

  constructor(options: { apiKey: string; baseUrl?: string; fetch?: Mem0Fetcher; timeoutMs?: number }) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/$/, '');
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.selfHosted = isSelfHostedMem0(options.baseUrl);
  }

  async list(userId: string): Promise<Memory[]> {
    const { json } = this.selfHosted
      ? await this.call('GET', `/memories?user_id=${encodeURIComponent(userId)}&top_k=${LIST_PAGE_SIZE}`)
      : await this.call('POST', `/v3/memories/?page=1&page_size=${LIST_PAGE_SIZE}`, { filters: { user_id: userId } });
    return rowsOf(json)
      .map(memoryOf)
      .filter((m): m is Memory => !!m)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  async search(userId: string, query: string): Promise<Memory[]> {
    const { json } = await this.call('POST', this.selfHosted ? '/search' : '/v3/memories/search/', {
      query,
      filters: { user_id: userId },
      top_k: SEARCH_TOP_K,
    });
    return rowsOf(json)
      .filter(row => row.user_id === undefined || row.user_id === userId)
      .map(memoryOf)
      .filter((m): m is Memory => !!m);
  }

  async add(userId: string, content: string): Promise<Memory> {
    const { json } = await this.call('POST', this.addPath(), this.addBody(userId, content, false));
    const saved = rowsOf(json).map(memoryOf).find((m): m is Memory => !!m);
    if (!saved) throw new Error('Mem0 did not return an id for the saved memory.');
    // The self-hosted add result has no timestamp; the fact was created just now.
    const createdAt = saved.createdAt.getTime() === 0 ? new Date() : saved.createdAt;
    return { ...saved, content, createdAt };
  }

  /** Sends the user message only. infer:true returns once the extraction is queued. */
  async observe(userId: string, content: string): Promise<void> {
    const text = content.trim().slice(0, OBSERVE_MAX_CHARS);
    if (!text) return;
    await this.call('POST', this.addPath(), this.addBody(userId, text, true), this.selfHosted ? OBSERVE_TIMEOUT_MS : undefined);
  }

  private addPath() {
    return this.selfHosted ? '/memories' : '/v3/memories/add/';
  }

  /** The self-hosted server has no app_id field; it goes in metadata there. */
  private addBody(userId: string, content: string, infer: boolean) {
    const messages = [{ role: 'user', content }];
    return this.selfHosted
      ? { messages, user_id: userId, metadata: { app_id: APP_ID }, infer }
      : { messages, user_id: userId, app_id: APP_ID, infer };
  }

  async remove(userId: string, id: string): Promise<boolean> {
    if (!id.trim()) return false;
    const path = this.selfHosted ? `/memories/${encodeURIComponent(id)}` : `/v1/memories/${encodeURIComponent(id)}/`;
    const got = await this.call('GET', path);
    if (got.status === 404) return false;
    const row = isRow(got.json) ? got.json : undefined;
    // A missing owner is treated as not ours: never delete a memory we cannot attribute.
    if (row?.user_id !== userId) return false;
    await this.call('DELETE', path);
    return true;
  }

  async removeAll(userId: string): Promise<number> {
    const existing = await this.list(userId);
    if (existing.length === 0) return 0;
    await this.call('DELETE', `${this.selfHosted ? '/memories' : '/v1/memories/'}?user_id=${encodeURIComponent(userId)}`);
    return existing.length;
  }

  private async call(method: string, path: string, body?: unknown, timeoutMs = this.timeoutMs): Promise<{ status: number; json: unknown }> {
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(this.selfHosted ? { 'X-API-Key': this.apiKey } : { Authorization: `Token ${this.apiKey}` }),
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json: unknown = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = text; }
    }
    if (!response.ok) {
      if (response.status === 404) return { status: 404, json: null };
      const detail = typeof json === 'string' ? json : JSON.stringify(json);
      throw new Error(`Mem0 ${method} ${path.split('?')[0]} failed (${response.status}): ${detail.slice(0, 180)}`);
    }
    return { status: response.status, json };
  }
}
