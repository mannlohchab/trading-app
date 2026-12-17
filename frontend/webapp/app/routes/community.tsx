// Community: a feed of threads, in the manner of Threads. Posts carry text, photos or a video and
// an optional symbol; replies make threads; tradinggurukul.ai posts research every day. The community
// service behind the API stores it all (see lib/api/community.ts).
import { useState } from "react";
import { useNavigate } from "react-router";
import type { Route } from "./+types/community";
import { Avatar } from "../components/community/Avatar";
import { ComposerDialog } from "../components/community/Composer";
import { FeedList } from "../components/community/FeedList";
import { postPath } from "../components/community/PostCard";
import { useFeed } from "../components/community/use-feed";
import { usePendingRefresh, usePostActions } from "../components/community/use-post-actions";
import { Page, Panel, Segmented } from "../components/shell/Page";
import { useToast } from "../components/ui/Toast";
import type { CommunityPost, FeedTab } from "../lib/api/community";
import { pairName } from "../lib/api/market";
import { displayName, useAuth } from "../lib/auth";
import { useTradingStore } from "../lib/trading-store";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Community — TradingGurukul" }, { name: "description", content: "Threads, setups and daily research from TradingGurukul traders" }];
}

const TABS: { id: FeedTab; label: string }[] = [
  { id: "foryou", label: "For you" },
  { id: "following", label: "Following" },
  { id: "editors", label: "Research" },
  { id: "saved", label: "Saved" },
];

export default function CommunityPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const { symbol } = useTradingStore();
  const [tab, setTab] = useState<FeedTab>("foryou");
  const [onlyPair, setOnlyPair] = useState(false);
  /** The composer: closed, a new post, or a reply to a post. */
  const [composer, setComposer] = useState<{ replyTo: CommunityPost | null } | null>(null);

  const filterSymbol = onlyPair ? symbol : undefined;
  const feed = useFeed({ tab, symbol: filterSymbol });
  const actions = usePostActions(feed.update);
  usePendingRefresh(feed.posts, feed.update);

  const me = user ? displayName(user) : "You";

  const onPosted = (post: CommunityPost) => {
    if (post.parentId) {
      const parentId = post.parentId;
      feed.update((p) => (p.id === parentId ? { ...p, replyCount: p.replyCount + 1, commentCount: p.commentCount + 1 } : p));
      toast({ tone: "success", title: "Reply posted", action: { label: "View", onClick: () => navigate(postPath(parentId)) } });
      return;
    }
    if (tab === "foryou" && (!filterSymbol || post.symbol === filterSymbol)) {
      feed.setPosts((list) => [post, ...list.filter((p) => p.id !== post.id)]);
      toast({ tone: "success", title: post.pending ? "Posted. Your video is still processing." : "Posted" });
    } else {
      toast({ tone: "success", title: "Posted", action: { label: "View", onClick: () => navigate(postPath(post.id)) } });
    }
  };

  const emptyText = filterSymbol
    ? `Nothing about ${pairName(filterSymbol)} here yet.`
    : tab === "editors"
      ? "No research yet. tradinggurukul.ai posts a note every day."
      : tab === "following"
        ? "Posts from people you follow will show up here."
        : tab === "saved"
          ? "Posts you save will show up here."
          : "No posts yet. Start the first thread.";

  return (
    <Page title="Community" subtitle="Threads, setups and daily research from TradingGurukul traders." width="max-w-[680px]">
      <div className="reveal mb-4 flex flex-wrap items-center gap-3">
        <Segmented label="Feed" value={tab} options={TABS} onChange={setTab} />
        <button
          type="button"
          aria-pressed={onlyPair}
          onClick={() => setOnlyPair((v) => !v)}
          title={`Only posts tagged ${symbol}`}
          className={`press ml-auto h-7 rounded-full px-3 text-label font-medium max-sm:ml-0 ${
            onlyPair ? "bg-fg/[0.12] text-ex-text" : "bg-fg/[0.04] text-ex-muted hover:bg-fg/[0.08] hover:text-ex-text"
          }`}
        >
          Only {pairName(symbol)}
        </button>
      </div>

      <Panel padded={false} className="overflow-hidden">
        {/* Looks like a text field; opens the composer. */}
        <div className="flex items-center gap-3 border-b border-fg/[0.06] px-5 py-3.5">
          <Avatar name={me} url={null} />
          <button
            type="button"
            onClick={() => setComposer({ replyTo: null })}
            className="min-w-0 flex-1 cursor-text truncate py-1.5 text-left text-control text-ex-muted"
          >
            What's new?
          </button>
          <button
            type="button"
            onClick={() => setComposer({ replyTo: null })}
            className="press h-8 shrink-0 rounded-full border border-ex-border-strong px-4 text-body font-semibold text-ex-text hover:bg-fg/[0.06]"
          >
            Post
          </button>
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
          onReply={(post) => setComposer({ replyTo: post })}
          empty={emptyText}
        />
      </Panel>

      <ComposerDialog
        open={!!composer}
        onClose={() => setComposer(null)}
        onPosted={onPosted}
        replyTo={composer?.replyTo}
        chartSymbol={symbol}
      />
    </Page>
  );
}
