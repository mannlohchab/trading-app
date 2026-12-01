/** Placeholder bar while data loads. */
export function Skeleton({ className = "h-3 w-16" }: { className?: string }) {
  return <span aria-hidden className={`inline-block animate-pulse rounded-sm bg-ex-panel-2 ${className}`} />;
}

/** Centred message for an empty or failed area, with an optional action. */
export function EmptyState({
  title,
  description,
  tone = "muted",
  action,
}: {
  title: string;
  description?: string;
  tone?: "muted" | "error";
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-4 py-6 text-center">
      <p className={`text-body ${tone === "error" ? "text-ex-down" : "text-ex-muted"}`}>{title}</p>
      {description && <p className="max-w-sm text-label text-ex-muted">{description}</p>}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-2 h-7 rounded border border-ex-border-strong px-2.5 text-label font-medium text-ex-text hover:bg-ex-panel-2"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
