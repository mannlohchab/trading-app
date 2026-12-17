// A post's photos and video. One item fills the column at its own shape; several sit in a strip
// you scroll sideways, as in Threads. Video is HLS: hls.js where the browser has Media Source
// Extensions, the browser's own player where it plays HLS itself (Safari, iOS).
import { useEffect, useRef, useState } from "react";
import { formatDuration, mediaSrc, type CommunityMedia } from "../../lib/api/community";
import { CloseIcon } from "../ui/Icon";
import { Modal } from "../ui/Modal";

const MAX_HEIGHT = 480;
const STRIP_HEIGHT = 260;

/** Width that keeps the item's shape without growing taller than `maxHeight`. */
function boxStyle(media: CommunityMedia, maxHeight: number) {
  const ratio = media.width && media.height ? media.width / media.height : 16 / 9;
  return { aspectRatio: String(ratio), width: `min(100%, ${Math.round(maxHeight * ratio)}px)` };
}

export function MediaView({ media }: { media: CommunityMedia[] }) {
  const [zoomed, setZoomed] = useState<CommunityMedia | null>(null);
  if (!media.length) return null;
  const single = media.length === 1;

  return (
    <>
      <div className={single ? "mt-2.5" : "no-scrollbar -mx-1 mt-2.5 flex snap-x gap-2 overflow-x-auto px-1"}>
        {media.map((item) => (
          <MediaItem key={item.id} media={item} single={single} onZoom={() => setZoomed(item)} />
        ))}
      </div>
      <Modal open={!!zoomed} onClose={() => setZoomed(null)} label="Photo" position="center" className="max-w-[min(92vw,1100px)] !bg-transparent !shadow-none">
        {zoomed && (
          <div className="relative flex justify-center">
            <img src={mediaSrc(zoomed.url)} alt="" className="max-h-[88vh] max-w-full rounded-xl object-contain" />
            <button
              type="button"
              aria-label="Close"
              onClick={() => setZoomed(null)}
              className="press absolute right-2 top-2 flex size-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
            >
              <CloseIcon />
            </button>
          </div>
        )}
      </Modal>
    </>
  );
}

function MediaItem({ media, single, onZoom }: { media: CommunityMedia; single: boolean; onZoom: () => void }) {
  const frame = "overflow-hidden rounded-xl border border-fg/[0.08] bg-ex-panel-2";
  const style = single
    ? boxStyle(media, MAX_HEIGHT)
    : { height: STRIP_HEIGHT, aspectRatio: String(Math.min(1.6, Math.max(0.6, media.width && media.height ? media.width / media.height : 1))) };

  if (media.status !== "ready" || !media.url) {
    return (
      <div className={`${frame} flex shrink-0 snap-start flex-col items-center justify-center gap-2 px-4 text-center`} style={{ ...style, minHeight: 140 }}>
        {media.status === "failed" ? (
          <p className="text-label text-ex-down">{media.error ?? "This video could not be processed."}</p>
        ) : (
          <>
            <span aria-hidden className="size-5 animate-spin rounded-full border-2 border-fg/15 border-t-ex-accent-soft" />
            <p role="status" className="text-label text-ex-muted">
              Processing video{media.progress > 0 ? ` · ${media.progress}%` : "…"}
            </p>
            <p className="text-micro text-ex-muted">Only you can see this post until it is ready.</p>
          </>
        )}
      </div>
    );
  }

  if (media.kind === "video") {
    return (
      <div className={`${frame} relative shrink-0 snap-start`} style={style}>
        <VideoPlayer media={media} />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onZoom}
      aria-label="Open photo"
      className={`${frame} block shrink-0 cursor-zoom-in snap-start`}
      style={style}
    >
      <img
        src={mediaSrc(media.url)}
        alt=""
        loading="lazy"
        decoding="async"
        width={media.width ?? undefined}
        height={media.height ?? undefined}
        className="size-full object-cover"
      />
    </button>
  );
}

/** Click to play. The stream is only fetched once someone presses play, and pauses when scrolled away. */
export function VideoPlayer({ media }: { media: CommunityMedia }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState("");
  const src = mediaSrc(media.url);
  const poster = mediaSrc(media.posterUrl);

  useEffect(() => {
    const video = ref.current;
    if (!started || !src || !video) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    const play = () => void video.play().catch(() => undefined);
    // Start as soon as there is something to show. (Calling play() earlier can be cancelled by the
    // stream being attached, which would leave the video paused after the click.)
    video.addEventListener("canplay", play, { once: true });

    void import("hls.js").then(({ default: Hls }) => {
      if (cancelled) return;
      if (Hls.isSupported()) {
        // Picks the rendition that fits the player and the connection, and switches as either changes.
        const hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 20 });
        let recovered = false;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
            recovered = true;
            hls.recoverMediaError();
            return;
          }
          setError("This video can't be played right now.");
          hls.destroy();
        });
        hls.loadSource(src);
        hls.attachMedia(video);
        destroy = () => hls.destroy();
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        // Safari plays HLS itself. With preload="none" it loads nothing until asked to play, so
        // waiting for "canplay" would wait for ever.
        video.src = src;
        play();
      } else {
        setError("This browser can't play this video.");
      }
    });
    return () => {
      cancelled = true;
      video.removeEventListener("canplay", play);
      destroy?.();
    };
  }, [started, src]);

  // A video left playing off-screen is noise.
  useEffect(() => {
    const video = ref.current;
    if (!video || !started || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting && !video.paused) video.pause();
    }, { threshold: 0.15 });
    observer.observe(video);
    return () => observer.disconnect();
  }, [started]);

  return (
    <>
      <video
        ref={ref}
        poster={poster}
        controls={started && !error}
        playsInline
        preload="none"
        onError={() => started && !error && ref.current?.error && setError("This video can't be played right now.")}
        className="size-full bg-black object-contain"
      />
      {!started && (
        <button
          type="button"
          aria-label="Play video"
          onClick={() => setStarted(true)}
          className="group absolute inset-0 flex items-center justify-center"
        >
          <span className="press flex size-14 items-center justify-center rounded-full bg-black/55 text-white shadow-lg ring-1 ring-white/25 group-hover:bg-black/70">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5Z" />
            </svg>
          </span>
          {media.durationSeconds != null && (
            <span className="absolute bottom-2 right-2 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-micro text-white">
              {formatDuration(media.durationSeconds)}
            </span>
          )}
        </button>
      )}
      {error && (
        <p role="alert" className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-center text-label text-white">
          {error}
        </p>
      )}
    </>
  );
}
