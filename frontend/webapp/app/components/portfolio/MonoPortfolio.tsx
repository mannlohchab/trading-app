// The margin split under Mono's portfolio figures.
import { paperMoney } from "./AccountMargin";
import type { Account } from "../../lib/types";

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
