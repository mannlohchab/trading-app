import { useState } from "react";
import { useNavigate } from "react-router";
import { useStyle } from "../../lib/theme";
import { Segmented } from "../shell/Page";
import { Icon } from "../ui/Icon";
import { PaperAccountsDialog, type AccountsDialogMode } from "./PaperAccountSettings";

/**
 * The switch between the two portfolio pages, like Replay / Strategy lab on Backtest, with the
 * paper account settings beside it. A page that opens those settings from elsewhere too passes
 * `dialog` and `onDialog`.
 */
export function PortfolioTabs({
  value,
  dialog,
  onDialog,
}: {
  value: "overview" | "analytics";
  dialog?: AccountsDialogMode | null;
  onDialog?: (mode: AccountsDialogMode | null) => void;
}) {
  const navigate = useNavigate();
  const mono = useStyle() === "mono";
  const [own, setOwn] = useState<AccountsDialogMode | null>(null);
  const open = dialog === undefined ? own : dialog;
  const setOpen = onDialog ?? setOwn;
  return (
    <>
    <Segmented
      label="Portfolio section"
      value={value}
      options={[
        { id: "overview", label: "Overview" },
        { id: "analytics", label: "Analytics" },
      ]}
      onChange={(next) => next !== value && navigate(next === "analytics" ? "/portfolio/analytics" : "/portfolio", { viewTransition: true })}
    />
    <button
      type="button"
      aria-label="Account settings"
      title="Account settings"
      aria-haspopup="dialog"
      onClick={() => setOpen("settings")}
      className={
        mono
          ? "press ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-ex-text-2 hover:bg-ex-hover hover:text-ex-text"
          : "press grid size-8 shrink-0 place-items-center rounded-full bg-fg/[0.08] text-ex-text hover:bg-fg/[0.12]"
      }
    >
      <Icon size={16}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </Icon>
      {mono && <span className="max-sm:hidden">Account settings</span>}
    </button>
    {open && <PaperAccountsDialog mode={open} onClose={() => setOpen(null)} />}
    </>
  );
}
