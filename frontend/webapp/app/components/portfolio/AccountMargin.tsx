import { formatUsd } from "../../lib/format";
import type { Account } from "../../lib/types";

export function MarginCallNotice({ account }: { account: Account }) {
  if (!account.marginCallAt) return null;
  return (
    <p role="status" className="rounded-lg border border-ex-down/40 px-3 py-2 text-body text-ex-down">
      <strong>Margin call.</strong> Your margin level is low. If it falls further, positions may close automatically.
    </p>
  );
}

export function paperMoney(account: Account, amount: number | null | undefined): string {
  return amount == null ? "—" : `${formatUsd(amount, 2)} ${account.currency ?? "USDT"}`;
}

export function AccountMargin({ account }: { account: Account }) {
  return (
    <section aria-label="Account margin" className="space-y-2">
      <h3 className="text-control font-semibold text-ex-text">Account margin</h3>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 text-body">
        <dt className="text-ex-muted">Equity</dt>
        <dd className="text-right font-mono text-ex-text">{paperMoney(account, account.equity)}</dd>
        <dt className="text-ex-muted">Used margin</dt>
        <dd className="text-right font-mono text-ex-text">{paperMoney(account, account.usedMargin)}</dd>
        <dt className="text-ex-muted">Free margin</dt>
        <dd className="text-right font-mono text-ex-text">{paperMoney(account, account.available)}</dd>
        <dt className="text-ex-muted">Margin level</dt>
        <dd className="text-right font-mono text-ex-text">{account.marginLevel == null ? "—" : `${formatUsd(account.marginLevel)}%`}</dd>
      </dl>
      <MarginCallNotice account={account} />
    </section>
  );
}
