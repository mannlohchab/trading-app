// A page of posts from the feed endpoint and the next ones on demand. Used by the main feed and
// by profiles; whatever is asked for (tab, symbol, author) is the key: a new key starts over.
import { useCallback, useEffect, useRef, useState } from "react";
import { humanizeApiError } from "../../lib/api/client";
import { fetchFeed, type CommunityPost, type FeedTab, type ProfileKind } from "../../lib/api/community";
import { useToast } from "../ui/Toast";
import type { UpdatePosts } from "./use-post-actions";

export type FeedQuery = { tab?: FeedTab; symbol?: string; author?: string; kind?: ProfileKind };

const PAGE_SIZE = 20;

export function useFeed(query: FeedQuery, enabled = true) {
  const { toast } = useToast();
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  const key = `${query.tab ?? ""}|${query.symbol ?? ""}|${query.author ?? ""}|${query.kind ?? ""}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    setStatus("loading");
    setCursor(null);
    fetchFeed({ ...queryRef.current, limit: PAGE_SIZE }, abort.signal)
      .then((page) => {
        setPosts(page.posts);
        setCursor(page.nextCursor);
        setStatus("ready");
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setError(humanizeApiError(err));
        setStatus("error");
      });
    return () => abort.abort();
  }, [key, attempt, enabled]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    const startedFor = keyRef.current;
    setLoadingMore(true);
    try {
      const page = await fetchFeed({ ...queryRef.current, cursor, limit: PAGE_SIZE });
      // The tab changed while this was loading: these posts belong to the old one.
      if (keyRef.current !== startedFor) return;
      setPosts((list) => [...list, ...page.posts.filter((p) => !list.some((x) => x.id === p.id))]);
      setCursor(page.nextCursor);
    } catch (err) {
      toast({ tone: "error", title: "Couldn't load more posts", description: humanizeApiError(err) });
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, toast]);

  const update = useCallback<UpdatePosts>((change) => {
    setPosts((list) => list.flatMap((p) => change(p) ?? []));
  }, []);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { posts, setPosts, status, error, retry, hasMore: !!cursor, loadMore, loadingMore, update };
}
