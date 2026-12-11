// The user's chats for the sidebar: list, paging, rename, delete, and which one is answering now.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { humanizeApiError } from "../api/client";
import { deleteConversation, listConversations, renameConversation, type Conversation } from "./api";

interface ChatsState {
  items: Conversation[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** The conversation whose reply is streaming, for the sidebar's dot. */
  streamingId: string | null;
  setStreamingId: (id: string | null) => void;
}

const ChatsContext = createContext<ChatsState | null>(null);

export function ChatsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const loadingMore = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const page = await listConversations();
      setItems(page.conversations);
      setNext(page.nextBefore && page.conversations.length >= 30 ? page.nextBefore : null);
      setError(null);
    } catch (err) {
      setError(humanizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async () => {
    if (!next || loadingMore.current) return;
    loadingMore.current = true;
    try {
      const page = await listConversations(next);
      setItems((current) => [...current, ...page.conversations.filter((c) => !current.some((x) => x.id === c.id))]);
      setNext(page.nextBefore && page.conversations.length >= 30 ? page.nextBefore : null);
    } catch (err) {
      setError(humanizeApiError(err));
    } finally {
      loadingMore.current = false;
    }
  }, [next]);

  const rename = useCallback(async (id: string, title: string) => {
    const updated = await renameConversation(id, title);
    setItems((current) => current.map((c) => (c.id === id ? updated : c)));
  }, []);

  const remove = useCallback(async (id: string) => {
    await deleteConversation(id);
    setItems((current) => current.filter((c) => c.id !== id));
  }, []);

  const value = useMemo(
    () => ({ items, loading, error, hasMore: next !== null, refresh, loadMore, rename, remove, streamingId, setStreamingId }),
    [items, loading, error, next, refresh, loadMore, rename, remove, streamingId],
  );
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats(): ChatsState {
  const ctx = useContext(ChatsContext);
  if (!ctx) throw new Error("useChats must be used inside <ChatsProvider>");
  return ctx;
}
