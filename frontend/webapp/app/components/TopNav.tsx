import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { displayName, useAuth } from "../lib/auth";
import { formatUsd } from "../lib/format";
import { useTradingStore } from "../lib/trading-store";
import { NotificationsBell } from "./NotificationsBell";
import { useDismiss } from "./ui/dismiss";
import { Kbd } from "./ui/Icon";
import { Menu, MenuItem, MenuSeparator } from "./ui/Menu";
import { Skeleton } from "./ui/Skeleton";

/** Account cluster on the right of the chart toolbar: balance, Trade, and the session menu. */
export function ToolbarSession({
  orderOpen,
  onToggleOrder,
  onShowShortcuts,
}: {
  orderOpen: boolean;
  onToggleOrder: () => void;
  onShowShortcuts: () => void;
}) {
  const { account, accountStatus } = useTradingStore();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [menuRef]);

  const onLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const initial = user ? displayName(user).slice(0, 1).toUpperCase() : "?";

  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="hidden items-baseline gap-1 font-mono text-body text-ex-muted lg:flex" title="Paper buying power">
        {account ? formatUsd(account.available, 2) : accountStatus === "loading" ? <Skeleton className="h-3 w-20" /> : "—"}
        <span className="font-sans text-micro">USDT</span>
      </span>
      <NotificationsBell />
      <a
        href="/mws/"
        target="_blank"
        rel="noopener noreferrer"
        title="Open the MWS Charts terminal in a new tab"
        className="inline-flex h-7 items-center rounded-full bg-ex-panel-2 px-3.5 text-body font-semibold text-ex-text hover:bg-ex-hover"
      >
        MWS Charts
      </a>
      <button
        type="button"
        aria-pressed={orderOpen}
        onClick={onToggleOrder}
        title="Trade (Shift+T)"
        className={`h-7 rounded-full px-3.5 text-body font-semibold text-white ${
          orderOpen ? "bg-ex-accent-hover ring-1 ring-ex-accent-soft/50" : "bg-ex-accent hover:bg-ex-accent-hover"
        }`}
      >
        Trade
      </button>
      <div ref={menuRef} className="relative">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={user ? `Account: ${displayName(user)}` : "Account"}
          onClick={() => setOpen((current) => !current)}
          className="flex size-7 items-center justify-center rounded-full bg-ex-panel-2 text-label font-semibold text-ex-text hover:bg-ex-hover"
        >
          {initial}
        </button>
        {open && user && (
          <Menu label="Account" align="bottom-end" className="w-60">
            <div className="px-3 py-2" role="presentation">
              <div className="truncate text-body font-medium text-ex-text">{displayName(user)}</div>
              <div className="truncate text-label text-ex-muted">{user.email}</div>
            </div>
            <MenuSeparator />
            <MenuItem
              label="Keyboard shortcuts"
              hint={<Kbd>?</Kbd>}
              onSelect={() => {
                setOpen(false);
                onShowShortcuts();
              }}
            />
            <MenuItem label="Log out" onSelect={() => void onLogout()} />
          </Menu>
        )}
      </div>
    </div>
  );
}
