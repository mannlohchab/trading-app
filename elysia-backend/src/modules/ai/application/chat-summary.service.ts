// ChatSummaryService: rolls up messages older than the history window into a stored summary.
// Called after each turn; never throws (logs on error).
import { fitMessages, SUMMARY_LIMITS, summaryInput, cleanSummary } from '../domain/chat-summary';
import type { ChatRecallRepository, Summarise } from './memory-ports';

export class ChatSummaryService {
  // Track in-flight update calls per conversation so concurrent calls return false immediately.
  private readonly running = new Set<string>();

  constructor(
    private readonly deps: {
      recall: ChatRecallRepository;
      summarise: Summarise;
      log?: (message: string, error?: unknown) => void;
    },
  ) {}

  /** The stored summary text for a conversation, or null. Never throws. */
  async get(conversationId: string): Promise<string | null> {
    try {
      const row = await this.deps.recall.getSummary(conversationId);
      return row?.summary ?? null;
    } catch (err) {
      this.deps.log?.('ChatSummaryService.get failed', err);
      return null;
    }
  }

  /**
   * Called after a turn. Fetches unsummarised messages (those older than the last keepLast that
   * the stored summary doesn't cover yet). When there are at least minNew, asks `summarise` to
   * fold them into the previous summary and stores the result.
   * Returns true when a new summary was stored, false otherwise. Never throws.
   */
  async update(conversationId: string): Promise<boolean> {
    // One run at a time per conversation.
    if (this.running.has(conversationId)) return false;
    this.running.add(conversationId);
    try {
      return await this._update(conversationId);
    } catch (err) {
      this.deps.log?.('ChatSummaryService.update failed', err);
      return false;
    } finally {
      this.running.delete(conversationId);
    }
  }

  private async _update(conversationId: string): Promise<boolean> {
    const existing = await this.deps.recall.getSummary(conversationId);
    const after = existing?.through ?? null;

    const messages = await this.deps.recall.unsummarised(conversationId, {
      after,
      keepLast: SUMMARY_LIMITS.keepLast,
      limit: SUMMARY_LIMITS.batch,
    });

    if (messages.length < SUMMARY_LIMITS.minNew) return false;

    // Only use the messages that fit in the input budget.
    const fitted = fitMessages(messages);
    if (fitted.length === 0) return false;

    const input = summaryInput(existing?.summary ?? null, fitted);
    const raw = await this.deps.summarise(input);
    const summary = cleanSummary(raw);
    if (!summary) return false;

    // `through` is the createdAt of the last message that fitted.
    const through = fitted[fitted.length - 1]!.createdAt;
    await this.deps.recall.setSummary(conversationId, summary, through);
    return true;
  }
}
