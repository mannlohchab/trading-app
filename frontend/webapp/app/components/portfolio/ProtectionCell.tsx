// A trade's stop loss or take profit in the History table: a plain price once the trade is over, and a
// price to change in place (or clear) while it is open.
import { useState, type FormEvent } from "react";
import { requestAccountRefresh } from "../../lib/account-refresh";
import { humanizeApiError } from "../../lib/api/client";
import { setProtection } from "../../lib/api/paper-orders";
import { decimalText } from "../../lib/paper-blotter";
import { formatPaperPrice, positiveDecimal, typedDecimal } from "../../lib/paper-sizing";
import type { Order, Position } from "../../lib/types";
import { useToast } from "../ui/Toast";

const LABEL = { stopLoss: "Stop loss", takeProfit: "Take profit" } as const;
const text = (value: number | null | undefined) => (value == null ? null : decimalText(value));

export function ProtectionCell({ field, value, order, position }: { field: keyof typeof LABEL; value: number | null; order: Order; position: Position | null }) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const label = LABEL[field];
  const shown = value == null ? "—" : formatPaperPrice(value, order.symbol, order.exchange);
  if (!position) return <span className={value == null ? "text-ex-muted" : undefined}>{shown}</span>;

  if (draft === null) {
    return (
      <button
        type="button"
        aria-label={value == null ? `Set ${label.toLowerCase()} for ${order.symbol}` : `Change ${label.toLowerCase()} for ${order.symbol}, now ${shown}`}
        title={value == null ? undefined : `Change ${label.toLowerCase()}`}
        onClick={(e) => {
          e.stopPropagation(); // The row itself opens the chart.
          setDraft(text(value) ?? "");
        }}
        className={`press rounded-md border border-dashed border-ex-border-strong px-2 py-0.5 hover:bg-fg/[0.06] ${value == null ? "font-sans text-label text-ex-muted" : ""}`}
      >
        {value == null ? "Set" : shown}
      </button>
    );
  }

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const next = draft.trim().replace(/^\./, "0.").replace(/\.$/, "") || null;
    if (next === text(value)) return setDraft(null);
    if (next !== null && !positiveDecimal(next)) return toast({ tone: "error", title: `Enter a valid ${label.toLowerCase()} price`, description: "Leave it empty to remove it." });
    setSaving(true);
    try {
      await setProtection(position.id, {
        stopLoss: text(position.stopLoss), takeProfit: text(position.takeProfit), trailingDistance: text(position.trailingDistance),
        [field]: next,
      });
      setDraft(null);
      toast({ tone: "success", title: next === null ? `${label} removed` : `${label} saved` });
    } catch (error) {
      toast({ tone: "error", title: `Couldn't save the ${label.toLowerCase()}`, description: humanizeApiError(error) });
    } finally {
      setSaving(false);
      requestAccountRefresh();
    }
  };

  return (
    <form
      noValidate
      className="inline-flex items-center gap-1"
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => void save(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) setDraft(null);
      }}
    >
      <input
        autoFocus
        inputMode="decimal"
        aria-label={`${label} for ${order.symbol}`}
        placeholder="None"
        value={draft}
        disabled={saving}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(typedDecimal(e.target.value))}
        className="h-7 w-24 rounded-md border border-ex-border-strong bg-ex-well px-2 text-right text-body text-ex-text outline-none focus:border-ex-accent-soft"
      />
      <button type="submit" disabled={saving} className="press h-7 rounded-md px-2 font-sans text-label font-medium text-ex-accent-soft hover:bg-fg/[0.06] disabled:opacity-50">
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
