import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { EXCHANGE, exchangeOf, pairAssets, pairCaption } from "../lib/api/market";
import { COMMISSION_RATE, MARKET_BUFFER, orderIssue, requiredCash, sellableQuantity, type OrderField } from "../lib/api/paper";
import { formatQty, formatUsd } from "../lib/format";
import { baseAsset, quoteAsset } from "../lib/marketAssets";
import { setOrderDraft, useOrderDraft } from "../lib/order-draft";
import { floorToStep, stepFor } from "../lib/pricePrecision";
import { useTerminal } from "../lib/terminal-bridge/bridge";
import { useQuote, useTradingStore } from "../lib/trading-store";
import type { OrderType, Side } from "../lib/types";
import { usePriceFlash } from "../lib/use-price-flash";
import { CloseIcon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Tabs } from "./ui/Tabs";
import { useToast } from "./ui/Toast";

type SizeUnit = "quote" | "base";

const TYPE_LABEL: Record<OrderType, string> = { market: "Market", limit: "Limit", stop: "Stop" };

const FALLBACK_CANDLES = { up: "var(--color-ex-candle-up)", down: "var(--color-ex-candle-down)" };

/** Candle body colours from the active chart, including any the user picked in settings. */
function useCandleColors() {
  const terminal = useTerminal();
  const chart = terminal?.activeCell?.chart;
  const [colors, setColors] = useState(FALLBACK_CANDLES);
  useEffect(() => {
    if (!chart?.theme) {
      setColors(FALLBACK_CANDLES);
      return;
    }
    const read = () => {
      const up = chart.theme.up || FALLBACK_CANDLES.up;
      const down = chart.theme.down || FALLBACK_CANDLES.down;
      setColors((prev) => (prev.up === up && prev.down === down ? prev : { up, down }));
    };
    read();
    return chart.on("render", read);
  }, [chart]);
  return colors;
}

/** Rounds a typed price to the pair's tick size, e.g. "64123.456" → "64123.46". */
function roundToTick(value: string, tickSize: string | null | undefined, precision: number): string {
  const v = Number(value);
  const tick = Number(tickSize);
  if (!value.trim() || !Number.isFinite(v) || v <= 0) return value;
  const rounded = tick > 0 ? Math.round(v / tick) * tick : v;
  return rounded.toFixed(precision);
}

export function OrderForm({ onClose }: { onClose?: () => void }) {
  const { symbol, account, accountError, instrument, pricePrecision, quantityPrecision, placeOrder, orderSideFocus, setOrderSideFocus } =
    useTradingStore();
  const { ticker } = useQuote();
  const { toast } = useToast();
  const candles = useCandleColors();

  const base = baseAsset(symbol);
  const quote = quoteAsset(symbol);
  const [side, setSide] = useState<Side>(orderSideFocus);
  const [orderType, setOrderType] = useState<OrderType>("market");
  const [sizeUnit, setSizeUnit] = useState<SizeUnit>("quote");
  const [amount, setAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  /** Set after a submit attempt, so problems show even on untouched fields. */
  const [attempted, setAttempted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const current = ticker.symbol === symbol;
  const step = instrument?.stepSize ?? stepFor(quantityPrecision);
  const bid = current ? ticker.bid || ticker.last : 0;
  const ask = current ? ticker.ask || ticker.last : 0;
  const last = current ? ticker.last : 0;

  useEffect(() => setSide(orderSideFocus), [orderSideFocus]);

  // New pair: clear prices so they reseed from its quote.
  useEffect(() => {
    setLimitPrice("");
    setStopPrice("");
    setAmount("");
    setAttempted(false);
    setServerError(null);
  }, [symbol]);

  useEffect(() => {
    if (last > 0) {
      // The pair's tick size can arrive after its first quote: until then the quote's own decimals
      // are used, so a low-priced coin is not seeded as "0.12" or "0.00".
      const decimals = Math.max(pricePrecision, ticker.pricePrecision);
      setLimitPrice((prev) => prev || last.toFixed(decimals));
      setStopPrice((prev) => prev || last.toFixed(decimals));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, pricePrecision]);

  // An order started on the chart fills the ticket in, after the pair's own reset above.
  const draft = useOrderDraft();
  useEffect(() => {
    if (!draft || draft.symbol !== symbol) return;
    setSide(draft.side);
    setOrderSideFocus(draft.side);
    setOrderType(draft.type);
    if (draft.price && draft.type === "limit") setLimitPrice(draft.price);
    if (draft.price && draft.type === "stop") setStopPrice(draft.price);
    setServerError(null);
    setOrderDraft(null);
  }, [draft, symbol, setOrderSideFocus]);

  /** The price the order is expected to execute at, for sizing and cost estimates. */
  const refPrice =
    orderType === "limit" ? Number(limitPrice) || 0 : orderType === "stop" ? Number(stopPrice) || 0 : side === "buy" ? ask : bid;

  const quantity = useMemo(() => {
    const value = Number(amount) || 0;
    const raw = sizeUnit === "base" ? value : refPrice > 0 ? value / refPrice : 0;
    return floorToStep(raw, step);
  }, [amount, sizeUnit, refPrice, step]);

  const qty = Number(quantity) || 0;
  const notional = qty * refPrice;
  const fee = notional * COMMISSION_RATE;
  const cost = side === "buy" ? requiredCash(orderType, refPrice, qty) : notional - fee;
  const available = account?.available ?? 0;
  const sellable = sellableQuantity(account, symbol);

  const issue = orderIssue({
    side,
    type: orderType,
    quantity,
    price: limitPrice,
    stopPrice,
    last,
    quoteTime: ticker.time,
    account,
    symbol,
  });
  // Show a problem once the user has entered an amount or tried to submit.
  const shown = issue && (attempted || amount.trim() !== "") ? issue : null;
  const fieldError = (field: OrderField) => (shown?.field === field ? shown.message : null);

  const selectSide = (next: Side) => {
    setSide(next);
    setOrderSideFocus(next);
    setServerError(null);
  };

  /** Size to a share of what's available: cash for buys, holdings for sells. */
  const fillPercent = (pct: number) => {
    setServerError(null);
    if (side === "sell") {
      const q = floorToStep((sellable * pct) / 100, step);
      setSizeUnit("base");
      setAmount(q);
      return;
    }
    const multiplier = (orderType === "market" ? 1 + MARKET_BUFFER : 1) * (1 + COMMISSION_RATE);
    const spend = (available * pct) / 100 / multiplier;
    setSizeUnit("quote");
    setAmount(spend > 0 ? (Math.floor(spend * 100) / 100).toFixed(2) : "");
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    setServerError(null);
    if (issue) return;
    setSubmitting(true);
    try {
      const result = await placeOrder({
        side,
        type: orderType,
        quantity,
        ...(orderType === "limit" ? { price: limitPrice } : {}),
        ...(orderType === "stop" ? { stopPrice } : {}),
      });
      const label = `${side === "buy" ? "Buy" : "Sell"} ${formatQty(qty)} ${base}`;
      if (!result.ok) {
        setServerError(result.error);
        toast({ tone: "error", title: `${label} rejected`, description: result.error });
        return;
      }
      const filled = result.order?.status === "filled";
      toast({
        tone: "success",
        title: filled ? `${label} filled` : `${label} placed`,
        description: filled
          ? `at ${formatUsd(result.order?.avgFillPrice ?? refPrice, pricePrecision)} ${quote}`
          : `${TYPE_LABEL[orderType]} order at ${formatUsd(refPrice, pricePrecision)} ${quote}`,
      });
      setAmount("");
      setAttempted(false);
    } finally {
      setSubmitting(false);
    }
  }

  const sellActive = side === "sell";
  const general = fieldError("general") ?? (accountError && !account ? accountError : null);

  // The paper account trades crypto only; a forex or stock pair has no order to place here.
  if (exchangeOf(symbol) !== EXCHANGE) {
    const [fxBase] = pairAssets(symbol);
    return (
      <section className="flex h-full min-h-0 flex-col overflow-hidden bg-ex-panel" aria-label="Order ticket">
        <div className="flex h-[38px] shrink-0 items-center gap-2.5 border-b border-ex-border pl-3 pr-1.5">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-ex-panel-2 text-tiny font-bold text-ex-text" aria-hidden>
            {fxBase.slice(0, 3)}
          </span>
          <span className="text-control font-semibold tracking-tight text-ex-text">{symbol}</span>
          <span className="truncate text-body text-ex-muted">{pairCaption(symbol)}</span>
          {onClose && (
            <IconButton label="Close trade panel" className="ml-auto" onClick={onClose}>
              <CloseIcon />
            </IconButton>
          )}
        </div>
        <div className="space-y-3 p-4">
          <p className="text-control font-semibold text-ex-text">Paper trading is for crypto pairs</p>
          <p className="text-body text-ex-muted">
            {symbol} can be charted and analysed here, but the paper account only takes orders on crypto pairs. To practise trading it, replay its history in the Backtest space.
          </p>
          <Link to="/backtest?mode=replay" className="press inline-flex h-8 items-center rounded-[7px] bg-ex-accent px-3 text-body font-medium text-white hover:bg-ex-accent-hover">
            Open Replay
          </Link>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex h-full min-h-0 flex-col overflow-hidden bg-ex-panel" aria-label="Order ticket">
      <div className="flex h-[38px] shrink-0 items-center gap-2.5 border-b border-ex-border pl-3 pr-1.5">
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-ex-panel-2 text-tiny font-bold text-ex-text" aria-hidden>
          {base.slice(0, 3)}
        </span>
        <span className="text-control font-semibold tracking-tight text-ex-text">{symbol}</span>
        <span className="truncate text-body text-ex-muted">{pairCaption(symbol)}</span>
        <span className="ml-auto rounded bg-ex-panel-2 px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wide text-ex-text">Paper</span>
        {onClose && (
          <IconButton label="Close trade panel" shortcut="Shift+T" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        )}
      </div>

      {/* Children don't shrink: when the panel is short this area scrolls instead of squashing them. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 [&>*]:shrink-0">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Side">
          <SideTile side="sell" active={sellActive} price={bid} precision={pricePrecision} symbol={symbol} color={candles.down} onClick={() => selectSide("sell")} />
          <SideTile side="buy" active={!sellActive} price={ask} precision={pricePrecision} symbol={symbol} color={candles.up} onClick={() => selectSide("buy")} />
        </div>

        <Tabs
          label="Order type"
          items={(["market", "limit", "stop"] as const).map((t) => ({ id: t, label: TYPE_LABEL[t] }))}
          value={orderType}
          onChange={(t) => {
            setOrderType(t);
            setServerError(null);
          }}
          className="border-b border-ex-border"
        />

        {orderType === "limit" && (
          <Field
            label="Limit price"
            value={limitPrice}
            onChange={setLimitPrice}
            onBlur={() => setLimitPrice((v) => roundToTick(v, instrument?.tickSize, pricePrecision))}
            suffix={quote}
            error={fieldError("price")}
          />
        )}
        {orderType === "stop" && (
          <Field
            label={side === "buy" ? "Trigger price (above market)" : "Trigger price (below market)"}
            value={stopPrice}
            onChange={setStopPrice}
            onBlur={() => setStopPrice((v) => roundToTick(v, instrument?.tickSize, pricePrecision))}
            suffix={quote}
            error={fieldError("stopPrice")}
          />
        )}

        <div className="space-y-1.5">
          <Field
            label={sizeUnit === "quote" ? `Amount (${quote})` : `Quantity (${base})`}
            value={amount}
            placeholder="0.00"
            onChange={(v) => {
              setAmount(v);
              setServerError(null);
            }}
            error={fieldError("amount")}
            suffix={
              <button
                type="button"
                aria-label={`Enter in ${sizeUnit === "quote" ? base : quote} instead`}
                title={`Enter in ${sizeUnit === "quote" ? base : quote} instead`}
                onClick={() => {
                  if (sizeUnit === "quote") {
                    setAmount(quantity === "0" ? "" : quantity);
                    setSizeUnit("base");
                  } else {
                    setAmount(notional > 0 ? notional.toFixed(2) : "");
                    setSizeUnit("quote");
                  }
                }}
                className="flex h-full items-center gap-1 border-l border-ex-border bg-ex-bg px-3 text-body text-ex-text hover:bg-ex-panel-2"
              >
                {sizeUnit === "quote" ? quote : base}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                  <path d="M7 8h11l-2-2M17 16H6l2 2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            }
          />
          <div className="grid grid-cols-4 gap-1" role="group" aria-label={side === "buy" ? "Share of available cash" : "Share of holdings"}>
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => fillPercent(pct)}
                className="h-7 rounded border border-ex-border text-label text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
              >
                {pct}%
              </button>
            ))}
          </div>
          <p className="font-mono text-label text-ex-muted">
            {sizeUnit === "quote" ? `≈ ${quantity || "0"} ${base}` : `≈ ${formatUsd(notional, 2)} ${quote}`}
          </p>
        </div>

        <section aria-label="Order info" className="space-y-2">
          <h3 className="text-control font-semibold text-ex-text">Order info</h3>
          <dl className="space-y-2">
            <InfoRow
              label="Available"
              value={side === "buy" ? (account ? `${formatUsd(available, 2)} ${quote}` : "—") : `${formatQty(sellable)} ${base}`}
            />
            <InfoRow label={side === "buy" ? "Est. cost" : "Est. proceeds"} value={qty > 0 ? `${formatUsd(cost, 2)} ${quote}` : "—"} />
            <InfoRow label="Fee (0.1%)" value={qty > 0 ? `${formatUsd(fee, 2)} ${quote}` : "—"} />
          </dl>
          {orderType === "market" && side === "buy" && (
            <p className="text-label text-ex-muted">Market buys reserve a 2% price buffer; unused cash is released on fill.</p>
          )}
        </section>

        {general && (
          <p className="text-body text-ex-muted" role="status">
            {general}
          </p>
        )}
        {serverError && (
          <p className="rounded border border-ex-down/40 bg-ex-down/10 px-3 py-2 text-body text-ex-down" role="alert">
            {serverError}
          </p>
        )}
      </div>

      <div className="shrink-0 border-t border-ex-border p-4">
        <button
          type="submit"
          disabled={submitting}
          className="lg press press--soft flex w-full flex-col items-center rounded-lg py-2.5 disabled:opacity-60"
          style={{
            color: sellActive ? candles.down : candles.up,
            ["--lg-tint" as string]: `color-mix(in srgb, ${sellActive ? candles.down : candles.up} 22%, transparent)`,
          }}
        >
          <span className="text-price font-bold leading-tight">{submitting ? "Submitting…" : sellActive ? `Sell ${base}` : `Buy ${base}`}</span>
          {!submitting && (
            <span className="font-mono text-label font-medium">
              {quantity || "0"} {base} · {TYPE_LABEL[orderType].toUpperCase()}
            </span>
          )}
        </button>
      </div>
    </form>
  );
}

function SideTile({
  side,
  active,
  price,
  precision,
  symbol,
  color,
  onClick,
}: {
  side: Side;
  active: boolean;
  price: number;
  precision: number;
  symbol: string;
  color: string;
  onClick: () => void;
}) {
  const buy = side === "buy";
  const flash = usePriceFlash(price, symbol);
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`press press--soft flex flex-col rounded-lg px-3 py-2.5 ${buy ? "items-end text-right" : "items-start text-left"} ${active ? "lg" : "border border-ex-border bg-ex-bg text-ex-text hover:bg-ex-panel-2"}`}
      style={active ? { color, ["--lg-tint" as string]: `color-mix(in srgb, ${color} 20%, transparent)` } : undefined}
    >
      <span className="text-control font-semibold">{buy ? "Buy" : "Sell"}</span>
      <span className={`rounded-sm font-mono text-body font-medium ${flash}`}>{price > 0 ? formatUsd(price, precision) : "—"}</span>
    </button>
  );
}

function Field({
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  suffix,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  suffix: ReactNode;
  error: string | null;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-body text-ex-muted">
        {label}
      </label>
      <div className={`flex h-10 overflow-hidden rounded border focus-within:border-ex-accent ${error ? "border-ex-down" : "border-ex-field"}`}>
        <input
          id={id}
          value={value}
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.value.replace(",", "."))}
          onBlur={onBlur}
          className="min-w-0 flex-1 bg-transparent px-3 font-mono text-control text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none"
        />
        {typeof suffix === "string" ? <span className="flex items-center px-3 text-body text-ex-muted">{suffix}</span> : suffix}
      </div>
      {error && (
        <p id={`${id}-error`} className="text-label text-ex-down">
          {error}
        </p>
      )}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-body">
      <dt className="text-ex-muted">{label}</dt>
      <dd className="font-mono font-semibold text-ex-text">{value}</dd>
    </div>
  );
}
