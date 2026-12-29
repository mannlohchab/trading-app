import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { humanizeApiError } from "../lib/api/client";
import { exchangeOf, pairCaption } from "../lib/api/market";
import { accountOrderIssue, fetchPaperInstrument, MARKET_BUFFER, moneyUnit, type PaperInstrument } from "../lib/api/paper";
import { formatPrice, formatQty, formatUsd } from "../lib/format";
import { baseAsset } from "../lib/marketAssets";
import { setOrderDraft, useOrderDraft } from "../lib/order-draft";
import {
  costsPerUnit, moneyAtPrice, onStep, orderEffect, positiveDecimal, priceAtTick, protectionPrice, sizeByRisk,
  type ProtectionUnit,
} from "../lib/paper-sizing";
import { stepDecimals } from "../lib/pricePrecision";
import { useTerminal } from "../lib/terminal-bridge/bridge";
import { useQuote, useTradingStore, type ActionResult } from "../lib/trading-store";
import type { OrderType, PaperExchange, Side, TimeInForce } from "../lib/types";
import { usePriceFlash } from "../lib/use-price-flash";
import { AccountSelect } from "./AccountSelect";
import { AccountMargin } from "./portfolio/AccountMargin";
import { CloseIcon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { useToast } from "./ui/Toast";

const TYPE_LABEL: Record<OrderType, string> = {
  market: "Market", limit: "Limit", stop: "Stop", "stop-limit": "Stop limit",
};
const TIF_LABEL: Record<TimeInForce, string> = {
  GTC: "Good till canceled (GTC)", DAY: "Day (5 p.m. New York)", GTD: "Until a date",
  IOC: "Fill now, cancel the rest (IOC)", FOK: "Fill all now or cancel (FOK)",
};
/** Percent of equity put at risk by one press. */
const RISK_PRESETS = ["0.5", "0.75", "1", "2", "3"];
const SELECT = "h-9 w-full rounded border border-ex-field bg-ex-bg px-2 text-body text-ex-text focus:border-ex-accent";
const NOTICE = "rounded-lg border border-ex-border bg-ex-panel-2 px-3 py-2 text-body text-ex-text";
const quoteMaxAge = (exchange: PaperExchange) => exchange === "FOREX" ? 60_000 : 15_000;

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

function usePaperInstrument(accountId: string | undefined, symbol: string, exchange: PaperExchange | null, settings: string) {
  const [snapshot, setSnapshot] = useState<{
    key: string; instrument?: PaperInstrument; error?: string; checkedAt: number;
  }>();
  const key = `${accountId}:${exchange}:${symbol}:${settings}`;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!accountId || !exchange) return;
    const abort = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const instrument = await fetchPaperInstrument(accountId, symbol, exchange, abort.signal);
        if (!abort.signal.aborted) setSnapshot({ key, instrument, checkedAt: Date.now() });
      } catch (err) {
        if (!abort.signal.aborted) setSnapshot((prev) => ({
          key, instrument: prev?.key === key ? prev.instrument : undefined,
          checkedAt: prev?.key === key ? prev.checkedAt : 0, error: humanizeApiError(err),
        }));
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 15_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [accountId, exchange, key, symbol, retry]);
  return { ...(snapshot?.key === key ? snapshot : undefined), reload: () => setRetry((n) => n + 1) };
}

export function OrderForm({ onClose }: { onClose?: () => void }) {
  const { symbol } = useTradingStore();
  const exchange = exchangeOf(symbol);
  // Not keyed by account: a typed order stays when the trader switches accounts.
  return <OrderTicket key={`${exchange}:${symbol}`} exchange={exchange} onClose={onClose} />;
}

function OrderTicket({ exchange: market, onClose }: { exchange: string; onClose?: () => void }) {
  const { symbol, account, accounts, accountId, accountError, accountStale, placeOrder, orderSideFocus, setOrderSideFocus } = useTradingStore();
  const { ticker } = useQuote();
  const { toast } = useToast();
  const candles = useCandleColors();
  const exchange = market === "FOREX" || market === "BINANCE" ? market : null;
  const settings = `${account?.accountType}:${account?.forexLeverage}:${account?.cryptoLeverage}`;
  const { instrument, error: instrumentError, checkedAt = 0, reload } = usePaperInstrument(account?.id, symbol, exchange, settings);
  const [side, setSide] = useState<Side>(orderSideFocus);
  const [type, setType] = useState<OrderType>("market");
  const [amount, setAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [reduceOnly, setReduceOnly] = useState(false);
  const [stopLoss, setStopLoss] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const [stopUnit, setStopUnit] = useState<ProtectionUnit>("price");
  const [targetUnit, setTargetUnit] = useState<ProtectionUnit>("price");
  const [trailing, setTrailing] = useState("");
  const [sizeMode, setSizeMode] = useState<"manual" | "percent" | "money">("manual");
  const [risk, setRisk] = useState("1");
  const [tif, setTif] = useState<TimeInForce>("GTC");
  const [expiry, setExpiry] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [serverError, setServerError] = useState<Extract<ActionResult, { ok: false }> | null>(null);
  const [closedRequest, setClosedRequest] = useState<{ at: number; nextOpen?: string }>();
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const errorsId = useId();
  const draft = useOrderDraft();

  useEffect(() => setSide(orderSideFocus), [orderSideFocus]);
  // What the server said was about the other account.
  useEffect(() => { setServerError(null); setClosedRequest(undefined); }, [accountId]);
  useEffect(() => {
    if (!draft || draft.symbol !== symbol) return;
    setSide(draft.side);
    setOrderSideFocus(draft.side);
    setType(draft.type);
    setTif("GTC");
    if (draft.price && draft.type === "limit") setLimitPrice(draft.price);
    if (draft.price && draft.type === "stop") setStopPrice(draft.price);
    if (draft.stopLoss && draft.takeProfit) {
      setReduceOnly(false);
      setStopUnit("price");
      setStopLoss(draft.stopLoss);
      setTargetUnit("price");
      setTakeProfit(draft.takeProfit);
      // The stop makes sizing by risk possible; a size already typed stays.
      if (!amount) setSizeMode((mode) => mode === "manual" ? "percent" : mode);
    }
    setServerError(null);
    setOrderDraft(null);
  }, [draft, symbol, setOrderSideFocus]);

  const tick = instrument?.tickSize ?? "0.01";
  const quantityStep = instrument?.quantityStep ?? "1";
  const precision = instrument ? stepDecimals(tick) : ticker.pricePrecision;
  const base = instrument?.baseAsset ?? baseAsset(symbol);
  const currency = moneyUnit(instrument?.accountCurrency ?? account?.currency);
  const priceUnit = instrument ? moneyUnit(instrument.quoteAsset) : undefined;
  const contract = Number(instrument?.contractSize);
  const pip = Number(instrument?.pipSize);
  const rate = Number(instrument?.conversionRate);
  const free = account?.available ?? 0;
  const showMoney = (value: number | null | undefined) => value == null ? "—" : `${formatUsd(value, 2)} ${currency}`;

  const current = ticker.symbol === symbol;
  const last = current ? ticker.last : 0;
  const liveBid = current ? ticker.bid : 0;
  const liveAsk = current ? ticker.ask : 0;
  const typicalSpread = Number(instrument?.typicalSpread);
  const indicative = market === "FOREX" && !(liveBid > 0 && liveAsk > liveBid) && typicalSpread > 0 && last > 0;
  const bid = liveBid || (market === "FOREX" ? last : 0);
  // The account pays at least its typical spread, even when the market's own is tighter.
  const ask = market === "FOREX" && bid > 0 && typicalSpread > 0 ? Math.max(liveAsk, bid + typicalSpread) : liveAsk;
  const fresh = last > 0 && exchange && (!ticker.time || Date.now() - ticker.time <= quoteMaxAge(exchange));
  const recentlyRejected = closedRequest && checkedAt <= closedRequest.at;
  const closed = instrument?.marketOpen === false || !!recentlyRejected;
  const nextOpen = (recentlyRejected && closedRequest.nextOpen) || instrument?.nextOpen;
  const reopening = nextOpen && Number.isFinite(Date.parse(nextOpen))
    ? new Date(nextOpen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : null;

  const hasLimit = type === "limit" || type === "stop-limit";
  const hasTrigger = type === "stop" || type === "stop-limit";
  const limit = positiveDecimal(limitPrice);
  const trigger = positiveDecimal(stopPrice);
  const touch = (side === "buy" ? ask : bid) || last;
  const reference = hasLimit ? limit : hasTrigger ? trigger : touch;
  const slippage = (instrument?.slippageBps ?? 0) / 10_000;
  const direction = side === "buy" ? 1 : -1;
  const estimated = reference * (1 + (hasLimit ? 0 : slippage * direction));
  const entry = hasLimit || !estimated ? estimated : Number(priceAtTick(estimated, tick, side));
  const position = account?.positions.find((p) => p.symbol === symbol && (p.exchange ?? "BINANCE") === exchange);
  const { opposite } = orderEffect(side, 0, position, reduceOnly);
  const pricing = {
    price: reference,
    conversionRate: rate,
    leverage: (!opposite && position?.leverage) || instrument?.leverage || 1,
    commissionPercent: Number(instrument?.commissionPercent ?? 0),
    commissionPerLot: Number(instrument?.commissionPerLot ?? 0),
    contractSize: contract,
  };
  const cost = costsPerUnit(pricing);
  const reservation = costsPerUnit({ ...pricing, price: reference * (hasLimit ? 1 : 1 + MARKET_BUFFER) });

  const stop = protectionPrice(positiveDecimal(stopLoss), stopUnit, entry, pip, tick, side, "stop");
  const target = protectionPrice(positiveDecimal(takeProfit), targetUnit, entry, pip, tick, side, "target");
  const trail = priceAtTick(positiveDecimal(trailing) * (pip || 1), tick);
  const stopWrong = !Number(stop) || Number(stop) <= 0 || direction * (entry - Number(stop)) <= 0;
  const targetWrong = !Number(target) || Number(target) <= 0 || direction * (Number(target) - entry) <= 0;
  const riskValue = positiveDecimal(risk);
  const riskBudget = sizeMode === "percent" ? (account?.equity ?? 0) * riskValue / 100 : riskValue;
  const automatic = sizeMode !== "manual" && !reduceOnly;
  const sized = automatic && !stopWrong && rate > 0 && reference > 0
    ? sizeByRisk({
        ...pricing, price: reference * (hasLimit ? 1 : 1 + MARKET_BUFFER),
        entry, stop: Number(stop), risk: riskBudget, freeMargin: free, step: quantityStep,
        closingQuantity: opposite?.size, maxQuantity: instrument?.maxQuantity == null ? undefined : Number(instrument.maxQuantity),
      })
    : null;
  const units = automatic ? sized?.units ?? 0 : positiveDecimal(amount) * (contract || 1);
  const quantity = units.toFixed(stepDecimals(quantityStep)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const effect = orderEffect(side, Number(quantity), position, reduceOnly);
  const estimatedFee = cost.commission * (effect.opening + effect.closing);
  const needed = reservation.margin * effect.opening + (reduceOnly ? 0 : reservation.commission * units);
  const loss = !stopWrong ? moneyAtPrice(entry, Number(stop), effect.opening, rate) : 0;
  const reward = !targetWrong ? moneyAtPrice(entry, Number(target), effect.opening, rate) : 0;

  const validation: Record<string, string> = {};
  if (hasLimit && (!limit || !onStep(limit, tick))) validation.price = `Enter a positive limit price in steps of ${tick}.`;
  if (hasTrigger && (!trigger || !onStep(trigger, tick))) {
    validation.stopPrice = `Enter a positive trigger price in steps of ${tick}.`;
  } else if (hasTrigger && !closed && fresh && direction * (trigger - last) <= 0) {
    validation.stopPrice = side === "buy" ? "A buy stop must be above the current price." : "A sell stop must be below the current price.";
  }
  if (stopLoss && stopWrong) validation.stopLoss = `Use a stop loss ${side === "buy" ? "below" : "above"} the entry price.`;
  if (takeProfit && targetWrong) validation.takeProfit = `Use a take profit ${side === "buy" ? "above" : "below"} the entry price.`;
  if (trailing && !(Number(trail) > 0)) validation.trailingDistance = "Enter a distance of at least one price step.";
  if (automatic && (!riskValue || (sizeMode === "percent" && (riskValue > 100 || !account?.equity)))) {
    validation.risk = sizeMode === "percent" ? "Enter a percent above 0, up to 100. Equity must be available." : "Enter a positive risk amount.";
  }
  if (automatic && stopWrong) validation.stopLoss = validation.stopLoss ?? "Set a stop loss to calculate size.";
  if (reduceOnly && !opposite) validation.quantity = "Reduce only needs an opposite position.";
  else if (reduceOnly && units > (opposite?.size ?? 0)) validation.quantity = "Size exceeds the position you can reduce.";
  else if (!Number.isFinite(units) || units <= 0 || units < Number(instrument?.minQuantity) || !onStep(units, quantityStep)) {
    validation.quantity = automatic ? "The risk amount or free margin is too low for the minimum size."
      : contract ? "Enter at least 0.01 lots, in steps of 0.01." : `Enter a positive size in steps of ${quantityStep} ${base}.`;
  } else if (instrument?.maxQuantity != null && units > Number(instrument.maxQuantity)) {
    validation.quantity = `The maximum size is ${formatQty(Number(instrument.maxQuantity) / (contract || 1))} ${contract ? "lots" : base}.`;
  } else if (reference > 0 && units * reference < Number(instrument?.minNotional)) {
    validation.quantity = `The order value must be at least ${instrument?.minNotional} ${priceUnit}.`;
  } else if (needed > free + 1e-8 && account && instrument) {
    validation.quantity = "There is not enough free margin for this order.";
  }
  if (!reduceOnly && (stopLoss || takeProfit || trailing) && units > 0 && effect.opening === 0) {
    validation.stopLoss = "Protection needs an order that opens or adds to a position.";
  }
  const expires = Date.parse(expiry);
  if (type !== "market" && tif === "GTD" && !(expires > Date.now())) validation.expiresAt = "Choose a date and time in the future.";

  const selected = accounts.find((a) => a.id === account?.id);
  const accountName = account?.name ?? selected?.name;
  const accountIssue = account && accountOrderIssue({
    name: accountName, status: account.status ?? selected?.status, limits: account.limits,
  }, !!position, reduceOnly);
  const immediate = type === "market" || tif === "IOC" || tif === "FOK";
  const blocked = !exchange ? "Paper trading is available for forex, gold and crypto."
    : !account ? accountError || "Loading your paper account…"
    : accountIssue ? accountIssue
    : !instrument ? instrumentError || "Loading trading rules…"
    : accountStale ? "Waiting for updated account balances."
    : closed && immediate ? "Choose an order that can wait for the market to reopen."
    : immediate && !fresh ? "Waiting for a fresh price."
    : !rate ? `Waiting for the ${instrument.quoteAsset} to ${currency} conversion rate.` : null;

  const knownFields = new Set(["price", "stopPrice", "quantity", "stopLoss", "takeProfit", "trailingDistance", "expiresAt", "timeInForce"]);
  const otherErrors = Object.entries(serverError?.fields ?? {}).filter(([field]) => !knownFields.has(field));
  const fieldError = (name: string, show = attempted) => serverError?.fields?.[name] ?? (show ? validation[name] : undefined);
  const serverMessage = serverError?.code === "MARKET_CLOSED"
    ? (closed ? "The market closed before this order could be placed." : "The market was closed. Submit again to retry.")
    : serverError?.error;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    setServerError(null);
    if (!exchange || blocked || sending.current) return;
    if (Object.keys(validation).length) {
      const form = event.currentTarget;
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus());
      return;
    }
    sending.current = true;
    setSubmitting(true);
    try {
      const result = await placeOrder({
        exchange, side, type, quantity, reduceOnly,
        price: hasLimit ? priceAtTick(limit, tick) : undefined,
        stopPrice: hasTrigger ? priceAtTick(trigger, tick) : undefined,
        timeInForce: type === "market" ? undefined : tif,
        expiresAt: type !== "market" && tif === "GTD" ? new Date(expires).toISOString() : undefined,
        stopLoss: !reduceOnly && stopLoss ? stop : undefined,
        takeProfit: !reduceOnly && takeProfit ? target : undefined,
        trailingDistance: !reduceOnly && trailing ? trail : undefined,
      });
      const onAccount = accounts.length > 1 && accountName ? ` on ${accountName}` : "";
      if (!result.ok) {
        if (onAccount) toast({ tone: "error", title: `Order rejected${onAccount}`, description: result.error });
        setServerError(result);
        if (result.code === "MARKET_CLOSED") {
          setClosedRequest({ at: Date.now(), nextOpen: result.nextOpen });
          reload();
        }
        return;
      }
      toast({ tone: "success", title: (result.order?.status === "filled" ? "Order filled"
        : result.order?.rawStatus === "PARTIALLY_FILLED" ? "Order partly filled" : "Order placed") + onAccount });
      setAmount("");
      setSizeMode("manual");
      setAttempted(false);
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  const color = side === "buy" ? candles.up : candles.down;
  const changeSide = (next: Side) => {
    setSide(next);
    setOrderSideFocus(next);
    setServerError(null);
  };

  return (
    <form id="paper-order-ticket" onSubmit={onSubmit} onChange={() => setServerError(null)} noValidate className="flex h-full min-h-0 flex-col bg-ex-panel" aria-label="Order ticket">
      <header className="flex h-[38px] shrink-0 items-center gap-2.5 border-b border-ex-border pl-3 pr-1.5">
        <span className="text-control font-semibold text-ex-text">{symbol}</span>
        <span className="truncate text-body text-ex-muted">{pairCaption(symbol)}</span>
        <span className="ml-auto text-label text-ex-muted">Paper</span>
        {onClose && <IconButton label="Close trade panel" shortcut="Shift+T" onClick={onClose} autoFocus><CloseIcon /></IconButton>}
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="space-y-1 text-body text-ex-muted">
          <span aria-hidden>Account</span>
          <AccountSelect disabled={submitting} />
          {account?.limits && (
            <dl className="space-y-1">
              <InfoRow label="Open positions" value={`${account.limits.openPositions} / ${account.limits.maxOpenPositions}`} />
              <InfoRow label="Open orders" value={`${account.limits.openOrders} / ${account.limits.maxOpenOrders}`} />
            </dl>
          )}
        </div>
        {exchange && <>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Order side">
            <SideTile side="sell" active={side === "sell"} price={bid} precision={precision} symbol={symbol} color={candles.down} onClick={() => changeSide("sell")} />
            <SideTile side="buy" active={side === "buy"} price={ask} precision={precision} symbol={symbol} color={candles.up} onClick={() => changeSide("buy")} />
          </div>
          <dl className="space-y-1">
            <InfoRow label={pip ? "Spread (pips)" : "Spread"} value={ask > 0 && bid > 0 && ask >= bid ? formatPrice((ask - bid) / (pip || 1), pip ? 1 : precision) : "—"} />
            {pip > 0 && <InfoRow label="Value of 1 pip per lot" value={rate ? showMoney(pip * contract * rate) : "—"} />}
            {pip > 0 && units > 0 && rate > 0 && <InfoRow label="Value of 1 pip at this size" value={showMoney(pip * units * rate)} />}
          </dl>
          {indicative && <p className="text-label text-ex-muted">Estimated ask uses the typical spread.</p>}
          {closed && <p className={NOTICE} role="status">Market closed. {reopening ? `Reopens ${reopening} (your local time).` : "Reopening time is unavailable."}</p>}

          <div className="grid grid-cols-2 gap-2">
            <Choice label="Order type" value={type} onChange={(next) => {
              setType(next);
              if (next === "market" || (next !== "limit" && (tif === "IOC" || tif === "FOK"))) setTif("GTC");
            }} options={TYPE_LABEL} />
            {type !== "market" && <Choice label="Time in force" value={tif} onChange={setTif} error={fieldError("timeInForce")}
              options={type === "limit" ? TIF_LABEL : { GTC: TIF_LABEL.GTC, DAY: TIF_LABEL.DAY, GTD: TIF_LABEL.GTD }} />}
          </div>
          {type !== "market" && tif === "GTD" && <Field label="Expires (local time)" type="datetime-local" value={expiry} onChange={setExpiry} error={fieldError("expiresAt")} />}
          {hasTrigger && <Field label="Trigger price" value={stopPrice} onChange={setStopPrice} suffix={priceUnit} error={fieldError("stopPrice", attempted || !!stopPrice)} />}
          {hasLimit && <Field label="Limit price" value={limitPrice} onChange={setLimitPrice} suffix={priceUnit} error={fieldError("price", attempted || !!limitPrice)} />}

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-body text-ex-text">
              <input type="checkbox" role="switch" checked={reduceOnly} onChange={(e) => {
                setReduceOnly(e.target.checked);
                if (e.target.checked) { setSizeMode("manual"); setStopLoss(""); setTakeProfit(""); setTrailing(""); }
              }} className="size-4 accent-ex-accent" />
              Reduce only
            </label>
            <p className="text-body text-ex-muted">{effect.label}</p>
          </div>

          {!reduceOnly && <div className="space-y-1">
            <p className="text-body text-ex-muted">Risk per trade (% of equity)</p>
            <div className="flex gap-1.5" role="group" aria-label="Risk per trade">
              {RISK_PRESETS.map((n) => <button key={n} type="button" aria-pressed={sizeMode === "percent" && Number(risk) === Number(n)}
                onClick={() => { setSizeMode("percent"); setRisk(n); setServerError(null); }}
                className="min-w-0 flex-1 rounded border border-ex-field py-1 text-label text-ex-text aria-pressed:border-ex-accent aria-pressed:bg-ex-panel-2 aria-pressed:font-semibold">{n}%</button>)}
            </div>
          </div>}
          {!reduceOnly && <Choice label="Size by" value={sizeMode} onChange={setSizeMode}
            options={{ manual: "Quantity", percent: "Percent of equity at risk", money: `Amount at risk (${currency})` }} />}
          {automatic && <Field label={sizeMode === "percent" ? "Equity at risk" : "Risk amount"} value={risk} onChange={setRisk}
            suffix={sizeMode === "percent" ? "%" : currency} error={fieldError("risk", !!risk || attempted)} />}
          <div className="space-y-1">
            <Field label={contract ? "Size in lots" : `Size in ${base}`} value={automatic ? (units > 0 ? String(Number((units / (contract || 1)).toFixed(12))) : "") : amount}
              onChange={setAmount} disabled={automatic} suffix={contract ? "lots" : base} error={fieldError("quantity", attempted || !!amount)} />
            {contract > 0 && <p className="font-mono text-label text-ex-muted">{formatQty(Number(quantity))} {base === "XAU" ? "oz of gold" : `${base} units`} · 0.01 lot step</p>}
            {automatic && !stopLoss && !attempted && <p className="text-label text-ex-muted">Set a stop loss to calculate the size.</p>}
            {sized?.marginLimited && sized.units > 0 && <p className="text-label text-ex-muted">Size reduced to fit your free margin.</p>}
          </div>

          {!reduceOnly && <fieldset className="min-w-0 space-y-2">
            <legend className="text-control font-semibold text-ex-text">Stop loss and take profit</legend>
            <ProtectionField label="Stop loss" value={stopLoss} unit={stopUnit} setValue={setStopLoss} setUnit={setStopUnit}
              pip={pip} price={stop} currency={priceUnit} error={fieldError("stopLoss", attempted || !!stopLoss)} />
            <ProtectionField label="Take profit" value={takeProfit} unit={targetUnit} setValue={setTakeProfit} setUnit={setTargetUnit}
              pip={pip} price={target} currency={priceUnit} error={fieldError("takeProfit", attempted || !!takeProfit)} />
            <Field label="Trailing distance (optional)" value={trailing} onChange={setTrailing} suffix={pip ? "pips" : priceUnit}
              error={fieldError("trailingDistance", attempted || !!trailing)} />
            {(loss > 0 || reward > 0) && <dl className="space-y-1">
              {loss > 0 && <InfoRow label="Estimated loss at stop" value={showMoney(loss)} />}
              {reward > 0 && <InfoRow label="Estimated profit at target" value={showMoney(reward)} />}
              {loss > 0 && reward > 0 && <InfoRow label="Reward to risk" value={`${formatUsd(reward / loss, 2)} to 1`} />}
            </dl>}
            {(loss > 0 || reward > 0) && <p className="text-label text-ex-muted">Before fees. The actual fill price can change the result.</p>}
          </fieldset>}

          <section aria-label="Estimated order costs" className="space-y-2">
            <h3 className="text-control font-semibold text-ex-text">Estimated order costs</h3>
            <dl className="space-y-1">
              <InfoRow label="Margin needed" value={units > 0 && rate && reference ? showMoney(cost.margin * effect.opening) : "—"} />
              <InfoRow label="Commission" value={units > 0 && rate && reference ? showMoney(estimatedFee) : "—"} />
              {type === "market" || type === "stop" ? <InfoRow label="Reserved on placement" value={units > 0 && rate && reference ? showMoney(needed) : "—"} /> : null}
            </dl>
          </section>
          {account && <AccountMargin account={account} />}
        </>}
        {blocked && <p id={errorsId} className="text-body text-ex-muted" role="status">{blocked}</p>}
        {instrumentError && <button type="button" onClick={reload} className="text-body text-ex-accent-soft underline">Retry trading rules</button>}
        {serverMessage && <div role="alert" className="rounded border border-ex-down/40 px-3 py-2 text-body text-ex-down">
          <p>{serverMessage}</p>
          {otherErrors.map(([name, message]) => message !== serverMessage && <p key={name}>{message}</p>)}
        </div>}
      </div>

      {exchange && <div className="shrink-0 border-t border-ex-border p-4">
        <button
          type="submit"
          disabled={submitting || !!blocked}
          aria-describedby={blocked ? errorsId : undefined}
          className="lg press flex w-full flex-col items-center rounded-lg py-2.5 disabled:opacity-60"
          style={{ color, ["--lg-tint" as string]: `color-mix(in srgb, ${color} 22%, transparent)` }}
        >
          <span className="text-price font-bold">{submitting ? "Submitting…" : `${side === "buy" ? "Buy" : "Sell"} ${base}`}</span>
        </button>
      </div>}
    </form>
  );
}

function Choice<T extends string>({ label, shortLabel, value, options, onChange, error }: {
  label: string; shortLabel?: string; value: T; options: Partial<Record<T, string>>; onChange: (value: T) => void; error?: string;
}) {
  const id = useId();
  return <label className="block min-w-0 space-y-1 text-body text-ex-muted">
    <span>{shortLabel ?? label}</span>
    <select aria-label={shortLabel ? label : undefined} value={value} onChange={(e) => onChange(e.target.value as T)} className={SELECT} aria-invalid={!!error}
      aria-describedby={error ? id : undefined}>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{String(text)}</option>)}
    </select>
    {error && <span id={id} className="block text-label text-ex-down">{error}</span>}
  </label>;
}

function ProtectionField({ label, value, unit, setValue, setUnit, pip, price, currency, error }: {
  label: string; value: string; unit: ProtectionUnit; setValue: (value: string) => void;
  setUnit: (unit: ProtectionUnit) => void; pip: number; price: string; currency?: string; error?: string;
}) {
  const options: Partial<Record<ProtectionUnit, string>> = pip ? { price: "Price", pips: "Pips" } : { price: "Price", percent: "Percent" };
  return <div>
    <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-2">
      <Field label={label} value={value} onChange={setValue} error={error} />
      <Choice label={`${label} unit`} shortLabel="Unit" value={unit} onChange={(next) => { setUnit(next); setValue(""); }} options={options} />
    </div>
    {unit !== "price" && price && Number(price) > 0 && !error && <p className="text-label text-ex-muted">Price {price} {currency}</p>}
  </div>;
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
      <span className="text-control font-semibold">{buy ? "Buy · Ask" : "Sell · Bid"}</span>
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
  error = null,
  type = "text",
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  suffix?: ReactNode;
  error?: string | null;
  type?: "text" | "datetime-local";
  disabled?: boolean;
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
          type={type}
          disabled={disabled}
          inputMode={type === "text" ? "decimal" : undefined}
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.value.replace(",", "."))}
          onBlur={onBlur}
          className="min-w-0 flex-1 bg-transparent px-3 font-mono text-control text-ex-text outline-none placeholder:text-ex-muted focus-visible:outline-none disabled:opacity-60"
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
