// tradinggurukul.ai, the community's first account, posts one research thread per UTC day: a lead post
// (shown under "Editors' picks") with the rest of the note as replies beneath it. The note itself
// is written by the Elysia API, which has the market data, the news and the AI model; this module
// decides when to ask for it and makes sure a day is never posted twice.
import { checkBody, LIMITS } from '../domain/rules';
import type { CommunityRepository } from '../repository';

export const SYSTEM_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  username: 'tradinggurukul.ai',
  displayName: 'TradingGurukul AI',
  /** A path on the web app's own origin. */
  avatarUrl: '/brand/tradinggurukul-logo.png',
} as const;

const WELCOME = [
  'Welcome to the TradingGurukul community.',
  '',
  'Share a setup, a level you are watching or a chart, with photos or a short video. Tag a symbol and it opens on the chart in one tap. Reply to start a thread, follow the traders you learn from.',
  '',
  'I post a research note here every day: what moved, where the volume went and the headlines behind it.',
].join('\n');

export type ResearchNote = {
  /** The lead post first, then the replies that continue it. */
  parts: string[];
  /** Instrument the lead post is tagged with, already checked by the API. */
  symbol?: string | null;
  exchange?: string | null;
};

export interface ResearchSource {
  /** The note for a UTC day (YYYY-MM-DD), or null while there is not enough market data to write one. */
  fetch(day: string): Promise<ResearchNote | null>;
}

export type ResearchResult =
  | { status: 'posted'; day: string; postId: string; parts: number }
  | { status: 'exists'; day: string; postId: string | null }
  | { status: 'unavailable' | 'not-due' | 'disabled'; day: string; reason?: string };

type Log = (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>) => void;

const MAX_PARTS = 6;
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class DailyResearch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private inflight: Promise<ResearchResult> | null = null;

  constructor(private readonly deps: {
    repo: CommunityRepository;
    source: ResearchSource;
    enabled: boolean;
    /** Hour of the UTC day after which that day's note is posted. */
    hourUtc: number;
    now?: () => number;
    log?: Log;
  }) {}

  private now() { return (this.deps.now ?? Date.now)(); }

  /** Creates the tradinggurukul.ai account and, in an empty community, its welcome post. */
  ensureAccount(): void {
    const { repo } = this.deps;
    repo.upsertUser({ ...SYSTEM_USER, verified: true, isSystem: true });
    if (repo.countPostsSince(SYSTEM_USER.id, 0, false) === 0) {
      repo.createPost({ authorId: SYSTEM_USER.id, parentId: null, rootId: null, body: WELCOME, exchange: null, symbol: null, mediaIds: [], editorsPick: true });
    }
  }

  /** Posts today's note if it is time and it has not been posted. Safe to call as often as you like. */
  async tick(): Promise<ResearchResult> {
    const now = this.now();
    const day = utcDay(now);
    if (!this.deps.enabled) return { status: 'disabled', day };
    if (new Date(now).getUTCHours() < this.deps.hourUtc) return { status: 'not-due', day };
    return this.run({ day });
  }

  /** Posts the note for `day` (today by default). With `force`, replaces a note already posted for that day. */
  run(input: { day?: string; force?: boolean } = {}): Promise<ResearchResult> {
    // One at a time: a second caller gets the result of the run in progress.
    this.inflight ??= this.post(input.day ?? utcDay(this.now()), !!input.force).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async post(day: string, force: boolean): Promise<ResearchResult> {
    const { repo } = this.deps;
    const existing = repo.researchRun(day);
    if (existing && !force) return { status: 'exists', day, postId: existing.postId };

    let note: ResearchNote | null;
    try {
      note = await this.deps.source.fetch(day);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.deps.log?.('warn', 'Daily research is not available yet', { day, reason });
      return { status: 'unavailable', day, reason };
    }
    const parts = (note?.parts ?? [])
      .map(part => checkBody(String(part), LIMITS.postBody, 'Post'))
      .flatMap(check => (check.ok ? [check.text] : []))
      .slice(0, MAX_PARTS);
    if (!note || !parts.length) return { status: 'unavailable', day, reason: 'No market data to write from yet.' };

    const postId = repo.transaction(() => {
      if (existing?.postId) repo.deletePost(existing.postId);
      if (existing) repo.forgetResearchRun(day);
      const lead = repo.createPost({
        authorId: SYSTEM_USER.id, parentId: null, rootId: null, body: parts[0]!, mediaIds: [], editorsPick: true,
        exchange: note.symbol && note.exchange ? note.exchange : null, symbol: note.symbol && note.exchange ? note.symbol : null,
      });
      for (const part of parts.slice(1)) {
        repo.createPost({ authorId: SYSTEM_USER.id, parentId: lead, rootId: lead, body: part, exchange: null, symbol: null, mediaIds: [] });
      }
      repo.recordResearchRun(day, lead);
      return lead;
    });
    this.deps.log?.('info', 'Daily research posted', { day, postId, parts: parts.length });
    return { status: 'posted', day, postId, parts: parts.length };
  }

  /**
   * Checks now and then every `everyMs`: the note goes out as soon as the day is due and the API
   * can write it. While the API cannot (it is still starting, or has no market data yet), the
   * next check comes sooner: after `retryMs`, doubling up to `everyMs`.
   */
  start(everyMs = 10 * 60_000, retryMs = 15_000): void {
    if (!this.deps.enabled || this.running) return;
    this.running = true;
    let retry = retryMs;
    const check = async () => {
      let delay = everyMs;
      try {
        const result = await this.tick();
        if (result.status === 'unavailable') {
          delay = Math.min(retry, everyMs);
          retry = Math.min(retry * 2, everyMs);
        } else {
          retry = retryMs;
        }
      } catch (error) {
        this.deps.log?.('error', 'Daily research check failed', { error: error instanceof Error ? error.message : String(error) });
      }
      if (this.running) this.timer = setTimeout(check, delay);
    };
    void check();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
