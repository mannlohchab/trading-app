// Mono's portfolio layout: a slim header, a tab row, figures split by hairlines and a full-width
// grid. The table and tab styling lives under .mono-portfolio in app.css.
import type { ReactNode } from "react";
import { paperMoney } from "./AccountMargin";
import type { Account } from "../../lib/types";
import { Icon } from "../ui/Icon";

export function MonoFrame({ actions, tabs, children }: { actions?: ReactNode; tabs: ReactNode; children: ReactNode }) {
  return (
    <div className="mono-ui mono-portfolio h-full overflow-y-auto pb-24">
      <header className="flex min-h-11 flex-wrap items-center gap-2 border-b border-ex-border px-5 py-2 max-md:px-3">
        <Icon size={16}>
          <rect x="3" y="7" width="18" height="13" rx="2" />
          <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" />
        </Icon>
        <h1 className="text-[13px] font-[440] text-ex-text">Portfolio</h1>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-ex-border px-3 py-2">{tabs}</div>
      {children}
    </div>
  );
}

/** How the account's equity splits into margin in use and margin still free. */
export function MarginBar({ account }: { account: Account }) {
  const used = Math.max(account.usedMargin ?? 0, 0);
  const free = Math.max(account.available, 0);
  const parts = [
    { label: "Used margin", amount: account.usedMargin, share: used, color: "bg-[#2a78d6]" },
    { label: "Free margin", amount: account.available, share: free, color: "bg-[#86b6ef]" },
  ];
  return (
    <section aria-label="Margin use" className="border-b border-ex-border px-5 py-3.5">
      <h2 className="text-label text-ex-muted">Margin use</h2>
      <div aria-hidden className="mt-2.5 flex h-3 gap-0.5 overflow-hidden rounded bg-fg/[0.06]">
        {parts.map((p) => p.share > 0 && <span key={p.label} className={p.color} style={{ flexGrow: p.share, flexBasis: 0, minWidth: 4 }} />)}
      </div>
      <dl className="mt-2.5 flex flex-wrap gap-x-16 gap-y-2">
        {parts.map((p) => (
          <div key={p.label}>
            <dt className="flex items-center gap-1.5 text-label text-ex-muted">
              <span aria-hidden className={`size-2 rounded-[2px] ${p.color}`} />
              {p.label}
            </dt>
            <dd className="mt-0.5 text-[13px] tabular-nums text-ex-text">{paperMoney(account, p.amount)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
