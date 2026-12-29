import { useState, type FormEvent } from "react";
import { humanizeApiError } from "../../lib/api/client";
import { BALANCE_LIMITS, closePaperAccount, createPaperAccount, LEVERAGE_LIMITS, moneyUnit, STARTING_BALANCE, startingAccount, updatePaperAccount, type PaperAccount } from "../../lib/api/paper";
import { useTradingStore } from "../../lib/trading-store";
import { formatUsd } from "../../lib/format";
import type { Account, Challenge, ChallengeRules, PaperAccountSettings as Settings } from "../../lib/types";
import { Button } from "../ui/Button";
import { CloseIcon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";

const INPUT = "h-9 w-full rounded-lg border border-ex-field bg-ex-well px-2 text-body text-ex-text focus:border-ex-accent";
const BUTTON = "press rounded-full border border-ex-border px-4 py-1.5 text-body font-medium text-ex-text hover:bg-ex-panel-2 disabled:opacity-50";
const DEFAULTS: Settings = { accountType: "STANDARD", forexLeverage: 10, cryptoLeverage: 1 };
const BALANCES = [500, 1_000, 5_000, 10_000, 50_000, 100_000];
const CHALLENGE_FIELDS: { key: keyof ChallengeRules; label: string; min: number; max: number }[] = [
  { key: "profitTargetPct", label: "Profit target %", min: 1, max: 100 },
  { key: "maxDailyLossPct", label: "Daily loss limit %", min: 0.5, max: 50 },
  { key: "maxTotalLossPct", label: "Maximum loss %", min: 1, max: 50 },
];
const CHALLENGE_DEFAULTS = { profitTargetPct: "10", maxDailyLossPct: "5", maxTotalLossPct: "10" };
const CHALLENGE_LABEL = { ACTIVE: "Challenge", PASSED: "Passed", FAILED: "Failed" };
const CHALLENGE_TONE = { ACTIVE: "text-ex-accent", PASSED: "text-ex-up", FAILED: "text-ex-down" };
const ENDED_BECAUSE = { PROFIT_TARGET: "the profit target was reached", DAILY_LOSS: "the daily loss limit was hit", MAX_LOSS: "the maximum loss was hit" };
const whole = (value: number) => value.toLocaleString("en-US");

export type AccountsDialogMode = "settings" | "create";

/** Every paper account in one dialog: pick one, change its settings, delete it or add another. */
export function PaperAccountsDialog({ mode, onClose }: { mode: AccountsDialogMode; onClose: () => void }) {
  const { accounts, account, accountId, accountStatus, accountError, switchPaperAccount } = useTradingStore();
  const [creating, setCreating] = useState(mode === "create");

  return (
    <Modal open onClose={onClose} label="Paper accounts" className="max-w-2xl" position="center">
      <div className="max-h-[85vh] space-y-4 overflow-y-auto p-5">
        <div className="flex items-center gap-3">
          <h2 className="text-control font-semibold text-ex-text">Paper accounts</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="press ml-auto rounded-full p-1.5 text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text">
            <CloseIcon />
          </button>
        </div>
        <ul aria-label="All paper accounts" className="max-h-52 space-y-1 overflow-y-auto">
          {accounts.map((item) => {
            const inUse = !creating && item.id === accountId;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={inUse ? "true" : undefined}
                  onClick={() => {
                    setCreating(false);
                    if (item.id !== accountId) switchPaperAccount(item.id);
                  }}
                  className="press flex w-full items-center gap-3 rounded-lg border border-ex-border px-3 py-2 text-left hover:bg-ex-panel-2 aria-current:border-ex-accent aria-current:bg-ex-panel-2"
                >
                  <span className="min-w-0 flex-1 truncate text-body font-medium text-ex-text">{item.name}</span>
                  {item.challenge && <span className={`shrink-0 text-micro font-semibold uppercase tracking-wide ${CHALLENGE_TONE[item.challenge.status]}`}>{CHALLENGE_LABEL[item.challenge.status]}</span>}
                  {inUse && <span className="shrink-0 text-micro font-semibold uppercase tracking-wide text-ex-accent">In use</span>}
                  <span className="shrink-0 font-mono text-label text-ex-muted">
                    {item.status === "ACTIVE" ? `${formatUsd(Number(item.cashBalance ?? 0), 2)} ${moneyUnit(item.currency)}` : "Paused"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {!creating && (
          <button type="button" className={BUTTON} onClick={() => setCreating(true)}>+ Add new account</button>
        )}
        <div className="border-t border-ex-border pt-4">
          {creating || account ? (
            <AccountSettingsForm
              key={creating ? "new" : account!.id}
              account={creating ? null : account}
              onCancel={() => setCreating(false)}
              onCreated={onClose}
            />
          ) : accountStatus === "error" ? (
            <p role="alert" className="text-body text-ex-down">This account couldn't be loaded{accountError ? `: ${accountError}` : "."} Retrying automatically…</p>
          ) : (
            <Skeleton className="h-40 rounded-lg" />
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Settings of `account`, or the new-account form when it is null. */
function AccountSettingsForm({ account, onCancel, onCreated }: { account: Account | null; onCancel: () => void; onCreated: () => void }) {
  const { accounts, refreshTrading, switchPaperAccount } = useTradingStore();
  const { toast } = useToast();
  const creating = !account;
  const [deleting, setDeleting] = useState<PaperAccount | null>(null);
  const [name, setName] = useState("");
  const [balance, setBalance] = useState(STARTING_BALANCE);
  const [isChallenge, setIsChallenge] = useState(false);
  const [rules, setRules] = useState<Record<keyof ChallengeRules, string>>(CHALLENGE_DEFAULTS);
  const [edits, setEdits] = useState<Partial<{ accountType: Settings["accountType"]; forexLeverage: string; cryptoLeverage: string }>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const inUse = accounts.find((a) => a.id === account?.id);
  const current = account ?? DEFAULTS;
  const accountType = edits.accountType ?? current.accountType ?? DEFAULTS.accountType;
  const forexLeverage = edits.forexLeverage ?? String(current.forexLeverage ?? DEFAULTS.forexLeverage);
  const cryptoLeverage = edits.cryptoLeverage ?? String(current.cryptoLeverage ?? DEFAULTS.cryptoLeverage);
  const settings: Settings = { accountType, forexLeverage: Number(forexLeverage), cryptoLeverage: Number(cryptoLeverage) };
  const changed = Object.keys(edits).length > 0;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (!creating && !changed)) return;
    if (creating && !name.trim()) { setError("Enter a name for the account."); return; }
    const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
    if (creating && !within(Number(balance), BALANCE_LIMITS.min, BALANCE_LIMITS.max)) {
      setError(`Enter a whole starting balance from ${whole(BALANCE_LIMITS.min)} to ${whole(BALANCE_LIMITS.max)} USD.`);
      return;
    }
    if (!within(settings.forexLeverage, 1, LEVERAGE_LIMITS.forex) || !within(settings.cryptoLeverage, 1, LEVERAGE_LIMITS.crypto)) {
      setError(`Enter a whole number for leverage: up to ${LEVERAGE_LIMITS.forex} for forex and gold, up to ${LEVERAGE_LIMITS.crypto} for crypto.`);
      return;
    }
    let challenge: ChallengeRules | undefined;
    if (creating && isChallenge) {
      challenge = { profitTargetPct: Number(rules.profitTargetPct), maxDailyLossPct: Number(rules.maxDailyLossPct), maxTotalLossPct: Number(rules.maxTotalLossPct) };
      if (CHALLENGE_FIELDS.some(({ key, min, max }) => !(challenge![key] >= min && challenge![key] <= max))) {
        setError(`Enter ${CHALLENGE_FIELDS.map((f) => `${f.label.replace(" %", "").toLowerCase()} from ${f.min} to ${f.max}%`).join(", ")}.`);
        return;
      }
      if (challenge.maxDailyLossPct > challenge.maxTotalLossPct) { setError("The daily loss limit can't be more than the maximum loss."); return; }
    }
    setPending(true);
    setError("");
    setStatus("");
    try {
      if (!account) {
        const created = await createPaperAccount(name.trim(), String(Number(balance)), settings, challenge);
        switchPaperAccount(created.id);
        toast({ tone: "success", title: `${created.name} created` });
        onCreated();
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
    <>
      <form onSubmit={onSubmit} onChange={() => { setError(""); setStatus(""); }} className="space-y-3">
        <h3 className="break-words text-body font-semibold text-ex-text">{account ? `Settings for ${inUse?.name ?? "this account"}` : "New paper account"}</h3>
        {creating && <div role="group" aria-label="Demo or challenge" className="grid max-w-md grid-cols-2 gap-2">
          {[false, true].map((value) => (
            <button key={String(value)} type="button" disabled={pending} aria-pressed={isChallenge === value} onClick={() => { setIsChallenge(value); setError(""); }}
              className="press rounded-lg border border-ex-field px-3 py-2 text-body text-ex-text hover:bg-ex-panel-2 aria-pressed:border-ex-accent aria-pressed:bg-ex-panel-2 aria-pressed:font-semibold">
              {value ? "Prop firm challenge" : "Demo account"}
            </button>
          ))}
        </div>}
        {account?.challenge && <ChallengeSummary challenge={account.challenge} currency={account.currency} />}
        {creating && <label className="block max-w-xs space-y-1 text-body text-ex-muted">
          <span>Account name</span>
          <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>}
        {creating && <div className="max-w-md space-y-2 text-body text-ex-muted">
          <label className="block max-w-xs space-y-1">
            <span>Starting balance (USD)</span>
            <input className={INPUT} type="number" inputMode="numeric" min={BALANCE_LIMITS.min} max={BALANCE_LIMITS.max} step={1} required value={balance}
              onChange={(e) => setBalance(e.target.value)} disabled={pending} aria-describedby="paper-balance-help" />
          </label>
          <div role="group" aria-label="Starting balance" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {BALANCES.map((amount) => (
              <button key={amount} type="button" disabled={pending} aria-pressed={Number(balance) === amount} onClick={() => { setBalance(String(amount)); setError(""); }}
                className="press rounded border border-ex-field px-2 py-1.5 text-label tabular-nums text-ex-text hover:bg-ex-panel-2 aria-pressed:border-ex-accent aria-pressed:font-semibold">
                {whole(amount)}
              </button>
            ))}
          </div>
          <p id="paper-balance-help" className="text-label">Pick an amount or type your own, from {whole(BALANCE_LIMITS.min)} to {whole(BALANCE_LIMITS.max)}. You can't change it after the account is created.</p>
        </div>}
        {creating && isChallenge && <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-3">
            {CHALLENGE_FIELDS.map(({ key, label, min, max }) => (
              <label key={key} className="space-y-1 text-body text-ex-muted">
                <span>{label}</span>
                <input className={INPUT} type="number" inputMode="decimal" min={min} max={max} step="any" required value={rules[key]} disabled={pending}
                  onChange={(e) => setRules({ ...rules, [key]: e.target.value })} aria-describedby="paper-challenge-help" />
              </label>
            ))}
          </div>
          <p id="paper-challenge-help" className="text-label text-ex-muted">
            Percentages are of the starting balance. You pass when closed profit reaches the target with no open positions. You fail if equity, including open positions, hits a loss limit; positions are then closed. The daily limit restarts at 5 pm New York time. Rules can't be changed later.
          </p>
        </div>}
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
            <input className={INPUT} type="number" min={1} max={LEVERAGE_LIMITS.forex} step={1} required value={forexLeverage}
              onChange={(e) => setEdits({ ...edits, forexLeverage: e.target.value })} disabled={pending} aria-describedby="paper-leverage-help" />
          </label>
          <label className="space-y-1 text-body text-ex-muted">
            <span>Crypto leverage</span>
            <input className={INPUT} type="number" min={1} max={LEVERAGE_LIMITS.crypto} step={1} required value={cryptoLeverage}
              onChange={(e) => setEdits({ ...edits, cryptoLeverage: e.target.value })} disabled={pending} aria-describedby="paper-leverage-help" />
          </label>
        </div>
        <p className="text-label text-ex-muted">For forex and gold, Standard includes trading costs in the spread. Raw offers a tighter spread and charges commission.</p>
        <p id="paper-leverage-help" className="text-label text-ex-muted">
          100 means 1:100. Forex and gold go up to 1:{LEVERAGE_LIMITS.forex}, crypto up to 1:{LEVERAGE_LIMITS.crypto}. Higher leverage lets you open larger trades with less margin. A small price move can cause a large loss and force a position to close. Leverage changes apply to new positions.
        </p>
        <div className="flex flex-wrap gap-2">
          <button className={BUTTON} type="submit" disabled={pending || (!creating && !changed)}>{pending ? "Saving…" : creating ? (isChallenge ? "Start challenge" : "Create account") : "Save settings"}</button>
          {creating && <button className={BUTTON} type="button" disabled={pending} onClick={onCancel}>Cancel</button>}
          {!creating && inUse && accounts.length > 1 && (
            <button className="press rounded-full px-4 py-1.5 text-body font-medium text-ex-down hover:bg-ex-panel-2 disabled:opacity-50" type="button" disabled={pending} onClick={() => setDeleting(inUse)}>
              Delete account
            </button>
          )}
        </div>
        {error && <p role="alert" className="text-body text-ex-down">{error}</p>}
        {status && <p role="status" className="text-body text-ex-up">{status}</p>}
      </form>
      {deleting && <DeleteDialog account={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function ChallengeSummary({ challenge, currency }: { challenge: Challenge; currency?: string }) {
  const money = (value: string) => `${formatUsd(Number(value), 2)} ${moneyUnit(currency ?? "USDT")}`;
  const rows = [
    ["Profit target", `Reach ${money(challenge.targetBalance)} (+${challenge.profitTargetPct}%)`],
    ["Daily loss limit", `Equity above ${money(challenge.dailyLossEquity)} today (${challenge.maxDailyLossPct}%)`],
    ["Maximum loss", `Equity above ${money(challenge.maxLossEquity)} (${challenge.maxTotalLossPct}%)`],
  ];
  return (
    <div className="rounded-lg border border-ex-border p-3 text-body">
      <p className={`font-semibold ${CHALLENGE_TONE[challenge.status]}`}>
        Prop firm challenge: {challenge.status === "ACTIVE" ? "in progress" : `${challenge.status.toLowerCase()}${challenge.reason ? `, ${ENDED_BECAUSE[challenge.reason]}` : ""}`}
      </p>
      <dl className="mt-2 space-y-1">
        {rows.map(([term, detail]) => (
          <div key={term} className="flex flex-wrap justify-between gap-x-3">
            <dt className="text-ex-muted">{term}</dt>
            <dd className="tabular-nums text-ex-text">{detail}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function DeleteDialog({ account, onClose }: { account: PaperAccount; onClose: () => void }) {
  const { accounts, switchPaperAccount } = useTradingStore();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = startingAccount(accounts.filter((a) => a.id !== account.id), null);

  async function confirm() {
    if (!next) return;
    setBusy(true);
    setError("");
    try {
      await closePaperAccount(account.id);
    } catch (err) {
      setError(humanizeApiError(err));
      setBusy(false);
      return;
    }
    toast({ tone: "success", title: `${account.name} deleted` });
    onClose();
    switchPaperAccount(next.id);
  }

  return (
    <Modal open onClose={onClose} label={`Delete ${account.name}`} className="max-w-sm" position="center">
      <div className="space-y-4 p-5">
        <h2 className="break-words text-control font-semibold text-ex-text">Delete {account.name}?</h2>
        <p className="text-body text-ex-muted">
          It disappears from your accounts with its balance and trade history, and you can't bring it back.
          {next && ` You'll go back to trading on ${next.name}.`}
        </p>
        {error && <p role="alert" className="text-body text-ex-down">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button data-autofocus onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{busy ? "Deleting…" : "Delete account"}</Button>
        </div>
      </div>
    </Modal>
  );
}
