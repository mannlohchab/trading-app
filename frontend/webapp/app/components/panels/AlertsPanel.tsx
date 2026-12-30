// Price alerts dock panel: create alerts for the pair on the chart and manage existing ones.
// The alert engine runs in the terminal shell, so alerts fire with this panel closed too.
import { useEffect, useState, type FormEvent } from "react";
import { addAlert, removeAlert, setAlertActive, useAlerts, type AlertCondition } from "../../lib/alerts";
import { formatDateTime, formatPrice } from "../../lib/format";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { EmptyState } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { PanelHeader } from "./PanelHeader";

export function AlertsPanel({ onClose }: { onClose: () => void }) {
  const { symbol, pricePrecision } = useTradingStore();
  const { ticker } = useQuote();
  const { toast } = useToast();
  const alerts = useAlerts();
  const [condition, setCondition] = useState<AlertCondition>("above");
  const [price, setPrice] = useState("");
  const [touched, setTouched] = useState(false);

  // A fresh pair (or first quote) seeds the price field until the user edits it.
  useEffect(() => {
    setTouched(false);
  }, [symbol]);
  useEffect(() => {
    if (!touched && ticker.symbol === symbol && ticker.last > 0) {
      setPrice(ticker.last.toFixed(pricePrecision));
    }
  }, [touched, ticker, symbol, pricePrecision]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = Number(price);
    if (!Number.isFinite(value) || value <= 0) {
      toast({ tone: "error", title: "Enter a price above 0" });
      return;
    }
    addAlert(symbol, condition, value, ticker.symbol === symbol ? ticker.last : undefined);
    setTouched(false);
    toast({ tone: "success", title: `Alert set: ${symbol} ${condition} ${formatPrice(value)}` });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title="Price alerts" onClose={onClose} />
      <form onSubmit={submit} className="shrink-0 space-y-2 border-b border-ex-border p-3">
        <div className="text-label text-ex-muted">
          Alert me when <span className="font-medium text-ex-text">{symbol}</span> crosses
        </div>
        <div className="flex gap-2">
          <select
            aria-label="Condition"
            value={condition}
            onChange={(e) => setCondition(e.target.value as AlertCondition)}
            className="h-8 rounded border border-ex-border-strong bg-ex-panel px-2 text-body text-ex-text focus:outline-none"
          >
            <option value="above">Above</option>
            <option value="below">Below</option>
          </select>
          <input
            aria-label="Alert price"
            inputMode="decimal"
            value={price}
            onChange={(e) => {
              setTouched(true);
              setPrice(e.target.value);
            }}
            className="h-8 min-w-0 flex-1 rounded border border-ex-border-strong bg-ex-panel px-2 font-mono text-body text-ex-text focus:border-ex-accent focus:outline-none"
          />
        </div>
        <Button type="submit" variant="primary" size="sm" className="w-full">
          Create alert
        </Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {!alerts.length ? (
          <EmptyState title="No alerts yet" description="You'll get a toast and a notification when an alert fires." />
        ) : (
          alerts.map((a) => (
            <div key={a.id} className="group flex items-center gap-2 px-3 py-1.5 hover:bg-ex-panel-2">
              <span
                aria-hidden
                className={`size-1.5 shrink-0 rounded-full ${a.active ? "bg-ex-up" : a.triggeredAt ? "bg-ex-star" : "bg-ex-field"}`}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-body text-ex-text">
                  {a.symbol} <span className="text-ex-muted">{a.condition}</span>{" "}
                  <span className="font-mono">{formatPrice(a.price)}</span>
                </div>
                <div className="truncate text-micro text-ex-muted">
                  {a.active ? "Armed" : a.expires && a.expires <= Date.now() ? "Expired" : a.triggeredAt ? `Fired ${formatDateTime(a.triggeredAt)}` : "Paused"}
                </div>
              </div>
              <IconButton
                label={a.active ? "Pause alert" : "Re-arm alert"}
                size="xs"
                className="opacity-0 group-hover:opacity-100"
                onClick={() => setAlertActive(a.id, !a.active)}
              >
                <Icon size={13} strokeWidth={1.8}>
                  {a.active ? <path d="M9 5v14M15 5v14" /> : <path d="M7 5l12 7-12 7V5z" />}
                </Icon>
              </IconButton>
              <IconButton
                label="Delete alert"
                size="xs"
                tone="danger"
                className="opacity-0 group-hover:opacity-100"
                onClick={() => removeAlert(a.id)}
              >
                <Icon size={13} strokeWidth={1.8}>
                  <path d="M5 7h14M9 7V5h6v2m-8 0 .7 12h8.6L17 7" />
                </Icon>
              </IconButton>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
