import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { displayName, useAuth } from "../lib/auth";
import { formatUsd } from "../lib/format";
import { useTradingStore } from "../lib/trading-store";

/** Account cluster on the right of the chart toolbar: balance, Trade, and the session menu. */
export function ToolbarSession({
  orderOpen,
  onToggleOrder,
}: {
  orderOpen: boolean;
  onToggleOrder: () => void;
}) {
  const { account } = useTradingStore();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const initial = user ? displayName(user).slice(0, 1).toUpperCase() : "?";

  return (
    <div className="flex items-center gap-2">
      {account && (
        <span className="hidden font-mono text-[13px] tabular-nums text-chart-muted lg:inline" title="Paper buying power">
          {formatUsd(account.available, 2)}
          <span className="ml-1 text-[11px]">USDT</span>
        </span>
      )}
      <button
        type="button"
        aria-pressed={orderOpen}
        onClick={onToggleOrder}
        className="h-7 rounded-full bg-[#2962ff] px-3.5 text-[13px] font-semibold text-white hover:bg-[#1e53e5]"
      >
        Trade
      </button>
      <div ref={menuRef} className="relative">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          title={user ? displayName(user) : "Account"}
          onClick={() => setOpen((current) => !current)}
          className="flex size-7 items-center justify-center rounded-full bg-chart-raised text-[12px] font-semibold text-chart-text hover:bg-chart-hover"
        >
          {initial}
        </button>
        {open && user && (
          <div
            role="menu"
            className="absolute right-0 top-full z-30 mt-1 w-56 overflow-hidden rounded-md border border-chart-border bg-chart-raised py-1 shadow-xl shadow-black/60"
          >
            <div className="px-3 py-2">
              <div className="truncate text-[13px] font-medium text-chart-text">{displayName(user)}</div>
              <div className="truncate text-[12px] text-chart-muted">{user.email}</div>
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() => void onLogout()}
              className="flex w-full px-3 py-2 text-left text-[13px] text-chart-text hover:bg-chart-hover"
            >
              Log out
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
