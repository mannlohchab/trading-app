// The composer: a dialog for a new post or a reply. Text, an optional symbol, and up to four
// photos or one video. Files start uploading the moment they are picked (with progress); a video
// keeps processing on the server after it is up, and the post can go out meanwhile.
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { humanizeApiError } from "../../lib/api/client";
import {
  ACCEPTED_FILES, authorName, createPost, discardMedia, fetchMedia, LIMITS, mediaSrc, uploadMedia, type CommunityMedia, type CommunityPost,
} from "../../lib/api/community";
import { displayName, useAuth } from "../../lib/auth";
import { Button } from "../ui/Button";
import { CloseIcon, Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { Avatar, VerifiedBadge } from "./Avatar";

type Attachment = {
  key: string;
  name: string;
  kind: "image" | "video";
  /** Local preview of a photo. */
  preview: string | null;
  state: "uploading" | "processing" | "ready" | "failed";
  /** Upload progress, then processing progress, 0–100. */
  progress: number;
  media: CommunityMedia | null;
  error: string | null;
  abort: AbortController;
};

let keys = 0;

export function ComposerDialog({
  open,
  onClose,
  onPosted,
  replyTo,
  chartSymbol,
}: {
  open: boolean;
  onClose: () => void;
  onPosted: (post: CommunityPost) => void;
  /** Set to write a reply to this post. */
  replyTo?: CommunityPost | null;
  /** The pair on the chart, offered as a one-click tag. */
  chartSymbol?: string;
}) {
  return (
    <Modal open={open} onClose={onClose} label={replyTo ? "Reply" : "New post"} className="max-w-[620px]" position="top">
      {/* Mounted only while open, so every opening starts clean. */}
      <ComposerBody onClose={onClose} onPosted={onPosted} replyTo={replyTo ?? null} chartSymbol={chartSymbol} />
    </Modal>
  );
}

function ComposerBody({
  onClose,
  onPosted,
  replyTo,
  chartSymbol,
}: {
  onClose: () => void;
  onPosted: (post: CommunityPost) => void;
  replyTo: CommunityPost | null;
  chartSymbol?: string;
}) {
  const { user } = useAuth();
  const me = user ? displayName(user) : "You";
  const [draft, setDraft] = useState("");
  const [tag, setTag] = useState("");
  const [items, setItems] = useState<Attachment[]>([]);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  /** The latest attachments, for cleanup when the dialog closes. */
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const posted = useRef(false);

  const max = replyTo ? LIMITS.reply : LIMITS.post;
  const length = [...draft.trim()].length;
  const over = length > max;
  const uploading = items.some((a) => a.state === "uploading");
  const failed = items.some((a) => a.state === "failed");
  const canPost = (length > 0 || items.length > 0) && !over && !uploading && !failed && !posting;

  const change = (key: string, patch: Partial<Attachment>) => setItems((list) => list.map((a) => (a.key === key ? { ...a, ...patch } : a)));

  // Leaving without posting: stop uploads, throw away what was uploaded, free the previews.
  useEffect(
    () => () => {
      for (const a of itemsRef.current) {
        a.abort.abort();
        if (a.preview) URL.revokeObjectURL(a.preview);
        if (!posted.current && a.media) void discardMedia(a.media.id).catch(() => undefined);
      }
    },
    [],
  );

  // The text box grows with what is typed.
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [draft]);

  /** Follows a video through server-side processing until it is ready or has failed. */
  const watch = useCallback((key: string, mediaId: string, signal: AbortSignal) => {
    const tick = async () => {
      if (signal.aborted) return;
      try {
        const media = await fetchMedia(mediaId, signal);
        if (media.status === "processing") {
          change(key, { media, progress: media.progress });
          window.setTimeout(tick, 1500);
        } else if (media.status === "ready") {
          change(key, { media, state: "ready", progress: 100 });
        } else {
          change(key, { media, state: "failed", error: media.error ?? "This video could not be processed." });
        }
      } catch {
        if (!signal.aborted) window.setTimeout(tick, 3000);
      }
    };
    window.setTimeout(tick, 1200);
  }, []);

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    setError("");
    const current = itemsRef.current;
    const room = LIMITS.mediaPerPost - current.length;
    if (room <= 0) return setError(`A post can have up to ${LIMITS.mediaPerPost} photos or videos.`);
    let hasVideo = current.some((a) => a.kind === "video");
    const added: Attachment[] = [];
    for (const file of files.slice(0, room)) {
      const isVideo = file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name);
      if (isVideo && hasVideo) {
        setError("A post can have one video.");
        continue;
      }
      hasVideo ||= isVideo;
      added.push({
        key: `a${++keys}`, name: file.name, kind: isVideo ? "video" : "image", preview: isVideo ? null : URL.createObjectURL(file),
        state: "uploading", progress: 0, media: null, error: null, abort: new AbortController(),
      });
      const item = added[added.length - 1];
      uploadMedia(file, (fraction) => change(item.key, { progress: Math.round(fraction * 100) }), item.abort.signal)
        .then((media) => {
          if (media.status === "processing") {
            change(item.key, { media, kind: media.kind, state: "processing", progress: media.progress });
            watch(item.key, media.id, item.abort.signal);
          } else {
            change(item.key, { media, kind: media.kind, state: "ready", progress: 100 });
          }
        })
        .catch((err) => {
          if (item.abort.signal.aborted) return;
          change(item.key, { state: "failed", error: humanizeApiError(err) });
        });
    }
    if (files.length > room) setError(`A post can have up to ${LIMITS.mediaPerPost} photos or videos.`);
    setItems((list) => [...list, ...added]);
  };

  const removeItem = (item: Attachment) => {
    item.abort.abort();
    if (item.preview) URL.revokeObjectURL(item.preview);
    if (item.media) void discardMedia(item.media.id).catch(() => undefined);
    setItems((list) => list.filter((a) => a.key !== item.key));
    setError("");
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  };

  const submit = async () => {
    if (!canPost) return;
    setPosting(true);
    setError("");
    try {
      const post = await createPost({
        content: draft.trim(),
        symbol: replyTo ? null : tag.trim() || null,
        mediaIds: items.flatMap((a) => (a.media ? [a.media.id] : [])),
        parentId: replyTo?.id ?? null,
      });
      posted.current = true;
      onPosted(post);
      onClose();
    } catch (err) {
      setError(humanizeApiError(err));
      setPosting(false);
    }
  };

  const replyName = replyTo ? authorName(replyTo.author) : "";

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={onDrop}
      className="relative"
    >
      <header className="flex h-12 items-center border-b border-fg/[0.06] px-3">
        <button type="button" onClick={onClose} className="press rounded-full px-2.5 py-1 text-body text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
          Cancel
        </button>
        <h2 className="absolute left-1/2 -translate-x-1/2 text-control font-semibold text-ex-text">{replyTo ? "Reply" : "New post"}</h2>
      </header>

      <div className="max-h-[62vh] overflow-y-auto px-5 pt-4">
        {replyTo && (
          <div className="flex gap-3">
            <div className="flex shrink-0 flex-col items-center">
              <Avatar name={replyName} url={replyTo.author.avatarUrl} />
              <span aria-hidden className="mt-2 w-0.5 flex-1 rounded-full bg-fg/[0.12]" />
            </div>
            <div className="min-w-0 flex-1 pb-4">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-control font-semibold text-ex-text">{replyName}</span>
                {replyTo.author.verified && <VerifiedBadge />}
              </div>
              <p className="line-clamp-3 whitespace-pre-wrap break-words text-body text-ex-muted">
                {replyTo.content || (replyTo.media.length ? (replyTo.media[0].kind === "video" ? "Video" : "Photo") : "")}
              </p>
            </div>
          </div>
        )}

        <div className="flex gap-3">
          <Avatar name={me} url={null} />
          <div className="min-w-0 flex-1">
            <div className="text-control font-semibold text-ex-text">{me}</div>
            <textarea
              ref={textarea}
              data-autofocus
              value={draft}
              rows={2}
              onChange={(e) => { setDraft(e.target.value); if (error) setError(""); }}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={replyTo ? `Reply to ${replyName}…` : "What's new? A setup, a level, a chart…"}
              aria-label={replyTo ? "Write a reply" : "Write a post"}
              className="mt-0.5 block w-full resize-none bg-transparent text-control text-ex-text placeholder:text-ex-muted focus:outline-none"
            />

            {items.length > 0 && (
              <ul className="no-scrollbar -mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1">
                {items.map((item) => (
                  <li key={item.key} className="relative h-36 w-36 shrink-0 overflow-hidden rounded-xl border border-fg/[0.08] bg-ex-panel-2">
                    {item.preview ? (
                      <img src={item.preview} alt="" className="size-full object-cover" />
                    ) : item.media?.posterUrl ? (
                      <img src={mediaSrc(item.media.posterUrl)} alt="" className="size-full object-cover" />
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-ex-muted">
                        <Icon size={22} strokeWidth={1.5}>
                          <rect x="3" y="5.500" width="13" height="13" rx="2.500" />
                          <path d="m16 10.500 5-3v9l-5-3" />
                        </Icon>
                        <span className="w-full truncate text-micro">{item.name}</span>
                      </div>
                    )}
                    {item.state !== "ready" && (
                      <div className="absolute inset-x-0 bottom-0 bg-black/65 px-2 py-1.5 text-micro text-white">
                        {item.state === "failed" ? (
                          <span role="alert" className="line-clamp-2 text-[#ff8a80]">{item.error}</span>
                        ) : (
                          <>
                            <span role="status">{item.state === "uploading" ? `Uploading ${item.progress}%` : `Processing ${item.progress}%`}</span>
                            <span className="mt-1 block h-0.5 overflow-hidden rounded-full bg-white/25">
                              <span className="block h-full rounded-full bg-white transition-[width] duration-300" style={{ width: `${item.progress}%` }} />
                            </span>
                          </>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => removeItem(item)}
                      className="press absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/85"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-1.5 pb-4">
              <input
                ref={fileInput}
                type="file"
                accept={ACCEPTED_FILES}
                multiple
                hidden
                onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }}
              />
              <button
                type="button"
                title="Add photos or a video"
                aria-label="Add photos or a video"
                disabled={items.length >= LIMITS.mediaPerPost}
                onClick={() => fileInput.current?.click()}
                className="press -ml-2 flex size-8 items-center justify-center rounded-full text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text disabled:pointer-events-none disabled:opacity-40"
              >
                <Icon size={19} strokeWidth={1.6}>
                  <rect x="3.500" y="4.500" width="17" height="15" rx="3" />
                  <circle cx="9" cy="10" r="1.600" />
                  <path d="m4.500 17 4.800-4.300a1 1 0 0 1 1.300 0l2.900 2.500 2.300-2a1 1 0 0 1 1.300 0l3.400 3" />
                </Icon>
              </button>
              {!replyTo && (
                <>
                  <label className="relative flex items-center">
                    <span className="sr-only">Symbol (optional)</span>
                    <span aria-hidden className="pointer-events-none absolute left-2.5 text-micro text-ex-muted">$</span>
                    <input
                      value={tag}
                      onChange={(e) => { setTag(e.target.value.toUpperCase()); if (error) setError(""); }}
                      placeholder="Symbol"
                      maxLength={40}
                      spellCheck={false}
                      autoCapitalize="characters"
                      className="h-7 w-28 rounded-full border border-fg/[0.08] bg-fg/[0.03] pl-6 pr-3 font-mono text-label text-ex-text transition-colors placeholder:font-sans placeholder:text-ex-muted focus:border-ex-accent focus:outline-none"
                    />
                  </label>
                  {chartSymbol && tag.trim() !== chartSymbol && (
                    <button
                      type="button"
                      onClick={() => setTag(chartSymbol)}
                      className="press h-7 rounded-full bg-fg/[0.05] px-2.5 text-micro font-medium text-ex-muted hover:bg-fg/[0.09] hover:text-ex-text"
                    >
                      Tag {chartSymbol}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <footer className="flex min-h-14 items-center gap-3 border-t border-fg/[0.06] px-5 py-2.5">
        <p role={error ? "alert" : undefined} className={`min-w-0 flex-1 text-label ${error ? "text-ex-down" : "text-ex-muted"}`}>
          {error || (items.some((a) => a.state === "processing") ? "You can post now. The video appears for everyone once it's processed." : replyTo ? "" : "Anyone on TradingGurukul can reply.")}
        </p>
        <span className={`shrink-0 font-mono text-micro ${over ? "text-ex-down" : "text-ex-muted"}`}>{length > max - 300 ? max - length : ""}</span>
        <Button variant="primary" disabled={!canPost} onClick={() => void submit()} className="rounded-full px-5" title="Post (Ctrl+Enter)">
          {posting ? "Posting…" : uploading ? "Uploading…" : replyTo ? "Reply" : "Post"}
        </Button>
      </footer>

      {dragging && (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-ex-accent-soft bg-ex-bg/80 text-control font-medium text-ex-text">
          Drop photos or a video
        </div>
      )}
    </div>
  );
}
