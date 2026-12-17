// What you can do to a post from any list (feed, thread, profile): like, save, follow its author,
// delete, report. Each page says how to change the posts it shows; the actions here are optimistic
// and put things back when the request fails.
import { useEffect, useMemo, useRef } from "react";
import { humanizeApiError } from "../../lib/api/client";
import {
  deletePost, fetchPost, reportPost, setFollowing, setPostLiked, setPostSaved, type CommunityPost,
} from "../../lib/api/community";
import { useToast } from "../ui/Toast";

/** Applies a change to every post on screen. Returning null removes the post. */
export type UpdatePosts = (change: (post: CommunityPost) => CommunityPost | null) => void;

export type PostActions = ReturnType<typeof usePostActions>;

export function usePostActions(update: UpdatePosts) {
  const { toast } = useToast();
  const latest = useRef(update);
  latest.current = update;
  /** Requests in flight, so a double click doesn't send two. */
  const busy = useRef(new Set<string>());

  return useMemo(() => {
    const patch = (id: string, change: Partial<CommunityPost>) => latest.current((p) => (p.id === id ? { ...p, ...change } : p));
    const once = async (key: string, work: () => Promise<void>) => {
      if (busy.current.has(key)) return;
      busy.current.add(key);
      try {
        await work();
      } finally {
        busy.current.delete(key);
      }
    };

    return {
      like: (post: CommunityPost) =>
        once(`like:${post.id}`, async () => {
          const liked = !post.liked;
          patch(post.id, { liked, likeCount: Math.max(0, post.likeCount + (liked ? 1 : -1)) });
          try {
            await setPostLiked(post.id, liked);
          } catch (err) {
            patch(post.id, { liked: post.liked, likeCount: post.likeCount });
            toast({ tone: "error", title: "Couldn't update like", description: humanizeApiError(err) });
          }
        }),

      save: (post: CommunityPost) =>
        once(`save:${post.id}`, async () => {
          const bookmarked = !post.bookmarked;
          patch(post.id, { bookmarked });
          try {
            await setPostSaved(post.id, bookmarked);
            if (bookmarked) toast({ tone: "success", title: "Saved" });
          } catch (err) {
            patch(post.id, { bookmarked: post.bookmarked });
            toast({ tone: "error", title: bookmarked ? "Couldn't save the post" : "Couldn't remove from saved", description: humanizeApiError(err) });
          }
        }),

      /** Follows or unfollows the post's author, on every post of theirs on screen. */
      follow: (post: CommunityPost) =>
        once(`follow:${post.author.id}`, async () => {
          const following = !post.following;
          const set = (value: boolean) => latest.current((p) => (p.author.id === post.author.id ? { ...p, following: value } : p));
          set(following);
          try {
            await setFollowing(post.author.id, following);
            toast({ tone: "success", title: following ? `Following ${post.author.displayName ?? "them"}` : "Unfollowed" });
          } catch (err) {
            set(post.following);
            toast({ tone: "error", title: "Couldn't update follow", description: humanizeApiError(err) });
          }
        }),

      /** Deletes the post and, on screen, everything under it. Resolves true when it is gone. */
      remove: async (post: CommunityPost): Promise<boolean> => {
        try {
          await deletePost(post.id);
        } catch (err) {
          toast({ tone: "error", title: "Couldn't delete the post", description: humanizeApiError(err) });
          return false;
        }
        latest.current((p) => {
          if (p.id === post.id || p.parentId === post.id || p.rootId === post.id) return null;
          return p.id === post.parentId ? { ...p, replyCount: Math.max(0, p.replyCount - 1), commentCount: Math.max(0, p.commentCount - 1) } : p;
        });
        toast({ tone: "success", title: "Deleted" });
        return true;
      },

      report: async (post: CommunityPost, reason: string): Promise<boolean> => {
        try {
          await reportPost(post.id, reason);
          toast({ tone: "success", title: "Report sent", description: "Thanks. We'll take a look." });
          return true;
        } catch (err) {
          toast({ tone: "error", title: "Couldn't send the report", description: humanizeApiError(err) });
          return false;
        }
      },
    };
  }, [toast]);
}

/**
 * A post whose video is still being processed is visible only to its author. While any such post
 * is on screen, ask for it again every few seconds so it switches to the player when ready.
 */
export function usePendingRefresh(posts: CommunityPost[], update: UpdatePosts) {
  const latest = useRef(update);
  latest.current = update;
  const pendingIds = posts.filter((p) => p.pending && p.isOwn).map((p) => p.id).join(",");

  useEffect(() => {
    if (!pendingIds) return;
    const ids = pendingIds.split(",");
    let stopped = false;
    const timer = window.setInterval(async () => {
      for (const id of ids) {
        try {
          const fresh = await fetchPost(id);
          if (stopped) return;
          latest.current((p) => (p.id === id ? { ...p, media: fresh.media, pending: fresh.pending, imageUrl: fresh.imageUrl } : p));
        } catch {
          // Gone or offline: the next tick tries again, and a deleted post leaves the list on reload.
        }
      }
    }, 3000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pendingIds]);
}
