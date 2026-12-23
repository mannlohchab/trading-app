// The Sessions tab without a session chosen: open the one used last.
import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import type { Route } from "./+types/backtests-sessions";
import { Empty, ErrorNote, primary } from "../components/backtests/ui";
import { humanizeApiError } from "../lib/auth";
import { listSessions } from "../lib/backtests/api";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Backtest sessions — TradingGurukul" }];
}

export default function SessionsIndex() {
  // undefined while loading, null when there are none
  const [latest, setLatest] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    listSessions()
      .then((all) => setLatest((all.find((s) => s.status !== "ARCHIVED") ?? all[0])?.id ?? null))
      .catch((e) => setError(humanizeApiError(e)));
  }, []);

  if (error) return <ErrorNote message={error} />;
  if (latest === undefined) return <p className="text-body text-ex-muted">Loading…</p>;
  if (latest) return <Navigate to={`/backtests/${latest}`} replace />;
  return (
    <Empty title="No backtesting sessions yet">
      <p>Choose symbols, a date range and a balance, then replay the market bar by bar.</p>
      <Link to="/backtests/new" className={`${primary} mt-4`}>
        New session
      </Link>
    </Empty>
  );
}
