// One thread: the posts it replies to (joined by a line), the post itself, and its replies.
// Opening a reply makes that reply the subject, with the chain above it.
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Route } from "./+types/community-post";
import { Avatar } from "../components/community/Avatar";
import { ComposerDialog } from "../components/community/Composer";
import { ErrorNote, FeedSkeleton } from "../components/community/FeedList";
import { PostCard, postPath } from "../components/community/PostCard";
import { usePendingRefresh, usePostActions, type UpdatePosts } from "../components/community/use-post-actions";
import { Page, Panel } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { useToast } from "../components/ui/Toast";
import { ApiError, humanizeApiError } from "../lib/api/client";
import { authorName, fetchReplies, fetchThread, type CommunityPost, type Thread } from "../lib/api/community";
import { displayName, useAuth } from "../lib/auth";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Thread — TradingGurukul" }];
}

export default function CommunityPostPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const [thread, setThread] = useState<Thread | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [replyTo, setReplyTo] = useState<CommunityPost | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setStatus("loading");
    setThread(null);
    fetchThread(id, abort.signal)
      .then((data) => {
        setThread(data);
        setStatus("ready");
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) return setStatus("missing");
        setError(humanizeApiError(err));
        setStatus("error");
      });
    return () => abort.abort();
  }, [id, attempt]);

  const update = useCallback<UpdatePosts>((change) => {
    setThread((t) => {
      if (!t) return t;
      const post = change(t.post);
      // The subject itself going away is handled by the page (it navigates), not here.
      return { ...t, post: post ?? t.post, ancestors: t.ancestors.flatMap((p) => change(p) ?? []), replies: t.replies.flatMap((p) => change(p) ?? []) };
    });
  }, []);
  const actions = usePostActions(update);
  usePendingRefresh(thread ? [thread.post, ...thread.replies] : [], update);

  const loadMore = async () => {
    if (!thread?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchReplies(thread.post.id, thread.nextCursor);
      setThread((t) => (t && t.post.id === thread.post.id ? { ...t, replies: [...t.replies, ...page.replies.filter((r) => !t.replies.some((x) => x.id === r.id))], nextCursor: page.nextCursor } : t));
    } catch (err) {
      toast({ tone: "error", title: "Couldn't load more replies", description: humanizeApiError(err) });
    } finally {
      setLoadingMore(false);
    }
  };

  const onPosted = (reply: CommunityPost) => {
    const parentId = reply.parentId;
    update((p) => (p.id === parentId ? { ...p, replyCount: p.replyCount + 1, commentCount: p.commentCount + 1 } : p));
    if (thread && parentId === thread.post.id) {
      // With more replies still to load, the new one belongs at the very end: it shows up when they are loaded.
      if (!thread.nextCursor) setThread((t) => (t ? { ...t, replies: [...t.replies, reply] } : t));
      toast({ tone: "success", title: "Reply posted" });
    } else if (parentId) {
      toast({ tone: "success", title: "Reply posted", action: { label: "View", onClick: () => navigate(postPath(parentId)) } });
    }
  };

  const onDeleted = (post: CommunityPost) => {
    // Deleting a post deletes everything under it. When that takes the post this page is about
    // (itself, or one of the posts it replies to), go up to what is left of the thread.
    if (!thread || (post.id !== thread.post.id && !thread.ancestors.some((p) => p.id === post.id))) return;
    navigate(post.parentId ? postPath(post.parentId) : "/community", { replace: true });
  };

  const me = user ? displayName(user) : "You";
  const back = (
    <Link to="/community" className="text-ex-muted hover:text-ex-text">
      ← Community
    </Link>
  );

  return (
    <Page title="Thread" subtitle={back} width="max-w-[680px]">
      <Panel padded={false} className="overflow-hidden">
        {status === "loading" ? (
          <FeedSkeleton rows={3} />
        ) : status === "missing" ? (
          <ErrorNote title="This post isn't available" message="It may have been deleted, or it isn't visible to you.">
            <Link to="/community" className="mt-3 text-body font-medium text-ex-accent-soft hover:underline">
              Back to the community
            </Link>
          </ErrorNote>
        ) : status === "error" || !thread ? (
          <ErrorNote title="Couldn't load the thread" message={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <>
            {thread.ancestors.map((post) => (
              <PostCard key={post.id} post={post} actions={actions} onReply={setReplyTo} line inThread onDeleted={onDeleted} />
            ))}
            <PostCard post={thread.post} actions={actions} onReply={setReplyTo} variant="focus" onDeleted={onDeleted} />

            <div className="flex items-center gap-3 border-y border-fg/[0.06] px-5 py-3">
              <Avatar name={me} url={null} size="sm" />
              <button
                type="button"
                onClick={() => setReplyTo(thread.post)}
                className="min-w-0 flex-1 cursor-text truncate py-1 text-left text-control text-ex-muted"
              >
                Reply to {authorName(thread.post.author)}…
              </button>
              <button
                type="button"
                onClick={() => setReplyTo(thread.post)}
                className="press h-8 shrink-0 rounded-full border border-ex-border-strong px-4 text-body font-semibold text-ex-text hover:bg-fg/[0.06]"
              >
                Reply
              </button>
            </div>

            {thread.replies.length === 0 ? (
              <p className="px-6 py-10 text-center text-body text-ex-muted">No replies yet. Start the conversation.</p>
            ) : (
              <ul className="divide-y divide-fg/[0.06]">
                {thread.replies.map((post) => (
                  <li key={post.id} className="reveal">
                    <PostCard post={post} actions={actions} onReply={setReplyTo} inThread />
                  </li>
                ))}
              </ul>
            )}
            {thread.nextCursor && (
              <div className="flex justify-center border-t border-fg/[0.06] py-4">
                <Button onClick={() => void loadMore()} disabled={loadingMore} className="rounded-full px-5">
                  {loadingMore ? "Loading…" : "More replies"}
                </Button>
              </div>
            )}
          </>
        )}
      </Panel>

      <ComposerDialog open={!!replyTo} onClose={() => setReplyTo(null)} onPosted={onPosted} replyTo={replyTo} />
    </Page>
  );
}
