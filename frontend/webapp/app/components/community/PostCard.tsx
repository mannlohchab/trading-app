// One post, laid out like a thread: avatar on the left (with a line down to the next post when
// they belong together), then the name, the text, photos or video, and the row of actions.
// Clicking anywhere that is not a control opens the post's thread.
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { authorName, formatCount, REPORT_REASONS, type CommunityPost } from "../../lib/api/community";
import { pairName, registerExchange } from "../../lib/api/market";
import { formatAgo } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import { Button } from "../ui/Button";
import { useDismiss } from "../ui/dismiss";
import { Icon } from "../ui/Icon";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/Toast";
import { Avatar, VerifiedBadge } from "./Avatar";
import { MediaView } from "./MediaView";
import type { PostActions } from "./use-post-actions";

export const postPath = (id: string) => `/community/post/${id}`;
export const userPath = (id: string) => `/community/user/${id}`;

function ago(iso: string): string {
  const text = formatAgo(new Date(iso).getTime());
  return text === "just now" ? "now" : text;
}

const URL_PATTERN = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

/** Post text with web links made clickable. Nothing else in a post is markup. */
function RichText({ text }: { text: string }) {
  const parts = text.split(URL_PATTERN);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer nofollow" className="text-ex-accent-soft hover:underline">
            {part.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48)}
            {part.replace(/^https?:\/\/(www\.)?/, "").length > 48 ? "…" : ""}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Long posts are cut in lists; the thread page shows them whole. */
const CLAMP_CHARS = 480;
const CLAMP_LINES = 9;

export function PostCard({
  post,
  actions,
  onReply,
  variant = "list",
  line = false,
  inThread = false,
  onDeleted,
}: {
  post: CommunityPost;
  actions: PostActions;
  onReply: (post: CommunityPost) => void;
  /** "focus" is the post a thread page is about: larger text, never cut, not a link to itself. */
  variant?: "list" | "focus";
  /** Draws the thread line from this avatar down to the next post. */
  line?: boolean;
  /** Shown under the post it replies to, so "Replying to …" would only repeat what is above. */
  inThread?: boolean;
  onDeleted?: (post: CommunityPost) => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { setSymbol } = useTradingStore();
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<"delete" | "report" | null>(null);
  const [working, setWorking] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(menuOpen, () => setMenuOpen(false), [menuRef]);

  const focus = variant === "focus";
  const name = authorName(post.author);
  const long = !focus && (post.content.length > CLAMP_CHARS || post.content.split("\n").length > CLAMP_LINES);

  const openThread = (e: MouseEvent) => {
    if (focus) return;
    // Dialogs are portalled out of this card, but their clicks still bubble here through React.
    if (!e.currentTarget.contains(e.target as Node)) return;
    // Controls handle their own clicks, and selecting text is not a click.
    if ((e.target as HTMLElement).closest("a,button,video,input,textarea,[role=menu],[role=dialog]")) return;
    if (window.getSelection()?.toString()) return;
    navigate(postPath(post.id));
  };

  const openChart = () => {
    if (!post.symbol) return;
    if (post.exchange) registerExchange(post.symbol, post.exchange);
    setSymbol(post.symbol);
    navigate("/chart");
  };

  const copyLink = async () => {
    const link = `${window.location.origin}${postPath(post.id)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast({ tone: "success", title: "Link copied" });
    } catch {
      toast({ title: "Copy this link", description: link, duration: 0 });
    }
  };

  const confirmDelete = async () => {
    setWorking(true);
    const gone = await actions.remove(post);
    setWorking(false);
    if (gone) {
      setDialog(null);
      onDeleted?.(post);
    }
  };

  const sendReport = async (reason: string) => {
    setWorking(true);
    const sent = await actions.report(post, reason);
    setWorking(false);
    if (sent) setDialog(null);
  };

  return (
    <article
      onClick={openThread}
      className={`relative flex gap-3 px-5 max-sm:gap-2.5 max-sm:px-3.5 ${line ? "pb-1 pt-4" : "py-4"} ${focus ? "" : "cursor-pointer transition-colors duration-150 hover:bg-fg/[0.02]"}`}
    >
      <div className="flex shrink-0 flex-col items-center">
        <Link to={userPath(post.author.id)} aria-label={`${name}'s profile`} className="press rounded-full">
          <Avatar name={name} url={post.author.avatarUrl} />
        </Link>
        {line && <span aria-hidden className="mt-2 w-0.5 flex-1 rounded-full bg-fg/[0.12]" />}
      </div>

      <div className={`min-w-0 flex-1 ${line ? "pb-3" : ""}`}>
        <header className="flex items-center gap-x-1.5">
          <Link to={userPath(post.author.id)} className="min-w-0 truncate text-control font-semibold text-ex-text hover:underline">
            {name}
          </Link>
          {post.author.verified && <VerifiedBadge />}
          <time dateTime={post.createdAt} title={new Date(post.createdAt).toLocaleString()} className="shrink-0 text-body text-ex-muted">
            {ago(post.createdAt)}
          </time>
          {post.editedAt && <span className="shrink-0 text-label text-ex-muted">· edited</span>}
          {post.isEditorsPick && (
            <span className="shrink-0 rounded-full bg-ex-star/15 px-2 py-px text-micro font-medium text-ex-star">
              {post.author.verified ? "Research" : "Editors' pick"}
            </span>
          )}

          <div ref={menuRef} className="relative -mr-2 ml-auto shrink-0">
            <button
              type="button"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="press flex size-8 items-center justify-center rounded-full text-ex-muted hover:bg-fg/[0.07] hover:text-ex-text"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
              </svg>
            </button>
            {menuOpen && (
              <Menu label="Post actions" align="bottom-end" className="w-52">
                <MenuItem label="Copy link" onSelect={() => { setMenuOpen(false); void copyLink(); }} />
                <MenuItem label={post.bookmarked ? "Remove from saved" : "Save"} onSelect={() => { setMenuOpen(false); void actions.save(post); }} />
                {!post.isOwn && (
                  <MenuItem
                    label={post.following ? `Unfollow ${name}` : `Follow ${name}`}
                    onSelect={() => { setMenuOpen(false); void actions.follow(post); }}
                  />
                )}
                <MenuSeparator />
                {post.isOwn ? (
                  <MenuItem label="Delete" tone="danger" onSelect={() => { setMenuOpen(false); setDialog("delete"); }} />
                ) : (
                  <MenuItem label="Report" tone="danger" onSelect={() => { setMenuOpen(false); setDialog("report"); }} />
                )}
              </Menu>
            )}
          </div>
        </header>

        {post.replyTo && !focus && !inThread && (
          <p className="text-label text-ex-muted">
            Replying to{" "}
            <Link to={userPath(post.replyTo.id)} className="text-ex-accent-soft hover:underline">
              {post.replyTo.username ? `@${post.replyTo.username}` : post.replyTo.displayName}
            </Link>
          </p>
        )}

        {post.hidden && (
          <p className="mt-1.5 rounded-lg bg-fg/[0.05] px-3 py-1.5 text-label text-ex-muted">
            Hidden after reports while it's reviewed. Only you can see it.
          </p>
        )}

        {post.content && (
          <p
            className={`mt-0.5 whitespace-pre-wrap break-words text-ex-text ${focus ? "text-[15px] leading-[22px]" : "text-control"}`}
            style={long && !expanded ? { display: "-webkit-box", WebkitLineClamp: CLAMP_LINES, WebkitBoxOrient: "vertical", overflow: "hidden" } : undefined}
          >
            <RichText text={post.content} />
          </p>
        )}
        {long && !expanded && (
          <button type="button" onClick={() => setExpanded(true)} className="mt-0.5 text-body font-medium text-ex-accent-soft hover:underline">
            Show more
          </button>
        )}

        <MediaView media={post.media} />

        <footer className="-ml-2 mt-2 flex flex-wrap items-center gap-x-0.5 gap-y-1 text-ex-muted">
          <ActionButton
            label={post.liked ? "Unlike" : "Like"}
            pressed={post.liked}
            count={post.likeCount}
            onClick={() => void actions.like(post)}
            className={post.liked ? "text-ex-down" : "hover:text-ex-down"}
          >
            <Icon size={18} strokeWidth={1.7} className={post.liked ? "like-pop shrink-0" : "shrink-0"}>
              <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z" fill={post.liked ? "currentColor" : "none"} />
            </Icon>
          </ActionButton>
          <ActionButton label="Reply" count={post.replyCount} onClick={() => onReply(post)} className="hover:text-ex-accent-soft">
            <Icon size={18} strokeWidth={1.7}>
              <path d="M20 11.5a7.5 7.5 0 0 1-11 6.630L4.500 19.500l1.300-4.200A7.500 7.500 0 1 1 20 11.500Z" />
            </Icon>
          </ActionButton>
          <ActionButton label="Copy link" onClick={() => void copyLink()} className="hover:text-ex-text">
            <Icon size={18} strokeWidth={1.7}>
              <path d="M12 15V4.500M8 8l4-4 4 4M5 13.500V18a1.500 1.500 0 0 0 1.500 1.500h11A1.500 1.500 0 0 0 19 18v-4.500" />
            </Icon>
          </ActionButton>
          <ActionButton
            label={post.bookmarked ? "Remove from saved" : "Save"}
            pressed={post.bookmarked}
            onClick={() => void actions.save(post)}
            className={post.bookmarked ? "text-ex-text" : "hover:text-ex-text"}
          >
            <Icon size={18} strokeWidth={1.7}>
              <path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-4-6 4V5.5a1 1 0 0 1 1-1Z" fill={post.bookmarked ? "currentColor" : "none"} />
            </Icon>
          </ActionButton>
          {post.symbol && (
            <button
              type="button"
              onClick={openChart}
              title={`Open ${pairName(post.symbol)} on the chart`}
              className="press ml-auto min-w-0 truncate rounded-full bg-fg/[0.06] px-2.5 py-1 font-mono text-micro font-medium text-ex-accent-soft hover:bg-fg/[0.1]"
            >
              ${post.symbol}
            </button>
          )}
        </footer>

        {focus && (
          <p className="mt-2 border-t border-fg/[0.06] pt-2.5 text-label text-ex-muted">
            {new Date(post.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            {" · "}
            {formatCount(post.likeCount)} {post.likeCount === 1 ? "like" : "likes"}
            {" · "}
            {formatCount(post.replyCount)} {post.replyCount === 1 ? "reply" : "replies"}
          </p>
        )}
      </div>

      <Modal open={dialog === "delete"} onClose={() => setDialog(null)} label="Delete post" position="center" className="max-w-sm">
        <div className="p-5">
          <h2 className="text-control font-semibold text-ex-text">Delete this {post.parentId ? "reply" : "post"}?</h2>
          <p className="mt-1.5 text-body text-ex-muted">
            {post.replyCount > 0 ? "It and the replies under it will be removed for everyone." : "It will be removed for everyone."} This can't be undone.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDialog(null)} className="rounded-full px-4">Cancel</Button>
            <Button variant="danger" disabled={working} onClick={() => void confirmDelete()} className="rounded-full px-4">
              {working ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={dialog === "report"} onClose={() => setDialog(null)} label="Report post" position="center" className="max-w-sm">
        <div className="p-2">
          <h2 className="px-3 pb-1 pt-3 text-control font-semibold text-ex-text">Why are you reporting this?</h2>
          <p className="px-3 pb-2 text-label text-ex-muted">{name} won't know it was you.</p>
          {REPORT_REASONS.map((reason) => (
            <button
              key={reason.id}
              type="button"
              disabled={working}
              onClick={() => void sendReport(reason.id)}
              className="press press--soft flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-body text-ex-text hover:bg-fg/[0.06] disabled:opacity-50"
            >
              {reason.label}
              <span aria-hidden className="text-ex-muted">›</span>
            </button>
          ))}
        </div>
      </Modal>
    </article>
  );
}

function ActionButton({
  label,
  pressed,
  count,
  onClick,
  className = "",
  children,
}: {
  label: string;
  pressed?: boolean;
  count?: number;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={count ? `${label} (${count})` : label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className={`press inline-flex h-8 min-w-8 shrink-0 items-center gap-1.5 rounded-full px-2 hover:bg-fg/[0.06] [&>svg]:shrink-0 ${className}`}
    >
      {children}
      {count ? <span className="text-label tabular-nums">{formatCount(count)}</span> : null}
    </button>
  );
}
