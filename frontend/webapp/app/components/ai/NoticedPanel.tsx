// "Noticed": patterns in the user's replay practice trades that the app spotted from the numbers.
// The user confirms which ones are right, dismisses the rest, and can refresh the list.
import { useEffect, useState } from "react";
import { aiErrorMessage, refreshInsights, setInsightStatus, type Insight, type InsightList } from "../../lib/api/ai";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

/** A share of trades, 0 to 1, as a whole percentage with no sign: it is not a price change. */
const share = (v: number) => `${Math.round(v * 100)}%`;

/** Builds a human-readable evidence line from whatever numbers are present. */
function evidenceLine(e: Insight["evidence"]): string {
  const parts: string[] = [];
  parts.push(`${e.sample} of ${e.trades} trades`);
  if (e.winRate != null && e.baselineWinRate != null) {
    parts.push(`${share(e.winRate)} won vs ${share(e.baselineWinRate)} otherwise`);
  } else if (e.winRate != null) {
    parts.push(`${share(e.winRate)} won`);
  }
  if (e.avgR != null && e.baselineAvgR != null) {
    parts.push(`avg ${e.avgR >= 0 ? "+" : ""}${e.avgR.toFixed(1)}R vs ${e.baselineAvgR >= 0 ? "+" : ""}${e.baselineAvgR.toFixed(1)}R`);
  } else if (e.avgR != null) {
    parts.push(`avg ${e.avgR >= 0 ? "+" : ""}${e.avgR.toFixed(1)}R`);
  }
  return parts.join(" · ");
}

function InsightCard({
  insight,
  onStatus,
  busy,
}: {
  insight: Insight;
  onStatus: (id: string, status: "CONFIRMED" | "DISMISSED" | "NEW") => void;
  busy: boolean;
}) {
  const ev = evidenceLine(insight.evidence);
  if (insight.status === "NEW") {
    return (
      <div className="rounded-xl border border-ex-border bg-ex-panel-2/60 p-3">
        <p className="text-body font-medium text-ex-text">{insight.title}</p>
        <p className="mt-0.5 text-label text-ex-text-2">{insight.detail}</p>
        {ev && <p className="mt-1 font-mono text-micro text-ex-muted">{ev}</p>}
        <div className="mt-2.5 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onStatus(insight.id, "CONFIRMED")}
            className="press h-7 rounded-full bg-ex-up/15 px-3 text-label font-medium text-ex-up hover:bg-ex-up/25 disabled:opacity-50"
          >
            Yes, that's me
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onStatus(insight.id, "DISMISSED")}
            className="press h-7 rounded-full bg-fg/[0.05] px-3 text-label text-ex-text-2 hover:bg-fg/[0.09] hover:text-ex-text disabled:opacity-50"
          >
            Not right
          </button>
        </div>
      </div>
    );
  }
  if (insight.status === "CONFIRMED") {
    return (
      <div className="flex items-start gap-2 rounded-xl px-3 py-2 hover:bg-fg/[0.03]">
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-ex-text">{insight.title}</p>
          {ev && <p className="mt-0.5 font-mono text-micro text-ex-muted">{ev}</p>}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => onStatus(insight.id, "DISMISSED")}
          aria-label={`Remove confirmed insight: ${insight.title}`}
          className="press shrink-0 h-7 rounded-full px-2.5 text-micro text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-down disabled:opacity-50"
        >
          Remove
        </button>
      </div>
    );
  }
  // DISMISSED — rendered inside the disclosure
  return (
    <div className="flex items-start gap-2 rounded-xl px-3 py-2 hover:bg-fg/[0.03]">
      <div className="min-w-0 flex-1">
        <p className="text-body text-ex-text-2">{insight.title}</p>
        {ev && <p className="mt-0.5 font-mono text-micro text-ex-muted">{ev}</p>}
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => onStatus(insight.id, "NEW")}
        aria-label={`Bring back insight: ${insight.title}`}
        className="press shrink-0 h-7 rounded-full px-2.5 text-micro text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text disabled:opacity-50"
      >
        Bring back
      </button>
    </div>
  );
}

export function NoticedPanel({ onNewCount }: { onNewCount?: (count: number) => void }) {
  const [data, setData] = useState<InsightList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [dismissedOpen, setDismissedOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { toast } = useToast();

  const load = () => {
    let live = true;
    setData(null);
    setLoadError(null);
    // Recomputed from the trades each time the tab opens (plain arithmetic, one query): someone who
    // never chats with the AI would otherwise never get a pattern.
    refreshInsights().then(
      (d) => { if (live) setData(d); },
      (err) => { if (live) setLoadError(aiErrorMessage(err)); },
    );
    return () => { live = false; };
  };

  useEffect(() => {
    return load();
  }, []);

  const handleStatus = async (id: string, status: "CONFIRMED" | "DISMISSED" | "NEW") => {
    if (!data) return;
    // Optimistic update
    const prev = data.insights.find((x) => x.id === id);
    if (!prev) return;
    setData({ ...data, insights: data.insights.map((x) => (x.id === id ? { ...x, status } : x)) });
    setBusyId(id);
    try {
      const updated = await setInsightStatus(id, status);
      setData((d) => d ? { ...d, insights: d.insights.map((x) => (x.id === id ? updated : x)) } : d);
    } catch (err) {
      // Rollback
      setData((d) => d ? { ...d, insights: d.insights.map((x) => (x.id === id ? prev : x)) } : d);
      toast({ tone: "error", title: "Couldn't update", description: aiErrorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const d = await refreshInsights();
      setData(d);
    } catch (err) {
      toast({ tone: "error", title: "Couldn't refresh", description: aiErrorMessage(err) });
    } finally {
      setRefreshing(false);
    }
  };

  const newInsights = data?.insights.filter((i) => i.status === "NEW") ?? [];
  // Keeps the badge on the tab in step with the list as patterns are confirmed or dismissed.
  useEffect(() => {
    if (data) onNewCount?.(data.insights.filter((i) => i.status === "NEW").length);
  }, [data, onNewCount]);
  const confirmed = data?.insights.filter((i) => i.status === "CONFIRMED") ?? [];
  const dismissed = data?.insights.filter((i) => i.status === "DISMISSED") ?? [];

  return (
    <div className="max-h-[min(70vh,560px)] space-y-4 overflow-y-auto p-4">
      <p className="text-label text-ex-text-2">
        Patterns in your own replay practice trades. They come from the numbers, not from the AI's opinion. Tell the AI which ones are right.
      </p>

      {loadError && (
        <div className="flex items-center gap-3">
          <p className="text-label text-ex-down">{loadError}</p>
          <button type="button" onClick={load} className="press h-7 rounded-full px-3 text-label text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text">
            Retry
          </button>
        </div>
      )}

      {!data && !loadError && (
        <div className="space-y-2" aria-label="Loading patterns">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      )}

      {data && (
        <>
          {/* Not enough trades */}
          {data.trades < data.minTrades ? (
            <p className="rounded-xl bg-fg/[0.04] px-3 py-4 text-center text-label text-ex-muted">
              Take at least {data.minTrades} replay trades and patterns will show up here. You have {data.trades} so far.
            </p>
          ) : !data.insights.length ? (
            <p className="rounded-xl bg-fg/[0.04] px-3 py-4 text-center text-label text-ex-muted">
              Nothing stands out in your trades yet.
            </p>
          ) : (
            <>
              {/* Is this you? */}
              {newInsights.length > 0 && (
                <section>
                  <h3 className="mb-2 px-1 text-micro font-medium uppercase tracking-wide text-ex-muted">Is this you?</h3>
                  <div className="space-y-2">
                    {newInsights.map((ins) => (
                      <InsightCard key={ins.id} insight={ins} onStatus={handleStatus} busy={busyId === ins.id} />
                    ))}
                  </div>
                </section>
              )}

              {/* Confirmed */}
              {confirmed.length > 0 && (
                <section>
                  <h3 className="mb-1 px-1 text-micro font-medium uppercase tracking-wide text-ex-muted">Confirmed</h3>
                  <div className="space-y-0.5">
                    {confirmed.map((ins) => (
                      <InsightCard key={ins.id} insight={ins} onStatus={handleStatus} busy={busyId === ins.id} />
                    ))}
                  </div>
                </section>
              )}

              {/* Dismissed (collapsible) */}
              {dismissed.length > 0 && (
                <section>
                  <button
                    type="button"
                    aria-expanded={dismissedOpen}
                    onClick={() => setDismissedOpen((o) => !o)}
                    className="press flex items-center gap-1.5 px-1 text-micro font-medium uppercase tracking-wide text-ex-muted hover:text-ex-text"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      className={`size-3 transition-transform ${dismissedOpen ? "rotate-90" : ""}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden
                    >
                      <path d="M5 3l6 5-6 5" />
                    </svg>
                    Dismissed ({dismissed.length})
                  </button>
                  {dismissedOpen && (
                    <div className="mt-1 space-y-0.5">
                      {dismissed.map((ins) => (
                        <InsightCard key={ins.id} insight={ins} onStatus={handleStatus} busy={busyId === ins.id} />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {/* Check again */}
          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefresh}
              className="press flex h-8 items-center gap-2 rounded-full border border-ex-border px-3 text-label text-ex-text-2 hover:border-ex-border-strong hover:text-ex-text disabled:opacity-60"
            >
              {refreshing ? (
                <>
                  <span className="size-3 animate-spin rounded-full border-2 border-ex-border-strong border-t-ex-text" aria-hidden />
                  Checking…
                </>
              ) : (
                "Check again"
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
