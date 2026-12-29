import { useEffect, useRef, useState, type FormEvent } from "react";
import { requestAccountRefresh } from "../lib/account-refresh";
import { humanizeApiError } from "../lib/api/client";
import { exchangeOf } from "../lib/api/market";
import { closePosition, editOrder, paperTradeRules, setProtection, type OrderEdit, type PaperTradeRules } from "../lib/api/paper-orders";
import { contractSizeFor, decimalText, orderKind, snapQuantity, triggerPriceOf, type BlotterOrder, type BlotterPosition } from "../lib/paper-blotter";
import { Button } from "./ui/Button";

export type TradeEdit =
  | { kind: "protection"; row: BlotterPosition }
  | { kind: "partial"; row: BlotterPosition }
  | { kind: "order"; row: BlotterOrder };

const text = (value: number | null | undefined) => value == null ? "" : decimalText(value);
const fieldClass = "h-7 w-full rounded border border-ex-border bg-ex-panel px-2 font-mono text-body text-ex-text";

function positive(value: string, label: string): string {
  const input = value.trim();
  if (!/^(?:\d+(?:\.\d{0,12})?|\.\d{1,12})$/.test(input) || !Number.isFinite(+input) || !(+input > 0)) {
    throw new Error(`Enter a positive ${label}.`);
  }
  return input.startsWith(".") ? `0${input}` : input.replace(/\.$/, "");
}

export function PaperTradeEditor({ edit, accountId, onClose, onSaved }: {
  edit: TradeEdit;
  accountId?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { kind, row } = edit;
  const exchange = row.exchange ?? exchangeOf(row.symbol);
  const [rules, setRules] = useState<PaperTradeRules | null>(null);
  const [rulesError, setRulesError] = useState("");
  const contract = rules?.contractSize ?? contractSizeFor(row.symbol, exchange);
  const basePerSize = contract ?? 1;
  const sizeLabel = contract ? "Size (lots)" : "Size (units)";
  const [size, setSize] = useState(() => kind === "order" ? text(row.size / basePerSize) : "");
  const [price, setPrice] = useState(() => kind === "order" ? text(row.price) : "");
  const [trigger, setTrigger] = useState(() => kind === "order" ? text(triggerPriceOf(row)) : "");
  const [stop, setStop] = useState(() => text(row.stopLoss));
  const [target, setTarget] = useState(() => text(row.takeProfit));
  const [trail, setTrail] = useState(() => text(row.trailingDistance));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);

  const orderType = kind === "order" ? orderKind(row) : null;
  const needsRules = kind === "order" || kind === "partial";
  const title = kind === "partial" ? "Close part" : kind === "order" ? "Edit order" : "Edit protection";

  useEffect(() => { form.current?.querySelector("input")?.focus(); }, []);
  useEffect(() => {
    if (!needsRules || !accountId) return;
    let current = true;
    void paperTradeRules(accountId, exchange, row.symbol).then(
      (value) => { if (current) setRules(value); },
      (reason: unknown) => { if (current) setRulesError(humanizeApiError(reason)); },
    );
    return () => { current = false; };
  }, [accountId, exchange, needsRules, row.symbol]);

  const quantity = (value: string, info: PaperTradeRules) => snapQuantity(Number(value) * basePerSize, info.quantityStep);
  const choosePart = (fraction: number) => {
    if (!rules) return;
    const snapped = snapQuantity(row.size * fraction, rules.quantityStep);
    setSize(text(Number(snapped) / basePerSize));
    setError("");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (kind === "partial") {
        if (!rules || !(rules.quantityStep > 0)) throw new Error("Size rules are unavailable for this market.");
        const qty = quantity(positive(size, "size"), rules);
        if (+qty <= 0 || +qty < rules.minQuantity) {
          throw new Error(`The smallest close is ${text(rules.minQuantity / basePerSize)} ${contract ? "lots" : "units"}.`);
        }
        if (+qty >= row.size) throw new Error("Enter less than the full size, or choose Close all.");
        await closePosition(row.id, qty);
        requestAccountRefresh();
        onSaved("Partial close sent");
        return;
      }
      const protection = {
        stopLoss: stop.trim() ? positive(stop, "stop loss") : null,
        takeProfit: target.trim() ? positive(target, "take profit") : null,
        trailingDistance: trail.trim() ? positive(trail, "trailing distance") : null,
      };
      if (kind === "protection") {
        await setProtection(row.id, protection);
      } else {
        const changes: OrderEdit = {};
        if (size.trim() !== text(row.size / basePerSize)) {
          if (!rules || !(rules.quantityStep > 0)) throw new Error("Size rules are unavailable for this market.");
          changes.quantity = quantity(positive(size, "size"), rules);
          if (+changes.quantity <= 0) throw new Error("Size is below the smallest step for this market.");
          if (+changes.quantity < row.filledSize) throw new Error("Size cannot be less than the amount already filled.");
        }
        if ((orderType === "limit" || orderType === "stop-limit") && price.trim() !== text(row.price)) changes.price = positive(price, "limit price");
        if ((orderType === "stop" || orderType === "stop-limit") && trigger.trim() !== text(triggerPriceOf(row))) changes.stopPrice = positive(trigger, "trigger price");
        if (stop.trim() !== text(row.stopLoss)) changes.stopLoss = protection.stopLoss;
        if (target.trim() !== text(row.takeProfit)) changes.takeProfit = protection.takeProfit;
        if (trail.trim() !== text(row.trailingDistance)) changes.trailingDistance = protection.trailingDistance;
        if (Object.keys(changes).length) await editOrder(row.id, changes);
      }
      requestAccountRefresh();
      onSaved(kind === "order" ? "Order saved" : "Protection saved");
    } catch (reason) {
      setError(humanizeApiError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      aria-label={`${title} for ${row.symbol}`}
      className="border-b border-ex-border bg-ex-panel-2 px-3 py-2"
      noValidate
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); }
      }}
      onSubmit={(event) => void submit(event)}
    >
      <div className="mb-2 text-label font-medium text-ex-text">{title} · {row.symbol}</div>
      <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
        {kind === "partial" && (
          <div className="flex gap-1" aria-label="Close percentage">
            {[25, 50, 75].map((part) => (
              <Button key={part} type="button" size="sm" disabled={!rules} onClick={() => choosePart(part / 100)}>{part}%</Button>
            ))}
          </div>
        )}
        {kind !== "protection" && <Field label={sizeLabel} value={size} change={setSize} />}
        {(orderType === "limit" || orderType === "stop-limit") && <Field label="Limit price" value={price} change={setPrice} />}
        {(orderType === "stop" || orderType === "stop-limit") && <Field label="Trigger price" value={trigger} change={setTrigger} />}
        {kind !== "partial" && (
          <>
            <Field label="Stop loss" value={stop} change={setStop} />
            <Field label="Take profit" value={target} change={setTarget} />
            <Field label="Trailing distance" value={trail} change={setTrail} />
          </>
        )}
        <Button type="submit" size="sm" disabled={kind === "partial" && !rules}>{busy ? "Saving…" : kind === "partial" ? "Close part" : "Save"}</Button>
        <Button type="button" size="sm" onClick={onClose}>Cancel</Button>
      </fieldset>
      {kind === "partial" && !rules && !rulesError && <p role="status" className="mt-1 text-label text-ex-muted">Loading size rules…</p>}
      {(error || rulesError) && <p role="alert" className="mt-1 text-label text-ex-down">{error || rulesError}</p>}
    </form>
  );
}

function Field({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <label className="flex w-28 flex-col gap-1 text-label text-ex-muted">
      {label}
      <input className={fieldClass} inputMode="decimal" value={value} onChange={(event) => change(event.target.value)} />
    </label>
  );
}
