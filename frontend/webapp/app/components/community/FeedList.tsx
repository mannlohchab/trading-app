// A list of posts in one card, divided by hairlines, with its loading, empty and error states.
// More posts load as the end of the list scrolls into view.
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { CommunityPost } from "../../lib/api/community";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import { PostCard } from "./PostCard";
import type { PostActions } from "./use-post-actions";

export function FeedList({
  posts,
  status,
  error,
  onRetry,
  hasMore,
  onLoadMore,
  loadingMore,
  actions,
  onReply,
  empty,
}: {
  posts: CommunityPost[];
  status: "loading" | "ready" | "error";
  error: string;
  onRetry: () => void;
  hasMore: boolean;
  onLoadMore: () => void;
  loadingMore: boolean;
  actions: PostActions;
  onReply: (post: CommunityPost) => void;
  empty: ReactNode;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const loadMore = useRef(onLoadMore);
  loadMore.current = onLoadMore;

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && loadMore.current(), { rootMargin: "600px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, posts.length]);

  if (status === "loading") return <FeedSkeleton />;
  if (status === "error") return <ErrorNote title="Couldn't load posts" message={error} onRetry={onRetry} />;
  if (!posts.length) return <p className="reveal-fade px-6 py-14 text-center text-body text-ex-muted">{empty}</p>;

  return (
    <>
      {/* The first screenful cascades in; later pages and new posts rise in without a delay. */}
      <ul className="divide-y divide-fg/[0.06]">
        {posts.map((post, i) => (
          <li key={post.id} className="reveal" style={i < 8 ? ({ "--i": i } as CSSProperties) : undefined}>
            <PostCard post={post} actions={actions} onReply={onReply} />
          </li>
        ))}
      </ul>
      {hasMore && (
        <div ref={sentinel} className="flex justify-center border-t border-fg/[0.06] py-4">
          <Button onClick={onLoadMore} disabled={loadingMore} className="rounded-full px-5">
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </>
  );
}

export function FeedSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <ul role="status" aria-label="Loading posts" className="divide-y divide-fg/[0.06]">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex gap-3 px-5 py-4 max-sm:gap-2.5 max-sm:px-3.5">
          <Skeleton className="block size-9 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2.5 pt-1">
            <Skeleton className="block h-3 w-36" />
            <Skeleton className="block h-3 w-full" />
            <Skeleton className={`block h-3 ${i % 2 ? "w-1/2" : "w-4/5"}`} />
            <Skeleton className="block h-3 w-24" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ErrorNote({ title, message, onRetry, children }: { title: string; message?: string; onRetry?: () => void; children?: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-1 px-6 py-12 text-center">
      <p className="text-body font-medium text-ex-text">{title}</p>
      {message && <p className="max-w-md text-label text-ex-muted">{message}</p>}
      {onRetry && (
        <Button size="sm" onClick={onRetry} className="mt-3 rounded-full px-4">
          Retry
        </Button>
      )}
      {children}
    </div>
  );
}
