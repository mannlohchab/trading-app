// A person in the community: who they are, how many follow them, and what they posted
// (threads, replies, media).
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import type { Route } from "./+types/community-user";
import { Avatar, VerifiedBadge } from "../components/community/Avatar";
import { ComposerDialog } from "../components/community/Composer";
import { ErrorNote, FeedList } from "../components/community/FeedList";
import { useFeed } from "../components/community/use-feed";
import { usePendingRefresh, usePostActions } from "../components/community/use-post-actions";
import { Page, Panel, Segmented } from "../components/shell/Page";
import { Button } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../components/ui/Toast";
import { ApiError, humanizeApiError } from "../lib/api/client";
import {
  authorName, fetchProfile, formatCount, setFollowing, type CommunityPost, type CommunityProfile, type ProfileKind,
} from "../lib/api/community";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Profile — TradingGurukul" }];
}

const KINDS: { id: ProfileKind; label: string }[] = [
  { id: "posts", label: "Threads" },
  { id: "replies", label: "Replies" },
  { id: "media", label: "Media" },
];

export default function CommunityUserPage() {
  const { id = "" } = useParams();
  const { toast } = useToast();
  const [profile, setProfile] = useState<CommunityProfile | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [kind, setKind] = useState<ProfileKind>("posts");
  const [busy, setBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<CommunityPost | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setStatus("loading");
    setProfile(null);
    setKind("posts");
    fetchProfile(id, abort.signal)
      .then((data) => {
        setProfile(data);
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

  const feed = useFeed({ author: id, kind }, status === "ready");
  const actions = usePostActions(feed.update);
  usePendingRefresh(feed.posts, feed.update);

  const toggleFollow = async () => {
    if (!profile || busy) return;
    const following = !profile.following;
    const apply = (value: boolean, delta: number) => {
      setProfile((p) => (p ? { ...p, following: value, followerCount: Math.max(0, p.followerCount + delta) } : p));
      feed.update((p) => (p.author.id === profile.user.id ? { ...p, following: value } : p));
    };
    setBusy(true);
    apply(following, following ? 1 : -1);
    try {
      await setFollowing(profile.user.id, following);
    } catch (err) {
      apply(!following, following ? -1 : 1);
      toast({ tone: "error", title: "Couldn't update follow", description: humanizeApiError(err) });
    } finally {
      setBusy(false);
    }
  };

  const name = profile ? authorName(profile.user) : "Profile";
  const back = (
    <Link to="/community" className="text-ex-muted hover:text-ex-text">
      ← Community
    </Link>
  );

  return (
    <Page title="Profile" subtitle={back} width="max-w-[680px]">
      <Panel padded={false} className="overflow-hidden">
        {status === "loading" ? (
          <div role="status" aria-label="Loading profile" className="flex items-center gap-4 p-6">
            <Skeleton className="block size-16 shrink-0 rounded-full" />
            <div className="flex-1 space-y-2.5">
              <Skeleton className="block h-4 w-40" />
              <Skeleton className="block h-3 w-24" />
            </div>
          </div>
        ) : status === "missing" ? (
          <ErrorNote title="This profile isn't available" message="The account may have been deleted, or hasn't joined the community yet.">
            <Link to="/community" className="mt-3 text-body font-medium text-ex-accent-soft hover:underline">
              Back to the community
            </Link>
          </ErrorNote>
        ) : status === "error" || !profile ? (
          <ErrorNote title="Couldn't load the profile" message={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <>
            <header className="flex items-start gap-4 p-6 pb-5">
              <div className="min-w-0 flex-1">
                <h2 className="flex items-center gap-1.5 text-[22px] font-semibold leading-7 tracking-tight text-ex-text">
                  <span className="truncate">{name}</span>
                  {profile.user.verified && <VerifiedBadge size={18} />}
                </h2>
                {profile.user.username && <p className="truncate text-body text-ex-muted">@{profile.user.username}</p>}
                {profile.user.verified && (
                  <p className="mt-2 text-body text-ex-text">TradingGurukul's research desk. A market note every day: what moved, where the volume went and the headlines behind it.</p>
                )}
                <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-body text-ex-muted">
                  <Count value={profile.followerCount} one="follower" many="followers" />
                  <Count value={profile.followingCount} one="following" many="following" />
                  <Count value={profile.postCount} one="thread" many="threads" />
                </p>
              </div>
              <Avatar name={name} url={profile.user.avatarUrl} size="lg" />
            </header>
            {!profile.user.isOwn && (
              <div className="px-6 pb-5">
                <Button
                  variant={profile.following ? "outline" : "primary"}
                  disabled={busy}
                  aria-pressed={profile.following}
                  onClick={() => void toggleFollow()}
                  className="h-9 w-full rounded-xl"
                >
                  {profile.following ? "Following" : "Follow"}
                </Button>
              </div>
            )}
            <div className="flex justify-center border-y border-fg/[0.06] py-2.5">
              <Segmented label="Posts" value={kind} options={KINDS} onChange={setKind} />
            </div>
            <FeedList
              posts={feed.posts}
              status={feed.status}
              error={feed.error}
              onRetry={feed.retry}
              hasMore={feed.hasMore}
              onLoadMore={() => void feed.loadMore()}
              loadingMore={feed.loadingMore}
              actions={actions}
              onReply={setReplyTo}
              empty={kind === "posts" ? "No threads yet." : kind === "replies" ? "No replies yet." : "No photos or videos yet."}
            />
          </>
        )}
      </Panel>

      <ComposerDialog
        open={!!replyTo}
        onClose={() => setReplyTo(null)}
        replyTo={replyTo}
        onPosted={(reply) => {
          feed.update((p) => (p.id === reply.parentId ? { ...p, replyCount: p.replyCount + 1, commentCount: p.commentCount + 1 } : p));
          toast({ tone: "success", title: "Reply posted" });
        }}
      />
    </Page>
  );
}

function Count({ value, one, many }: { value: number; one: string; many: string }) {
  return (
    <span>
      <span className="font-semibold text-ex-text">{formatCount(value)}</span> {value === 1 ? one : many}
    </span>
  );
}
