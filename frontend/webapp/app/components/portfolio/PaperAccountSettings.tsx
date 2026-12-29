import { useEffect, useState, type FormEvent } from "react";
import { humanizeApiError } from "../../lib/api/client";
import { createPaperAccount, listPaperAccounts, updatePaperAccount, type PaperAccount } from "../../lib/api/paper";
import { useTradingStore } from "../../lib/trading-store";
import type { Account, PaperAccountSettings as Settings } from "../../lib/types";
import { Panel } from "../shell/Page";

const INPUT = "h-9 w-full rounded-lg border border-ex-field bg-ex-well px-2 text-body text-ex-text focus:border-ex-accent";
const BUTTON = "press rounded-full border border-ex-border px-4 py-1.5 text-body font-medium text-ex-text hover:bg-ex-panel-2 disabled:opacity-50";
const DEFAULTS: Settings = { accountType: "STANDARD", forexLeverage: 10, cryptoLeverage: 1 };

export function PaperAccountSettings({ account }: { account: Account }) {
  return <AccountSettingsForm key={account.id} account={account} />;
}

function AccountSettingsForm({ account }: { account: Account }) {
  const { refreshTrading, switchPaperAccount } = useTradingStore();
  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  const [listingError, setListingError] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [edits, setEdits] = useState<Partial<{ accountType: Settings["accountType"]; forexLeverage: string; cryptoLeverage: string }>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    listPaperAccounts(abort.signal)
      .then((items) => setAccounts(items.filter((item) => item.status === "ACTIVE")))
      .catch((err) => { if (!abort.signal.aborted) setListingError(humanizeApiError(err)); });
    return () => abort.abort();
  }, []);

  const current = creating ? DEFAULTS : account;
  const accountType = edits.accountType ?? current.accountType ?? DEFAULTS.accountType;
  const forexLeverage = edits.forexLeverage ?? String(current.forexLeverage ?? DEFAULTS.forexLeverage);
  const cryptoLeverage = edits.cryptoLeverage ?? String(current.cryptoLeverage ?? DEFAULTS.cryptoLeverage);
  const settings: Settings = { accountType, forexLeverage: Number(forexLeverage), cryptoLeverage: Number(cryptoLeverage) };
  const changed = Object.keys(edits).length > 0;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (!creating && !changed)) return;
    if (creating && !name.trim()) { setError("Enter a name for the account."); return; }
    const valid = (value: number) => Number.isInteger(value) && value >= 1 && value <= 100;
    if (!valid(settings.forexLeverage) || !valid(settings.cryptoLeverage)) {
      setError("Enter a whole number from 1 to 100 for leverage.");
      return;
    }
    setPending(true);
    setError("");
    setStatus("");
    try {
      if (creating) {
        const created = await createPaperAccount(name.trim(), settings);
        switchPaperAccount(created.id);
      } else {
        const changes: Partial<Settings> = {};
        if (edits.accountType !== undefined) changes.accountType = settings.accountType;
        if (edits.forexLeverage !== undefined) changes.forexLeverage = settings.forexLeverage;
        if (edits.cryptoLeverage !== undefined) changes.cryptoLeverage = settings.cryptoLeverage;
        await updatePaperAccount(account.id, changes);
        await refreshTrading();
        setEdits({});
        setStatus("Settings saved.");
      }
    } catch (err) {
      setError(humanizeApiError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Panel className="mb-6" title={creating ? "Create a paper account" : "Paper account settings"}>
      <form onSubmit={onSubmit} onChange={() => { setError(""); setStatus(""); }} className="space-y-3">
        {!creating && accounts.length > 0 && (
          <label className="block max-w-xs space-y-1 text-body text-ex-muted">
            <span>Active paper account</span>
            <select className={INPUT} value={account.id} onChange={(e) => switchPaperAccount(e.target.value)} disabled={pending || accounts.length < 2}>
              {accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        )}
        {!creating && listingError && <p className="text-body text-ex-muted" role="status">{listingError}</p>}
        {creating && <label className="block max-w-xs space-y-1 text-body text-ex-muted">
          <span>Account name</span>
          <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-body text-ex-muted">
            <span>Account type</span>
            <select className={INPUT} value={accountType} onChange={(e) => setEdits({ ...edits, accountType: e.target.value === "RAW" ? "RAW" : "STANDARD" })} disabled={pending}>
              <option value="STANDARD">Standard</option>
              <option value="RAW">Raw</option>
            </select>
          </label>
          <label className="space-y-1 text-body text-ex-muted">
            <span>Forex and gold leverage</span>
            <input className={INPUT} type="number" min={1} max={100} step={1} required value={forexLeverage}
              onChange={(e) => setEdits({ ...edits, forexLeverage: e.target.value })} disabled={pending} aria-describedby="paper-leverage-help" />
          </label>
          <label className="space-y-1 text-body text-ex-muted">
            <span>Crypto leverage</span>
            <input className={INPUT} type="number" min={1} max={100} step={1} required value={cryptoLeverage}
              onChange={(e) => setEdits({ ...edits, cryptoLeverage: e.target.value })} disabled={pending} aria-describedby="paper-leverage-help" />
          </label>
        </div>
        <p className="text-label text-ex-muted">For forex and gold, Standard includes trading costs in the spread. Raw offers a tighter spread and charges commission.</p>
        <p id="paper-leverage-help" className="text-label text-ex-muted">
          Choose 1 for 1:1 up to 100 for 1:100. Higher leverage lets you open larger trades with less margin. A small price move can cause a large loss and force a position to close. Leverage changes apply to new positions.
        </p>
        <div className="flex flex-wrap gap-2">
          <button className={BUTTON} type="submit" disabled={pending || (!creating && !changed)}>{pending ? "Saving…" : creating ? "Create account" : "Save settings"}</button>
          <button className={BUTTON} type="button" disabled={pending} onClick={() => {
            setCreating(!creating);
            setName("");
            setEdits({});
            setError("");
            setStatus("");
          }}>{creating ? "Cancel" : "New paper account"}</button>
        </div>
        {error && <p role="alert" className="text-body text-ex-down">{error}</p>}
        {status && <p role="status" className="text-body text-ex-up">{status}</p>}
      </form>
    </Panel>
  );
}
