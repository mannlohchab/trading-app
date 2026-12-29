// Which paper account the app trades on: a dropdown of the user's accounts, oldest first. The
// choice is shared (trading-store.tsx), so the ticket, blotter, chart and portfolio follow it.
import { useRef, useState } from "react";
import { MAX_PAPER_ACCOUNTS, moneyUnit } from "../lib/api/paper";
import { formatUsd } from "../lib/format";
import { useTradingStore } from "../lib/trading-store";
import { useDismiss } from "./ui/dismiss";
import { Caret } from "./ui/Icon";
import { Menu, MenuItem, MenuSeparator } from "./ui/Menu";

export function AccountSelect({
  disabled,
  align = "bottom-start",
  className = "w-full",
  onAddAccount,
}: {
  disabled?: boolean;
  align?: "bottom-start" | "bottom-end";
  className?: string;
  /** Adds an "Add new account" row under the accounts. */
  onAddAccount?: () => void;
}) {
  const { accounts, account, accountId, switchPaperAccount, reloadAccounts, accountStatus } = useTradingStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);

  const selected = accounts.find((a) => a.id === accountId);
  const name = selected?.name ?? account?.name ?? (accountStatus === "error" || (accountId && accounts.length) ? "Account unavailable" : "Loading account…");

  return (
    <div ref={ref} className={`relative ${className}`}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Trading account: ${name}`}
        disabled={disabled || !accounts.length}
        onClick={() => {
          // Accounts made elsewhere (by the assistant, in another tab) show up on opening.
          if (!open) void reloadAccounts();
          setOpen(!open);
        }}
        className="flex h-10 w-full items-center gap-2 rounded border border-ex-field px-3 text-left text-control text-ex-text hover:bg-ex-panel-2 disabled:opacity-60"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        <Caret />
      </button>
      {open && (
        <Menu label="Trading account" align={align} className="w-full min-w-56">
          {accounts.map((a) => (
            <MenuItem
              key={a.id}
              label={a.name}
              hint={a.status === "ACTIVE" ? `${formatUsd(Number(a.availableBalance ?? a.cashBalance ?? 0), 2)} ${moneyUnit(a.currency)}` : "Paused"}
              checked={a.id === accountId}
              onSelect={() => {
                setOpen(false);
                if (a.id !== accountId) switchPaperAccount(a.id);
              }}
            />
          ))}
          {onAddAccount && accounts.length < MAX_PAPER_ACCOUNTS && (
            <>
              <MenuSeparator />
              <MenuItem
                label="Add new account"
                icon={<span aria-hidden className="w-3 shrink-0 text-ex-accent">+</span>}
                onSelect={() => {
                  setOpen(false);
                  // The dialog hands focus back here when it closes.
                  ref.current?.querySelector("button")?.focus();
                  onAddAccount();
                }}
              />
            </>
          )}
        </Menu>
      )}
    </div>
  );
}
