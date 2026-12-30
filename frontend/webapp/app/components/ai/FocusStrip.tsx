// Under a picked row (a calendar event, a news headline): the assistant has it now, and what the user
// can do with it: ask the page's assistant, or open the original article.
import { openAiBubble } from "../../lib/ai-focus";

export function FocusStrip({ note, href, className = "" }: { note: string; href?: string; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-2 bg-ex-accent/10 px-4 pb-2.5 pt-0.5 text-label text-ex-muted shadow-[inset_3px_0_0_var(--color-ex-accent)] ${className}`}>
      <span className="min-w-0 flex-1">{note}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={openAiBubble}
          className="flex items-center gap-1.5 rounded-full bg-ex-accent px-3 py-1 text-label font-medium text-ex-on-accent hover:bg-ex-accent-hover"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden>
            <path d="M8 2c.4 3.2 2.1 4.9 5.3 5.3C10.1 7.7 8.4 9.4 8 12.6 7.6 9.4 5.9 7.7 2.7 7.3 5.9 6.9 7.6 5.2 8 2Z" />
          </svg>
          Ask AI
        </button>
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 rounded-full border border-ex-border-strong bg-ex-panel px-3 py-1 text-label font-medium text-ex-text hover:bg-ex-panel-2"
          >
            Open the article
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M9.5 2.5h4v4M13.5 2.5 8 8M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />
            </svg>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </div>
    </div>
  );
}
