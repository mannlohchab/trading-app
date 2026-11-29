import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { displayName, useAuth } from "../lib/auth";
import { formatPct, formatPrice, formatUsd } from "../lib/format";
import { useTradingStore } from "../lib/trading-store";

/** Left rail: brand, market search, live watchlist, account value and the signed-in user. */
export function Sidebar() {
  const { symbol, setSymbol, markets, account } = useTradingStore();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? markets.filter((m) => m.market.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
      : markets;
    return filtered.slice(0, 40);
  }, [markets, query]);

  const onLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <aside className="hidden w-60 shrink-0 flex-col overflow-hidden rounded-xl border border-ex-border bg-ex-panel md:flex">
      <div className="flex items-center gap-2.5 px-4 py-3.5">
        <span className="flex size-7 items-center justify-center rounded-lg bg-ex-accent text-[13px] font-bold text-black">
          Z
        </span>
        <span className="text-[14px] font-semibold tracking-tight text-ex-text">ZRS Exchange</span>
      </div>

      <div className="px-3 pb-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search markets"
          className="w-full rounded-lg border border-ex-border bg-ex-bg px-3 py-1.5 text-[12px] text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-border-strong"
        />
      </div>

      <div className="px-4 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-ex-muted">Watchlist</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list.length === 0 && <p className="px-2 py-3 text-[12px] text-ex-muted">No markets</p>}
        {list.map((m) => {
          const active = m.market === symbol;
          const up = m.changePct24h >= 0;
          return (
            <button
              key={m.market}
              type="button"
              onClick={() => setSymbol(m.market)}
              className={`flex w-full items-center justify-between rounded-lg px-2 py-2 text-left ${
                active ? "bg-ex-panel-2" : "hover:bg-ex-panel-2/60"
              }`}
            >
              <span className="flex flex-col leading-tight">
                <span className="text-[12px] font-semibold text-ex-text">{m.base}</span>
                <span className="text-[10px] text-ex-muted">{m.quote}</span>
              </span>
              <span className="flex flex-col items-end font-mono leading-tight">
                <span className="text-[12px] text-ex-text">{formatPrice(m.last, m.pricePrecision)}</span>
                <span className={`text-[10px] ${up ? "text-ex-up" : "text-ex-down"}`}>{formatPct(m.changePct24h)}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="border-t border-ex-border p-3">
        {account && (
          <div className="mb-3">
            <div className="text-[10px] uppercase tracking-wider text-ex-muted">Paper balance</div>
            <div className="font-mono text-[16px] font-semibold text-ex-text">
              {formatUsd(account.available, 2)} <span className="text-[10px] text-ex-muted">USDT</span>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ex-panel-2 text-[12px] font-semibold uppercase text-ex-text">
            {(user ? displayName(user) : "?").charAt(0)}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ex-text" title={user?.email}>
            {user ? displayName(user) : ""}
          </span>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="rounded-md border border-ex-border px-2 py-1 text-[11px] text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
          >
            Log out
          </button>
        </div>
      </div>
    </aside>
  );
}
