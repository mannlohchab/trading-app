import { useEffect, useState } from "react";
import { useParams } from "react-router";
import type { Route } from "./+types/shared-backtest";
import { AnalyticsView } from "../components/backtests/AnalyticsView";
import { ApiError } from "../lib/api/client";
import { getShared, type SharedSession } from "../lib/backtests/insights";
import { shortDate, symbolName } from "../lib/backtests/stats";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Shared backtest — TradingGurukul" }, { name: "robots", content: "noindex" }];
}

/** Public, read-only view of a shared session: settings and analytics, no trade notes. */
export default function SharedBacktestPage() {
  const { token = "" } = useParams();
  const [data, setData] = useState<SharedSession | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    getShared(token)
      .then(setData)
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setMissing(true) : setError("Could not load this session.")));
  }, [token]);

  return (
    <div className="min-h-screen bg-ex-bg">
      <div className="mx-auto w-full max-w-5xl px-5 py-8">
        <div className="text-label text-ex-muted">TradingGurukul · shared backtest</div>
        {missing && <p className="mt-4 text-body text-ex-text">This link is no longer shared.</p>}
        {error && <p role="alert" className="mt-4 text-body text-ex-down">{error}</p>}
        {!data && !missing && !error && <p className="mt-4 text-body text-ex-muted">Loading…</p>}
        {data && (
          <>
            <h1 className="mt-2 font-display text-[28px] font-semibold tracking-tight text-ex-text">{data.name}</h1>
            <p className="mt-1 text-body text-ex-muted">
              {data.symbols.map(symbolName).join(", ")} · {shortDate(data.range_start)} – {shortDate(data.range_end)} · {data.mode === "prop" ? "Prop firm" : "Practice"}
            </p>
            <AnalyticsView analytics={data.analytics} currency={data.currency} startingBalance={data.starting_balance} />
          </>
        )}
      </div>
    </div>
  );
}
