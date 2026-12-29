// Ports for the assistant's memory beyond facts and lessons: patterns noticed in the user's trades
// (insights) and what was said in earlier chats (recall, summaries). Storage and other modules sit
// behind these; see docs/plans/2026-12-29-ai-memory.md.
import type { Finding, Insight, InsightStatus, PatternTrade } from '../domain/insights';

/** The user's closed replay trades (non-voided), oldest first. Provided by the replay module. */
export interface TradeHistorySource {
  trades(userId: string): Promise<PatternTrade[]>;
}

export interface InsightRepository {
  /** Most recently updated first. */
  list(userId: string, options?: { status?: InsightStatus[] }): Promise<Insight[]>;
  /**
   * Makes the stored rows match `findings`, by key, in one transaction: a new key is inserted as
   * NEW; an existing key gets the new title, detail and evidence and keeps its status; a NEW or
   * CONFIRMED row whose key is no longer found is deleted (the trades stopped showing it). DISMISSED
   * rows are never deleted here, so a dismissed pattern is not raised again.
   * Returns the user's rows afterwards, most recently updated first.
   */
  sync(userId: string, findings: Finding[]): Promise<Insight[]>;
  /** Null when missing or owned by someone else. */
  setStatus(userId: string, id: string, status: InsightStatus): Promise<Insight | null>;
}

export type PastChatHit = { conversationId: string; title: string | null; messageId: string; role: 'USER' | 'ASSISTANT'; at: Date; snippet: string };
export type PastChatMessage = { id: string; role: 'USER' | 'ASSISTANT'; content: string; createdAt: Date };

/** Reading the user's earlier chats. Every method is scoped to the owner; deleted chats are never read. */
export interface ChatRecallRepository {
  /**
   * USER and ASSISTANT messages of the user's other chats whose text contains every word of
   * `query` (case-insensitive), newest first, at most two per chat, with a snippet around the match.
   */
  search(userId: string, options: { query: string; exceptConversationId?: string; limit: number }): Promise<PastChatHit[]>;
  /** The last `limit` messages of one chat, oldest first, with its summary. Null when missing or not this user's. */
  read(userId: string, conversationId: string, limit: number): Promise<{ title: string | null; summary: string | null; messages: PastChatMessage[] } | null>;
  getSummary(conversationId: string): Promise<{ summary: string; through: Date } | null>;
  /** Insert or replace the chat's row in ai_conversation_summaries. */
  setSummary(conversationId: string, summary: string, through: Date): Promise<void>;
  /**
   * USER and ASSISTANT messages created after `after` (all when null), leaving out the newest
   * `keepLast`; oldest first, at most `limit`.
   */
  unsummarised(conversationId: string, options: { after: Date | null; keepLast: number; limit: number }): Promise<PastChatMessage[]>;
}

/** One short model call that writes text; used for chat summaries. Throws when no model answers. */
export type Summarise = (input: { system: string; text: string }) => Promise<string>;
