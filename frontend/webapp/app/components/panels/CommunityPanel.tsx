// Community dock panel: the backend's community feed (posts about pairs), a composer, and likes.
// Read and written through the same endpoints as the mobile app.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { humanizeApiError } from "../../lib/api/client";
import {
  authorName,
  createPost,
  fetchFeed,
  mediaSrc,
  setPostLiked,
  type CommunityPost,
  type FeedTab,
} from "../../lib/api/community";
import { pairName } from "../../lib/api/market";
import { formatAgo } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { PanelHeader } from "./PanelHeader";

const TABS: { id: FeedTab; label: string }[] = [
  { id: "foryou", label: "For you" },
  { id: "following", label: "Following" },
  { id: "saved", label: "Saved" },
];

export function CommunityPanel({ onClose }: { onClose: () => void }) {
  const { symbol, setSymbol } = useTradingStore();
  const { toast } = useToast();
  const [tab, setTab] = useState<FeedTab>("foryou");
  const [thisPair, setThisPair] = useState(false);
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState("");
  const [tagPair, setTagPair] = useState(true);
  const [posting, setPosting] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setState("loading");
    fetchFeed({ tab, symbol: thisPair ? symbol : undefined, limit: 20 }, abort.signal)
      .then(({ posts, nextCursor }) => {
        setPosts(posts);
        setCursor(nextCursor);
        setState("ready");
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setError(humanizeApiError(err));
        setState("error");
      });
    return () => abort.abort();
  }, [tab, thisPair, symbol, attempt]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchFeed({ tab, symbol: thisPair ? symbol : undefined, cursor, limit: 20 });
      setPosts((list) => [...list, ...page.posts.filter((p) => !list.some((x) => x.id === p.id))]);
      setCursor(page.nextCursor);
    } catch (err) {
      toast({ tone: "error", title: "Couldn't load more posts", description: humanizeApiError(err) });
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, tab, thisPair, symbol, toast]);

  const submit = async () => {
    const content = draft.trim();
    if (!content || posting) return;
    setPosting(true);
    try {
      const post = await createPost(content, tagPair ? symbol : null);
      setDraft("");
      setPosts((list) => [post, ...list]);
      toast({ tone: "success", title: "Posted" });
    } catch (err) {
      toast({ tone: "error", title: "Couldn't post", description: humanizeApiError(err) });
    } finally {
      setPosting(false);
    }
  };

  const toggleLike = async (post: CommunityPost) => {
    const liked = !post.liked;
    // Optimistic; put it back if the request fails.
    setPosts((list) =>
      list.map((p) => (p.id === post.id ? { ...p, liked, likeCount: p.likeCount + (liked ? 1 : -1) } : p)),
    );
    try {
      await setPostLiked(post.id, liked);
    } catch (err) {
      setPosts((list) =>
        list.map((p) => (p.id === post.id ? { ...p, liked: post.liked, likeCount: post.likeCount } : p)),
      );
      toast({ tone: "error", title: "Couldn't update like", description: humanizeApiError(err) });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Community"
        onClose={onClose}
        actions={
          <label className="flex cursor-pointer items-center gap-1.5 text-label text-ex-muted">
            <input
              type="checkbox"
              checked={thisPair}
              onChange={(e) => setThisPair(e.target.checked)}
              className="size-3 accent-ex-accent"
            />
            This pair
          </label>
        }
      />
      <div role="tablist" aria-label="Feed" className="flex shrink-0 gap-1 border-b border-ex-border px-2 py-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`h-6 rounded px-2 text-label font-medium ${
              tab === t.id ? "bg-ex-panel-2 text-ex-text" : "text-ex-muted hover:text-ex-text"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="shrink-0 border-b border-ex-border p-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={`Share an idea${tagPair ? ` on ${pairName(symbol)}` : ""}…`}
          rows={2}
          maxLength={2000}
          aria-label="Write a post"
          className="w-full resize-none rounded border border-ex-border-strong bg-ex-panel p-2 text-label text-ex-text placeholder:text-ex-muted focus:border-ex-accent focus:outline-none"
        />
        <div className="mt-1.5 flex items-center justify-between">
          <label className="flex cursor-pointer items-center gap-1.5 text-micro text-ex-muted">
            <input type="checkbox" checked={tagPair} onChange={(e) => setTagPair(e.target.checked)} className="size-3 accent-ex-accent" />
            Tag {pairName(symbol)}
          </label>
          <Button size="sm" variant="primary" disabled={!draft.trim() || posting} onClick={() => void submit()}>
            {posting ? "Posting…" : "Post"}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state === "loading" ? (
          <p role="status" className="px-3 py-4 text-label text-ex-muted">
            Loading posts…
          </p>
        ) : state === "error" ? (
          <EmptyState
            title="Couldn't load the feed"
            description={error}
            action={{ label: "Try again", onClick: () => setAttempt((n) => n + 1) }}
          />
        ) : posts.length === 0 ? (
          <EmptyState
            title="No posts yet"
            description={thisPair ? `Nothing about ${pairName(symbol)} yet — start the thread.` : "Be the first to share an idea."}
          />
        ) : (
          <>
            <ul>
              {posts.map((post) => (
                <li key={post.id} className="border-b border-ex-border/60 px-3 py-2.5">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-label font-semibold text-ex-text">{authorName(post.author)}</span>
                    {post.isEditorsPick && (
                      <span className="shrink-0 rounded bg-ex-star/15 px-1 text-micro text-ex-star">Editors' pick</span>
                    )}
                    <span className="ml-auto shrink-0 font-mono text-micro text-ex-muted">
                      {formatAgo(new Date(post.createdAt).getTime())}
                    </span>
                  </div>
                  {post.content && <p className="mt-1 line-clamp-6 whitespace-pre-wrap break-words text-label text-ex-text">{post.content}</p>}
                  {/* Photos and video open in the thread on the Community page; here, a thumbnail. */}
                  {post.media?.[0] && (post.media[0].kind === "image" ? post.media[0].url : post.media[0].posterUrl) && (
                    <Link to={`/community/post/${post.id}`} className="relative mt-1.5 block overflow-hidden rounded-md border border-ex-border/60">
                      <img
                        src={mediaSrc(post.media[0].kind === "image" ? post.media[0].url : post.media[0].posterUrl)}
                        alt=""
                        loading="lazy"
                        className="max-h-40 w-full object-cover"
                      />
                      {post.media[0].kind === "video" && (
                        <span aria-hidden className="absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 text-micro text-white">▶ Video</span>
                      )}
                    </Link>
                  )}
                  <div className="mt-1.5 flex items-center gap-3 text-micro text-ex-muted">
                    <button
                      type="button"
                      aria-pressed={post.liked}
                      aria-label={post.liked ? "Unlike" : "Like"}
                      onClick={() => void toggleLike(post)}
                      className={`flex items-center gap-1 rounded px-1 py-0.5 hover:bg-ex-panel-2 ${post.liked ? "text-ex-down" : ""}`}
                    >
                      {post.liked ? "♥" : "♡"} {post.likeCount}
                    </button>
                    <Link to={`/community/post/${post.id}`} title="Open the thread" className="rounded px-1 py-0.5 hover:bg-ex-panel-2 hover:text-ex-text">
                      💬 {post.commentCount}
                    </Link>
                    {post.symbol && (
                      <button
                        type="button"
                        onClick={() => post.symbol && setSymbol(post.symbol)}
                        className="ml-auto rounded bg-ex-panel-2 px-1.5 py-0.5 font-mono text-micro text-ex-accent hover:bg-ex-hover"
                      >
                        {pairName(post.symbol)}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {cursor && (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="block w-full py-2.5 text-center text-label text-ex-accent hover:bg-ex-panel-2 disabled:opacity-50"
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
