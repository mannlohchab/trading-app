// The top of a journal page, as in Notion: a cover band, a large icon, the title and a short
// description, each edited in place.
import { useEffect, useRef, useState } from "react";
import { GRADIENTS, imageUrl, type Cover, type Journal } from "../../lib/api/journal";
import { useStyle } from "../../lib/theme";
import { I } from "./icons";
import { JournalSwitcher } from "./JournalSwitcher";
import { Popover, PopItem } from "./Popover";
import type { PageFields } from "./useJournal";

const EMOJIS = [
  "📈", "📉", "📊", "💹", "💰", "💵", "💸", "🪙", "🏦", "💎",
  "🎯", "🧠", "📓", "📒", "📔", "📝", "✍️", "🗒️", "📚", "🔖",
  "⚡", "🔥", "🚀", "🌙", "☀️", "⭐", "🌊", "🏔️", "🐂", "🐻",
  "✅", "❌", "⚠️", "⏰", "🕐", "🧭", "🛡️", "⚖️", "🎲", "🏆",
];

export function CoverView({ cover, className = "" }: { cover: Cover; className?: string }) {
  if (cover.kind === "image") return <img src={imageUrl(cover.imageId)} alt="" className={`size-full object-cover ${className}`} />;
  return <div className={`jr-cover size-full ${className}`} data-cover={cover.value} />;
}

export function JournalHeader({
  journal,
  onPage,
  onUploadCover,
}: {
  journal: Journal;
  onPage: (fields: PageFields) => void;
  onUploadCover: (file: Blob) => Promise<void>;
}) {
  const [coverMenu, setCoverMenu] = useState<HTMLElement | null>(null);
  const [iconMenu, setIconMenu] = useState<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="group/header">
      {journal.cover ? (
        <div className="group/cover relative h-[30vh] max-h-[280px] min-h-[160px] w-full mono:h-28 mono:min-h-0 overflow-hidden">
          <CoverView cover={journal.cover} />
          <div className="absolute bottom-3 right-4 flex gap-1 opacity-0 transition-opacity group-hover/cover:opacity-100 max-md:opacity-100">
            <button
              type="button"
              onClick={(e) => setCoverMenu(e.currentTarget)}
              className="rounded-md bg-black/45 px-2.5 py-1 text-label font-medium text-white/90 backdrop-blur-sm hover:bg-black/60"
            >
              Change cover
            </button>
            <button type="button" onClick={() => onPage({ cover: null })} className="rounded-md bg-black/45 px-2.5 py-1 text-label font-medium text-white/90 backdrop-blur-sm hover:bg-black/60">
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="h-16 mono:h-4" />
      )}

      <div className="jr-content">
        <div className="jr-indent">
        {journal.icon ? (
          <button
            type="button"
            aria-label="Change icon"
            onClick={(e) => setIconMenu(e.currentTarget)}
            className={`relative z-10 flex size-[78px] items-center justify-center rounded-lg text-[64px] leading-none transition-colors hover:bg-fg/[0.06] mono:-ml-1 mono:size-12 mono:text-[36px] ${journal.cover ? "-mt-[42px] mono:-mt-6" : ""}`}
          >
            {journal.icon}
          </button>
        ) : null}

        <div className="flex h-9 items-center gap-1 pt-1 opacity-0 mono:-ml-2 mono:h-8 mono:empty:h-2 transition-opacity focus-within:opacity-100 group-hover/header:opacity-100 max-md:opacity-100">
          {!journal.icon && (
            <button type="button" onClick={(e) => setIconMenu(e.currentTarget)} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-label text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
              {I.smile} Add icon
            </button>
          )}
          {!journal.cover && (
            <button type="button" onClick={(e) => setCoverMenu(e.currentTarget)} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-label text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
              {I.picture} Add cover
            </button>
          )}
          {journal.description === null && (
            <button type="button" onClick={() => onPage({ description: "" })} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-label text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text">
              {I.info} Add description
            </button>
          )}
        </div>

        <div className="flex items-start gap-1.5 mono:gap-1">
          <TitleInput value={journal.title} onSave={(title) => onPage({ title })} />
          <JournalSwitcher journal={journal} />
        </div>
        {journal.description !== null && <DescriptionInput value={journal.description} onSave={(description) => onPage({ description })} />}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void onUploadCover(file);
        }}
      />

      {coverMenu && (
        <Popover anchor={coverMenu} onClose={() => setCoverMenu(null)} width={340} align={journal.cover ? "end" : "start"} className="p-2" label="Cover">
          <div className="px-1 pb-1.5 text-micro text-ex-muted">Gradients</div>
          <div className="grid grid-cols-4 gap-1.5">
            {GRADIENTS.map((g) => {
              const on = journal.cover?.kind === "gradient" && journal.cover.value === g;
              return (
                <button
                  key={g}
                  type="button"
                  aria-label={`${g} cover`}
                  aria-pressed={on}
                  onClick={() => onPage({ cover: { kind: "gradient", value: g } })}
                  className={`h-12 overflow-hidden rounded-md ring-offset-2 ring-offset-ex-panel transition-shadow ${on ? "ring-2 ring-ex-accent" : "hover:ring-1 hover:ring-fg/30"}`}
                >
                  <CoverView cover={{ kind: "gradient", value: g }} />
                </button>
              );
            })}
          </div>
          <div className="mt-2 border-t border-ex-border pt-1.5">
            <PopItem
              icon={I.picture}
              label="Upload a picture"
              hint="PNG, JPEG, WebP"
              onClick={() => {
                setCoverMenu(null);
                fileRef.current?.click();
              }}
            />
            {journal.cover && (
              <PopItem
                icon={I.trash}
                label="Remove cover"
                danger
                onClick={() => {
                  setCoverMenu(null);
                  onPage({ cover: null });
                }}
              />
            )}
          </div>
        </Popover>
      )}

      {iconMenu && (
        <Popover anchor={iconMenu} onClose={() => setIconMenu(null)} width={332} className="p-2" label="Icon">
          <EmojiPicker
            onPick={(icon) => {
              onPage({ icon });
              setIconMenu(null);
            }}
            onRemove={
              journal.icon
                ? () => {
                    onPage({ icon: null });
                    setIconMenu(null);
                  }
                : undefined
            }
          />
        </Popover>
      )}
    </div>
  );
}

function EmojiPicker({ onPick, onRemove }: { onPick: (emoji: string) => void; onRemove?: () => void }) {
  const [own, setOwn] = useState("");
  // An emoji is one grapheme; Intl.Segmenter keeps flags and joined emoji whole.
  const first = (s: string) => {
    const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
    return seg ? ([...seg.segment(s.trim())][0]?.segment ?? "") : s.trim().slice(0, 2);
  };
  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5">
        <input
          autoFocus
          value={own}
          onChange={(e) => setOwn(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && first(own)) onPick(first(own));
          }}
          placeholder="Type or paste any emoji, then Enter"
          className="h-8 min-w-0 flex-1 rounded-md border border-ex-border-strong bg-ex-panel-2 px-2 text-body text-ex-text outline-none placeholder:text-ex-faint focus:border-ex-accent"
        />
        {onRemove && (
          <button type="button" onClick={onRemove} className="h-8 rounded-md px-2 text-label text-ex-down hover:bg-fg/[0.06]">
            Remove
          </button>
        )}
      </div>
      <div className="grid grid-cols-10 gap-0.5">
        {EMOJIS.map((e) => (
          <button key={e} type="button" onClick={() => onPick(e)} className="flex size-[30px] items-center justify-center rounded-md text-[20px] hover:bg-fg/[0.08]" aria-label={e}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

function TitleInput({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(value), [value]);
  const save = () => {
    const next = text.trim().slice(0, 120) || "Untitled";
    if (next !== value) onSave(next);
    else setText(value);
  };
  // The field lies over a hidden copy of its text, so it is as wide and as tall as the text is and the
  // switcher sits right after the last letter.
  return (
    <div className="relative min-w-0 font-display text-[40px] font-bold leading-[1.2] tracking-[-0.02em] max-md:text-[30px] mono:font-[family-name:inherit] mono:text-[24px] mono:font-[550] mono:leading-[1.3]">
      <div aria-hidden className="invisible whitespace-pre-wrap pr-0.5 [overflow-wrap:anywhere]">
        {text || "Untitled"}
      </div>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        aria-label="Journal title"
        placeholder="Untitled"
        onChange={(e) => setText(e.target.value.replace(/\n/g, ""))}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            setText(value);
            requestAnimationFrame(() => ref.current?.blur());
          }
        }}
        className="absolute inset-0 size-full resize-none overflow-hidden bg-transparent text-ex-text outline-none [overflow-wrap:anywhere] placeholder:text-ex-faint"
      />
    </div>
  );
}

function DescriptionInput({ value, onSave }: { value: string; onSave: (v: string | null) => void }) {
  const [text, setText] = useState(value);
  const style = useStyle(); // The text size follows it, so the height is measured again.
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text, style]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={text}
      autoFocus={value === ""}
      aria-label="Journal description"
      placeholder="Add a description: your rules, the setups you trade, what this journal is for…"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const next = text.trim().slice(0, 2000);
        // Emptied: the description goes away and "Add description" comes back.
        if (!next) onSave(null);
        else if (next !== value) onSave(next);
      }}
      className="mt-1 block w-full resize-none overflow-hidden bg-transparent text-control leading-relaxed text-ex-muted outline-none placeholder:text-ex-faint mono:max-w-[760px] mono:text-[13px]"
    />
  );
}
