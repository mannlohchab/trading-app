// The reply's disclaimer, tucked behind an "i" so it doesn't repeat as a paragraph under every answer.
export function DisclaimerInfo({ text }: { text: string }) {
  return (
    <span className="group relative flex w-fit">
      {/* A button so keyboard and touch can open it too: hover alone doesn't exist on phones. */}
      <button
        type="button"
        aria-label={text}
        onClick={(e) => e.currentTarget.focus()}
        onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
        className="peer grid size-5 cursor-help place-items-center rounded-full text-ex-muted hover:text-ex-text"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.3v3.7M8 5h.01" />
        </svg>
      </button>
      <span
        aria-hidden
        className="pointer-events-none invisible absolute bottom-full left-0 z-(--z-tooltip) mb-1.5 w-64 rounded-lg border border-ex-border-strong bg-ex-raised px-2.5 py-1.5 text-micro text-ex-text shadow-lg group-hover:visible peer-focus:visible"
      >
        {text}
      </span>
    </span>
  );
}
